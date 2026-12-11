"""📊 Статистика: плитки з числами, періоди, порівняння з попереднім періодом, згортання, без кошика."""
import asyncio, os, subprocess, sys, time, datetime
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

TODAY = datetime.date(2026, 12, 6)  # фіксована дата: «Рік» = поточний календарний рік
def d(days):
    return (TODAY - datetime.timedelta(days=days)).isoformat()

def st(id, date, species, contrast):
    return dict(id=id, date=date, patientName="П" + id, species=species, breed="", age="1", weight="", sex="Самець", owner="В" + id,
                bodyParts=["Голова"], withContrast=contrast, contrastType="Внутрішньовенне" if contrast else "", protocolFile=None, pathologies=[])

STUDIES = [st("A1", d(3), "Собака", True), st("A2", d(10), "Кішка", False), st("A3", d(20), "Кіт", True), st("A4", d(25), "Кролик", False),
           st("B1", d(45), "Собака", False), st("B2", d(50), "Собака", True),
           st("C1", d(200), "Кішка", True), st("D1", d(400), "Собака", False), st("D2", d(420), "Собака", False)]

async def tiles(pg):
    return await pg.evaluate("[...document.querySelectorAll('#statsTiles .st-kpi')].map(t=>[t.querySelector('.k').textContent, +t.querySelector('.v').textContent, t.querySelector('.s').textContent])")

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8110", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            await pg.clock.set_fixed_time(datetime.datetime(2026, 12, 6, 12, 0))
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8110/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await pg.evaluate("(a)=>{studies.length=0; a.forEach(s=>studies.push(s)); saveStudies(); renderStudiesTable();}", STUDIES)
            T.check("діапазон року: 01.01.2026 – 06.12.2026", await pg.inner_text("#statsRange") == "01.01.2026 – 06.12.2026", await pg.inner_text("#statsRange"))
            T.check("блок статистики між формою й списком", await pg.evaluate("document.getElementById('stats-section').nextElementSibling.id") == "study-list-section"
                    and await pg.evaluate("document.getElementById('stats-section').previousElementSibling.id") == "study-form-section")
            t = await tiles(pg)
            T.check("рік: журнал почали вести після початку минулого року — порівняння немає, а не захмарні відсотки",
                    [x[:2] for x in t] == [["Досліджень", 7], ["З контрастом", 4], ["Без контрасту", 3], ["Собаки", 3], ["Коти", 3]]
                    and all(x[2] == "немає даних для порівняння · журнал з 12.10.2025" for x in t), t)
            await pg.click("#statsPeriods [data-p='month']"); await pg.wait_for_timeout(100)
            t = await tiles(pg)
            T.check("місяць: лише останні 30 днів; «Кіт» і «Кішка» — коти; порівняння з попереднім місяцем",
                    [x[1] for x in t] == [4, 2, 2, 1, 2] and t[0][2] == "за попередній місяць: 2 · ▲ +2" and t[3][2] == "за попередній місяць: 2 · ▼ −1", t)
            await pg.evaluate("(()=>{for(let i=0;i<10;i++)studies.push({id:'P'+i,date:'2026-10-20',species:'Собака',bodyParts:[],pathologies:[]}); renderStats();})()")
            t2 = await tiles(pg)
            T.check("від 10 досліджень у попередньому періоді — ще й відсоток", t2[0][2] == "за попередній місяць: 12 · ▼ −8 (−67%)", t2)
            await pg.evaluate("(()=>{for(let i=0;i<10;i++)studies.pop(); renderStats();})()")
            await pg.click("#statsPeriods [data-p='all']"); await pg.wait_for_timeout(100)
            t = await tiles(pg)
            T.check("усе: без порівняння, частка від усіх", [x[1] for x in t] == [9, 4, 5, 5, 3] and t[0][2] == "усього в журналі" and t[1][2] == "44% від усіх"
                    and await pg.inner_text("#statsRange") == "увесь журнал", t)
            await pg.click("#statsPeriods [data-p='custom']"); await pg.wait_for_timeout(100)
            await pg.fill("#statsFrom", d(60)); await pg.dispatch_event("#statsFrom", "change")
            await pg.fill("#statsTo", d(40)); await pg.dispatch_event("#statsTo", "change"); await pg.wait_for_timeout(100)
            t = await tiles(pg)
            T.check("свій період: дати й порівняння з таким самим попереднім", [x[1] for x in t] == [2, 1, 1, 2, 0] and "попередній такий період" in t[0][2], t)
            await pg.screenshot(path="/tmp/stats_real.png")
            await pg.click("#statsPeriods [data-p='year']")
            await pg.click("#studiesTable tbody tr[data-id='A1'] .delete-study")
            await pg.locator(".ui-dialog input").fill("2508"); await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(300)
            T.check("видалене (у кошику) не рахується, плитки оновлюються", (await tiles(pg))[0][1] == 6)
            T.check("детальна статистика згорнута за замовчуванням, плитки на екрані", not await pg.is_visible("#statsDetails") and await pg.is_visible("#statsTiles"))
            await pg.click("#statsCollapse"); await pg.wait_for_timeout(100)
            det = await pg.evaluate("""(()=>{const d=document.getElementById('statsDetails'); return {cols: d.querySelectorAll('.cols .c').length,
                 cards: [...d.querySelectorAll('.st-card h3')].map(h=>h.firstChild.textContent),
                 sp: [...d.querySelectorAll('[data-f=species]')].map(r=>[r.dataset.v, +r.querySelector('.n').textContent])}})()""")
            T.check("розгорнуто: місяці (січ–гру поточного року = 12), вид, ділянки, топ-10; кошик не враховано",
                    await pg.is_visible("#statsDetails") and det["cols"] == 12 and det["cards"] == ["Досліджень за місяць", "Вид тварини", "Ділянки тіла", "Топ-10 діагнозів", "Навантаження за днями тижня"]
                    and det["sp"] == [["Кішка", 2], ["Собака", 2], ["Кіт", 1], ["Кролик", 1]], det)
            wd = await pg.evaluate("[...document.querySelectorAll('#statsDetails .wd-v')].map(b=>b.textContent)")
            T.check("розгорнуто: середнє навантаження за днями тижня (досл. / кількість таких днів)", wd == ["менше 1", "—", "менше 1", "менше 1", "—", "менше 1", "—"] and "Навантаження за днями тижня" in await pg.inner_text("#statsDetails"), wd)
            await pg.evaluate("(()=>{window.__keep=studies.slice(); studies.length=0; ['2026-11-30','2026-12-01','2026-12-01','2026-12-02'].forEach((d,i)=>studies.push({id:'W'+i,date:d,species:'Собака',bodyParts:[],pathologies:[]})); renderStats();})()")
            wd2 = await pg.evaluate("[...document.querySelectorAll('#statsDetails .wd-v')].map(b=>b.textContent)")
            lead = await pg.inner_text("#statsDetails .wd-lead")
            T.check("журнал почали вести недавно: дні до першого дослідження не занижують середнє", wd2 == ["≈ 1", "≈ 2", "≈ 1", "—", "—", "—", "—"] and "у вівторок: приблизно 2 за день" in lead, [wd2, lead])
            await pg.evaluate("(()=>{studies.length=0; window.__keep.forEach(s=>studies.push(s)); renderStats();})()")
            await pg.hover("#statsDetails .cols .c >> nth=-1"); await pg.wait_for_timeout(100)
            T.check("підказка при наведенні на стовпчик", await pg.is_visible("#statsDetails .cols .c:last-child .tip"))
            await pg.screenshot(path="/tmp/stats_open.png", full_page=True)
            await pg.click("#statsDetails [data-f=species][data-v='Собака']"); await pg.wait_for_timeout(200)
            ids = await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr')].map(t=>t.dataset.id)")
            T.check("клік по рядку — фільтр у списку", sorted(ids) == ["B1", "B2", "D1", "D2"] and await pg.input_value("#speciesFilter") == "Собака", ids)
            await pg.reload(); await pg.wait_for_timeout(800)
            T.check("період і розгорнутість запам'ятовуються", await pg.is_visible("#statsDetails") and await pg.evaluate("statsState().p") == "year")
            await pg.click("#statsCollapse")
            T.check("сховати деталі — плитки лишаються", not await pg.is_visible("#statsDetails") and await pg.is_visible("#statsTiles"))
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
