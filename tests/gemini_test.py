import asyncio, os, subprocess, sys, time, json
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
CALLS = []
FAIL = {"n": 0, "model": None}
BEHAVE = {}   # model -> list of statuses to return in order, e.g. [503, 503]
MODELS = ["models/gemini-3.8-flash", "models/gemini-3.6-flash", "models/gemini-3.5-flash-lite", "models/gemini-3.8-flash-tts",
          "models/gemini-2.5-flash-preview-09-2025", "models/gemini-flash-latest", "models/gemini-3.1-pro", "models/text-embedding-004",
          "models/gemini-nano-banana-2.1"]
LISTED = {"n": 0}
ERR = {503: ("UNAVAILABLE", "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."),
       429: ("RESOURCE_EXHAUSTED", "You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, model: x. Please retry in 30s."),
       4290: ("RESOURCE_EXHAUSTED", "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0"),
       4291: ("RESOURCE_EXHAUSTED", "You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 250"),
       404: ("NOT_FOUND", "models/x is not found for API version v1beta, or is not supported for generateContent."),
       403: ("PERMISSION_DENIED", "The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing")}
DELAY = {"s": 0}
REPLY = {"diagnoses": [
  {"diagnosis": "новоутворення носової порожнини", "category": "Новоутворення", "location": "ліва носова порожнина, ретробульбарний простір", "notes": "лізис турбінатів, інвазія в орбіту"},
  {"diagnosis": "Отит", "category": "Голова та ЦНС", "location": "ліве середнє вухо", "notes": ""},
  {"diagnosis": "Остеолізис верхньої щелепи", "category": "Опорно-руховий апарат", "location": "", "notes": ""}]}

