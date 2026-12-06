"""Кнопка ⟳: запити повз кеш, перезавантаження, дані зберігаються, мітка зникає з адреси."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8108", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            reqs = []
            async def onreq(r):
                h = await r.all_headers()
                reqs.append((r.url, h.get("cache-control", ""), h.get("pragma", "")))
            pg.on("request", lambda r: asyncio.ensure_future(onreq(r)))
            await pg.goto("http://127.0.0.1:8108/?x=1#top"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await T.fill_study(pg, "CT-0700", "Рекс", "2026-11-20")
            T.check("«⟳ Оновити сторінку» в меню ☰", await pg.evaluate("!!document.querySelector('#appMenu #hardReloadBtn')"))
            reqs.clear()
            async with pg.expect_navigation():
                await pg.click("#appMenuBtn"); await pg.click("#hardReloadBtn")
            await pg.wait_for_timeout(800)
            urls = [u for u, _, _ in reqs]
            nav = next(i for i, u in enumerate(urls) if "&r=" in u)
            before = urls[:nav]
            T.check("перед перезавантаженням сторінку, усі скрипти й стилі запитано заново (cache: reload)",
                    "http://127.0.0.1:8108/" in before and all(any(f in u for u in before) for f in ["js/store.js", "js/sync/core.js", "js/sync/ui.js", "js/app.js", "js/gemini/config.js", "js/gemini/learning-report.js", "css/app.css"]), before)
            T.check("сторінка перезавантажилась із міткою, і її прибрано з адреси", pg.url == "http://127.0.0.1:8108/?x=1#top", pg.url)
            T.check("дані на місці після оновлення", await pg.evaluate("studies.map(s=>s.id)") == ["CT-0700"])
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
