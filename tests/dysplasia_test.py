"""🦴 Дисплазія: бланк КСУ (DOCX з галочками) → форма, оцінки HD/ED, кут Норберга, висновок, таблиця, деталі, вкладка, статистика."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
PORT = "8122"
FIX = "Висновок_по_дисплазії_Test_Dog.docx"

async def main():
    subprocess.run([sys.executable, os.path.join(H, "make_fixtures.py")], check=True, capture_output=True)
    web = subprocess.Popen([sys.executable, "-m", "http.server", PORT, "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(f"http://127.0.0.1:{PORT}/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            vis = lambda sel: pg.evaluate(f"(()=>{{const e=document.querySelector('{sel}'); return !!e && e.offsetParent!==null}})()")
            form = lambda: pg.evaluate("Object.fromEntries(['studyId','patientName','species','breed','owner','sex','date','doctor'].map(n=>[n,document.forms.newStudyForm.elements[n].value]))")

            await pg.click(".mod-switch button[data-mod=dysplasia]")
            T.check("перемикач «Дисплазія»: блок оцінок, без ділянок і контрасту",
                    await vis("#dysBlock") and not await vis(".chips-input") and not await vis(".contrast-block") and await pg.locator("#dysBlock .dys-g").count() == 10)
            await pg.click(".mod-switch button[data-mod=ct]")

            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, FIX))
            await pg.wait_for_timeout(1200)
            await pg.evaluate("document.querySelectorAll('.dx-overlay .ui-ok').forEach(b=>b.click())")
            f = await form()
            T.check("бланк дисплазії розпізнано сам", await pg.evaluate("formModality") == "dysplasia" and "дисплазія" in await pg.inner_text("#modAuto"))
            T.check("шапка бланка → поля форми (двомовні підписи)", f == {"studyId": "", "patientName": "Тест Пес", "species": "Собака", "breed": "Лабрадор-ретривер",
                    "owner": "Тестовий Власник", "sex": "Самець", "date": "2026-12-05", "doctor": "Тестовий Лікар"}, f)
            d = await pg.evaluate("JSON.parse(JSON.stringify(dysState))")
            T.check("вік обчислено з дати народження на дату обстеження", await pg.input_value("#newStudyForm [name=age]") == "3 р 8 міс")
            T.check("дата народження, родовід, мікрочіп", (d["birthDate"], d["pedigree"], d["microchip"]) == ("2023-03-12", "UKU.0000001", "900000000000001"), d)
            T.check("ступені HD-B і ED 1 з випадних списків", d["hip"]["grade"] == "B" and d["elbow"]["grade"] == "1", d)
            T.check("кут Норберга зліва/справа", d["hip"]["norberg"] == {"l": 106.4, "r": 103.5}, d["hip"]["norberg"])
            T.check("докладні знахідки зліва/справа більше не показуються", await pg.locator("#dysBlock select, #dysBlock table").count() == 0)
            T.check("кут Норберга < 105 підсвічено", await pg.evaluate("document.querySelector('#dysBlock [data-nb=r]').classList.contains('low') && !document.querySelector('#dysBlock [data-nb=l]').classList.contains('low')"))
            c = await pg.input_value("#dysConclusion")
            T.check("висновок складено з оцінок", c == "Кульшові суглоби: HD-B — близько до норми. Кут Норберга: зліва 106,4°, справа 103,5° (мінімум 105°).\nЛіктьові суглоби: ED 1 — легка дисплазія.", c)
            T.check("бланк прикріпиться до дослідження", FIX in await pg.inner_text("#pendingProtocol"))
            T.check("у бланку дисплазії Gemini не викликається", await pg.evaluate("!pendingAi || pendingAi.status !== 'loading'"))

            await pg.click("#dysBlock .dys-g[data-grade='hip:C']")
            T.check("зміна ступеня оновлює висновок", "HD-C — легка дисплазія" in await pg.input_value("#dysConclusion"))
            await pg.fill("#dysConclusion", "Висновок лікаря (тест).")
            await pg.click("#dysBlock .dys-g[data-grade='hip:B']")
            T.check("після ручної правки висновок не перезаписується", await pg.input_value("#dysConclusion") == "Висновок лікаря (тест).")

            # чернетка переживає перезавантаження
            await pg.reload(); await pg.wait_for_timeout(800)
            T.check("чернетка: тип, оцінки й висновок відновлено", await pg.evaluate("formModality") == "dysplasia" and await pg.evaluate("dysState.hip.grade") == "B"
                    and await pg.input_value("#dysConclusion") == "Висновок лікаря (тест).")

            # перевірка обов'язкових: без суглобів
            await pg.uncheck("#dysBlock [data-j=hip]"); await pg.uncheck("#dysBlock [data-j=elbow]")
            T.check("без суглобів — карток немає, форма не зберігається",
                    await pg.locator("#dysBlock .dys-card").count() == 0 and "Суглоби" in " ".join(await pg.evaluate("validateStudyForm(document.forms.newStudyForm)")))
            await pg.check("#dysBlock [data-j=hip]"); await pg.check("#dysBlock [data-j=elbow]")
            await pg.fill("#newStudyForm [name=studyId]", "DYS-0007")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(400)
            s = await pg.evaluate("JSON.parse(JSON.stringify(studies.find(x=>x.id==='DYS-0007')))")
            T.check("дослідження дисплазії збережено", s and s["modality"] == "dysplasia" and s["dysplasia"]["hip"]["grade"] == "B" and s["dysplasia"]["elbow"]["grade"] == "1"
                    and s["dysplasia"]["hip"]["norberg"] == {"l": 106.4, "r": 103.5} and s["bodyParts"] == ["Кульшові суглоби", "Ліктьові суглоби"]
                    and s["conclusion"] == "Висновок лікаря (тест)." and not s["withContrast"]
                    and sorted(s["dysplasia"]["hip"]) == ["grade", "norberg"] and sorted(s["dysplasia"]["elbow"]) == ["grade"]
                    and (s["dysplasia"]["birthDate"], s["dysplasia"]["pedigree"], s["dysplasia"]["microchip"]) == ("2023-03-12", "UKU.0000001", "900000000000001"), s)

            # таблиця, вкладка, позначки
            await pg.evaluate("""(()=>{studies.push({id:'CT-0001',date:'2026-12-01',patientName:'Тест Пес',species:'Собака',owner:'Тестовий Власник',bodyParts:['Таз'],pathologies:[]},
                                                    {id:'RG-0002',date:'2026-12-02',patientName:'Інший',species:'Кіт',owner:'Інший',modality:'xray',xray:{projections:[],description:''},bodyParts:['Таз'],pathologies:[]});
                                   saveStudies(); renderStudiesTable();})()""")
            await pg.click("#modTabs [data-mt='']")
            badges = await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody td.c-mod')].map(t=>t.textContent).sort().join(',')")
            T.check("позначки типів: CT (латиницею), Rg, Dys", badges == "CT,Dys,Rg", badges)
            T.check("у таблиці — оцінки HD/ED кольором", await pg.evaluate("[...document.querySelectorAll('#studiesTable tr[data-id=\"DYS-0007\"] .dys-chip')].map(c=>c.textContent+':'+c.className.split(' ').pop()).join(',')") == "HD-B:g1,ED 1:g2")
            T.check("приставка типу до ID у списку: 2393→CT-2393, 77→RG-77, 12→DYS-12, CT-0001 без змін", await pg.evaluate("""[{id:'2393'},{id:'77',modality:'xray'},{id:'12',modality:'dysplasia'},{id:'CT-0001'},{id:'RG-0002',modality:'xray'}].map(studyIdLabel).join()""") == "CT-2393,RG-77,DYS-12,CT-0001,RG-0002")
            await pg.evaluate("(()=>{studies.push({id:'2393',date:'2026-11-20',patientName:'Номер',species:'Кіт',owner:'X',bodyParts:['Таз'],pathologies:[]}); saveStudies(); renderStudiesTable();})()")
            T.check("у таблиці «2393» показано як CT-2393", "CT-2393" in await pg.inner_text("#studiesTable tr[data-id='2393'] td.c-id"))
            await pg.fill("#searchInput", "CT-2393"); await pg.wait_for_timeout(300)
            T.check("пошук за «CT-2393»", await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(r=>r.dataset.id).join()") == "2393")
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(300)
            await pg.evaluate("(()=>{studies.splice(studies.findIndex(s=>s.id==='2393'),1); saveStudies(); renderStudiesTable();})()")
            await pg.click("#modTabs [data-mt=dysplasia]")
            T.check("вкладка «Дисплазія»: лише дисплазія, лічильники",
                    await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(r=>r.dataset.id).join()") == "DYS-0007"
                    and await pg.evaluate("[...document.querySelectorAll('#modTabs .mt-n')].map(x=>x.textContent).join(',')") == "1,1,1,3"
                    and not await vis("#studiesTable th.c-contrast"))
            await pg.click("#modTabs [data-mt='']")
            await pg.fill("#searchInput", "HD-B"); await pg.wait_for_timeout(300)
            T.check("пошук за оцінкою «HD-B»", await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(r=>r.dataset.id).join()") == "DYS-0007")
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(300)

            # деталі й історія
            await pg.click("#studiesTable tr[data-id='DYS-0007']"); await pg.wait_for_timeout(300)
            det = await pg.inner_text("#studyDetails")
            T.check("деталі: великі оцінки, кут Норберга, родовід, мікрочіп — без знахідок", "HD-B" in det and "ED 1" in det and "103,5°" in det and "Грибоподібна" not in det and "UKU.0000001" in det and "900000000000001" in det, det[:300])
            T.check("кут < 105 у деталях червоним", await pg.evaluate("[...document.querySelectorAll('.dys-nbv b.low')].map(b=>b.textContent).join()") == "103,5°")
            T.check("історія пацієнта: КТ і дисплазія разом", await pg.evaluate("[...document.querySelectorAll('#patientHistory .mod-badge')].map(b=>b.textContent).join(',')") == "Dys,CT")

            # редагування
            await pg.click("#editStudyBtn"); await pg.wait_for_timeout(400)
            T.check("редагування: форма дисплазії з оцінками", await pg.evaluate("formModality") == "dysplasia" and await pg.locator("#dysBlock .dys-g.on").count() == 2
                    and await pg.input_value("#dysConclusion") == "Висновок лікаря (тест).")
            await pg.uncheck("#dysBlock [data-j=elbow]")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(300)
            s = await pg.evaluate("JSON.parse(JSON.stringify(studies.find(x=>x.id==='DYS-0007')))")
            T.check("лише кульшові після редагування", s["dysplasia"]["elbow"] is None and s["dysplasia"]["hip"]["grade"] == "B" and s["bodyParts"] == ["Кульшові суглоби"], s)

            await pg.click("#statsPeriods [data-p=all]")
            kp = await pg.evaluate("Object.fromEntries([...document.querySelectorAll('.st-kpi')].map(k=>[k.dataset.k, k.querySelector('.v').textContent]))")
            T.check("статистика: плитка «Дисплазія»", kp.get("dysplasia") == "1" and kp.get("ct") == "1" and kp.get("xray") == "1", kp)
            T.check("вік: місяці для цуценят", await pg.evaluate("[ageFromBirth('2026-05-20','2026-12-05'), ageFromBirth('2023-12-05','2026-12-05'), ageFromBirth('2027-01-01','2026-12-05')].join('|')") == "6 міс|3 р|")
            T.check("назва файлу → кличка, якщо в бланку порожньо", await pg.evaluate("dysNameFromFile('Висновок_по_дисплазїі_Rex_of_Test.docx')") == "Rex of Test")
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
