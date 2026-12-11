"""📨 Telegram: налаштування (пошук чату, тест), автонадсилання протоколу, підпис, заміна файлу, черга без зв'язку, ручне надсилання."""
import asyncio, json, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
import make_fixtures
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
CALLS = []
MODE = {"net": "ok", "chat": "ok"}

async def tg(route):
    req = route.request
    method = req.url.rsplit("/", 1)[-1]
    body = req.post_data_buffer or b""
    if MODE["net"] == "down":
        return await route.abort()
    CALLS.append((method, req.url.split("/bot")[1].split("/")[0], body))
    if method in ("getMe", "getUpdates") and req.method != "GET":   # як справжній Telegram: порожній multipart → 400 без JSON
        return await route.fulfill(status=400, content_type="text/html", body="<html><body><center><h1>400 Bad Request</h1></center></body></html>")
    if method == "getMe":
        res = {"ok": True, "result": {"id": 1, "username": "ct_journal_bot"}}
    elif method == "getUpdates":
        res = {"ok": True, "result": [{"update_id": 1, "message": {"chat": {"id": -1001234, "title": "КТ протоколи", "type": "supergroup"}, "text": "hi"}},
                                      {"update_id": 2, "message": {"chat": {"id": 555, "first_name": "Андрій", "type": "private"}, "text": "hi"}}]}
    elif MODE["chat"] == "bad":
        return await route.fulfill(status=400, content_type="application/json", body=json.dumps({"ok": False, "description": "Bad Request: chat not found"}))
    else:
        res = {"ok": True, "result": {"message_id": len(CALLS)}}
    await route.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(res))

def sends(): return [c for c in CALLS if c[0] == "sendDocument"]

async def ask(pg, ok=True):
    """Вікно «Надіслати в Telegram?» після «Додати дослідження»."""
    await pg.wait_for_selector(".ui-dialog", timeout=5000)
    txt = await pg.inner_text(".ui-dialog")
    if not ok: await pg.screenshot(path="/tmp/tg_ask.png")
    await pg.click(".ui-dialog .ui-ok" if ok else ".ui-dialog .ui-cancel")
    await pg.wait_for_timeout(1000)
    return txt

