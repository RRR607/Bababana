"""🔄 version.json: перевірка цілісності файлів після оновлення і банер «нова версія»."""
import asyncio, json, os, shutil, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

async def main():
    site = tempfile.mkdtemp() + "/site"
    shutil.copytree(T.SITE, site, ignore=shutil.ignore_patterns("tests", ".git", "target"))
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8109", "-d", site, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1280, "height": 860})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8109/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            ver = await pg.evaluate("CT_VERSION")
            m = json.load(open(site + "/version.json"))
            T.check("version.json відповідає index.html і містить усі скрипти", m["version"] == ver and len(m["files"]) >= 40 and "js/version.js" in m["files"], (ver, len(m["files"])))
            await pg.wait_for_function("localStorage['ct.version.ok']", timeout=15000)
            T.check("усі файли цілі → позначено як перевірено, смуг немає", await pg.evaluate("localStorage['ct.version.ok']===CT_VERSION && !document.querySelector('.ver-bar')"))
            T.check("без помилок JS до імітації збою", not errs, errs)
            # імітуємо невдале завантаження на GitHub: порожній файл і пошкоджений
            open(site + "/js/trash.js", "w").close()
            with open(site + "/css/app.css", "a") as f: f.write("/* x */")
            await pg.evaluate("localStorage.removeItem('ct.version.ok'); void CTVersion.check(true)")
            await pg.wait_for_selector("#verBad", timeout=15000)
            txt = await pg.inner_text("#verBad")
            T.check("показує, які файли не завантажились", "js/trash.js" in txt and "css/app.css" in txt and "js/app.js" not in txt, txt)
            T.check("не позначено як перевірено", await pg.evaluate("!localStorage['ct.version.ok']"))
            # вийшла нова версія
            m["version"] = "2099-01-01a"; json.dump(m, open(site + "/version.json", "w"))
            await pg.evaluate("void CTVersion.check(false)")
            await pg.wait_for_selector("#verNew", timeout=10000)
            T.check("банер «Вийшла нова версія» з кнопкою «Оновити»", "нова версія" in await pg.inner_text("#verNew"))
            async with pg.expect_navigation():
                await pg.click("#verNew .ver-go")
            T.check("«Оновити» перезавантажує сторінку", await pg.evaluate("!!window.CT_VERSION"))
            # без version.json (офлайн / ще не завантажено) — нічого не показуємо
            os.remove(site + "/version.json")
            await pg.evaluate("document.querySelectorAll('.ver-bar').forEach(e=>e.remove()); void CTVersion.check(true)")
            await pg.wait_for_timeout(1500)
            T.check("без version.json — тиша", await pg.evaluate("!document.querySelector('.ver-bar')"))
    finally:
        web.terminate(); shutil.rmtree(os.path.dirname(site), ignore_errors=True)
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
