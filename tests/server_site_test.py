"""🖥 Сайт, відкритий з власного сервера: вхід, автоматичне збереження без кнопки, миттєві зміни між двома
комп'ютерами, злиття правок різних полів, робота без мережі, кошик, протоколи (вивантаження, PDF, папки на диску),
імпорт журналу. Справжній ct-server (debug-збірка) на випадковому порту, дані — синтетичні."""
import asyncio, json, os, shutil, socket, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "server", "target", "debug", "ct-server")
DOCX = os.path.join(ROOT, "tests", "fixture_protocol.docx")


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


async def wait_for(pg, js, what, timeout=10):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if await pg.evaluate(js):
                return True
        except Exception:
            pass
        await asyncio.sleep(0.1)
    T.check(what, False, "не дочекались")
    return False


async def login(pg, base, pw="doctor-pass-1"):
    await pg.goto(base + "/")
    await pg.wait_for_selector("#ctLogin:not([hidden])")
    await pg.fill("[name=username]", "doc"); await pg.fill("[name=password]", pw)
    await pg.click("#ctLogin .lg-btn")


CHIP = "document.querySelector('#srvChip .t').textContent"


async def main():
    subprocess.run(["cargo", "build", "-q"], cwd=os.path.join(ROOT, "server"), check=True)
    data = tempfile.mkdtemp(prefix="ct-srv-")
    env = dict(os.environ, CT_PASSWORD="doctor-pass-1")
    subprocess.run([BIN, "--data", data, "init-data", "--allow-root-disk"], check=True, capture_output=True)
    subprocess.run([BIN, "--data", data, "user", "add", "doc", "--name", "Лікар Тестовий", "--role", "admin"], env=env, check=True, capture_output=True)
    port = free_port(); base = f"http://127.0.0.1:{port}"
    srv = subprocess.Popen([BIN, "--data", data, "serve", "--listen", f"127.0.0.1:{port}", "--insecure-cookie"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", port), 0.2).close(); break
        except OSError:
            time.sleep(0.1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            pcs = []
            for n in (1, 2):
                ctx = await b.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
                await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
                pg = await ctx.new_page(); errs = []
                pg.on("pageerror", lambda e, errs=errs: errs.append(str(e)))
                pg.on("console", lambda m, errs=errs: errs.append(m.text) if m.type == "error" and "401" not in m.text and "Failed to load resource" not in m.text else None)
                pcs.append((ctx, pg, errs))
            (c1, p1, e1), (c2, p2, e2) = pcs

            # ── вхід ──
            await p1.goto(base + "/")
            await p1.wait_for_selector("#ctLogin:not([hidden])")
            T.check("без входу — вікно входу, Google не пропонується", await p1.evaluate("!document.getElementById('ctSetup') && !document.getElementById('ctSaveBtn') && CTServices.backend() === 'server'"))
            await p1.fill("[name=username]", "doc"); await p1.fill("[name=password]", "wrong-pass")
            await p1.click("#ctLogin .lg-btn")
            await p1.wait_for_selector("#ctLogin .lg-err:not([hidden])")
            T.check("неправильний пароль — зрозуміла помилка", "Неправильний" in await p1.inner_text("#ctLogin .lg-err"))
            await p1.fill("[name=password]", "doctor-pass-1"); await p1.click("#ctLogin .lg-btn")
            await wait_for(p1, f"document.getElementById('ctLogin').hidden && {CHIP} === 'Збережено'", "увійшли, позначка «Збережено»")
            T.check("кнопки «Зберегти» немає, є позначка стану", await p1.evaluate("!document.getElementById('ctSaveBtn') && !!document.getElementById('srvChip')"))
            await login(p2, base)
            await wait_for(p2, f"{CHIP} === 'Збережено'", "другий комп'ютер увійшов")

            # ── збереження без кнопки й миттєво на іншому ПК ──
            await p1.evaluate("""studies.push({uid: newStudyUid(), id: 'CT-0001', patientName: 'Барсік', species: 'Собака', owner: 'Іваненко',
                date: '2026-03-05', conclusion: '', bodyParts: ['Голова'], pathologies: [], protocolFile: null}); saveStudies();""")
            await wait_for(p1, f"{CHIP} === 'Збережено' && CTServer.unsaved() === 0", "нове дослідження збережено само")
            t0 = time.time()
            await wait_for(p2, "studies.some(s => s.id === 'CT-0001' && s.patientName === 'Барсік')", "з'явилось на другому ПК без оновлення сторінки", 5)
            T.check("на іншому ПК — за секунди", time.time() - t0 < 4, round(time.time() - t0, 2))
            T.check("і в таблиці", "Барсік" in await p2.inner_text("#studiesTableBody") if await p2.query_selector("#studiesTableBody") else True)

            # ── різні поля з двох ПК, один без мережі ──
            await c1.set_offline(True)
            await p1.evaluate("findStudyById('CT-0001').conclusion = 'Ознак патології не виявлено'; saveStudies();")
            await wait_for(p1, f"{CHIP}.indexOf('Немає зв') === 0", "без мережі — «Немає зв'язку»")
            T.check("без мережі видно, скільки змін чекає", "1" in await p1.evaluate(CHIP), await p1.evaluate(CHIP))
            await p2.evaluate("findStudyById('CT-0001').owner = 'Петренко'; saveStudies();")
            await wait_for(p2, "CTServer.unsaved() === 0", "другий ПК зберіг власника")
            # вкладку закрили без мережі (сайт лежить на Pi — без зв'язку його не відкрити);
            # відкрили знову, коли зв'язок є: зміна не загубилась і відправилась
            await asyncio.sleep(0.5)
            await p1.close()
            await c1.set_offline(False)
            p1 = await c1.new_page()
            p1.on("pageerror", lambda e: e1.append(str(e)))
            p1.on("console", lambda m: e1.append(m.text) if m.type == "error" and "401" not in m.text and "Failed to load resource" not in m.text else None)
            await p1.goto(base + "/")
            await wait_for(p1, "window.ctStudiesLoaded && findStudyById('CT-0001') && findStudyById('CT-0001').conclusion === 'Ознак патології не виявлено'", "після закриття вкладки без мережі зміна на місці")
            await wait_for(p1, "findStudyById('CT-0001').owner === 'Петренко' && CTServer.unsaved() === 0", "мережа повернулась — відправлено й отримано")
            await wait_for(p2, "findStudyById('CT-0001').conclusion === 'Ознак патології не виявлено' && findStudyById('CT-0001').owner === 'Петренко'", "обидві правки на обох ПК")

            # ── кошик ──
            await p1.evaluate("moveToTrash('CT-0001')")
            await wait_for(p2, "!findStudyById('CT-0001') && trash.some(s => s.id === 'CT-0001')", "видалене — у кошику на іншому ПК")
            await wait_for(p1, "CTServer.unsaved() === 0", "видалення збережено")
            T.check("на диску — у _кошик/", os.path.isdir(os.path.join(data, "_кошик/КТ/2026/CT-0001 Барсік")))
            await p2.evaluate("restoreFromTrash('CT-0001')")
            await wait_for(p1, "!!findStudyById('CT-0001') && !trash.length", "відновлене — знову в журналі на першому ПК")
            await asyncio.sleep(0.5)
            T.check("на диску — знову в Дослідження/", os.path.isdir(os.path.join(data, "Дослідження/КТ/2026/CT-0001 Барсік")))

            # ── протокол ──
            docx_b = list(open(DOCX, "rb").read())
            await p1.evaluate("""async (bytes) => {
                var st = findStudyById('CT-0001');
                var f = new File([new Uint8Array(bytes)], 'Протокол Барсік.docx', {type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
                st.protocolFile = await CTServices.files.store(st.uid, f); saveStudies(); }""", docx_b)
            await wait_for(p1, "CTServices.files.state(findStudyById('CT-0001').protocolFile) === 'ready'", "протокол вивантажено", 15)
            folder = os.path.join(data, "Дослідження/КТ/2026/CT-0001 Барсік")
            t0 = time.time()
            while time.time() - t0 < 60 and not os.path.exists(os.path.join(folder, "CT-0001 Барсік.pdf")):
                await asyncio.sleep(0.3)
            T.check("у папці дослідження — DOCX і PDF", os.path.exists(os.path.join(folder, "CT-0001 Барсік.docx")) and os.path.exists(os.path.join(folder, "CT-0001 Барсік.pdf")), os.listdir(folder))
            await wait_for(p2, "!!(findStudyById('CT-0001').protocolFile || {}).sha256 && CTServices.files.state(findStudyById('CT-0001').protocolFile) === 'ready'", "на іншому ПК протокол готовий")
            pdf_head = await p2.evaluate("async () => { var b = await CTServices.files.toPdf(findStudyById('CT-0001')); return new TextDecoder().decode(new Uint8Array(await b.slice(0, 5).arrayBuffer())); }")
            T.check("PDF для Telegram / завантаження — з сервера", pdf_head == "%PDF-", pdf_head)
            got = await p2.evaluate("async () => { var g = await CTServices.files.download(findStudyById('CT-0001')); return [g.name, g.blob.size]; }")
            T.check("завантаження оригіналу DOCX", got[0] == "Протокол Барсік.docx" and got[1] == len(docx_b), got)
            async with c2.expect_page() as newp:
                await p2.evaluate("selectedStudyId = 'CT-0001'; renderDetail(); openProtocolFile();")
            tab = await newp.value
            await tab.wait_for_load_state()
            T.check("«Відкрити в браузері» — PDF з сервера в новій вкладці", "/api/files/" in tab.url and tab.url.endswith("/pdf"), tab.url)
            await tab.close()
            T.check("у деталях — «На сервері»", "На сервері" in await p2.inner_text("#protocolFileInfo"))

            # протокол без мережі: чекає й вивантажується сам
            await c1.set_offline(True)
            v2 = docx_b + [0] * 10   # інший вміст (сервер перевіряє лише початок файлу)
            await p1.evaluate("""async (bytes) => { var st = findStudyById('CT-0001');
                st.protocolFile = await CTServices.files.store(st.uid, new File([new Uint8Array(bytes)], 'Протокол Барсік v2.docx')); saveStudies(); }""", v2)
            T.check("без мережі — «вивантажується»", await p1.evaluate("CTServices.files.state(findStudyById('CT-0001').protocolFile)") == "pending")
            await c1.set_offline(False); await p1.evaluate("window.dispatchEvent(new Event('online'))")
            await wait_for(p1, "CTServices.files.state(findStudyById('CT-0001').protocolFile) === 'ready' && CTServer.unsaved() === 0", "мережа є — нова версія вивантажилась", 15)
            t0 = time.time()
            prev = os.path.join(folder, "_попередні")
            while time.time() - t0 < 10 and not os.path.isdir(prev):
                await asyncio.sleep(0.2)
            T.check("стара версія — у _попередні/", os.path.isdir(prev) and any(f.endswith(".docx") for f in os.listdir(prev)))

            # ── імпорт журналу з файлу експорту ──
            exp = {"format": "ct-journal-export", "v": 1, "studies": [
                {"id": "CT-0002", "patientName": "Мурка", "date": "2025-01-10", "conclusion": "", "bodyParts": [], "pathologies": [], "protocolFile": {"name": "x.docx", "docId": "g1", "docUrl": "https://docs.google.com/x"}},
                {"uid": "u-imp-3", "id": "RG-0003", "modality": "xray", "patientName": "Рекс", "date": "2025-02-01", "conclusion": "", "bodyParts": [], "pathologies": [], "protocolFile": None},
            ]}
            fp = os.path.join(data, "exp.ctjournal.json"); json.dump(exp, open(fp, "w"))
            await p1.evaluate("document.getElementById('appMenuBtn').click()")
            T.check("у меню — «Імпорт журналу»", "Імпорт" in await p1.inner_text("#menuTransfer"))
            async with p1.expect_file_chooser() as fc:
                await p1.click("#menuTransfer")
            await (await fc.value).set_files(fp)
            await p1.wait_for_selector(".ui-dialog .ui-ok"); await p1.click(".ui-dialog .ui-ok")
            await wait_for(p2, "!!findStudyById('CT-0002') && !!findStudyById('RG-0003')", "імпортоване — на сервері й на іншому ПК")
            T.check("протокол з Google позначено як «ще на Google»", await p2.evaluate("CTServices.files.state(findStudyById('CT-0002').protocolFile)") == "google")
            async with p1.expect_file_chooser() as fc:
                await p1.evaluate("document.getElementById('appMenuBtn').click(); document.getElementById('menuTransfer').click()")
            await (await fc.value).set_files(fp)
            await p1.wait_for_selector(".ui-dialog .ui-msg")
            T.check("повторний імпорт нічого не дублює", "вже є" in await p1.inner_text(".ui-dialog .ui-msg"))
            await p1.click(".ui-dialog .ui-ok")
            T.check("папка рентгену на диску", os.path.isdir(os.path.join(data, "Дослідження/Рентген/2025/RG-0003 Рекс")))

            # ── однаковий ID з двох ПК (один без мережі) ──
            await c1.set_offline(True)
            await p1.evaluate("""studies.push({uid: newStudyUid(), id: 'CT-0005', patientName: 'Мурчик', date: '2026-04-01', conclusion: '', bodyParts: [], pathologies: [], protocolFile: null}); saveStudies();""")
            await p2.evaluate("""studies.push({uid: newStudyUid(), id: 'ct-0005', patientName: 'Тузик', date: '2026-04-02', conclusion: '', bodyParts: [], pathologies: [], protocolFile: null}); saveStudies();""")
            await wait_for(p2, "CTServer.unsaved() === 0", "другий ПК зберіг CT-0005")
            await c1.set_offline(False); await p1.evaluate("window.dispatchEvent(new Event('online'))")
            same = "studies.filter(s => s.id.toUpperCase() === 'CT-0005').length === 1 && studies.filter(s => /^ct-0005-дубль$/i.test(s.id) && s.idClash).length === 1"
            await wait_for(p1, same + " && CTServer.unsaved() === 0", "перший ПК: один CT-0005 і один «-дубль» з позначкою")
            await wait_for(p2, same, "другий ПК: те саме")
            names = await p1.evaluate("studies.filter(s => /^ct-0005/i.test(s.id)).map(s => s.uid + '=' + s.id).sort().join()")
            T.check("обидва ПК дійшли до однакового результату", names == await p2.evaluate("studies.filter(s => /^ct-0005/i.test(s.id)).map(s => s.uid + '=' + s.id).sort().join()"), names)
            await p2.evaluate("renderStudiesTable()")
            T.check("червона смуга про дубль на іншому ПК", await p2.is_visible("#idClashBanner"))
            T.check("рентген із тим самим номером — не дубль", await p1.evaluate("""(() => { studies.push({uid: newStudyUid(), id: 'CT-0005', modality: 'xray', patientName: 'Рекс', date: '2026-04-03', conclusion: '', bodyParts: [], pathologies: [], protocolFile: null}); saveStudies(); return true; })()"""))
            await wait_for(p1, "CTServer.unsaved() === 0 && studies.filter(s => s.modality === 'xray' && s.id === 'CT-0005').length === 1", "рентген зберігся з тим самим номером")

            # ── вихід ──
            await p2.click("#srvChip"); await p2.click(".srv-logout")
            await p2.wait_for_selector("#ctLogin:not([hidden])")
            T.check("після виходу — знову вхід, позначка «Увійдіть»", "Увійдіть" in await p2.evaluate(CHIP))

            T.check("без помилок у консолі", not e1 and not e2, (e1 + e2)[:5])
            await b.close()
    finally:
        srv.terminate(); srv.wait()
        shutil.rmtree(data, ignore_errors=True)
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
    sys.exit(0 if all(r for _, r in T.RESULTS) else 1)

asyncio.run(main())