async def main():
    make_fixtures.make()
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8115", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            await ctx.route("https://api.telegram.org/**", tg)
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8115/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            # Google тут не підключено — PDF «робить» заглушка (справжнє перетворення перевіряє e2e_site.py)
            await pg.evaluate("""(()=>{window.__pdfCalls=0; window.__pdfOk=true; CTServices.provide('google', {files: {toPdf: async (st)=>{ window.__pdfCalls++;
                if(!window.__pdfOk){ const e=new Error('щоб зробити PDF, потрібен вхід у Google (кнопка «Google»)'); e.retry=true; e.needLogin=true; throw e; }
                return new Blob(['%PDF-1.4 mock '+st.id], {type:'application/pdf'}); }}});
              window.__signIns=0; CTServices.provide('google', {auth: {signIn: async ()=>{ window.__signIns++; window.__pdfOk=true; return true; }}});})()""")
            # ── налаштування ──
            await pg.click("#appMenuBtn"); await pg.click("#telegramBtn"); await pg.wait_for_selector(".tg-dialog")
            await pg.fill("#tgToken", "123:ABC"); await pg.click("#tgFind"); await pg.wait_for_selector(".tg-chat")
            chats = await pg.locator(".tg-chat").all_inner_texts()
            T.check("«Знайти чат»: бот і чати з останніх повідомлень", len(chats) == 2 and "КТ протоколи" in chats[0] and "@ct_journal_bot" in await pg.inner_text("#tgMsg"), chats)
            await pg.click(".tg-chat >> nth=0")
            await pg.fill("#tgChat", " https://t.me/kt_protocols "); await pg.click("#tgTest"); await pg.wait_for_timeout(300)
            T.check("посилання t.me → @назва", await pg.input_value("#tgChat") == "@kt_protocols" and b"@kt_protocols" in CALLS[-1][2])
            await pg.click(".tg-chat >> nth=0")
            T.check("вибір чату підставляє ID", await pg.input_value("#tgChat") == "-1001234")
            await pg.screenshot(path="/tmp/tg_settings.png")
            await pg.click("#tgTest"); await pg.wait_for_timeout(300)
            T.check("тестове повідомлення надіслано в обраний чат", CALLS[-1][0] == "sendMessage" and b"-1001234" in CALLS[-1][2] and "надіслано" in await pg.inner_text("#tgMsg"))
            MODE["chat"] = "bad"
            await pg.fill("#tgChat", "1234"); await pg.click("#tgTest"); await pg.wait_for_timeout(300)
            T.check("невірний ID чату — зрозуміле пояснення, а не «HTTP 400»", "чат не знайдено" in await pg.inner_text("#tgMsg") and "-100" in await pg.inner_text("#tgMsg"), await pg.inner_text("#tgMsg"))
            MODE["chat"] = "ok"
            await pg.click(".tg-chat >> nth=0")
            await pg.click("#tgSave"); await pg.wait_for_timeout(200)
            T.check("налаштування збережено, кнопка «📨 Telegram» підсвічена", await pg.evaluate("tgReady()") and "on" in (await pg.get_attribute("#telegramBtn", "class") or ""))
            # ── автонадсилання після додавання протоколу ──
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx")); await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            T.check("до «Додати дослідження» нічого не надсилається", len(sends()) == 0)
            await pg.click("#studySubmitBtn")
            q = await ask(pg, ok=False)
            T.check("після «Додати дослідження» — вікно «Надіслати в Telegram?»; «Ні» — нічого не надіслано", "Надіслати протокол 33564732-2393" in q and "КТ протоколи" in q and len(sends()) == 0, q)
            await pg.evaluate("(()=>{moveToTrash('33564732-2393'); deleteForever('33564732-2393'); renderStudiesTable();})()")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx")); await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            await pg.click("#studySubmitBtn"); await ask(pg, ok=True)
            s = sends()
            T.check("після додавання — один sendDocument у заданий чат, файл протоколу у форматі PDF", len(s) == 1 and s[0][1] == "123:ABC" and b'name="chat_id"\r\n\r\n-1001234' in s[0][2]
                    and b'filename="fixture_protocol.pdf"' in s[0][2] and b"Content-Type: application/pdf" in s[0][2], [len(s), s[0][2][:400]])
            cap = s[0][2].split(b'name="caption"\r\n\r\n')[1].split(b"\r\n--")[0].decode()
            st = await pg.evaluate("(()=>{const s=studies.find(s=>s.id==='33564732-2393');return [s.patientName,s.owner]})()")
            T.check("підпис — лише кличка й ПІБ власника, нічого більше (ні ID, ні дати, ні виду, ні лікаря, ні діагнозів)",
                    cap.replace("\r\n", "\n") == "Кличка: " + st[0] + "\nВласник: " + st[1] and "33564732" not in cap and "Лікар" not in cap, [cap, st])
            T.check("у деталях: «Надіслано в Telegram» і кнопка «Надіслати ще раз»", "Надіслано в Telegram" in await pg.inner_text("#tgInfo")
                    and await pg.inner_text("#tgSendBtn") == "📨 Надіслати в Telegram ще раз")
            await pg.evaluate("document.querySelector('.protocol-file-block').scrollIntoView({block:'center'})")
            await (await pg.query_selector(".protocol-file-block")).screenshot(path="/tmp/tg_detail.png")
            T.check("у таблиці біля клички — значок 📨 з лічильником 1", (await pg.inner_text("#studiesTable tbody tr[data-id='33564732-2393'] .name-tg")).strip() == "📨 1")
            T.check("позначка надсилання зберігається в досліджені", await pg.evaluate("!!studies.find(s=>s.id==='33564732-2393').tgSent"))
            # ── заміна файлу в деталях — НЕ надсилається ──
            async with pg.expect_file_chooser() as fc:
                await pg.click("#attachProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx")); await pg.wait_for_timeout(300)
            await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(1000)
            T.check("заміна файлу в деталях — у Telegram не надсилається", len(sends()) == 1)
            await pg.click("#tgSendBtn"); await pg.wait_for_selector(".ui-dialog")
            T.check("повторне ручне надсилання — з підтвердженням", "уже надсилався" in await pg.inner_text(".ui-dialog"))
            await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(800)
            T.check("кнопка «Надіслати в Telegram» — надіслано PDF нового файлу", len(sends()) == 2 and b'filename="fixture_protocol2.pdf"' in sends()[-1][2])
            await pg.wait_for_timeout(200)
            T.check("лічильник надсилань: 📨 2 у таблиці й «усього 2 рази» в деталях", (await pg.inner_text("#studiesTable tbody tr[data-id='33564732-2393'] .name-tg")).strip() == "📨 2"
                    and "усього 2 рази" in await pg.inner_text("#tgInfo"), await pg.inner_text("#tgInfo"))
            # ── прикріплення в деталях до дослідження без файлу — НЕ надсилається ──
            await T.fill_study(pg, "CT-0900", "Без протоколу", "2026-11-20")
            await pg.click("#studiesTable tbody tr[data-id='CT-0900']")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#attachProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx")); await pg.wait_for_timeout(1000)
            T.check("прикріплення пізніше в деталях — автоматично не надсилається, кнопка є", len(sends()) == 2 and await pg.inner_text("#tgInfo") == "" and await pg.is_visible("#tgSendBtn"))
            # ── немає зв'язку → черга (новий протокол через «Додати дослідження») ──
            MODE["net"] = "down"
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx")); await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            await pg.click("#studySubmitBtn"); await ask(pg, ok=True)
            T.check("без зв'язку — у черзі, видно в деталях", await pg.evaluate("tgQueue().map(x=>x.id)") == ["4512"] and "У черзі" in await pg.inner_text("#tgInfo"))
            MODE["net"] = "ok"
            await pg.evaluate("window.dispatchEvent(new Event('online'))"); await pg.wait_for_timeout(1200)
            T.check("з'явився зв'язок — надіслано з черги", await pg.evaluate("tgQueue().length") == 0 and len(sends()) == 3 and "Надіслано в Telegram" in await pg.inner_text("#tgInfo"))
            # ── немає входу в Google: повідомлення з кнопкою «Увійти в Google» ──
            await pg.evaluate("window.__pdfOk=false")
            await pg.evaluate("(()=>{moveToTrash('4512'); deleteForever('4512'); renderStudiesTable();})()")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx")); await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            await pg.click("#studySubmitBtn"); await ask(pg, ok=True)
            await pg.wait_for_selector(".ui-dialog"); msg = await pg.inner_text(".ui-dialog")
            T.check("без входу в Google — повідомлення й кнопка «Увійти в Google»; DOCX не надсилається, протокол у черзі",
                    "Потрібен вхід у Google" in msg and "Увійти в Google" in msg and len(sends()) == 3 and await pg.evaluate("tgQueue().map(x=>x.id)") == ["4512"], msg)
            await pg.screenshot(path="/tmp/tg_login.png")
            await pg.click(".ui-dialog .ui-cancel"); await pg.wait_for_timeout(300)
            T.check("«Пізніше» — лишається в черзі", await pg.evaluate("tgQueue().length") == 1 and len(sends()) == 3)
            await pg.click("#tgSendBtn"); await pg.wait_for_selector(".ui-dialog")
            await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(1200)
            T.check("кнопка «Надіслати» в деталях → «Увійти в Google» → вхід і одразу надіслано PDF",
                    await pg.evaluate("window.__signIns") == 1 and len(sends()) == 4 and b'.pdf"' in sends()[-1][2] and await pg.evaluate("tgQueue().length") == 0)
            # ── надсилання вимкнено ──
            await pg.evaluate("setTgCfg(Object.assign(tgCfg(), {auto:false}))")
            await pg.evaluate("(()=>{moveToTrash('4512'); deleteForever('4512'); renderStudiesTable();})()")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx")); await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(1000)
            T.check("питання вимкнено в налаштуваннях — вікна немає", await pg.locator(".ui-dialog").count() == 0)
            T.check("питання вимкнено — нічого не надсилається", len(sends()) == 4)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
