"""☰ Шапка: лише щоденні дії на виду, решта — в меню; «Зберегти» зі станом синхронізації; кошик у шапці."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8142", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8142/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            vis = await pg.evaluate("[...document.querySelectorAll('.toolbar > button, .toolbar > .app-menu-wrap > button')].filter(b=>b.offsetParent).map(b=>b.id)")
            T.check("у шапці на виду: Зберегти, Додати протокол, Графік, Кошик, ☰", vis == ["ctSaveBtn", "importProtocolBtn", "scheduleBtn", "trashBtn", "appMenuBtn"], vis)
            T.check("шапка в один рядок", await pg.evaluate("document.querySelector('.toolbar').offsetHeight") < 50)
            T.check("меню сховане", not await pg.is_visible("#appMenu"))
            await pg.click("#appMenuBtn")
            items = await pg.evaluate("[...document.querySelectorAll('#appMenu .am-item')].map(b=>b.id)")
            T.check("в меню: Gemini, Telegram, Google, пароль, пропущені номери, діагнози .md, експорт журналу, оновити", items == ["geminiBtn", "telegramBtn", "ctGoogleBtn", "changePasswordBtn", "idGapsBtn", "menuDxExport", "menuTransfer", "hardReloadBtn"], items)
            T.check("статуси сервісів у меню", "не налаштовано" in await pg.inner_text("#ctGoogleBtn") and "не налаштовано" in await pg.inner_text("#geminiBtn")
                    and await pg.get_attribute("#appMenuBtn", "aria-expanded") == "true")
            await pg.keyboard.press("ArrowDown")
            T.check("стрілки рухають фокус по меню", await pg.evaluate("document.activeElement.id") == "telegramBtn")
            await pg.keyboard.press("Escape")
            T.check("Esc закриває меню", not await pg.is_visible("#appMenu"))
            await pg.click("#appMenuBtn"); await pg.mouse.click(200, 400)
            T.check("клік поза меню закриває", not await pg.is_visible("#appMenu"))
            await pg.click("#appMenuBtn"); await pg.click("#telegramBtn"); await pg.wait_for_selector(".tg-dialog")
            T.check("пункт відкриває своє вікно, меню ховається", not await pg.is_visible("#appMenu"))
            await pg.keyboard.press("Escape"); await pg.evaluate("document.querySelectorAll('.dx-overlay').forEach(x=>x.remove())")
            await pg.evaluate("moveToTrash && (studies.push({id:'X1',date:'2026-12-01',patientName:'Рекс',species:'Собака',owner:'О',bodyParts:['Голова'],pathologies:[]}), moveToTrash('X1'), saveStudies(), renderStudiesTable())")
            T.check("кошик у шапці з кількістю", "Кошик · 1" in await pg.inner_text("#trashBtn"), await pg.inner_text("#trashBtn"))
            await pg.click("#trashBtn"); await pg.wait_for_selector(".trash-dialog")
            T.check("кошик відкривається з шапки", True)
            await pg.set_viewport_size({"width": 420, "height": 800}); await pg.wait_for_timeout(200)
            await pg.screenshot(path="/tmp/menu_mobile.png")
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
