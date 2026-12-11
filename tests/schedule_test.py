"""📅 Графік лікарів: завантаження зашифрованого графіка, оригінальні кольори, закріплені (аркуш «Кеш графіка»),
порядок із таблиці, 1/2 у рядку, два комп'ютери, робота без мережі."""
import asyncio, json, os, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
import make_schedule
from playwright.async_api import async_playwright

ENC = make_schedule.make()
XLSX = "/tmp/xlsxlib/package/dist/xlsx.full.min.js"
SCHED_URL = "https://gbal7848.github.io/schedule/"
TODAY = "new Date(2026, 11, 6, 12, 0)"


async def main():
    tmp = tempfile.mkdtemp(prefix="ctsched-")
    mock = subprocess.Popen([sys.executable, os.path.join(T.HERE, "mock_google.py"), str(T.MOCK_PORT)])
    web = subprocess.Popen([sys.executable, "-m", "http.server", str(T.SITE_PORT), "-d", T.SITE, "--bind", "127.0.0.1"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    fetches = []
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            errors = []

            async def new_pc():
                ctx = await b.new_context(viewport={"width": 1440, "height": 950}, timezone_id="Europe/Kyiv")
                await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
                await ctx.route("https://cdnjs.cloudflare.com/ajax/libs/xlsx/**", lambda r: r.fulfill(path=XLSX, content_type="application/javascript"))
                async def enc(r):
                    fetches.append(r.request.url)
                    await r.fulfill(body=ENC, content_type="application/octet-stream", headers={"Access-Control-Allow-Origin": "*", "Last-Modified": "Sat, 05 Dec 2026 16:40:00 GMT"})
                await ctx.route(SCHED_URL + "schedule.enc*", enc)
                await ctx.route(SCHED_URL + "rules.json*", lambda r: r.fulfill(status=404, body="", headers={"Access-Control-Allow-Origin": "*"}))
                await ctx.add_init_script(T.INIT)
                pg = await ctx.new_page()
                await pg.clock.set_fixed_time(time.mktime((2026, 12, 6, 12, 0, 0, 0, 0, -1)))
                pg.on("pageerror", lambda e: errors.append(str(e)))
                return ctx, pg

            async def login(pg):
                await pg.goto(T.ORIGIN + "/"); await pg.wait_for_selector("#ctSetup")
                web_json = os.path.join(tmp, "client_secret_web.json")
                json.dump({"web": {"client_id": T.CLIENT_ID, "javascript_origins": [T.ORIGIN]}}, open(web_json, "w"))
                await pg.set_input_files("#ctKeyFile", web_json); await pg.wait_for_timeout(300)
                await pg.uncheck("#ctRemember")
                return await T.save(pg, "#ctSetupGo")

            def tab():
                st = T.mock_state()
                return next(iter(st["sheets"].values())).get("Кеш графіка")

            async def cards(pg):
                return await pg.evaluate("[...document.querySelectorAll('#schedBody .sc-card')].map(c=>c.querySelector('b').textContent)")

            async def cell(pg, i, day):
                return await pg.evaluate(f"""(()=>{{const c=[...document.querySelectorAll('#schedBody .sc-card')][{i}];
                    const x=[...c.querySelectorAll('.sc-c:not(.sc-e)')].find(e=>e.textContent==='{day}');
                    return [getComputedStyle(x).backgroundColor, x.dataset.tip, x.className]}})()""")

            async def wait_synced(pg):
                await pg.wait_for_function("window.CTSchedPins && !CTSchedPins.dirty()", timeout=15000)
                await pg.wait_for_timeout(300)

            ctx_a, pa = await new_pc()
            T.check("ПК-А підключено до Google", "Збережено в Google" in await login(pa))
            T.check("кнопка «📅 Графік» у шапці; «Додати протокол» лишається одразу після «Зберегти»",
                    await pa.is_visible("#scheduleBtn") and await pa.evaluate("document.getElementById('ctSaveBtn').nextElementSibling.id") == "importProtocolBtn")
            T.check("до відкриття панелі графік не завантажується", not fetches)

            await pa.click("#scheduleBtn")
            await pa.wait_for_selector(".ui-dialog input[type=password]")
            T.check("панель відкрита, просить пароль графіка", await pa.is_visible("#schedDrawer") and "Пароль графіка" in await pa.inner_text(".ui-dialog h3"))
            await pa.fill(".ui-dialog input", "wrong"); await pa.click(".ui-dialog .ui-ok")
            await pa.wait_for_function("document.querySelector('.ui-dialog .ui-msg') && document.querySelector('.ui-dialog .ui-msg').textContent.includes('Невірний')", timeout=20000)
            T.check("невірний пароль — просить ще раз", True)
            await pa.fill(".ui-dialog input", make_schedule.PASSWORD); await pa.click(".ui-dialog .ui-ok")
            await pa.wait_for_function("CTStore.get('scheduleData') && CTStore.get('scheduleData').months", timeout=20000)
            await pa.wait_for_timeout(200)
            T.check("видно, коли графік оновлено (дата файлу на сайті графіка) і коли перевірено", "Графік оновлено: 05.12.2026 о 18:40" in await pa.inner_text("#schedUpd") and "перевірено" in await pa.inner_text("#schedUpd"))
            T.check("графік завантажено й розшифровано; пароль збережено в браузері",
                    await pa.evaluate("localStorage[CT_KEYS.schedulePass]") == make_schedule.PASSWORD and fetches and fetches[0].startswith(SCHED_URL + "schedule.enc?t="))
            T.check("за замовчуванням: поточний місяць, 1 графік у рядку, порожній стан",
                    await pa.inner_text("#schedMonth") == "Грудень 2026" and not await pa.evaluate("document.getElementById('schedDrawer').classList.contains('two')")
                    and "Немає закріплених" in await pa.inner_text("#schedBody"))
            T.check("немає фільтрів день/ніч/Триніті", not await pa.evaluate("/Триніті|Нічна|Денна/.test(document.getElementById('schedDrawer').innerText)"))

            await pa.click("#schedAddBtn"); await pa.wait_for_selector("#schedPick input")
            names = await pa.evaluate("[...document.querySelectorAll('#schedPick .sp-row')].map(r=>r.dataset.name)")
            T.check("«＋ Лікар»: усі лікарі з усіх аркушів, за абеткою, без дублів", names == ["Альошина В.С.", "Коваль О.", "Мельник І.", "Семенець А."], names)
            await pa.fill("#schedPick input", "сем")
            T.check("пошук фільтрує", await pa.evaluate("[...document.querySelectorAll('#schedPick .sp-row')].map(r=>r.dataset.name)") == ["Семенець А."])
            await pa.click("#schedPick .sp-row[data-name='Семенець А.'] .sc-pin")
            await pa.fill("#schedPick input", "")
            await pa.click("#schedPick .sp-row[data-name='Альошина В.С.'] .sc-pin")
            await pa.click("#schedPick .sp-row[data-name='Коваль О.'] .sc-pin")
            T.check("закріплені позначені в пошуку", "закріплено" in await pa.inner_text("#schedPick .sp-row[data-name='Коваль О.']"))
            await pa.keyboard.press("Escape")
            T.check("Esc закриває пошук, панель лишається", not await pa.is_visible("#schedPick") and await pa.is_visible("#schedDrawer"))
            T.check("картки в порядку закріплення", await cards(pa) == ["Семенець А.", "Альошина В.С.", "Коваль О."], await cards(pa))

            c1 = await cell(pa, 1, 1); c4 = await cell(pa, 1, 4); c5 = await cell(pa, 1, 5); c2 = await cell(pa, 1, 2)
            T.check("оригінальні кольори з файлу (зелений, жовтий, фіолетовий з іншого аркуша, чорний)",
                    c1[0] == "rgb(146, 208, 80)" and c4[0] == "rgb(255, 255, 0)" and c5[0] == "rgb(112, 48, 160)" and c2[0] == "rgb(0, 0, 0)", [c1, c4, c5, c2])
            T.check("день із першого аркуша не перезаписано другим; текст комірки в підказці", "ніч" in c2[1] and "txt" in c2[2], c2)
            subs = await pa.evaluate("[...document.querySelectorAll('#schedBody .sc-sub')].map(s=>s.textContent)")
            T.check("лічильник змін (конференція і відпустка не рахуються), відпустка, аркуші",
                    subs[0].startswith("змін: 1 · відпустка 22–31.12") and subs[1].startswith("змін: 4 ·") and "ТРІНІТІ 2026" in subs[1], subs)
            await pa.hover("#schedBody .sc-card[data-i='1'] .sc-c[data-day='10']"); await pa.wait_for_timeout(150)
            tipt = await pa.evaluate("[document.getElementById('schedTip').hidden, document.getElementById('schedTip').innerText]")
            T.check("наведення на комірку — підказка з текстом комірки", not tipt[0] and "10 грудня" in tipt[1] and "конф" in tipt[1], tipt)
            await pa.screenshot(path="/tmp/sched_tip.png", clip={"x": 1040, "y": 380, "width": 400, "height": 260})
            await pa.hover("#schedBody .sc-card[data-i='1'] .sc-c[data-day='3']"); await pa.wait_for_timeout(100)
            T.check("комірка без тексту — без підказки", await pa.evaluate("document.getElementById('schedTip').hidden"))
            T.check("сьогодні (6 грудня) виділено", "today" in (await cell(pa, 0, 6))[2])
            d22 = await cell(pa, 0, 22)
            T.check("відпустка — оригінальний сірий з файлу", d22[0] == "rgb(191, 191, 191)", d22)

            await wait_synced(pa)
            t = tab()
            T.check("аркуш «Кеш графіка»: Порядок | Лікар | Закріплено — без «Комп'ютер»", t and t[0] == ["Порядок", "Лікар", "Закріплено"], t and t[0])
            T.check("закріплені записано в таблицю по порядку", [r[1] for r in t[1:] if len(r) > 1 and r[1]] == ["Семенець А.", "Альошина В.С.", "Коваль О."], t)

            # порядок — з колонки «Порядок» у таблиці (кнопок порядку на картках немає)
            T.check("на картці лише 📌, без ◀ ▶ і ⋮⋮", await pa.evaluate("[...document.querySelectorAll('#schedBody .sc-card')[0].querySelectorAll('button')].map(b=>b.dataset.act)") == ["unpin"]
                    and not await pa.query_selector("#schedBody .sc-grip, #schedBody [draggable]"))
            await pa.evaluate("""__ctSync.getToken(false).then(t=>__ctSync.G.write(t, __ctSync.S.meta.ss, "'Кеш графіка'!A2:C4", [[3,'Семенець А.','x'],[2,'Альошина В.С.','x'],[1,'Коваль О.','x']]))""")
            await pa.click("#schedCloseBtn"); await pa.click("#scheduleBtn"); await pa.wait_for_timeout(1500)
            T.check("порядок змінено в таблиці → картки при відкритті в новому порядку", await cards(pa) == ["Коваль О.", "Альошина В.С.", "Семенець А."], await cards(pa))
            await pa.click("#schedAddBtn"); await pa.click("#schedPick .sp-row[data-name='Мельник І.'] .sc-pin"); await pa.keyboard.press("Escape")
            T.check("новий закріплений — у кінці", (await cards(pa))[-1] == "Мельник І.")
            await pa.click(".sched-seg [data-cols='2']"); await pa.mouse.move(10, 10); await pa.wait_for_timeout(200)
            await pa.screenshot(path="/tmp/sched_today.png", clip={"x": 800, "y": 0, "width": 640, "height": 700})
            await pa.click(".sched-seg [data-cols='1']")
            await wait_synced(pa)
            t = tab()
            T.check("таблиця: порядок перенумеровано 1..4", [r[:2] for r in t[1:] if len(r) > 1 and r[1]] == [[1, "Коваль О."], [2, "Альошина В.С."], [3, "Семенець А."], [4, "Мельник І."]], t)
            await pa.click("#schedBody .sc-card[data-i='3'] [data-act=unpin]")
            await wait_synced(pa)

            # місяці, 1/2 у рядку
            await pa.click("#schedDrawer [data-step='-1']")
            T.check("листопад: дані листопада, у кого їх немає — пояснення",
                    await pa.inner_text("#schedMonth") == "Листопад 2026" and (await cell(pa, 1, 3))[0] == "rgb(146, 208, 80)"
                    and "немає в графіку" in await pa.inner_text("#schedBody .sc-card[data-i='0'] .sc-sub"))
            await pa.click("#schedTodayBtn")
            T.check("«Сьогодні» повертає до поточного місяця", await pa.inner_text("#schedMonth") == "Грудень 2026")
            w1 = await pa.evaluate("document.getElementById('schedDrawer').offsetWidth")
            await pa.click(".sched-seg [data-cols='2']")
            info = await pa.evaluate("""(()=>{const c=[...document.querySelectorAll('#schedBody .sc-card')].map(x=>x.getBoundingClientRect());
                return {w: document.getElementById('schedDrawer').offsetWidth, sameRow: Math.abs(c[0].top-c[1].top)<2, arrows: 1}})()""")
            T.check("2 у рядку: ширша панель, дві картки поруч", info["w"] > w1 and info["sameRow"], [w1, info])
            await pa.screenshot(path="/tmp/sched_two.png")
            await pa.reload(); await pa.wait_for_timeout(800)
            await pa.click("#scheduleBtn"); await pa.wait_for_timeout(600)
            T.check("вибір «2 у рядку» запам'ятовується; пароль не питає вдруге",
                    await pa.evaluate("document.getElementById('schedDrawer').classList.contains('two')") and not await pa.is_visible(".ui-dialog"))
            await pa.click(".sched-seg [data-cols='1']")
            await pa.screenshot(path="/tmp/sched_one.png")
            n_f = len(fetches)
            await pa.click("#schedCloseBtn"); await pa.click("#scheduleBtn"); await pa.wait_for_timeout(600)
            T.check("при кожному відкритті перевіряє свіжий файл (без кешу браузера)", len(fetches) == n_f + 1)

            # без мережі — останній завантажений графік
            await ctx_a.set_offline(True)
            await pa.click("#schedCloseBtn"); await pa.click("#scheduleBtn"); await pa.wait_for_timeout(600)
            T.check("без мережі: показує збережений графік без помилки",
                    len(await cards(pa)) == 3 and (await cell(pa, 1, 1))[0] == "rgb(146, 208, 80)" and not await pa.is_visible("#schedMsg"))
            await ctx_a.set_offline(False)

            # ПК-Б: ті самі закріплені з Google
            ctx_b, pb = await new_pc()
            T.check("ПК-Б підключено", "Збережено в Google" in await login(pb))
            T.check("ПК-Б: закріплені взято з таблиці під час «Зберегти»",
                    [x["name"] for x in await pb.evaluate("CTSchedPins.list()")] == ["Коваль О.", "Альошина В.С.", "Семенець А."])
            await pb.click("#scheduleBtn")
            await pb.wait_for_selector(".ui-dialog input[type=password]")
            await pb.fill(".ui-dialog input", make_schedule.PASSWORD); await pb.click(".ui-dialog .ui-ok")
            await pb.wait_for_function("document.querySelectorAll('#schedBody .sc-grid').length===3", timeout=20000)
            T.check("ПК-Б: ті самі календарі в тому самому порядку", await cards(pb) == ["Коваль О.", "Альошина В.С.", "Семенець А."])
            await pb.click("#schedBody .sc-card[data-i='0'] [data-act=unpin]")
            await wait_synced(pb)
            T.check("відкріплення на ПК-Б записано в таблицю", [r[1] for r in tab()[1:] if len(r) > 1 and r[1]] == ["Альошина В.С.", "Семенець А."], tab())
            await pa.click("#schedCloseBtn"); await pa.click("#scheduleBtn"); await pa.wait_for_timeout(1500)
            T.check("ПК-А: при відкритті панелі підтягнув зміну з таблиці", await cards(pa) == ["Альошина В.С.", "Семенець А."], await cards(pa))
            T.check("без помилок JS", not errors, errors)
    finally:
        web.terminate(); mock.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
