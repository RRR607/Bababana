"""Один формат дат (ДД.ММ.РРРР) і ⚙ Колонки: приховування, запам'ятовування, «Усі», «Як спочатку»."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

async def visible_heads(pg):
    return await pg.evaluate("[...document.querySelectorAll('#studiesTable thead th')].filter(th=>getComputedStyle(th).display!=='none').map(th=>th.textContent.replace(/[↕↑↓]/g,'').trim())")

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8113", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.add_init_script("document.addEventListener('DOMContentLoaded',()=>{const st=document.createElement('style');st.textContent='#ctPill{display:none!important}';document.head.appendChild(st)})")
            await pg.goto("http://127.0.0.1:8113/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await T.fill_study(pg, "CT-0700", "Рекс", "2026-11-27")
            await pg.evaluate("(()=>{const s=studies.find(x=>x.id==='CT-0700'); s.doctor='Альошина В.С.'; saveStudies(); renderStudiesTable();})()")
            T.check("у таблиці дата ДД.ММ.РРРР", await pg.inner_text("#studiesTable tbody tr[data-id='CT-0700'] .c-date") == "27.11.2026")
            await pg.click("#studiesTable tbody tr[data-id='CT-0700']"); await pg.wait_for_timeout(100)
            T.check("у деталях — той самий формат", "27.11.2026" in await pg.inner_text("#studyDetails .grp-owner"))
            await pg.fill("#searchInput", "27.11.2026"); await pg.wait_for_timeout(200)
            T.check("пошук за датою у форматі ДД.ММ.РРРР", await pg.locator("#studiesTable tbody tr").count() == 1)
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(200)
            T.check("стать і лікар за замовчуванням сховані", await visible_heads(pg) ==
                    ["ID", "Тип", "Дата", "Кличка", "Вид", "Порода", "Вік", "Вага, кг", "Власник", "Ділянки тіла", "Контраст", "Діагнози", "Дії"], await visible_heads(pg))
            await pg.click("#colsBtn")
            T.check("вікно ⚙ Колонки відкрито", await pg.is_visible("#colsPop"))
            await pg.screenshot(path="/tmp/cols.png")
            for k in ["weight", "breed", "actions"]: await pg.click(f"#colsPop input[data-col={k}]")
            await pg.click("#colsPop input[data-col=doctor]"); await pg.wait_for_timeout(100)
            h = await visible_heads(pg)
            T.check("сховано вагу, породу, дії; показано лікаря", h == ["ID", "Тип", "Дата", "Кличка", "Вид", "Вік", "Власник", "Лікар", "Ділянки тіла", "Контраст", "Діагнози"], h)
            T.check("клітинки рядка сховано разом із заголовком", not await pg.is_visible("#studiesTable tbody tr[data-id='CT-0700'] .c-weight")
                    and await pg.inner_text("#studiesTable tbody tr[data-id='CT-0700'] .c-doctor") == "Альошина В.С.")
            await pg.click("body", position={"x": 5, "y": 900})
            T.check("клік поза вікном закриває його", not await pg.is_visible("#colsPop"))
            await pg.reload(); await pg.wait_for_timeout(800)
            T.check("вибір колонок запам'ятовується", await visible_heads(pg) == h)
            await pg.click("#colsBtn"); await pg.click("#colsPop [data-cols=all]"); await pg.wait_for_timeout(100)
            T.check("«Усі» показує всі колонки", len(await visible_heads(pg)) == 15)
            await pg.click("#colsPop [data-cols=default]"); await pg.wait_for_timeout(100)
            T.check("«Як спочатку» — знову без статі й лікаря", len(await visible_heads(pg)) == 13 and "Стать" not in await visible_heads(pg))
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
