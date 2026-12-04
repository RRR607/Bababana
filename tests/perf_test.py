"""Швидкодія на 5 000 досліджень: таблиця частинами, «Показати ще», кеші пошуку й пацієнтів скидаються після змін."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

FILL = """(N)=>{studies.length=0; trash.length=0;
  for(let i=0;i<N;i++){studies.push({id:String(10000+i),date:'2026-'+String(1+i%12).padStart(2,'0')+'-'+String(1+i%28).padStart(2,'0'),patientName:'П'+(i%700),
    species:i%3?'Собака':'Кішка',breed:'Метис',age:'5 р',weight:'10',sex:'Самець',owner:'Власник'+(i%700),bodyParts:['Голова'],withContrast:!!(i%2),
    contrastType:'Внутрішньовенне',protocolFile:null,pathologies:i%10?[]:[{id:'a'+i,shortId:'D-1',diagnosis:'Отит',location:'ліве вухо',notes:''}]});}
  saveStudies(); renderStudiesTable();}"""
TIME = """(code)=>{const a=performance.now(); (new Function(code))(); return performance.now()-a}"""

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8114", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8114/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await pg.evaluate(FILL, 5000)
            rows = lambda: pg.locator("#studiesTable tbody tr").count()
            T.check("показано перші 200 рядків і підказку «Показано 200 з 5000»", await rows() == 200 and "Показано 200 з 5000" in await pg.inner_text("#tableMore"))
            await pg.click("#tableMore [data-more=page]")
            T.check("«Показати ще» — +200", await rows() == 400)
            await pg.fill("#searchInput", "отит"); await pg.wait_for_timeout(300)
            T.check("пошук скидає ліміт: 200 з 500 знайдених", await rows() == 200 and "з 500" in await pg.inner_text("#tableMore"))
            await pg.click("#tableMore [data-more=all]")
            T.check("«Показати всі»", await rows() == 500 and not await pg.is_visible("#tableMore"))
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(300)
            t_sel = await pg.evaluate(TIME, "selectedStudyId=studies[4321].id; renderStudiesTable(); renderDetail();")
            T.check("вибір дослідження поза першими 200 — його рядок показано окремо внизу й виділено", await pg.locator("#studiesTable tbody tr.selected").count() == 1
                    and await pg.get_attribute("#studiesTable tbody tr.selected", "data-id") == "14321" and await rows() == 202)
            t_sel2 = await pg.evaluate(TIME, "selectedStudyId=studies[10].id; renderStudiesTable(); renderDetail();")
            await pg.evaluate("(()=>{searchQuery='отит'; renderStudiesTable();})()")
            t_srch = await pg.evaluate(TIME, "searchQuery='вухо'; renderStudiesTable(); searchQuery='новоутв'; renderStudiesTable(); searchQuery='';")
            print("ms: select", round(t_sel), round(t_sel2), "search x2", round(t_srch))
            T.check("клік по дослідженню швидше за 300 мс (було ~1300 мс)", t_sel < 300 and t_sel2 < 300, [t_sel, t_sel2])
            T.check("два пошуки швидше за 200 мс (було ~700 мс)", t_srch < 200, t_srch)
            # кеші скидаються після змін
            h0 = await pg.evaluate("patientHistory(studies[0]).length")
            await pg.evaluate("(()=>{studies[0].owner='Інший власник'; saveStudies();})()")
            h1 = await pg.evaluate("patientHistory(studies[0]).length")
            T.check("після зміни власника історія пацієнта перерахована", h0 > 1 and h1 == 1, [h0, h1])
            await pg.evaluate("(()=>{studies[1].pathologies=[{id:'z',shortId:'D-1',diagnosis:'Унікальнийдіагноз',location:'',notes:''}]; saveStudies(); searchQuery='унікальнийдіагноз'; renderStudiesTable();})()")
            T.check("після зміни діагнозу пошук бачить новий текст", await rows() == 1)
            await pg.evaluate("(()=>{searchQuery='голова d-1'; renderStudiesTable();})()")
            T.check("пошук не «склеює» різні поля (кличка + діагноз)", await pg.evaluate("studies.filter(studyMatchesFilters).length") == 0)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
