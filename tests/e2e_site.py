import urllib.parse
import re
#!/usr/bin/env python3
"""Наскрізний тест статичного сайту: два «комп'ютери» (два профілі браузера) і мок Google.

python3 tests/e2e_site.py
"""
import asyncio, json, os, subprocess, sys, tempfile, time, urllib.request, urllib.error
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
MOCK_PORT, SITE_PORT = 9921, 8100
MOCK, ORIGIN = f"http://127.0.0.1:{MOCK_PORT}", f"http://127.0.0.1:{SITE_PORT}"
CLIENT_ID = "123-web.apps.googleusercontent.com"
os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
RESULTS = []

INIT = """
window.CT_GOOGLE_BASE = '%s';
window.CT_OVERVIEW_DELAY = 50;
window.CT_OVERVIEW_CHUNK = 3;
window.CT_SNAPSHOT_EVERY = 4;
window.CT_GM_FLUSH_DELAY = 50;
window.CT_PCACHE_TIMEOUT = 8000;
window.google = { accounts: { oauth2: {
  initTokenClient: function (cfg) { return { requestAccessToken: function (o) {
    window.__tokenRequests = (window.__tokenRequests || 0) + 1;
    fetch('%s/o/test_token?client_id=' + encodeURIComponent(cfg.client_id)).then(function (r) { return r.json(); })
      .then(function (t) { cfg.callback(t); });
  } }; },
  initCodeClient: function (cfg) { return { requestCode: function () {
    window.__codeRequests = (window.__codeRequests || 0) + 1;
    fetch('%s/o/test_code?client_id=' + encodeURIComponent(cfg.client_id)).then(function (r) { return r.json(); })
      .then(function (t) { cfg.callback(t); });
  } }; },
  revoke: function (t, cb) { if (cb) cb(); }
} } };
""" % (MOCK, MOCK, MOCK)


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{str(detail)[:400]}]" if detail and not cond else ""))


def http(url, data=None, method=None):
    req = urllib.request.Request(url, data=data, method=method or ("POST" if data is not None else "GET"))
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode()


try:   # синтетичні протоколи для тестів (створюються щоразу, справжніх даних немає)
    import make_fixtures; make_fixtures.make()
except Exception as _e:
    print("fixtures:", _e)


def mock_state():
    return json.loads(http(MOCK + "/_state"))


def path_of(files, fid):
    parts = []
    while fid in files:
        parts.append(files[fid]["name"]); fid = files[fid]["parents"][0]
    return "/".join(reversed(parts))


async def rows(pg):
    return await pg.eval_on_selector_all("#studiesTable tbody tr", "rs => rs.map(r => r.dataset.id)")


async def save(pg, button="#ctSaveBtn"):
    await pg.wait_for_timeout(200)
    await pg.evaluate("document.getElementById('ctToast').style.display='none'")
    await pg.click(button)
    await pg.wait_for_function("!document.getElementById('ctSaveBtn').disabled && document.getElementById('ctToast').style.display==='block'", timeout=30000)
    text = await pg.inner_text("#ctToast")
    await pg.evaluate("CTSync.overviewIdle()")   # аркуші огляду пишуться у фоні
    return text


async def fill_study(pg, sid, name, date, owner="Іваненко О.", breed="Бігль", part="Таз", species="Собака"):
    await pg.fill("#studyIdInput", sid); await pg.fill("[name=patientName]", name)
    await pg.select_option("[name=species]", species)
    await pg.click("#breedInput"); await pg.fill("#pickerSearch", breed); await pg.click(f"#pickerOptions .ms-option[data-value='{breed}']")
    await pg.fill("[name=age]", "5 р"); await pg.fill("[name=weight]", "12,5")
    await pg.select_option("[name=sex]", "Самець"); await pg.fill("[name=owner]", owner); await pg.fill("[name=date]", date)
    await pg.click("#bodyPartInput"); await pg.click(f"#pickerOptions .ms-option[data-value='{part}']"); await pg.click("#pickerDoneBtn")
    await pg.click("#studySubmitBtn")
    await pg.wait_for_timeout(200)