async def gemini(route):
    req = route.request
    if req.method == "GET":
        ok = req.headers.get("x-goog-api-key") == "AIzaTEST"
        if ok and "/models?" in req.url:
            LISTED["n"] += 1
            return await route.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                                       body=json.dumps({"models": [{"name": m, "supportedGenerationMethods": ["generateContent"]} for m in MODELS]}))
        return await route.fulfill(status=200 if ok else 400, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                                   body=json.dumps({"name": "models/gemini-flash-latest"} if ok else {"error": {"message": "API key not valid"}}))
    CALLS.append({"url": req.url, "key": req.headers.get("x-goog-api-key"), "body": req.post_data})
    if (FAIL["n"] > 0 and (FAIL["model"] is None or FAIL["model"] in req.url)):
        if FAIL["model"] is None: FAIL["n"] -= 1
        return await route.fulfill(status=503, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
            body=json.dumps({"error": {"code": 503, "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.", "status": "UNAVAILABLE"}}))
    for m, seq in BEHAVE.items():
        if f"/{m}:" in req.url and seq:
            st = seq.pop(0); code = 429 if st in (4290, 4291) else st
            return await route.fulfill(status=code, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                body=json.dumps({"error": {"code": code, "status": ERR[st][0], "message": ERR[st][1],
                                           "details": ([{"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaMetric": "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                                             "quotaId": "GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "quotaDimensions": {"model": m}, "quotaValue": "10"}]},
                                           {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "30s"}] if st == 429 else
                                          [{"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaMetric": "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                                             "quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier", "quotaDimensions": {"model": m}, "quotaValue": "250"}]}] if st == 4291 else [])}}))
    if DELAY["s"]: await asyncio.sleep(DELAY["s"])
    await route.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
        body=json.dumps({"candidates": [{"content": {"parts": [{"text": "```json\n" + json.dumps(REPLY, ensure_ascii=False) + "\n```"}]}}]}))

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8104", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1366, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            await ctx.route("https://generativelanguage.googleapis.com/**", gemini)
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8104/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            # налаштування
            await pg.click("#appMenuBtn"); await pg.click("#geminiBtn")
            await pg.fill("#gmKey", "wrong"); await pg.click("#gmTest"); await pg.wait_for_timeout(400)
            T.check("невірний ключ — помилка", "недійсний" in await pg.inner_text(".ui-dialog .ui-err"))
            await pg.fill("#gmKey", "AIzaTEST"); await pg.click("#gmTest"); await pg.wait_for_timeout(400)
            T.check("перевірка ключа + список моделей", "Ключ працює" in await pg.inner_text("#gmOk") and "Перша в черзі: gemini-3.8-flash" in await pg.inner_text("#gmOk"), await pg.inner_text("#gmOk"))
            order = await pg.evaluate("geminiState().models")
            T.check("рейтинг моделей: нові Flash ↔ Lite, без TTS/Pro/embedding", order == ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-2.5-flash-preview-09-2025", "gemini-flash-latest"], order)
            await pg.screenshot(path="/tmp/gm_settings.png")
            await pg.click(".ui-dialog .ui-ok")
            T.check("без Google індикатор синхронізації схований", not await pg.is_visible("#ctSyncChip"))
            T.check("кнопка показує стан", await pg.evaluate("document.getElementById('geminiBtn').classList.contains('on')") and "0 сьогодні" in await pg.inner_text("#geminiBtn"))
            # імпорт протоколу
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx"))
            await pg.wait_for_timeout(1200)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            T.check("запит у Gemini з ключем", len(CALLS) == 1 and CALLS[0]["key"] == "AIzaTEST" and "gemini-3.8-flash:generateContent" in CALLS[0]["url"])
            req0 = json.loads(CALLS[0]["body"])
            body = req0["contents"][0]["parts"][0]["text"]
            sysp = req0["systemInstruction"]["parts"][0]["text"]
            gc = req0["generationConfig"]
            T.check("системна інструкція: правила, приклад і довідник; у повідомленні — лише тварина й висновок",
                    "ПРАВИЛА" in sysp and "ПРИКЛАД" in sysp and "ДОВІДНИК ДІАГНОЗІВ" in sysp and "Гідроцефалія" in sysp and "підозра" in sysp
                    and "ДОВІДНИК" not in body and "ПРАВИЛА" not in body and body.startswith("Тварина: Кішка, 12 років.\nВИСНОВОК ПРОТОКОЛУ:"), body[:120])
            T.check("температура 0.1 і жорстка схема відповіді", gc.get("temperature") == 0.1 and gc.get("responseMimeType") == "application/json"
                    and gc["responseSchema"]["properties"]["diagnoses"]["items"]["required"] == ["diagnosis", "location", "notes"], gc)
            sent = body.split('ВИСНОВОК ПРОТОКОЛУ:')[1]
            T.check("надіслано лише висновок: без опису знахідок, шапки, вступної фрази й зайвої «І»",
                    sent.strip().strip('"').strip() == "Новоутворення лівої носової порожнини з інвазією в ретробульбарний простір.\nОтиту лівого середнього вуха."
                    and "Ретробульбарна клітковина заповнена" not in body and "Петренко" not in body and "Мурка" not in body and "33564732" not in body, sent)
            T.check("у запиті немає категорій", "category" not in body + sysp and "категор" not in (body + sysp).lower() and "## " not in sysp, sysp[:300])
            T.check("з даних тварини — лише вид і вік", "Тварина: Кішка, 12 років." in body and "Самка" not in body and "Британська" not in body, body[:200])
            await pg.click("#pendingProtocol details.ai-sent summary")
            T.check("у банері видно, що надіслано", "Вид тварини: Кішка; вік: 12 років" in await pg.inner_text("#pendingProtocol .ai-sent"))
            ban = await pg.inner_text("#pendingProtocol")
            T.check("діагнози в банері", "Новоутворення носової порожнини" in ban and "Отит" in ban, ban)
            await pg.screenshot(path="/tmp/gm_banner.png")
            await pg.click("#pendingProtocol [data-ai-drop='2']")
            T.check("✕ прибирає діагноз", "Остеолізис" not in await pg.inner_text("#pendingProtocol"))
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(600)
            pth = await pg.evaluate("JSON.stringify(studies.find(s=>s.id==='33564732-2393').pathologies.map(p=>[p.diagnosis,p.category,p.location]))")
            src = await pg.evaluate("JSON.stringify(studies.find(s=>s.id==='33564732-2393').pathologies.map(p=>[p.source,p.aiModel,!!p.aiAt]))")
            T.check("позначка Gemini у збережених діагнозах", json.loads(src) == [["gemini", "gemini-3.8-flash", True]] * 2, src)
            await pg.click("#studiesTable tbody tr[data-id='33564732-2393']")
            T.check("бейдж «✨ Gemini» у деталях і ✨ у таблиці", await pg.locator("#pathologyList .ai-tag").count() == 2 and await pg.locator("#studiesTable tr[data-id='33564732-2393'] .ai-mini").count() == 2)
            T.check("підказка з моделлю", "gemini-3.8-flash" in await pg.get_attribute("#pathologyList .ai-tag >> nth=0", "title"))
            await pg.screenshot(path="/tmp/gm_tag.png")
            T.check("діагнози додано до нового дослідження", json.loads(pth) == [["Новоутворення носової порожнини", None, "ліва носова порожнина, ретробульбарний простір"], ["Отит", None, "ліве середнє вухо"]], pth)
            # ── кеш протоколів ──
            key = await pg.evaluate("CTSync.protoKey(pendingAi ? pendingAi.text : '')") if False else None
            ent = await pg.evaluate("(()=>{const m=CTSync.state().meta.pc.map; return Object.values(m).map(e=>[e.source,e.model,e.items.map(i=>i.diagnosis),e.num])})()")
            T.check("кеш: відповідь Gemini збережено, а після ✕ — варіант лікаря (діє останній)",
                    ent == [["Лікар", "gemini-3.8-flash", ["Новоутворення носової порожнини", "Отит"], str(await pg.evaluate("studies.find(s=>s.id==='33564732-2393').seq"))]]
                    and "33564732" not in json.dumps(ent), ent)
            T.check("у дослідження є порядковий №", isinstance(await pg.evaluate("studies.find(s=>s.id==='33564732-2393').seq"), int))
            an = await pg.evaluate("""anonymizeConclusion('У Мурки (протокол 33564732-2393, карта 33564732) виявлено отит; Муркою займалась Петренко О. Мурчання в нормі. Кіста печінки.',
                                      {id:'33564732-2393', patientName:'Мурка', owner:'Петренко Олена', seq: 7})""")
            T.check("знеособлення висновку: кличка з відмінками, ID і власник замінені, інші слова — ні",
                    an == "У [тварина] (протокол № 7, карта № 7) виявлено отит; [тварина] займалась [власник] О. Мурчання в нормі. Кіста печінки.", an)
            c0 = len(CALLS)
            await pg.evaluate("studies = studies.filter(s=>s.id!=='33564732-2393'); saveStudies(); renderStudiesTable()")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx"))
            await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            ban = await pg.inner_text("#pendingProtocol")
            T.check("повторний протокол: діагнози з кешу, без запиту до Gemini", len(CALLS) == c0 and "кешу протоколів" in ban and "Лікар" in ban and "Остеолізис" not in ban, ban)
            await pg.screenshot(path="/tmp/pcache_banner.png")
            await pg.click("#aiFresh"); await pg.wait_for_timeout(800)
            ban = await pg.inner_text("#pendingProtocol")
            T.check("«Запитати Gemini заново» — запит іде, кеш оминається", len(CALLS) == c0 + 1 and "кешу" not in ban and "Остеолізис" in ban, ban)
            await pg.click("#pendingProtocolDrop")
            await pg.evaluate("delete CTSync.state().meta.pc")   # далі — сценарії без кешу
            # Gemini відповідає повільно — дослідження створено раніше
            DELAY["s"] = 2
            await pg.evaluate("studies = studies.filter(s=>s.id!=='33564732-2393'); saveStudies(); renderStudiesTable()")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx"))
            await pg.wait_for_timeout(500)
            T.check("банер «аналізує»", "аналізує" in await pg.inner_text("#pendingProtocol"))
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(2800)
            n = await pg.evaluate("studies.find(s=>s.id==='33564732-2393').pathologies.length")
            T.check("пізня відповідь Gemini додається до створеного дослідження", n == 3, n)
            DELAY["s"] = 0
            # прикріплення в деталях наявного дослідження
            await T.fill_study(pg, "CT-0500", "Барон", "2026-11-20")
            await pg.click("#studiesTable tbody tr[data-id='CT-0500']")
            await pg.set_input_files("#protocolFileInput", os.path.join(H, "fixture_protocol2.docx"))
            await pg.wait_for_selector(".ai-review", timeout=5000)
            await pg.screenshot(path="/tmp/gm_review.png")
            await pg.click(".ai-review input >> nth=1")
            await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(300)
            dx = await pg.evaluate("studies.find(s=>s.id==='CT-0500').pathologies.map(p=>p.diagnosis)")
            T.check("підтвердження → додано лише обрані", dx == ["Новоутворення носової порожнини", "Остеолізис верхньої щелепи"], dx)
            # ── «✨ Діагнози з протоколу»: повторний аналіз уже прикріпленого файлу ──
            T.check("кнопка повторного аналізу видима для DOCX", await pg.is_visible("#reanalyzeProtocolBtn"))
            c0 = len(CALLS)
            await pg.click("#reanalyzeProtocolBtn")
            await pg.wait_for_selector(".ai-review", timeout=8000)
            msg = await pg.inner_text(".ui-dialog .ui-msg")
            T.check("повторний аналіз спершу бере кеш (варіант лікаря), без запиту", len(CALLS) == c0 and "кешу протоколів" in msg and "Лікар" in msg, msg)
            await pg.click(".ui-dialog .ai-fresh")
            await pg.wait_for_function("document.querySelectorAll('.ai-review label').length === 3", timeout=8000)
            dups = await pg.evaluate("[...document.querySelectorAll('.ai-review label')].map(l=>[l.classList.contains('dup'), l.querySelector('input').checked])")
            T.check("повторний аналіз: запит пішов, наявні діагнози позначено «уже є» і не відмічено",
                    len(CALLS) == c0 + 1 and dups == [[True, False], [False, True], [True, False]], dups)
            await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(300)
            dx = await pg.evaluate("studies.find(s=>s.id==='CT-0500').pathologies.map(p=>p.diagnosis)")
            T.check("додано лише новий (Отит)", dx == ["Новоутворення носової порожнини", "Остеолізис верхньої щелепи", "Отит"], dx)
            await pg.screenshot(path="/tmp/reanalyze.png")
            # ── навчання: рішення лікаря ──
            seq500 = await pg.evaluate("studies.find(s=>s.id==='CT-0500').seq")
            lg = await pg.evaluate("CTSync.learnLog().filter(e=>String(e.num)===String(%d)).map(e=>[e.event,e.diagnosis,!!e.text])" % seq500)
            T.check("навчання: прийнято/відхилено з першого перегляду, з кешу «Лікар» — нічого, повторний — «вже було»",
                    lg == [["прийнято", "Новоутворення носової порожнини", True], ["відхилено", "Отит", False], ["прийнято", "Остеолізис верхньої щелепи", False],
                           ["вже було", "Новоутворення носової порожнини", True], ["прийнято", "Отит", False], ["вже було", "Остеолізис верхньої щелепи", False]], lg)
            ev0 = await pg.evaluate("CTSync.learnLog().find(e=>String(e.num)===String(%d))" % seq500)
            T.check("навчання: подія знеособлена (№, вид, вік, без ID/клички)", ev0["species"] == "Собака" and ev0["key"].startswith("#")
                    and "CT-0500" not in json.dumps(ev0, ensure_ascii=False) and "Барон" not in json.dumps(ev0, ensure_ascii=False), ev0)
            await pg.evaluate("""(()=>{selectedStudyId='CT-0500'; selectedDiagnoses.add('Пневмонія'); commitPendingDiagnoses();})()""")
            pid = await pg.evaluate("studies.find(s=>s.id==='CT-0500').pathologies.find(p=>p.diagnosis==='Отит').id")
            await pg.evaluate("requirePassword = async () => true")
            await pg.evaluate("deletePathology('CT-0500', '%s')" % pid); await pg.wait_for_timeout(200)
            lg2 = await pg.evaluate("CTSync.learnLog().filter(e=>String(e.num)===String(%d)).slice(-2).map(e=>[e.event,e.diagnosis])" % seq500)
            T.check("навчання: пізніше «додано лікарем» і «видалено лікарем»", lg2 == [["додано лікарем", "Пневмонія"], ["видалено лікарем", "Отит"]], lg2)
            newst = await pg.evaluate("CTSync.learnLog().filter(e=>String(e.num)!==String(%d)).map(e=>[e.event,e.diagnosis])" % seq500)
            T.check("навчання: новий протокол — рішення з банера (✕ на чипі = відхилено), пізня відповідь без перегляду — без подій",
                    newst == [["прийнято", "Новоутворення носової порожнини"], ["прийнято", "Отит"], ["відхилено", "Остеолізис верхньої щелепи"]], newst)
            await pg.click("#appMenuBtn"); await pg.click("#geminiBtn"); await pg.click("#gmPopSettings"); await pg.wait_for_timeout(200)
            async with pg.expect_download() as dl:
                await pg.click("#gmLearnExport")
            d = await dl.value; lrep = open(await d.path(), encoding="utf-8").read(); open("/tmp/learn_report.md", "w", encoding="utf-8").write(lrep)
            await pg.click(".ui-dialog .ui-cancel")
            T.check("MD навчання: підсумок, зайве/пропущене, висновки з рішеннями", d.suggested_filename.startswith("navchannia-")
                    and "## Gemini пропонує зайве" in lrep and "- Отит — 2" in lrep and "## Gemini пропускає (лікар додав сам)\n- Пневмонія — 1" in lrep
                    and ("### № %d" % seq500) in lrep and "✗ відхилено: Отит" in lrep and "Новоутворення лівої носової порожнини" in lrep, lrep[:900])
            T.check("MD навчання: без кличок і ID", all(x not in lrep for x in ["CT-0500", "Барон", "33564732", "Мурка"]))
            # протокол без розділу «Висновок» — у Gemini нічого не йде
            c0 = len(CALLS)
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_noconcl.docx"))
            await pg.wait_for_timeout(700)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            T.check("без «Висновку»: запиту немає, у банері пояснення", len(CALLS) == c0 and "немає розділу «Висновок»" in await pg.inner_text("#pendingProtocol"), await pg.inner_text("#pendingProtocol"))
            await pg.click("#pendingProtocolDrop")
            # вимкнений авто-режим — без запитів
            c0 = len(CALLS)
            await pg.click("#appMenuBtn"); await pg.click("#geminiBtn"); await pg.click("#gmPopSettings"); await pg.uncheck("#gmAuto"); await pg.click(".ui-dialog .ui-ok")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx"))
            await pg.wait_for_timeout(600)
            T.check("авто вимкнено — Gemini не викликається", len(CALLS) == c0)
            # ── автоперемикання моделей ──
            await pg.evaluate("GEMINI_RETRY_DELAYS = [50]; localStorage.removeItem(CT_KEYS.geminiModels)")
            run = "geminiDiagnoses('Печінка збільшена').then(x=>[x.length, geminiLastModel], e=>['ERR', e.message])"
            urls = lambda c0: [c["url"].split("/models/")[1].split(":")[0] for c in CALLS[c0:]]
            c0 = len(CALLS); BEHAVE.clear(); BEHAVE["gemini-3.8-flash"] = [503, 503]
            r = await pg.evaluate(run)
            T.check("503 двічі → наступна модель", r == [3, "gemini-3.5-flash-lite"] and urls(c0) == ["gemini-3.8-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite"], (r, urls(c0)))
            c0 = len(CALLS)
            r = await pg.evaluate(run)
            T.check("перевантажена модель відпочиває, остання успішна — першою", r[1] == "gemini-3.5-flash-lite" and urls(c0) == ["gemini-3.5-flash-lite"], (r, urls(c0)))
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            c0 = len(CALLS); BEHAVE["gemini-3.8-flash"] = [429]
            r = await pg.evaluate(run)
            cool = await pg.evaluate("(geminiState().cool['gemini-3.8-flash']||0) - Date.now()")
            T.check("ліміт (429) → одразу інша модель, без повтору", urls(c0) == ["gemini-3.8-flash", "gemini-3.5-flash-lite"] and 25000 < cool < 70000, (urls(c0), cool))
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            c0 = len(CALLS); BEHAVE["gemini-3.8-flash"] = [4290]
            await pg.evaluate(run)
            cool = await pg.evaluate("(geminiState().cool['gemini-3.8-flash']||0) - Date.now()")
            T.check("limit: 0 (модель не безкоштовна) → пропуск на добу", cool > 20 * 3600 * 1000, cool)
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            c0 = len(CALLS); BEHAVE["gemini-3.8-flash"] = [404]; l0 = LISTED["n"]
            r = await pg.evaluate(run)
            T.check("модель зникла (404) → викинута зі списку, відповіла інша", r[0] == 3 and "gemini-3.8-flash" not in await pg.evaluate("geminiState().models"), r)
            await pg.evaluate(run)
            T.check("після 404 список моделей оновлено з API", LISTED["n"] > l0)
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            c0 = len(CALLS); BEHAVE["gemini-3.8-flash"] = [403]
            r = await pg.evaluate(run)
            T.check("проблема з ключем (403) → не перебирає моделі", r[0] == "ERR" and "безкоштовний доступ" in r[1] and len(urls(c0)) == 1, (r, urls(c0)))
            BEHAVE.clear()
            for m in ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-2.5-flash-preview-09-2025", "gemini-flash-latest"]: BEHAVE[m] = [503, 503]
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            r = await pg.evaluate(run)
            T.check("усі перевантажені → зрозуміле повідомлення зі списком", r[0] == "ERR" and "жодна модель" in r[1] and "gemini-flash-latest" in r[1], r)
            BEHAVE.clear()
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            await pg.evaluate("setGeminiCfg(Object.assign(geminiCfg(), {model: 'gemini-3.6-flash'}))")
            c0 = len(CALLS); await pg.evaluate(run)
            T.check("вручну вибрана модель — першою", urls(c0)[0] == "gemini-3.6-flash")
            await pg.evaluate("setGeminiCfg(Object.assign(geminiCfg(), {model: 'auto'}))")
            # ── облік використання й ліміти ──
            await pg.evaluate("localStorage.removeItem(CT_KEYS.geminiUsage); delete CTSync.state().meta.gm; (()=>{const s=geminiState(); s.cool={}; s.lastOk=''; saveGeminiState(s)})()")
            BEHAVE.clear()
            for _ in range(3): await pg.evaluate(run)
            T.check("кнопка показує кількість запитів сьогодні", "3 сьогодні" in await pg.inner_text("#geminiBtn"), await pg.inner_text("#geminiBtn"))
            BEHAVE["gemini-3.8-flash"] = [4291]
            await pg.evaluate(run)
            lim = await pg.evaluate("geminiUsage().limits['gemini-3.8-flash']")
            T.check("добовий ліміт дізнано з відповіді Google", lim == {"rpd": 250}, lim)
            await pg.evaluate("(()=>{const u=geminiLocal(); u.limits['gemini-3.5-flash-lite']={rpd:1000,rpm:15}; saveGeminiLocal(u); updateGeminiBtn()})()")
            btxt = await pg.inner_text("#geminiBtn")
            T.check("кнопка: «лишилось» за найкращою моделлю", "999 лишилось" in btxt, btxt)
            await pg.click("#appMenuBtn"); await pg.click("#geminiBtn"); await pg.wait_for_selector("#gmUsagePop")
            pop = await pg.inner_text("#gmUsagePop")
            T.check("панель лімітів: плитки й моделі", "Запитів сьогодні" in pop and "4" in pop and "1 / 1000" in pop and "відпочиває до" in pop and "250 / 250" in pop, pop)
            await pg.screenshot(path="/tmp/gm_usage.png")
            await pg.keyboard.press("Escape")
            T.check("Esc закриває панель", await pg.locator("#gmUsagePop").count() == 0)
            await pg.evaluate("(()=>{CTSync.state().meta.gm.day='2000-01-01'})()")
            T.check("нова Google-доба — лічильники з нуля, ліміти лишаються", await pg.evaluate("(()=>{const u=geminiUsage(); return Object.keys(u.models).length===0 && u.limits['gemini-3.8-flash'].rpd===250})()"))
            await pg.evaluate("(()=>{const s=geminiState(); s.cool={}; saveGeminiState(s)})()")
            await pg.click("#appMenuBtn"); await pg.click("#geminiBtn"); await pg.click("#gmPopSettings"); await pg.wait_for_timeout(200)
            T.check("налаштування: вибір «Авто» і черга моделей", await pg.input_value("#gmModel") == "auto" and "Порядок у режимі «Авто»" in await pg.inner_text("#gmChain"))
            await pg.screenshot(path="/tmp/gm_settings2.png")
            await pg.click(".ui-dialog .ui-cancel")
            ex = await pg.evaluate("[extractConclusion(['Дата: 1.1.2026','Провівши аналіз ... виявлено:','Печінка збільшена.','Заключення: Гепатомегалія. Асцит.','Рекомендовано: УЗД']), extractConclusion(['Провівши аналіз виявлено:','Норма','Рис.1','Рекомендовано: контроль'])]")
            T.check("виділення висновку; без розділу «Висновок» — нічого", ex == ["Гепатомегалія. Асцит.", ""], ex)
            ex2 = await pg.evaluate("[extractConclusion([\"Висновок по протоколу: сукупність результатів комп'ютерної томографії відповідає візуально-аналітичним ознакам:\\nРецидивуючого абсцедування.\\nПанкреатиту.\\nЖовчокамʼяної хвороби.І\", 'Рекомендовано: хірург']), extractConclusion(['ВИСНОВОК: Пневмонія.', 'Лікар: Іваненко'])]")
            T.check("висновок у таблиці: вступ, зайва «І» і рекомендації прибрані", ex2 == ["Рецидивуючого абсцедування.\nПанкреатиту.\nЖовчокамʼяної хвороби.", "Пневмонія."], ex2)
            # системна інструкція однакова в усіх запитах (кешується Gemini)
            syss = set(json.loads(c["body"])["systemInstruction"]["parts"][0]["text"] for c in CALLS if c["body"])
            T.check("системна інструкція однакова в усіх запитах", len(syss) == 1, len(syss))
            # 🧪 тест промту
            await pg.evaluate("""(()=>{CTSync.downloadBlob = async () => ({ blob: await (await fetch('/tests/fixture_protocol.docx')).blob() });})()""")
            cand = await pg.evaluate("promptTestCandidates().map(s=>s.id)")
            T.check("тест промту: кандидати — дослідження з протоколом і діагнозами", "33564732-2393" in cand, cand)
            n0 = len(CALLS); BEHAVE.clear(); FAIL["n"] = 0
            await pg.evaluate("""(()=>{const s=studies.find(x=>x.id==='33564732-2393'); s.pathologies=[{id:'t1',shortId:'D-1',diagnosis:'Отит',location:'',notes:''},{id:'t2',shortId:'D-2',diagnosis:'Пневмонія',location:'',notes:''}]; saveStudies();})()""")
            before = await pg.evaluate("JSON.stringify(studies)")
            pc0 = await pg.evaluate("JSON.stringify(CTSync.state().meta.pc)")
            await pg.click("#appMenuBtn"); await pg.click("#geminiBtn"); await pg.click("#gmPopSettings"); await pg.wait_for_timeout(200)
            await pg.click("#gmPromptTest"); await pg.wait_for_selector(".pt-dialog")
            await pg.fill("#ptN", str(len(cand))); await pg.click("#ptRun")
            await pg.wait_for_function("document.querySelectorAll('.pt-row.ok,.pt-row.diff,.pt-row.err').length===%d" % len(cand), timeout=20000); await pg.wait_for_timeout(300)
            row = await pg.inner_text(".pt-row[data-id='33564732-2393']"); summ = await pg.inner_text("#ptSummary")
            T.check("тест промту: збіги, «− пропущено» і «+ зайве» видно", "33564732-2393" in row and "Отит" in row and "− Пневмонія" in row and "+ Остеолізис верхньої щелепи" in row and "+ Новоутворення носової порожнини" in row
                    and await pg.locator(".pt-row.diff[data-id='33564732-2393']").count() == 1, row)
            T.check("тест промту: підсумок", ("з %d" % len(cand)) in summ and "перевіряю" not in summ, summ)
            T.check("тест промту: запит на кожне дослідження, кеш і дані не змінено", len(CALLS) == n0 + len(cand) and await pg.evaluate("JSON.stringify(studies)") == before
                    and await pg.evaluate("JSON.stringify(CTSync.state().meta.pc)") == pc0)
            await pg.screenshot(path="/tmp/gm_ptest.png")
            async with pg.expect_download() as dl:
                await pg.click("#ptSave")
            d = await dl.value; rp = await d.path(); rep = open(rp, encoding="utf-8").read(); open("/tmp/gm_report.md", "w", encoding="utf-8").write(rep)
            T.check("звіт тесту: файл .md з висновком, діагнозами лікаря й Gemini, промтом",
                    d.suggested_filename.startswith("gemini-test-") and d.suggested_filename.endswith(".md")
                    and "Новоутворення лівої носової порожнини" in rep and "- Пневмонія" in rep and "пропустив Gemini: Пневмонія" in rep
                    and "## Системна інструкція" in rep and "ПРАВИЛА" in rep and "Тварина: Кішка, 12 років" in rep, rep[:400])
            T.check("звіт тесту: без кличок, власників, ID", "Мурка" not in rep and "Барон" not in rep and "33564732" not in rep and "CT-0500" not in rep
                    and "Петренко" not in rep)
            h1 = await pg.evaluate("CTSync.promptTestHistory()")
            T.check("історія тестів: запис із версією, хешем промту, моделлю й відсотками",
                    len(h1) == 1 and h1[0]["n"] == len(cand) and h1[0]["prompt"] == await pg.evaluate("geminiPromptId()") and len(h1[0]["prompt"]) == 6
                    and h1[0]["models"].startswith("gemini-") and h1[0]["version"].startswith("20") and await pg.locator(".pt-hist tbody tr").count() == 1, h1)
            T.check("звіт містить історію тестів", "## Історія тестів (останні 1)" in rep and "Промт цього тесту: " in rep)
            await pg.click("#ptRun")
            await pg.wait_for_function("CTSync.promptTestHistory().length === 2", timeout=20000); await pg.wait_for_timeout(300)
            T.check("другий тест — два рядки в історії, новий зверху", await pg.locator(".pt-hist tbody tr").count() == 2 and await pg.locator(".pt-hist tr.last").count() == 1)
            await pg.screenshot(path="/tmp/pt_hist.png")
            await pg.click(".pt-dialog .ui-cancel")
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
