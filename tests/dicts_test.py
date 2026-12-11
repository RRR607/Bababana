"""📚 Довідники (ділянки тіла, діагнози) спільні для двох комп'ютерів через аркуш «Довідники»; статистика — за актуальними назвами."""
import asyncio, json, os, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright


async def main():
    tmp = tempfile.mkdtemp(prefix="ctdict-")
    mock = subprocess.Popen([sys.executable, os.path.join(T.HERE, "mock_google.py"), str(T.MOCK_PORT)])
    web = subprocess.Popen([sys.executable, "-m", "http.server", str(T.SITE_PORT), "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            errors = []

            async def pc():
                ctx = await b.new_context(viewport={"width": 1440, "height": 950})
                await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
                await ctx.add_init_script(T.INIT)
                pg = await ctx.new_page(); pg.on("pageerror", lambda e: errors.append(str(e)))
                await pg.goto(T.ORIGIN + "/"); await pg.wait_for_selector("#ctSetup")
                j = os.path.join(tmp, "cs.json"); json.dump({"web": {"client_id": T.CLIENT_ID, "javascript_origins": [T.ORIGIN]}}, open(j, "w"))
                await pg.set_input_files("#ctKeyFile", j); await pg.wait_for_timeout(300); await pg.uncheck("#ctRemember")
                await T.save(pg, "#ctSetupGo")
                return ctx, pg

            def sheet():
                st = T.mock_state()
                return [r for r in next(iter(st["sheets"].values())).get("Довідники", []) if any(r)]

            async def save(pg):
                await T.save(pg, "#ctSaveBtn")

            ctx_a, pa = await pc()
            T.check("аркуш «Довідники» створено з заголовком", sheet()[:1] == [["Тип", "Назва", "Стан", "Була назва", "Змінено"]], sheet()[:2])
            await pa.evaluate("""(()=>{
              studies.push({id:'1',date:'2026-12-01',patientName:'А',species:'Собака',owner:'О',bodyParts:['Голова'],pathologies:[{id:'p1',diagnosis:'Остеоартроз'}]});
              studies.push({id:'2',date:'2026-12-02',patientName:'Б',species:'Кіт',owner:'О',bodyParts:['Таз'],pathologies:[]});
              saveStudies(); renderStudiesTable();
              renameBodyPart('Голова','Голова / череп', false);      // лише в списку
              removeBodyPart('Шия');
              rememberCustom('diagnosis',['Тестовий діагноз'], baseDiagnoses());
              renameDiagnosis('Остеоартроз','Остеоартроз (дегенеративний)', false);
            })()""")
            T.check("статистика одразу за новими назвами (дослідження зі старою назвою — в рядку нової)",
                    await pa.evaluate("(()=>{const q=statsState();q.details=true;statsSave(q);renderStats();return [...document.querySelectorAll('#statsDetails .hb-row[data-f=part] .l')].map(x=>x.textContent)})()") == ["Голова / череп", "Таз"]
                    and "Остеоартроз (дегенеративний)" in await pa.inner_text("#statsDetails"))
            await pa.select_option("#bodyPartFilter", "Голова / череп")
            T.check("фільтр за новою назвою знаходить дослідження зі старою", await pa.evaluate("document.querySelectorAll('#studiesTable tbody tr[data-id]').length") == 1)
            await pa.select_option("#bodyPartFilter", "")
            await pa.fill("#searchInput", "дегенеративний"); await pa.wait_for_timeout(300)
            T.check("пошук за новою назвою діагнозу", await pa.evaluate("document.querySelectorAll('#studiesTable tbody tr[data-id]').length") == 1)
            await pa.fill("#searchInput", ""); await pa.wait_for_timeout(200)
            await save(pa)
            rows = sheet()
            want = [["Ділянка тіла", "Голова / череп", "перейменовано", "Голова"], ["Ділянка тіла", "Шия", "прибрана", ""],
                    ["Діагноз", "Остеоартроз (дегенеративний)", "перейменовано", "Остеоартроз"], ["Діагноз", "Тестовий діагноз", "додана", ""]]
            T.check("зміни довідників записано в аркуш «Довідники»", all(any(r[:4] == w for r in rows) for w in want) and all(r[4] for r in rows[1:]), rows)

            ctx_b, pb = await pc()
            got = await pb.evaluate("[bodyPartOptions().slice(0,3), allDiagnoses().includes('Тестовий діагноз'), allDiagnoses().includes('Остеоартроз (дегенеративний)'), allDiagnoses().includes('Остеоартроз'), bodyPartOptions().includes('Шия')]")
            T.check("ПК-Б: після «Зберегти» довідники ті самі (перейменування, прибрані, свої)", got == [["Голова / череп", "Грудна клітка", "Черевна порожнина"], True, True, False, False], got)
            T.check("ПК-Б: статистика теж за новими назвами", await pb.evaluate("(()=>{const q=statsState();q.details=true;statsSave(q);renderStats();return [...document.querySelectorAll('#statsDetails .hb-row[data-f=part] .l')].map(x=>x.textContent)})()") == ["Голова / череп", "Таз"])
            # ПК-Б повертає «Шию» і ще раз перейменовує
            await pb.evaluate("""(()=>{ var a=getCustomOptions(); a.bodyPartHidden=[]; saveCustomOptions(a); renameBodyPart('Голова / череп','Голова (череп)', false); })()""")
            await save(pb)
            await save(pa)
            got = await pa.evaluate("[bodyPartOptions().includes('Шия'), bodyPartOptions()[0], canonBodyPart('Голова')]")
            T.check("ПК-А: зміни з ПК-Б підтягнулись (Шия повернута, ланцюжок перейменувань)", got == [True, "Голова (череп)", "Голова (череп)"], got)
            rows = sheet()
            T.check("у таблиці: «Шия» — активна", any(r[:3] == ["Ділянка тіла", "Шия", "активна"] for r in rows), rows)
            # ручна правка в таблиці: прибрати «Тестовий діагноз»
            st = T.mock_state(); ssid = next(iter(st["sheets"]))
            await pa.evaluate("""(async()=>{const t=await __ctSync.getToken(false); const rows=await __ctSync.G.rows(t, __ctSync.S.meta.ss, 'Довідники', 2, 5000, 'E');
               const i=rows.findIndex(r=>r[1]==='Тестовий діагноз'); await __ctSync.G.write(t, __ctSync.S.meta.ss, "'Довідники'!A"+(i+2)+":E"+(i+2), [['Діагноз','Тестовий діагноз','прибрана','','2099-01-01T00:00:00.000Z']]);})()""")
            await save(pb)
            T.check("ручна зміна в Google Таблиці підхоплюється", not await pb.evaluate("allDiagnoses().includes('Тестовий діагноз')"))
            # 🔑 пароль: хеш, без підказки, спільний для ПК
            T.check("стандартний пароль діє, підказки з ним немає, у коді немає відкритого пароля",
                    await pa.evaluate("checkPassword('2508') && !checkPassword('1111') && passwordHint()===''"))
            await pa.evaluate("setPassword('Нов1й')")
            rec = await pa.evaluate("localStorage[CT_KEYS.password]")
            T.check("зберігається хеш із сіллю, не сам пароль", "Нов1й" not in rec and '"h":' in rec and '"s":' in rec, rec)
            await save(pa)
            rows = [r for r in next(iter(T.mock_state()["sheets"].values())).get("Налаштування", []) if any(r)]
            T.check("аркуш «Налаштування»: пароль — лише хеш", rows[0] == ["Ключ", "Значення", "Змінено"] and rows[1][0] == "password" and "Нов1й" not in rows[1][1], rows)
            await save(pb)
            T.check("ПК-Б: після «Зберегти» діє новий пароль, старий — ні", await pb.evaluate("checkPassword('Нов1й') && !checkPassword('2508')"))
            await pb.evaluate("localStorage.setItem(CT_KEYS.password, 'старий123')")
            T.check("старий формат (відкритий текст) переводиться в хеш", await pb.evaluate("checkPassword('старий123') && !localStorage[CT_KEYS.password].includes('старий123')"))
            T.check("без помилок JS", not errors, errors)
    finally:
        web.terminate(); mock.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
