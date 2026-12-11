"""🧩 Реєстр типів досліджень: новий тип підключається одним registerModality — з'являється кнопка у формі,
вкладка над таблицею, позначка, приставка ID, плитка статистики, колонка аркуша; дослідження зберігається й фільтрується."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright
PORT = "8131"

async def main():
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
            T.check("реєстр: КТ, рентген, дисплазія по порядку", await pg.evaluate("MODALITY_ORDER.join()") == "ct,xray,dysplasia")
            T.check("кнопки форми й вкладки — з реєстру", await pg.evaluate("[...document.querySelectorAll('.mod-switch [data-mod]')].map(b=>b.dataset.mod).join()") == "ct,xray,dysplasia"
                    and await pg.evaluate("[...document.querySelectorAll('#modTabs [data-mt]')].map(b=>b.dataset.mt).join('|')") == "ct|xray|dysplasia|")
            T.check("невідомий modality у даних → КТ", await pg.evaluate("modalityOf({modality:'mri'})+','+modalityOf({})+','+modalityOf({modality:''})") == "ct,ct,ct")
            await pg.evaluate("""registerModality({ key:'us', dataKey:'us', prefix:'US-', name:'УЗД', title:'УЗД', switchLabel:'🔊 УЗД', tabLabel:'🔊 УЗД', badge:'US', badgeCls:'mod-us',
                 formData: function(){ return { us: { organ: 'печінка' } }; }, searchText: function(s){ return 'узд ' + ((s.us||{}).organ||''); },
                 sheetText: function(s){ return (s.us||{}).organ||''; } })""")
            T.check("новий тип: кнопка у формі й вкладка з'явились", await pg.locator(".mod-switch [data-mod=us]").count() == 1 and await pg.locator("#modTabs [data-mt=us]").count() == 1)
            await pg.click(".mod-switch [data-mod=us]")
            T.check("перемикання форми: без поля контрасту, підказка ID", await pg.evaluate("formModality") == "us"
                    and await pg.evaluate("document.forms.newStudyForm.classList.contains('no-contrast')") and await pg.get_attribute("#studyIdInput", "placeholder") == "напр. US-0001")
            for n, v in [("studyId", "15"), ("patientName", "Тест"), ("age", "3 р"), ("weight", "10"), ("owner", "Власник"), ("date", "2026-12-09")]:
                await pg.fill(f"#newStudyForm [name={n}]", v)
            await pg.select_option("#newStudyForm [name=species]", index=1); await pg.select_option("#newStudyForm [name=sex]", index=1)
            await pg.evaluate("bodyPartsBuffer = ['Черевна порожнина']; renderBodyPartChips()")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(400)
            await pg.evaluate("document.querySelectorAll('.dx-overlay .ui-ok').forEach(b=>b.click())")
            s = await pg.evaluate("JSON.parse(JSON.stringify(studies.find(x=>x.id==='15')||null))")
            T.check("збережено з modality 'us' і своїми даними, інші типи обнулено", s and s["modality"] == "us" and s["us"] == {"organ": "печінка"} and s["xray"] is None and s["dysplasia"] is None and not s["withContrast"], s)
            T.check("позначка US і приставка US-15 у таблиці", await pg.inner_text("#studiesTable tr[data-id='15'] td.c-mod") == "US" and "US-15" in await pg.inner_text("#studiesTable tr[data-id='15'] td.c-id"))
            await pg.click("#modTabs [data-mt=us]")
            T.check("вкладка нового типу фільтрує", await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(r=>r.dataset.id).join()") == "15"
                    and await pg.inner_text("#modTabs [data-mt=us] .mt-n") == "1")
            await pg.click("#modTabs [data-mt='']")
            await pg.fill("#searchInput", "печінка"); await pg.wait_for_timeout(300)
            T.check("пошук бачить дані нового типу", await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(r=>r.dataset.id).join()") == "15")
            await pg.fill("#searchInput", "")
            await pg.click("#statsPeriods [data-p=all]")
            T.check("плитка статистики нового типу", await pg.evaluate("(document.querySelector('.st-kpi[data-k=us] .v')||{}).textContent") == "1")
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
