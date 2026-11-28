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
window.google = { accounts: { oauth2: {
  initTokenClient: function (cfg) { return { requestAccessToken: function (o) {
    window.__tokenRequests = (window.__tokenRequests || 0) + 1;
    fetch('%s/o/test_token?client_id=' + encodeURIComponent(cfg.client_id)).then(function (r) { return r.json(); })
      .then(function (t) { cfg.callback(t); });
  } }; },
  revoke: function (t, cb) { if (cb) cb(); }
} } };
""" % (MOCK, MOCK)


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{str(detail)[:400]}]" if detail and not cond else ""))


def http(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return r.read().decode()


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
    return await pg.inner_text("#ctToast")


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
            await pa.click("#ctGoogleBtn")
            web_json = os.path.join(tmp, "client_secret_web.json")
            json.dump({"web": {"client_id": CLIENT_ID, "javascript_origins": [ORIGIN]}}, open(web_json, "w"))
            await pa.set_input_files("#ctKeyFile", web_json); await pa.wait_for_timeout(300)
            check("ключ Web application прочитано", "Ключ прочитано" in await pa.inner_text(".ct-setup-msg"))
            text = await save(pa, "#ctSetupGo")
            check("ПК-А: «Збережено в Google»", "Збережено в Google" in text, text)
            check("ключ збережено в localStorage, токен — лише в sessionStorage",
                  await pa.evaluate(f"JSON.parse(localStorage.ctGoogleClient).client_id === '{CLIENT_ID}' && !!sessionStorage.ctGoogleToken && !localStorage.ctGoogleToken"))
            st = mock_state(); files = st["files"]
            doc = [k for k, v in files.items() if v["appProperties"].get("ctjournal") == "protocol" and not v["trashed"]]
            check("Протоколи/2026/11/18/CT-0101 — Google Документ",
                  len(doc) == 1 and files[doc[0]]["mimeType"] == "application/vnd.google-apps.document" and path_of(files, doc[0]) == "Журнал КТ/Протоколи/2026/11/18/CT-0101",
                  [path_of(files, d) for d in doc])
            ss_id, tabs = next(iter(st["sheets"].items()))
            check("таблиця в теці «Журнал КТ», прихована черга змін", path_of(files, ss_id) == "Журнал КТ/Журнал КТ-досліджень" and "Журнал змін" in tabs)
            log = tabs["Журнал змін"]
            check("у черзі запис із посиланням на документ", len(log) == 2 and json.loads(log[1][4])["protocolFile"]["docId"] == doc[0], log[-1][:4])
            check("огляд: вага й посилання", tabs["Дослідження"][1][6] == "12.5" and tabs["Дослідження"][1][-1].startswith("https://docs.google.com/document/"))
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
            check("файл прибрано з IndexedDB після вивантаження", await pa.evaluate("CTSync.state().files['CT-0101'].pending !== true"))

            # ── ПК-Б: той самий ключ — та сама база ─────────────────────
            ctx_b, pb = await new_pc()
            await pb.goto(ORIGIN + "/")
            await pb.wait_for_selector("#ctSetup")
            await pb.fill("#ctClientId", CLIENT_ID)
            await save(pb, "#ctSetupGo")
            check("ПК-Б отримав дослідження з ПК-А", (await rows(pb)) == ["CT-0101"], await rows(pb))
            check("одна спільна таблиця", len(mock_state()["sheets"]) == 1)
            dl = await pb.evaluate("CTSync.downloadBlob(studies[0]).then(async r => ({n: r.name, t: await r.blob.text()}))")
            check("ПК-Б завантажує заключення з Google як CT-0101.docx", dl["n"] == "CT-0101.docx" and dl["t"].startswith("DOCX-EXPORT:"), dl)

            # ── злиття ──────────────────────────────────────────────────
            await fill_study(pa, "CT-0102", "Мурка", "2026-11-19", species="Кішка", breed="Сфінкс")
            await fill_study(pb, "CT-0103", "Бім", "2026-11-19", breed="Метис")
            await save(pa); await save(pb); await save(pa)
            ra, rb = sorted(await rows(pa)), sorted(await rows(pb))
            check("різні дослідження з двох ПК зливаються", ra == rb == ["CT-0101", "CT-0102", "CT-0103"], (ra, rb))

            # ── конфлікт: перемагає останнє збереження ──────────────────
            for pg, owner in ((pa, "Власник з ПК-А"), (pb, "Власник з ПК-Б")):
                await pg.click("#studiesTable tbody tr[data-id='CT-0101'] .edit-study")
                await pg.fill("[name=owner]", owner); await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(200)
            await save(pa); await save(pb); await save(pa)
            oa = await pa.evaluate("studies.find(s=>s.id==='CT-0101').owner"); ob = await pb.evaluate("studies.find(s=>s.id==='CT-0101').owner")
            check("конфлікт: на обох ПК — пізніше збереження (ПК-Б)", oa == ob == "Власник з ПК-Б", (oa, ob))
            check("перезаписана версія — у резервних копіях браузера",
                  await pa.evaluate("JSON.parse(localStorage.ctBackups||'[]').some(b => b.kind==='overwritten' && b.study.owner==='Власник з ПК-А')"))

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

            # ── без «Зберегти» до Google нічого не йде ──────────────────
            n0 = len(mock_state()["calls"])
            await pa.click("#studiesTable tbody tr[data-id='CT-0103'] .edit-study")
            await pa.fill("[name=age]", "6 р"); await pa.click("#studySubmitBtn"); await pa.wait_for_timeout(3000)
            calls = [c for c in mock_state()["calls"][n0:] if not c.split(" ", 1)[1].startswith("/_")]
            check("правки без «Зберегти» не звертаються до Google", not calls, calls)

            # ── нова вкладка: токена немає → вхід при «Зберегти» ─────────
            pa2 = await ctx_a.new_page()
            pa2.on("pageerror", lambda e: errors.append(str(e)))
            await pa2.goto(ORIGIN + "/"); await pa2.wait_for_timeout(600)
            check("нова вкладка: дані з localStorage, вікна налаштування немає",
                  sorted(await rows(pa2)) == ["CT-0101", "CT-0103"] and await pa2.locator("#ctSetup").count() == 0)
            await save(pa2)
            check("нова вкладка: «Зберегти» запитує вхід і синхронізує", await pa2.evaluate("window.__tokenRequests") == 1)
            await pa.wait_for_timeout(200)

            check("сторінки без JS-помилок", not errors, errors)
            check("системні alert/confirm не використовуються", not native, native)
            await pa2.screenshot(path=os.path.join(HERE, "site.png"), full_page=True)
            await pb.click("#ctGoogleBtn"); await pb.wait_for_timeout(300)
            await pb.screenshot(path=os.path.join(HERE, "site-google.png"))
            await b.close()
    finally:
        mock.terminate(); web.terminate()
    failed = [n for n, ok in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} перевірок пройдено")
    sys.exit(1 if failed else 0)


asyncio.run(main())
