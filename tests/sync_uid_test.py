"""🔑 Постійний ключ запису (uid) у синхронізації з Google:
• два різні дослідження з однаковим ID на двох комп'ютерах — обидва зберігаються (друге «…-дубль»), однаково на обох ПК;
• ID можна виправити — запис той самий (uid, файл, синхронізація), старий ID шукається;
• рядки старих версій сайту (без uid) читаються: зміна й видалення за ID."""
import asyncio, json, os, subprocess, sys, tempfile, time, urllib.parse
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from e2e_site import check, http, mock_state, save, fill_study, rows, INIT, MOCK, ORIGIN, CLIENT_ID, HERE, SITE, MOCK_PORT, SITE_PORT
from playwright.async_api import async_playwright

async def main():
    tmp = tempfile.mkdtemp(prefix="ctuid-")
    mock = subprocess.Popen([sys.executable, os.path.join(HERE, "mock_google.py"), str(MOCK_PORT)])
    web = subprocess.Popen([sys.executable, "-m", "http.server", str(SITE_PORT), "-d", SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome"); errors = []
            async def new_pc():
                ctx = await b.new_context(viewport={"width": 1366, "height": 900})
                await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
                await ctx.add_init_script(INIT)
                pg = await ctx.new_page(); pg.on("pageerror", lambda e: errors.append(str(e)))
                pg.on("popup", lambda w: asyncio.ensure_future(w.close()))
                await pg.goto(ORIGIN + "/"); await pg.wait_for_selector("#ctSetup")
                await pg.fill("#ctClientId", CLIENT_ID); await pg.uncheck("#ctRemember")
                await save(pg, "#ctSetupGo")
                return pg
            pa = await new_pc(); pb = await new_pc()
            uid = lambda pg, sid: pg.evaluate(f"(studies.find(s=>s.id==='{sid}')||{{}}).uid")

            # ── однаковий ID на двох ПК ──
            await fill_study(pa, "CT-0500", "Рекс", "2026-12-01")
            await fill_study(pb, "CT-0500", "Мурка", "2026-12-02", species="Кішка", breed="Сфінкс")
            ua, ub = await uid(pa, "CT-0500"), await uid(pb, "CT-0500")
            check("нові дослідження отримали різні uid «u-…»", ua and ub and ua != ub and ua.startswith("u-") and ub.startswith("u-"), [ua, ub])
            await save(pa); await save(pb); await save(pa)
            ra, rb = await rows(pa), await rows(pb)
            names = lambda pg: pg.evaluate("studies.map(s=>s.uid+'|'+s.id+'|'+s.patientName).sort().join(';')")
            na, nb = await names(pa), await names(pb)
            check("обидва дослідження збережено на обох ПК, нічого не перезаписано", sorted(ra) == sorted(rb) == ["CT-0500", "CT-0500-дубль"] and "Рекс" in na and "Мурка" in na, [ra, rb])
            check("на обох ПК однаково: той самий запис отримав «-дубль»", na == nb, [na, nb])
            keep, dup = (ua, ub) if ua < ub else (ub, ua)
            check("ID лишив запис із меншим uid, інший — «CT-0500-дубль» з позначкою", await uid(pa, "CT-0500") == keep and await uid(pa, "CT-0500-дубль") == dup
                  and await pa.evaluate("studies.find(s=>s.id==='CT-0500-дубль').idClash.was") == "CT-0500")
            check("банер «однаковий ID» з кнопкою виправлення", await pa.locator("#idClashBanner:not([hidden]) .idclash-fix").count() == 1
                  and "CT-0500 → CT-0500-дубль" in await pa.inner_text("#idClashBanner"))
            log = next(iter(mock_state()["sheets"].values()))["Журнал змін"]
            check("у черзі Google: у колонці «ID» номер для людей, у «Дані» — uid", all(json.loads(r[4]).get("uid", "").startswith("u-") for r in log[1:] if r[3] == "upsert")
                  and {r[2] for r in log[1:]} >= {"CT-0500", "CT-0500-дубль"}, [r[2:4] for r in log[1:]])
            check("після обміну все збережено (0 незбережених на обох)", await pa.evaluate("CTSync.unsaved()") == 0 and await pb.evaluate("CTSync.unsaved()") == 0)

            # ── виправлення ID на ПК-Б ──
            await pb.click("#studiesTable tbody tr[data-id='CT-0500-дубль'] td.c-date")
            docx = os.path.join(tmp, "p.docx"); open(docx, "wb").write(b"PK\x03\x04 dup")
            await pb.set_input_files("#protocolFileInput", docx); await pb.wait_for_timeout(400)
            await pb.click("#idClashBanner .idclash-fix"); await pb.wait_for_timeout(400)
            check("редагування: поле ID можна змінити", not await pb.evaluate("document.getElementById('studyIdInput').readOnly"))
            await pb.fill("#studyIdInput", "CT-0500"); await pb.click("#studySubmitBtn"); await pb.wait_for_timeout(300)
            check("зайнятий ID не дозволено", "вже є" in await pb.locator(".dx-overlay").last.inner_text())
            await pb.evaluate("document.querySelectorAll('.dx-overlay .ui-ok').forEach(b=>b.click())")
            await pb.fill("#studyIdInput", "CT-0501"); await pb.click("#studySubmitBtn"); await pb.wait_for_timeout(300)
            s = await pb.evaluate("JSON.parse(JSON.stringify(studies.find(s=>s.uid==='%s')))" % dup)
            check("ID виправлено: той самий запис (uid), старий ID у prevIds, позначку знято, файл на місці",
                  s["id"] == "CT-0501" and s["prevIds"] == ["CT-0500-дубль"] and "idClash" not in s and s["protocolFile"]["name"] == "p.docx", s)
            check("банер зник", await pb.locator("#idClashBanner:not([hidden])").count() == 0)
            await pb.fill("#searchInput", "CT-0500-дубль"); await pb.wait_for_timeout(300)
            check("пошук за старим ID знаходить дослідження", await rows(pb) == ["CT-0501"], await rows(pb))
            await pb.fill("#searchInput", "")
            await save(pb); await save(pa)
            check("ПК-А отримав новий ID того самого запису, старого немає", sorted(await rows(pa)) == ["CT-0500", "CT-0501"] and await uid(pa, "CT-0501") == dup)
            st = mock_state(); files = st["files"]
            docs = [v["name"] for v in files.values() if v["appProperties"].get("ctjournal") == "protocol" and not v["trashed"]]
            check("файл протоколу вивантажено з новим ID у назві", "CT-0501" in docs, docs)
            dl = await pa.evaluate("CTSync.downloadBlob(studies.find(s=>s.id==='CT-0501')).then(r => r.name)")
            check("ПК-А відкриває файл виправленого запису", dl == "CT-0501.docx", dl)

            # ── рядки старої версії сайту (без uid) ──
            ss = next(iter(st["sheets"]))
            log = st["sheets"][ss]["Журнал змін"]
            old = {"id": "OLD-7", "date": "2026-11-01", "patientName": "Старий", "species": "Собака", "owner": "Хтось", "bodyParts": ["Таз"], "pathologies": [], "conclusion": "", "protocolFile": None}
            log = log + [["2026-12-09T10:00:00Z", "Старий ПК", "OLD-7", "upsert", json.dumps(old, ensure_ascii=False)]]
            http(MOCK + "/_set_rows?ss=" + ss + "&tab=" + urllib.parse.quote("Журнал змін"), data=json.dumps(log, ensure_ascii=False).encode(), method="POST")
            await save(pa)
            check("запис старої версії (без uid) отримав uid «id:OLD-7»", await uid(pa, "OLD-7") == "id:OLD-7")
            old2 = dict(old, patientName="Старий 2")
            log = next(iter(mock_state()["sheets"].values()))["Журнал змін"] + [["2026-12-09T10:01:00Z", "Старий ПК", "OLD-7", "upsert", json.dumps(old2, ensure_ascii=False)],
                                                                             ["2026-12-09T10:02:00Z", "Старий ПК", "CT-0501", "delete", ""]]
            http(MOCK + "/_set_rows?ss=" + ss + "&tab=" + urllib.parse.quote("Журнал змін"), data=json.dumps(log, ensure_ascii=False).encode(), method="POST")
            await save(pa)
            check("зміна зі старої версії застосована до того самого запису", await pa.evaluate("studies.filter(s=>s.id==='OLD-7').map(s=>s.patientName).join()") == "Старий 2")
            check("видалення зі старої версії (лише ID) знайшло запис за ID", "CT-0501" not in await rows(pa), await rows(pa))
            await pa.reload(); await pa.wait_for_timeout(800)
            check("після перезавантаження: 0 незбережених, ключі стану — uid", await pa.evaluate("CTSync.unsaved()") == 0
                  and await pa.evaluate("Object.keys(CTSync.state().rec).every(k => k.startsWith('u-') || k.startsWith('id:'))"))
            check("без помилок JS", not errors, errors)
    finally:
        web.terminate(); mock.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
