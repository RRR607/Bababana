import asyncio, os, subprocess, sys, time, json
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8101", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1366, "height": 900}, accept_downloads=True)
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8101/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await T.fill_study(pg, "CT-0201", "Рекс", "2026-11-18")
            await pg.click("#studiesTable tbody tr[data-id='CT-0201']")
            T.check("кнопки «Додати обрані» немає", await pg.locator("#newPathologyForm button[type=submit]").count() == 0)
            T.check("поля «Категорія» немає", await pg.locator("#categoryInput").count() == 0)
            await pg.click("#diagnosisSearch")
            await pg.fill("#diagnosisModalSearch", "Мій власний діагноз")
            T.check("пропозиція додати свій діагноз", "Додати свій діагноз" in await pg.inner_text("#diagnosisOptions"))
            await pg.press("#diagnosisModalSearch", "Enter")
            await pg.fill("#diagnosisModalSearch", "Гідроцефалія")
            await pg.click("#diagnosisOptions .ms-option[data-value='Гідроцефалія']")
            await pg.click("#dxDoneBtn")
            await pg.fill("[name=location]", "Ліва нирка"); await pg.fill("[name=notes]", "Примітка 1")
            await pg.click("#ctSaveBtn"); await pg.wait_for_timeout(400)
            pth = await pg.evaluate("JSON.stringify(studies.find(s=>s.id==='CT-0201').pathologies.map(p=>[p.category,p.diagnosis,p.location,p.notes]))")
            T.check("«Зберегти» переносить діагнози в дослідження",
                    json.loads(pth) == [[None, "Мій власний діагноз", "Ліва нирка", "Примітка 1"], [None, "Гідроцефалія", "Ліва нирка", "Примітка 1"]], pth)
            vals = await pg.evaluate("['diagnosisSearch'].map(i=>document.getElementById(i).value).concat([document.querySelector('[name=location]').value, document.querySelector('[name=notes]').value])")
            T.check("поля діагноз/локалізація/примітки очищено", vals == ["", "", ""], vals)
            if await pg.is_visible("#ctSetup"): await pg.click("#ctSetupSkip")
            await pg.click("#diagnosisSearch"); await pg.fill("#diagnosisModalSearch", "власний")
            T.check("свій діагноз є у спільному списку, без груп-категорій", await pg.locator("#diagnosisOptions .ms-group").count() == 0 and await pg.locator("#diagnosisOptions .ms-option[data-value='Мій власний діагноз']").count() == 1)
            await pg.click("#dxDoneBtn")
            # видалення діагнозу зі списку
            await pg.click("#diagnosisSearch"); await pg.fill("#diagnosisModalSearch", "Гідроцефалія")
            await pg.click("#diagnosisOptions .ms-option[data-value='Гідроцефалія'] .dx-del")
            T.check("✕ не позначає діагноз", await pg.evaluate("selectedDiagnoses.size") == 0)
            await pg.click(".ui-dialog button >> text=OK") if await pg.locator(".ui-dialog button >> text=OK").count() else await pg.click(".ui-dialog button >> nth=-1")
            await pg.wait_for_timeout(200)
            T.check("діагноз зник зі списку, можна повернути", await pg.locator("#diagnosisOptions .ms-option[data-value='Гідроцефалія']").count() == 0
                    and "Додати свій діагноз" in await pg.inner_text("#diagnosisOptions"))
            T.check("у дослідженні діагноз лишився", await pg.evaluate("studies[0].pathologies.some(p=>p.diagnosis==='Гідроцефалія')"))
            await pg.fill("#diagnosisModalSearch", "власний")
            await pg.click("#diagnosisOptions .ms-option[data-value='Мій власний діагноз'] .dx-del")
            await pg.click(".ui-dialog button >> nth=-1"); await pg.wait_for_timeout(200)
            T.check("свій діагноз теж видаляється", await pg.locator("#diagnosisOptions .ms-option[data-value='Мій власний діагноз']").count() == 0)
            await pg.fill("#diagnosisModalSearch", "гідро"); await pg.wait_for_timeout(100)
            await pg.screenshot(path="/tmp/dxmodal.png")
            await pg.click("#dxDoneBtn")
            # сортування
            await T.fill_study(pg, "CT-0010", "Бім", "2026-10-01"); await T.fill_study(pg, "CT-0002", "Сірко", "2026-11-25")
            ids = lambda: pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr')].map(t=>t.dataset.id)")
            await pg.click("#studiesTable th[data-sort=id]")
            T.check("сортування за ID ▲", await ids() == ["CT-0002", "CT-0010", "CT-0201"], await ids())
            await pg.click("#studiesTable th[data-sort=id]")
            T.check("сортування за ID ▼", await ids() == ["CT-0201", "CT-0010", "CT-0002"], await ids())
            await pg.click("#studiesTable th[data-sort=date]")
            T.check("сортування за датою (нові зверху)", await ids() == ["CT-0002", "CT-0201", "CT-0010"], await ids())
            await pg.click("#studiesTable th[data-sort=date]")
            T.check("сортування за датою (старі зверху)", await ids() == ["CT-0010", "CT-0201", "CT-0002"], await ids())
            await pg.reload(); await pg.wait_for_timeout(500)
            if await pg.is_visible("#ctSetup"): await pg.click("#ctSetupSkip")
            T.check("сортування зберігається", (await ids())[:3] == ["CT-0010", "CT-0201", "CT-0002"], await ids())
            # порода необов'язкова
            await pg.fill("[name=studyId]", "CT-0300"); await pg.fill("[name=patientName]", "Без породи")
            await pg.select_option("[name=species]", "Кіт"); await pg.fill("[name=age]", "2 р")
            await pg.select_option("[name=sex]", "Самець"); await pg.fill("[name=owner]", "Тест"); await pg.fill("[name=date]", "2026-11-20")
            await pg.evaluate("bodyPartsBuffer=['Таз'];renderBodyPartChips()")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(300)
            T.check("дослідження без породи створюється", await pg.evaluate("studies.some(s=>s.id==='CT-0300' && !s.breed)"))
            # редагування не лишає даних у формі нового дослідження
            await pg.fill("[name=owner]", "Чернетка")
            await pg.click("#studiesTable tbody tr[data-id='CT-0010'] .edit-study")
            await pg.fill("[name=age]", "11 р"); await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(300)
            fv = await pg.evaluate("[...document.forms.newStudyForm.elements].filter(e=>e.name&&e.name!=='contrastValue').map(e=>e.value).join('')")
            T.check("після збереження редагування форма порожня", fv == "" and await pg.evaluate("bodyPartsBuffer.length") == 0, fv)
            await pg.reload(); await pg.wait_for_timeout(500)
            if await pg.is_visible("#ctSetup"): await pg.click("#ctSetupSkip")
            fv = await pg.evaluate("[...document.forms.newStudyForm.elements].filter(e=>e.name&&e.name!=='contrastValue').map(e=>e.value).join('')")
            T.check("і після перезавантаження", fv == "", fv)
            await pg.screenshot(path="/tmp/dx.png", full_page=True)
            # 📄 список діагнозів у MD
            await pg.evaluate("""(()=>{const s=studies.find(x=>x.id==='CT-0010'); s.pathologies=[
              {id:'x1',shortId:'D-1',diagnosis:'Отит',location:'Ліве середнє вухо',notes:'секрет',source:'gemini'},
              {id:'x2',shortId:'D-2',diagnosis:'Дивна назва від Gemini',location:'',notes:'',source:'gemini'}]; saveStudies();})()""")
            await pg.click("#studiesTable tbody tr[data-id='CT-0010']"); await pg.click("#diagnosisSearch"); await pg.wait_for_selector("#diagnosisModal:not(.hidden)")
            async with pg.expect_download() as dl:
                await pg.click("#dxExportBtn")
            d = await dl.value; rep = open(await d.path(), encoding="utf-8").read(); open("/tmp/dx_report.md", "w", encoding="utf-8").write(rep)
            T.check("MD-файл списку діагнозів: розділи й статистика", d.suggested_filename.startswith("diagnozy-") and d.suggested_filename.endswith(".md")
                    and "| Отит | 1 | 1 | Собака (1) | ліве середнє вухо (1) |" in rep and "## Приховані лікарем (✕) (2)" in rep and "## Трапляються в дослідженнях, але немає в довіднику (1)" in rep
                    and "| Дивна назва від Gemini | 1 | 1 |" in rep and "жодного разу не використані" in rep, rep[:600])
            T.check("MD-файл: без кличок, власників, ID і приміток", "CT-0010" not in rep and "секрет" not in rep and "Чернетка" not in rep
                    and all(s not in rep for s in await pg.evaluate("studies.map(s=>s.patientName).concat(studies.map(s=>s.owner)).filter(Boolean)")))
            await pg.click("#dxCloseBtn")
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