async def main():
    tmp = tempfile.mkdtemp(prefix="ctsite-")
    mock = subprocess.Popen([sys.executable, os.path.join(HERE, "mock_google.py"), str(MOCK_PORT)])
    web = subprocess.Popen([sys.executable, "-m", "http.server", str(SITE_PORT), "-d", SITE, "--bind", "127.0.0.1"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            errors, native = [], []

            async def new_pc():
                ctx = await b.new_context(viewport={"width": 1366, "height": 900}, accept_downloads=True)
                await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
                await ctx.add_init_script(INIT)
                pg = await ctx.new_page()
                pg.on("pageerror", lambda e: errors.append(str(e)))
                pg.on("dialog", lambda d: (native.append(d.message), asyncio.ensure_future(d.accept())))
                pg.on("popup", lambda w: asyncio.ensure_future(w.close()))
                return ctx, pg

            ctx_a, pa = await new_pc()
            await pa.goto(ORIGIN + "/")
            await pa.wait_for_selector("#ctSetup")
            check("перший запуск: вікно підключення Google", "Підключення Google" in await pa.inner_text("#ctSetup h3"))
            check("підказано адресу сайту для Authorized JavaScript origins", ORIGIN in await pa.inner_text("#ctSetup"))
            desk = os.path.join(tmp, "desktop.json"); json.dump({"installed": {"client_id": "9-d.apps.googleusercontent.com"}}, open(desk, "w"))
            await pa.set_input_files("#ctKeyFile", desk); await pa.wait_for_timeout(300)
            check("ключ Desktop app відхилено з поясненням", "Web application" in await pa.inner_text(".ct-setup-msg"))
            await pa.click("#ctSetupSkip")

            # ── офлайн: дослідження й файл лише в браузері ──────────────
            await fill_study(pa, "CT-0101", "Рекс", "2026-11-18")
            await pa.click("#studiesTable tbody tr[data-id='CT-0101']")
            docx = os.path.join(tmp, "zakl.docx"); open(docx, "wb").write(b"PK\x03\x04 docx v1")
            await pa.set_input_files("#protocolFileInput", docx); await pa.wait_for_timeout(500)
            check("файл прикріплено, чекає «Зберегти»", "Ще не на Google Диску" in await pa.inner_text("#protocolFileInfo"))
            await pa.reload(); await pa.wait_for_timeout(600)
            await pa.click("#studiesTable tbody tr[data-id='CT-0101']")
            dl = await pa.evaluate("CTSync.downloadBlob(studies[0]).then(r => r.blob.text())")
            check("після перезавантаження: запис і файл (IndexedDB) на місці", (await rows(pa)) == ["CT-0101"] and dl == "PK\x03\x04 docx v1", dl)
            check("лічильник незбережених на кнопці", (await pa.inner_text("#ctSaveBtn .ct-badge")) not in ("", "0"))
            check("до входу Google не викликався", not [c for c in mock_state()["calls"] if not c.split(" ", 1)[1].startswith("/_")])

            # ── ПК-А: ключ із файлу → вхід → синхронізація ──────────────
            await pa.click("#appMenuBtn"); await pa.click("#ctGoogleBtn")
            web_json = os.path.join(tmp, "client_secret_web.json")
            json.dump({"web": {"client_id": CLIENT_ID, "javascript_origins": [ORIGIN]}}, open(web_json, "w"))
            await pa.set_input_files("#ctKeyFile", web_json); await pa.wait_for_timeout(300)
            check("ключ Web application прочитано", "Ключ прочитано" in await pa.inner_text(".ct-setup-msg"))
            await pa.uncheck("#ctRemember")
            text = await save(pa, "#ctSetupGo")
            check("ПК-А: «Збережено в Google»", "Збережено в Google" in text, text)
            chip = lambda pg: pg.evaluate("[document.getElementById('ctSyncChip').className, document.getElementById('ctSyncChip').innerText, document.getElementById('ctPill').style.display]")
            c = await chip(pa)
            check("індикатор біля «Зберегти»: синхронізовано щойно, плашка внизу схована", c[0] == "ct-chip ok" and "щойно" in c[1] and "Синхронізовано" in await pa.get_attribute("#ctSyncChip", "aria-label") and c[2] == "none", c)
            check("на «Зберегти» зелена ✓ і повний стан у підказці", await pa.evaluate("[document.querySelector('#ctSaveBtn .ct-mark').className, document.querySelector('#ctSaveBtn .ct-mark').textContent]") == ["ct-mark ok", "✓"]
                  and "Синхронізовано" in (await pa.get_attribute("#ctSaveBtn", "title")))
            check("індикатор стоїть одразу перед «Зберегти»", await pa.evaluate("document.getElementById('ctSaveBtn').previousElementSibling.id") == "ctSyncChip")
            await ctx_a.set_offline(True); await pa.wait_for_timeout(200)
            c = await chip(pa)
            check("індикатор: немає мережі, на «Зберегти» червоний !", c[0] == "ct-chip off" and "офлайн" in c[1]
                  and await pa.evaluate("document.querySelector('#ctSaveBtn .ct-mark').className") == "ct-mark bad", c)
            await ctx_a.set_offline(False); await pa.wait_for_timeout(300)
            await pa.evaluate("(()=>{const st=CTSync.state(); st.meta.lastPull=st.meta.lastSync=new Date(Date.now()-7*60000).toISOString(); window.dispatchEvent(new Event('offline'))})()")
            c = await chip(pa)
            check("індикатор: «7 хв»", c[1].strip().endswith("7 хв"), c)
            check("ключ і токен збережено в localStorage",
                  await pa.evaluate(f"JSON.parse(localStorage[CT_KEYS.googleClient]).client_id === '{CLIENT_ID}' && !!localStorage[CT_KEYS.googleToken]"))
            st = mock_state(); files = st["files"]
            doc = [k for k, v in files.items() if v["appProperties"].get("ctjournal") == "protocol" and not v["trashed"]]
            check("Протоколи/2026/11/18/CT-0101 — Google Документ",
                  len(doc) == 1 and files[doc[0]]["mimeType"] == "application/vnd.google-apps.document" and path_of(files, doc[0]) == "Журнал КТ/Протоколи/2026/11/18/CT-0101",
                  [path_of(files, d) for d in doc])
            ss_id, tabs = next(iter(st["sheets"].items()))
            check("таблиця в теці «Журнал КТ», прихована черга змін", path_of(files, ss_id) == "Журнал КТ/Журнал КТ-досліджень" and "Журнал змін" in tabs)
            log = tabs["Журнал змін"]
            check("у черзі запис із посиланням на документ", len(log) == 2 and json.loads(log[1][4])["protocolFile"]["docId"] == doc[0], log[-1][:4])
            mt = st["meta"][ss_id]
            check("огляд: вага числом, дата як дата, посилання «Відкрити»",
                  tabs["Дослідження"][1][6] == 12.5 and isinstance(tabs["Дослідження"][1][1], int) and tabs["Дослідження"][1][15] == "Відкрити"
                  and mt["Дослідження"]["links"].get("1,15", "").startswith("https://docs.google.com/document/"), tabs["Дослідження"][1])
            # ── діагнози: групи в «Дослідження», плоский «Діагнози», оформлення один раз ──
            await pa.evaluate("""(()=>{const s=studies.find(x=>x.id==='CT-0101'); s.pathologies=[
               {id:'a',shortId:'D-1',category:'Новоутворення',diagnosis:'Новоутворення печінки',location:'права частка',notes:'3 см'},
               {id:'b',shortId:'D-2',category:'Метастазування',diagnosis:'Метастазування в легені',location:'',notes:''}]; saveStudies();})()""")
            await save(pa)
            st = mock_state(); tabs = st["sheets"][ss_id]; mt = st["meta"][ss_id]
            T_ = tabs["Дослідження"]
            check("«Дослідження»: рядок тварини + діагнози під ним",
                  T_[1][0] == "CT-0101" and T_[1][11] == "▸ 2 діагнози: Новоутворення печінки, Метастазування в легені" and len(T_[0]) == 20 and T_[0][16:] == ["Лікар", "Дата заповнення", "Тип", "Опис рентгенограми"] and T_[1][18] == "КТ" and "№" not in T_[0] and "Категорія" not in T_[0]
                  and T_[2][:11] == [""] * 11 and T_[2][11] == "• Новоутворення печінки" and T_[2][12] == "права частка" and T_[3][11] == "• Метастазування в легені", T_[:4])
            check("діагнози згорнуті в групу", mt["Дослідження"]["groups"] == [{"range": {"dimension": "ROWS", "startIndex": 2, "endIndex": 4}, "depth": 1, "collapsed": True}], mt["Дослідження"]["groups"])
            D_ = tabs["Діагнози"]
            check("«Діагнози» плоский з даними тварини", D_[0][7] == "Діагноз" and len(D_) == 3 and D_[1][:3] == ["CT-0101", T_[1][1], "Рекс"] and D_[2][7] == "Метастазування в легені" and D_[0][10] == "Джерело" and "Категорія" not in D_[0] and D_[1][10] == "Лікар", D_)
            batches = st["batch"][ss_id]
            fmt = [b for b in batches if any("setBasicFilter" in r for r in b)]
            check("оформлення (фільтр, кольори, захист) застосовано один раз", len(fmt) == 1 and any("addProtectedRange" in r for r in fmt[0]) and sum("addConditionalFormatRule" in r for r in fmt[0]) == 11 and any("frozenRowCount" in json.dumps(r) for r in fmt[0]), len(fmt))
            # користувач розгорнув групу — після наступного «Зберегти» вона лишається розгорнутою
            mt["Дослідження"]["groups"][0]["collapsed"] = False
            http(MOCK + "/_expand?ss=" + ss_id)
            await pa.evaluate("(()=>{const s=studies.find(x=>x.id==='CT-0101'); s.age='4 р'; saveStudies();})()")
            await save(pa)
            st = mock_state(); g = st["meta"][ss_id]["Дослідження"]["groups"]
            check("розгорнута група лишається розгорнутою", len(g) == 1 and g[0]["collapsed"] is False, g)
            nb = len(st["batch"][ss_id])
            await save(pa)
            check("«Зберегти» без змін — таблиця не переписується", len(mock_state()["batch"][ss_id]) == nb, len(mock_state()["batch"][ss_id]) - nb)
            big = [b for b in st["batch"][ss_id] if any("updateCells" in r and "start" in r["updateCells"] for r in b)]
            check("великі аркуші пишуться частинами (по 3 рядки в тесті)", any(sum(1 for r in b if "updateCells" in r and "start" in r["updateCells"]) <= 2 for b in big) and len(big) >= 2, len(big))
            check("повторне збереження без повторного оформлення", len([b for b in st["batch"][ss_id] if any("setBasicFilter" in r for r in b)]) == 1)
            await pa.evaluate("(()=>{const s=studies.find(x=>x.id==='CT-0101'); s.pathologies=[]; s.age='3 р'; saveStudies();})()")
            await save(pa)
            st = mock_state()
            check("без діагнозів — без групи, «без діагнозів»", st["meta"][ss_id]["Дослідження"]["groups"] == [] and st["sheets"][ss_id]["Дослідження"][1][11] == "без діагнозів"
                  and len(st["sheets"][ss_id]["Діагнози"]) == 1)
            tabs = st["sheets"][ss_id]
            check("пристрій у черзі змін", "Linux" in log[1][1] or "Chrome" in log[1][1], log[1][1])
            await pa.click("#studiesTable tbody tr[data-id='CT-0101']")
            check("протокол: «На Google Диску»", "На Google Диску" in await pa.inner_text("#protocolFileInfo"))
            opened = []
            ctx_a.on("request", lambda r: opened.append(r.url) if "docs.google.com" in r.url else None)
            async with pa.expect_popup():
                await pa.click("#openProtocolBtn")
            await pa.wait_for_timeout(500)
            check("«Відкрити в браузері» — нова вкладка з Google Документом",
                  any(u.startswith("https://docs.google.com/document/d/" + doc[0]) for u in opened), opened)
            check("файл прибрано з IndexedDB після вивантаження", await pa.evaluate("CTSync.state().files[studies.find(s=>s.id==='CT-0101').uid].pending !== true"))

            # ── ПК-Б: той самий ключ — та сама база ─────────────────────
            ctx_b, pb = await new_pc()
            await pb.goto(ORIGIN + "/")
            await pb.wait_for_selector("#ctSetup")
            await pb.fill("#ctClientId", CLIENT_ID); await pb.uncheck("#ctRemember")
            await save(pb, "#ctSetupGo")
            check("ПК-Б отримав дослідження з ПК-А", (await rows(pb)) == ["CT-0101"], await rows(pb))
            check("одна спільна таблиця", len(mock_state()["sheets"]) == 1)
            dl = await pb.evaluate("CTSync.downloadBlob(studies[0]).then(async r => ({n: r.name, t: await r.blob.text()}))")
            check("ПК-Б завантажує заключення з Google як CT-0101.docx", dl["n"] == "CT-0101.docx" and dl["t"].startswith("DOCX-EXPORT:"), dl)

            # ── злиття ──────────────────────────────────────────────────
            await fill_study(pa, "CT-0102", "Мурка", "2026-11-19", species="Кішка", breed="Сфінкс")
            c = await pa.evaluate("[document.getElementById('ctSyncChip').className, document.getElementById('ctSyncChip').innerText]")
            check("індикатор: «не збережено», лічильник 1 на «Зберегти»", c[0] == "ct-chip warn" and "не збережено" in c[1] and (await pa.inner_text("#ctSaveBtn .ct-badge")) == "1"
                  and await pa.evaluate("getComputedStyle(document.querySelector('#ctSaveBtn .ct-mark')).display") == "none", c)
            await fill_study(pb, "CT-0103", "Бім", "2026-11-19", breed="Метис")
            await save(pa); await save(pb); await save(pa)
            ra, rb = sorted(await rows(pa)), sorted(await rows(pb))
            check("різні дослідження з двох ПК зливаються", ra == rb == ["CT-0101", "CT-0102", "CT-0103"], (ra, rb))

            # ── автоматичне отримання змін (без «Зберегти» на ПК-Б) ─────
            await fill_study(pa, "CT-0104", "Авто", "2026-11-19"); await save(pa)
            await pb.evaluate("window.dispatchEvent(new Event('focus'))")
            await pb.wait_for_timeout(2000)
            check("ПК-Б отримує нове дослідження сам (повернення до вкладки)", "CT-0104" in await rows(pb), await rows(pb))
            await pb.wait_for_timeout(4500)
            await pa.click("#studiesTable tbody tr[data-id='CT-0104']")
            fpdf = os.path.join(tmp, "auto.pdf"); open(fpdf, "wb").write(b"%PDF-1.4 auto")
            await pa.set_input_files("#protocolFileInput", fpdf); await pa.wait_for_timeout(400)
            await save(pa)
            await pb.evaluate("window.dispatchEvent(new Event('focus'))")
            await pb.wait_for_timeout(2500)
            await pb.click("#studiesTable tbody tr[data-id='CT-0104']")
            info_b = await pb.inner_text("#protocolFileInfo")
            check("ПК-Б бачить файл з ПК-А без перезавантаження", "auto.pdf" in info_b and "На Google Диску" in info_b, info_b)
            # файл з ПК-А не губиться, коли на ПК-Б те саме дослідження змінене й не збережене
            await pb.wait_for_timeout(4500)
            await pb.click("#studiesTable tbody tr[data-id='CT-0102'] .edit-study")
            await pb.fill("[name=age]", "7 р"); await pb.click("#studySubmitBtn"); await pb.wait_for_timeout(200)
            await pa.click("#studiesTable tbody tr[data-id='CT-0102']")
            fpdf2 = os.path.join(tmp, "dirty.pdf"); open(fpdf2, "wb").write(b"%PDF-1.4 dirty")
            await pa.set_input_files("#protocolFileInput", fpdf2); await pa.wait_for_timeout(400)
            await save(pa)
            await pb.evaluate("window.dispatchEvent(new Event('focus'))"); await pb.wait_for_timeout(2500)
            await pb.click("#studiesTable tbody tr[data-id='CT-0102']")
            check("ПК-Б: незбережена правка + файл з ПК-А — видно обидва",
                  "dirty.pdf" in await pb.inner_text("#protocolFileInfo") and await pb.evaluate("studies.find(s=>s.id==='CT-0102').age") == "7 р")
            await save(pb); await pa.reload(); await pa.wait_for_timeout(2500)
            pa3 = await pa.evaluate("JSON.stringify([studies.find(s=>s.id==='CT-0102').age, (studies.find(s=>s.id==='CT-0102').protocolFile||{}).name])")
            check("після «Зберегти» на ПК-Б: на ПК-А і правка, і файл", json.loads(pa3) == ["7 р", "dirty.pdf"], pa3)
            # ── конфлікт: перемагає останнє збереження ──────────────────
            for pg, owner in ((pa, "Власник з ПК-А"), (pb, "Власник з ПК-Б")):
                await pg.click("#studiesTable tbody tr[data-id='CT-0101'] .edit-study")
                await pg.fill("[name=owner]", owner); await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(200)
            await save(pa); await save(pb); await save(pa)
            oa = await pa.evaluate("studies.find(s=>s.id==='CT-0101').owner"); ob = await pb.evaluate("studies.find(s=>s.id==='CT-0101').owner")
            check("конфлікт: на обох ПК — пізніше збереження (ПК-Б)", oa == ob == "Власник з ПК-Б", (oa, ob))
            check("перезаписана версія — у резервних копіях браузера",
                  await pa.evaluate("(CTStore.get('backups')||[]).some(b => b.kind==='overwritten' && b.study.owner==='Власник з ПК-А')"))

            # ── зміна дати → документ у теку нової дати ─────────────────
            await pa.click("#studiesTable tbody tr[data-id='CT-0101'] .edit-study")
            await pa.fill("[name=date]", "2026-11-20"); await pa.click("#studySubmitBtn")
            await save(pa)
            check("документ переїхав у Протоколи/2026/11/20", path_of(mock_state()["files"], doc[0]) == "Журнал КТ/Протоколи/2026/11/20/CT-0101")

            # ── PDF ─────────────────────────────────────────────────────
            pdf = os.path.join(tmp, "zakl.pdf"); open(pdf, "wb").write(b"%PDF-1.4 test")
            await pb.click("#studiesTable tbody tr[data-id='CT-0103']")
            await pb.set_input_files("#protocolFileInput", pdf); await pb.wait_for_timeout(400)
            await save(pb)
            files = mock_state()["files"]
            pdfs = [k for k, v in files.items() if v["name"] == "CT-0103.pdf"]
            check("PDF як CT-0103.pdf без конвертації, у теці дати",
                  len(pdfs) == 1 and files[pdfs[0]]["mimeType"] == "application/pdf" and path_of(files, pdfs[0]) == "Журнал КТ/Протоколи/2026/11/19/CT-0103.pdf")
            # заміна файлу → старий у кошик
            pdf2 = os.path.join(tmp, "zakl2.pdf"); open(pdf2, "wb").write(b"%PDF-1.4 v2")
            await pb.click("#studiesTable tbody tr[data-id='CT-0103']")
            await pb.set_input_files("#protocolFileInput", pdf2); await pb.wait_for_selector(".ui-dialog")
            await pb.click(".ui-dialog .ui-ok"); await pb.wait_for_timeout(400)
            await save(pb)
            files = mock_state()["files"]
            check("заміна файлу: новий на Диску, старий у кошику",
                  files[pdfs[0]]["trashed"] and len([k for k, v in files.items() if v["name"] == "CT-0103.pdf" and not v["trashed"]]) == 1)

            # ── видалення ───────────────────────────────────────────────
            await pb.click("#studiesTable tbody tr[data-id='CT-0102'] .delete-study")
            await pb.locator(".ui-dialog input").fill("2508"); await pb.click(".ui-dialog .ui-ok"); await pb.wait_for_timeout(300)
            check("видалення прибирає рядок зі списку", "CT-0102" not in await rows(pb))
            await save(pb); await save(pa)
            check("видалення дійшло до іншого ПК", "CT-0102" not in await rows(pa), await rows(pa))
            # ── 🗑 кошик: синхронізується, відновлюється, через 30 днів — остаточно ──
            check("видалене лежить у кошику на обох ПК", await pa.evaluate("trash.map(s=>s.id)") == ["CT-0102"] and await pb.evaluate("trash.map(s=>s.id)") == ["CT-0102"]
                  and "Кошик · 1" in await pa.inner_text("#trashBtn"))
            T_ = next(iter(mock_state()["sheets"].values()))["Дослідження"]
            check("у кошику — не в аркуші «Дослідження»", all(r[0] != "CT-0102" for r in T_))
            await pa.click("#trashBtn"); await pa.wait_for_selector(".trash-dialog")
            check("вікно кошика: рядок і «ще 30 днів»", "CT-0102" in await pa.inner_text(".trash-dialog") and "ще 30 днів" in await pa.inner_text(".trash-dialog"))
            await pa.click(".trash-dialog tr[data-id='CT-0102'] .tr-restore"); await pa.wait_for_timeout(200)
            await pa.click(".trash-dialog .ui-cancel")
            check("відновлено в списку ПК-А", "CT-0102" in await rows(pa) and await pa.evaluate("trash.length") == 0)
            await save(pa); await save(pb)
            check("відновлення дійшло до ПК-Б", "CT-0102" in await rows(pb) and await pb.evaluate("trash.length") == 0)
            await pb.click("#studiesTable tbody tr[data-id='CT-0102'] .delete-study")
            await pb.locator(".ui-dialog input").fill("2508"); await pb.click(".ui-dialog .ui-ok"); await pb.wait_for_timeout(300)
            await pb.evaluate("trash[0].deletedAt = new Date(Date.now() - 31*864e5).toISOString()")
            await pb.click("#trashBtn"); await pb.wait_for_selector(".trash-dialog")
            check("через 30 днів — зникає з кошика", "Кошик порожній" in await pb.inner_text(".trash-dialog"))
            await pb.click(".trash-dialog .ui-cancel")
            await save(pb); await save(pa)
            check("остаточне видалення дійшло до ПК-А", "CT-0102" not in await rows(pa) and await pa.evaluate("trash.length") == 0)
            await fill_study(pa, "CT-0102", "Знову", "2026-11-25")
            check("ID звільнився після остаточного видалення", "CT-0102" in await rows(pa))

            # ── без «Зберегти» до Google нічого не йде ──────────────────
            n0 = len(mock_state()["calls"])
            await pa.click("#studiesTable tbody tr[data-id='CT-0103'] .edit-study")
            await pa.fill("[name=age]", "6 р"); await pa.click("#studySubmitBtn"); await pa.wait_for_timeout(3000)
            calls = [c for c in mock_state()["calls"][n0:] if not c.split(" ", 1)[1].startswith("/_")]
            check("правки без «Зберегти» не звертаються до Google", not calls, calls)

            # ── кеш протоколів: аркуш «Кеш протоколів», спільний для комп'ютерів ──
            await pa.evaluate("""CTSync.protoCachePut({key: CTSync.protoKey('Рецидивуючого абсцедування.\\nПанкреатиту.'), num: 7, source: 'Gemini', model: 'gemini-3.8-flash',
                items: [{diagnosis: 'Абсцес', category: "М'які тканини", location: 'правий поперековий мʼяз', notes: 'рецидив'}, {diagnosis: 'Панкреатит', category: 'Черевна порожнина', location: '', notes: ''}]})""")
            await pa.wait_for_timeout(800)
            ptab = next(iter(mock_state()["sheets"].values())).get("Кеш протоколів", [])
            check("аркуш «Кеш протоколів» без «Комп'ютера»: час, номер, ключ, ким зроблено, модель, діагнози, дані",
                  len(ptab) == 2 and ptab[0] == ["Час", "№", "Ключ висновку", "Ким зроблено", "Модель", "Діагнози", "Дані (JSON)"]
                  and ptab[1][1] == "7" and ptab[1][3] == "Gemini" and ptab[1][5] == "Абсцес (правий поперековий мʼяз); Панкреатит" and len(ptab[1]) == 7, ptab)
            hit = await pb.evaluate("CTSync.protoCacheRefresh().then(()=>{const h=CTSync.protoCacheGet(CTSync.protoKey('  рецидивуючого   абсцедування.\\nПАНКРЕАТИТУ. ')); return h && [h.num, h.source, h.items.map(i=>i.diagnosis)]})")
            check("ПК-Б знаходить протокол у кеші таблиці (пробіли й регістр не важливі)", hit == ["7", "Gemini", ["Абсцес", "Панкреатит"]], hit)
            # стара розкладка (з «Комп'ютер») перетворюється один раз, і записи з неї читаються
            old = [["Час", "Комп'ютер", "Номер протоколу", "Ключ висновку", "Ким зроблено", "Модель", "Діагнози", "Дані (JSON)"],
                   ["2026-11-29T10:00:00Z", "Mac · Chrome", "CT-0101", "#oldkey", "Лікар", "gemini-3.6-flash", "Отит", json.dumps({"v": 1, "items": [{"diagnosis": "Отит", "category": "Голова та ЦНС", "location": "", "notes": ""}]}, ensure_ascii=False)]]
            ss_now = next(iter(mock_state()["sheets"]))
            http(MOCK + "/_set_rows?ss=" + ss_now + "&tab=" + urllib.parse.quote("Кеш протоколів"), data=json.dumps(old, ensure_ascii=False).encode(), method="POST")
            seq101 = str(await pb.evaluate("studies.find(s=>s.id==='CT-0101').seq"))
            hit2 = await pb.evaluate("(()=>{const st=CTSync.state(); st.meta.pc={}; return CTSync.protoCacheRefresh().then(()=>{const h=CTSync.protoCacheGet('#oldkey'); return h && [h.num, h.source, h.items[0].diagnosis]})})()")
            ptab2 = next(iter(mock_state()["sheets"].values()))["Кеш протоколів"]
            check("стару розкладку перетворено: стовпець «Комп'ютер» прибрано, запис знайдено",
                  seq101 not in ("", "None") and hit2 == [seq101, "Лікар", "Отит"] and ptab2[0][:7] == ["Час", "№", "Ключ висновку", "Ким зроблено", "Модель", "Діагнози", "Дані (JSON)"]
                  and ptab2[1][:3] == ["2026-11-29T10:00:00Z", seq101, "#oldkey"] and (len(ptab2[1]) == 7 or ptab2[1][7] == "")
                  and "CT-0101" not in json.dumps(ptab2, ensure_ascii=False), [hit2, ptab2])

            # ── аркуш «Навчання»: рішення лікаря, спільні для комп'ютерів ──
            await pa.evaluate("""CTSync.learnEvents([{num: 5, species: 'Собака', age: '3 р', event: 'прийнято', diagnosis: 'Отит', location: 'ліве вухо', model: 'gemini-3.8-flash', key: '#lk', text: 'Отит лівого вуха.'},
                                                    {num: 5, species: 'Собака', age: '3 р', event: 'відхилено', diagnosis: 'Риніт', model: 'gemini-3.8-flash', key: '#lk'}])""")
            await pa.wait_for_timeout(800)
            ltab = next(iter(mock_state()["sheets"].values())).get("Навчання", [])
            check("аркуш «Навчання»: заголовок і 2 рядки (записано у фоні)",
                  len(ltab) == 3 and ltab[0] == ["Час", "№", "Вид", "Вік", "Подія", "Діагноз", "Локалізація", "Модель", "Ключ висновку", "Висновок", "ID"]
                  and ltab[1][1:7] == ["5", "Собака", "3 р", "прийнято", "Отит", "ліве вухо"] and ltab[1][9] == "Отит лівого вуха." and ltab[2][4] == "відхилено", ltab)
            await save(pb)
            lb = await pb.evaluate("CTSync.learnLog().filter(e=>e.key==='#lk').map(e=>[e.num,e.event,e.diagnosis,e.text])")
            check("ПК-Б отримав події навчання з таблиці", lb == [["5", "прийнято", "Отит", "Отит лівого вуха."], ["5", "відхилено", "Риніт", ""]], lb)
            await save(pb)
            lb2 = await pb.evaluate("CTSync.learnLog().filter(e=>e.key==='#lk').length")
            check("повторна синхронізація не дублює події", lb2 == 2, lb2)

            # ── PDF для Telegram: DOCX → тимчасовий Google Doc → експорт PDF → тимчасовий видалено ──
            await fill_study(pa, "CT-0950", "Пдф", "2026-11-22")
            await pa.evaluate("""async ()=>{const b=await (await fetch('/tests/fixture_protocol.docx')).blob();
                const st=studies.find(s=>s.id==='CT-0950'); saveStudies(); st.protocolFile=await CTSync.storeFile(st.uid, new File([b],'p.docx')); saveStudies();}""")
            n_before = len(mock_state()["files"])
            pdf = await pa.evaluate("""async ()=>{const b=await CTSync.toPdf(studies.find(s=>s.id==='CT-0950')); return new TextDecoder().decode((await b.arrayBuffer()).slice(0,12));}""")
            await pa.wait_for_timeout(300)
            ms = mock_state()
            check("ще не на Диску: PDF через тимчасовий Google Doc, який одразу видалено",
                  pdf.startswith("%PDF-MOCK:PK") and len(ms["deleted"]) == 1 and len(ms["files"]) == n_before
                  and not any(f["name"].startswith("tmp-pdf") for f in ms["files"].values()), [pdf, ms["deleted"]])
            await save(pa)
            pdf2 = await pa.evaluate("""async ()=>{const b=await CTSync.toPdf(studies.find(s=>s.id==='CT-0950')); return new TextDecoder().decode((await b.arrayBuffer()).slice(0,10));}""")
            check("уже на Диску (Google Doc): PDF одразу експортом, без тимчасових файлів", pdf2 == "%PDF-MOCK:" and len(mock_state()["deleted"]) == 1, pdf2)
            await pa.click("#studiesTable tbody tr[data-id='CT-0950']"); await pa.wait_for_timeout(200)
            async with pa.expect_download() as dl:
                await pa.click("#downloadPdfBtn")
            d = await dl.value; body = open(await d.path(), "rb").read()
            check("деталі: «⬇️ PDF» — завантажується p.pdf", d.suggested_filename == "p.pdf" and body.startswith(b"%PDF-MOCK:"), d.suggested_filename)
            async with pa.expect_download() as dl:
                await pa.click("#downloadProtocolBtn")
            d = await dl.value; body = open(await d.path(), "rb").read()
            check("деталі: «⬇️ DOCX» — завантажується p.docx", d.suggested_filename == "p.docx" and not body.startswith(b"%PDF"), d.suggested_filename)

            # ── аркуш «Тести промту» ──
            await pa.evaluate("CTSync.promptTestSave({version:'2026-12-03b', prompt:'a1b2c3', models:'gemini-3.8-flash', n:10, exact:7, recall:88, extra:9, errors:0})")
            await pa.wait_for_timeout(800)
            ttab = next(iter(mock_state()["sheets"].values())).get("Тести промту", [])
            check("аркуш «Тести промту»: заголовок і рядок", len(ttab) == 2 and ttab[0][:9] == ["Час", "Версія сайту", "Промт", "Моделі", "Досліджень", "Повний збіг", "Знайдено, %", "Зайве, %", "Помилок"]
                  and ttab[1][1:9] == ["2026-12-03b", "a1b2c3", "gemini-3.8-flash", 10, 7, 88, 9, 0], ttab)
            await save(pb)
            th = await pb.evaluate("CTSync.promptTestHistory().map(r=>[r.prompt, r.n, r.recall])")
            check("ПК-Б отримав історію тестів", th == [["a1b2c3", 10, 88]], th)

            # ── спільний лічильник Gemini: аркуш «Gemini» ──
            ev = "(n)=>{for(let i=0;i<n;i++) CTSync.geminiEvent({kind:'ok', model:'gemini-3.8-flash', tokens:1200, day: geminiDayKey()})}"
            await pa.evaluate(ev, 2)
            await pa.evaluate("CTSync.geminiEvent({kind:'quota', model:'gemini-3.8-flash', limits:{rpd:250}, exhausted:false, day: geminiDayKey()})")
            await pa.wait_for_timeout(800)
            gtab = next(iter(mock_state()["sheets"].values())).get("Gemini", [])
            check("аркуш «Gemini» без «Комп'ютера»: заголовок і 3 рядки з ПК-А (записано у фоні)",
                  gtab[:1] == [["Час", "Google-доба", "Модель", "Подія", "Токени", "Ліміти", "ID"]] and len(gtab) == 4 and all(len(r) <= 7 for r in gtab), gtab[:4])
            await save(pb)
            u_b = await pb.evaluate("(()=>{const u=geminiUsage(); const m=u.models['gemini-3.8-flash']||{}; return [m.req, m.tok, (u.limits['gemini-3.8-flash']||{}).rpd, u.shared]})()")
            check("ПК-Б бачить запити й ліміт з ПК-А", u_b == [2, 2400, 250, True], u_b)
            await pb.evaluate(ev, 1)
            await save(pb); await save(pa)
            u_a = await pa.evaluate("(()=>{const m=geminiUsage().models['gemini-3.8-flash']||{}; return [m.req, m.tok]})()")
            check("ПК-А: 2 свої + 1 з ПК-Б = 3, без подвійного підрахунку", u_a == [3, 3600], u_a)
            await pa.evaluate("CTSync.geminiEvent({kind:'quota', model:'gemini-3.8-flash', limits:{rpd:250}, exhausted:true, day: geminiDayKey()})")
            await pa.wait_for_timeout(500); await save(pb)
            check("«вичерпано на сьогодні» з ПК-А видно на ПК-Б", await pb.evaluate("(()=>{const u=geminiUsage(); return geminiUsed(u.models['gemini-3.8-flash'], u.limits['gemini-3.8-flash'])})()") == 250)
            # стара розкладка аркуша «Gemini» (з «Комп'ютер») перетворюється, підрахунок не ламається
            ss_now = next(iter(mock_state()["sheets"]))
            g_old = [["Час", "Комп'ютер", "Google-доба", "Модель", "Подія", "Токени", "Ліміти", "ID"]]
            today = await pb.evaluate("geminiDayKey()")
            g_old += [["2026-11-30T09:00:00Z", "Win · Edge", today, "gemini-3.6-flash", "ok", 500, "", "gold1"],
                      ["2026-11-30T09:01:00Z", "Win · Edge", today, "gemini-3.6-flash", "ok", 700, "", "gold2"]]
            http(MOCK + "/_set_rows?ss=" + ss_now + "&tab=Gemini", data=json.dumps(g_old, ensure_ascii=False).encode(), method="POST")
            mg = await pb.evaluate("(()=>{const st=CTSync.state(); st.meta.gm={}; return CTSync.protoCacheRefresh();})()")
            await save(pb)
            u_m = await pb.evaluate("(()=>{const m=geminiUsage().models['gemini-3.6-flash']||{}; return [m.req, m.tok]})()")
            gtab2 = next(iter(mock_state()["sheets"].values()))["Gemini"]
            check("стару розкладку «Gemini» перетворено, запити пораховано", u_m == [2, 1200] and gtab2[0][:7] == ["Час", "Google-доба", "Модель", "Подія", "Токени", "Ліміти", "ID"]
                  and gtab2[1][:3] == ["2026-11-30T09:00:00Z", today, "gemini-3.6-flash"], [u_m, gtab2[:3]])
            if await pb.evaluate("geminiReady()"):
                await pb.click("#appMenuBtn"); await pb.click("#geminiBtn")

            # ── нова вкладка: токена немає → вхід при «Зберегти» ─────────
            pa2 = await ctx_a.new_page()
            pa2.on("pageerror", lambda e: errors.append(str(e)))
            await pa2.goto(ORIGIN + "/"); await pa2.wait_for_timeout(600)
            check("нова вкладка: дані зі сховища браузера, вікна налаштування немає",
                  sorted(await rows(pa2)) == ["CT-0101", "CT-0102", "CT-0103", "CT-0104", "CT-0950"] and await pa2.locator("#ctSetup").count() == 0)
            await save(pa2)
            check("нова вкладка: «Зберегти» без повторного входу", not await pa2.evaluate("window.__tokenRequests"))
            await pa.wait_for_timeout(200)

            # ── браузер закрито й відкрито знову ───────────────────────
            state = await ctx_a.storage_state(indexed_db=True)
            await ctx_a.close()
            ctx_r = await b.new_context(viewport={"width": 1366, "height": 900}, storage_state=state)
            await ctx_r.route("https://accounts.google.com/**", lambda r: r.abort())
            await ctx_r.add_init_script(INIT)
            pr = await ctx_r.new_page()
            await pr.goto(ORIGIN + "/"); await pr.wait_for_timeout(1500)
            check("після перезапуску браузера ключ на місці, вікна налаштування немає",
                  await pr.locator("#ctSetup").count() == 0 and await pr.evaluate("!!localStorage[CT_KEYS.googleClient]"))
            await save(pr)
            check("після перезапуску «Зберегти» працює без повторного входу", await pr.evaluate("!window.__tokenRequests"))
            await ctx_r.close()

            # ── постійний вхід: ПК-В без жодних кліків після першого входу ──
            ctx_c, pc = await new_pc()
            await pc.goto(ORIGIN + "/"); await pc.wait_for_selector("#ctSetup")
            json.dump({"web": {"client_id": CLIENT_ID, "client_secret": "mock-secret", "javascript_origins": [ORIGIN]}}, open(web_json, "w"))
            await pc.set_input_files("#ctKeyFile", web_json); await pc.wait_for_timeout(300)
            check("постійний вхід увімкнено за замовчуванням, secret прочитано",
                  await pc.is_checked("#ctRemember") and await pc.input_value("#ctClientSecret") == "mock-secret")
            text = await save(pc, "#ctSetupGo")
            check("перший вхід (код авторизації) і синхронізація", "Збережено в Google" in text and await pc.evaluate("window.__codeRequests") == 1, text)
            check("refresh-токен збережено", await pc.evaluate("!!localStorage[CT_KEYS.googleRefresh]"))
            # ПК-Б додає дослідження; ПК-В закривають на добу (токен прострочено)
            await fill_study(pb, "CT-0200", "Нове з ПК-Б", "2026-11-21"); await save(pb)
            st_c = await ctx_c.storage_state(indexed_db=True); await ctx_c.close()
            for o in st_c["origins"]:
                for it in o["localStorage"]:
                    if it["name"] == "ct.google.token":
                        it["value"] = json.dumps({"token": "expired", "exp": 0})
            ctx_c2 = await b.new_context(viewport={"width": 1366, "height": 900}, storage_state=st_c)
            await ctx_c2.route("https://accounts.google.com/**", lambda r: r.abort())
            await ctx_c2.add_init_script(INIT)
            pc2 = await ctx_c2.new_page(); pc2.on("pageerror", lambda e: errors.append(str(e)))
            await pc2.goto(ORIGIN + "/")
            await pc2.wait_for_function("document.querySelectorAll('#studiesTable tbody tr[data-id=\"CT-0200\"]').length === 1", timeout=15000)
            check("відкриття сайту: зміни підтягнулись самі, без кліків і вікон Google",
                  not await pc2.evaluate("window.__tokenRequests || window.__codeRequests"))
            await pc2.click("#studiesTable tbody tr[data-id='CT-0200'] .edit-study")
            await pc2.fill("[name=age]", "2 р"); await pc2.click("#studySubmitBtn")
            text = await save(pc2)
            check("«Зберегти» після перезапуску — без вікна входу", "Збережено в Google" in text and not await pc2.evaluate("window.__tokenRequests || window.__codeRequests"), text)
            await pc2.click("#appMenuBtn"); await pc2.click("#ctGoogleBtn"); await pc2.click("[data-a=logout]"); await pc2.wait_for_timeout(500)
            check("«Вийти з Google» видаляє постійний вхід і відкликає його",
                  not await pc2.evaluate("!!localStorage[CT_KEYS.googleRefresh]") and "REVOKED" in mock_state()["calls"])
            await ctx_c2.close()

            # ── знімок черги змін: новий комп'ютер не читає чергу від початку ──
            st = mock_state()
            snaps = [(k, v) for k, v in st["files"].items() if v["appProperties"].get("ctjournal") == "snapshot" and not v["trashed"]]
            all_snaps = [k for k, v in st["files"].items() if v["appProperties"].get("ctjournal") == "snapshot"]
            check("знімок створено в теці «Журнал КТ», старі — у кошику", len(snaps) == 1 and path_of(st["files"], snaps[0][0]).startswith("Журнал КТ/")
                  and snaps[0][1]["appProperties"].get("enc") == "gzip", [len(snaps), len(all_snaps)])
            up_to = int(snaps[0][1]["appProperties"]["upTo"]) if snaps else 0
            log_len = len(next(iter(st["sheets"].values()))["Журнал змін"])
            calls0 = len(st["calls"])
            ctx_n, pn = await new_pc()
            await pn.goto(ORIGIN + "/"); await pn.wait_for_selector("#ctSetup")
            await pn.fill("#ctClientId", CLIENT_ID); await pn.uncheck("#ctRemember")
            await save(pn, "#ctSetupGo")
            calls = mock_state()["calls"][calls0:]
            log_reads = [c for c in calls if "Журнал змін'!A" in c and c.startswith("GET")]
            first_from = int(re.search(r"!A(\d+):", log_reads[0]).group(1)) if log_reads else 0
            check("новий ПК: знімок завантажено, черга читається з рядка після знімка",
                  up_to > 2 and first_from == up_to + 1 and any("alt" not in c and snaps and snaps[0][0] in c for c in calls), [up_to, first_from, log_len])
            rb_ = sorted(await rows(pb)); rn_ = sorted(await rows(pn))
            check("новий ПК: ті самі дані, що й на інших", rn_ == rb_ and len(rn_) > 0, [rn_, rb_])
            check("новий ПК: усе синхронізовано", await pn.evaluate("CTSync.unsaved()") == 0)
            await ctx_n.close()

            check("сторінки без JS-помилок", not errors, errors)
            check("системні alert/confirm не використовуються", not native, native)
            await pb.click("#appMenuBtn"); await pb.click("#ctGoogleBtn"); await pb.wait_for_timeout(300)
            await pb.screenshot(path=os.path.join(HERE, "site-google.png"))
            await b.close()
    finally:
        mock.terminate(); web.terminate()
    failed = [n for n, ok in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} перевірок пройдено")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    asyncio.run(main())
