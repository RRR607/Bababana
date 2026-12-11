"""Лікар і час створення з DOCX; перевірка пропущених ID серед 10 найближчих."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
import make_fixtures
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))

def st(id, date="2026-11-20"):
    return dict(id=id, date=date, patientName="П" + id, species="Собака", breed="", age="1", weight="", sex="Самець", owner="В" + id,
                bodyParts=["Голова"], withContrast=False, contrastType="", protocolFile=None, pathologies=[])

async def main():
    make_fixtures.make()
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8111", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000}, timezone_id="Europe/Kyiv")
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8111/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            # ── лікар і час створення з протоколу ──
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx"))
            await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            T.check("з протоколу: лікар і дата заповнення з підпису наприкінці (а не з властивостей файлу)",
                    await pg.input_value("[name=doctor]") == "Тестова Т.Т." and await pg.input_value("[name=protocolCreated]") == "2026-11-15",
                    [await pg.input_value("[name=doctor]"), await pg.input_value("[name=protocolCreated]")])
            await pg.screenshot(path="/tmp/form_doctor.png", clip={"x":0,"y":60,"width":1440,"height":420})
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(400)
            s = await pg.evaluate("(()=>{const s=studies.find(x=>x.id==='33564732-2393'); return [s.doctor, s.protocolCreated]})()")
            T.check("збережено в досліджені", s == ["Тестова Т.Т.", "2026-11-15"], s)
            det = " ".join((await pg.inner_text("#studyDetails .grp-owner")).split())
            T.check("у деталях: «Лікар» і «Протокол створено»", "Лікар Тестова Т.Т." in det and "Дата заповнення 15.11.2026" in det, det)
            T.check("пошук за лікарем", await pg.evaluate("(()=>{searchQuery='тестова т.т.'; return studies.filter(studyMatchesFilters).length})()") == 1)
            await pg.evaluate("searchQuery=''")
            T.check("лікар — у підказках поля", await pg.evaluate("[...document.querySelectorAll('#doctorList option')].map(o=>o.value)") == ["Тестова Т.Т."])
            # ── пропущені ID ──
            await pg.evaluate("(a)=>{a.forEach(s=>studies.push(s)); saveStudies(); renderStudiesTable();}",
                              [st(str(n)) for n in [2380, 2381, 2382, 2383, 2385, 2386, 2387, 2389, 2391]])
            await T.fill_study(pg, "2392", "Нова", "2026-11-27"); await pg.wait_for_timeout(300)
            ban = " ".join((await pg.inner_text("#idGapBanner")).split())
            T.check("після додавання 2392: пропуски серед 10 найближчих — 2384, 2388, 2390", await pg.is_visible("#idGapBanner")
                    and "2392" in ban and "2384, 2388, 2390" in ban, ban)
            await T.fill_study(pg, "2390", "Знайдене", "2026-11-26"); await pg.wait_for_timeout(300)
            ban = " ".join((await pg.inner_text("#idGapBanner")).split())
            T.check("додали 2390 — у банері лишились 2384, 2388", "2384, 2388" in ban and "2390," not in ban, ban)
            await pg.click("#idGapBanner .idgap-ignore"); await pg.wait_for_timeout(100)
            T.check("«Не нагадувати» — банер зник", not await pg.is_visible("#idGapBanner"))
            await T.fill_study(pg, "2393", "Наступна", "2026-11-28"); await pg.wait_for_timeout(300)
            T.check("проігноровані номери більше не показуються", not await pg.is_visible("#idGapBanner"), await pg.inner_text("#idGapBanner"))
            await T.fill_study(pg, "2933", "Помилка", "2026-11-28"); await pg.wait_for_timeout(300)
            ban = " ".join((await pg.inner_text("#idGapBanner")).split())
            T.check("ID далеко від інших — підказка про можливу помилку", "2933" in ban and "далеко" in ban and "2393" in ban, ban)
            await pg.click("#idGapBanner .idgap-close")
            await pg.evaluate("(a)=>{a.forEach(s=>studies.push(s)); saveStudies(); renderStudiesTable();}", [st("CT-0101"), st("CT-0102"), st("CT-0104")])
            await T.fill_study(pg, "CT-0105", "Префікс", "2026-11-28"); await pg.wait_for_timeout(300)
            ban = " ".join((await pg.inner_text("#idGapBanner")).split())
            T.check("префікс і нулі: пропущено CT-0103", "CT-0103" in ban, ban)
            await pg.screenshot(path="/tmp/idgap.png")
            sig = await pg.evaluate("""parseSignature(['Рекомендовано: консультація лікаря-хірурга.', 'Порівняно з дослідженням від 15.10.2026 динаміка негативна, ' + 'текст '.repeat(30),
                                        '28.11.2026 Лікар вет. медицини Альошина В.С.'])""")
            T.check("підпис у рядку таблиці «дата Лікар …»; «консультація лікаря» і дати в тексті не плутаються", sig == {"doctor": "Альошина В.С.", "date": "2026-11-28"}, sig)
            sig2 = await pg.evaluate("parseSignature(['Лікар-рентгенолог: Іваненко О.О.', '01.12.2026 р.'])")
            T.check("інші варіанти підпису", sig2 == {"doctor": "Іваненко О.О.", "date": "2026-12-01"}, sig2)
            dts = await pg.evaluate("""['20 01.2026','20.01 2026','20. 01. 2026','20,01,2026','20/01/26','20.01.2026','2026-01-20','20 січня 2026','Дата: 20 01.2026 р.','31 13 2026','132 01.2026']
                                        .map(mapDate)""")
            T.check("дата з пропущеною чи помилковою крапкою: «20 01.2026», «20.01 2026», «20. 01. 2026», «20,01,2026»…",
                    dts == ["2026-01-20"] * 9 + ["", ""], dts)
            sg = await pg.evaluate("parseSignature(['20 01.2026 Лікар вет. медицини Альошина В.С.'])")
            T.check("підпис із датою без крапки", sg == {"doctor": "Альошина В.С.", "date": "2026-01-20"}, sg)
            docs = await pg.evaluate("""[
                'Лікар вет. медицини Альошина В.С.', 'Лікар вет. медицини: Альошина В. С. ____________', 'Лікар ветеринарної медицини-рентгенолог Альошина В.С. (підпис)',
                'Лікар вет.медицини КТ Альошина В.С. /підпис/', 'Лікар вет. медицини В.С. Альошина', 'Лiкар вет. медицини Aльошина B.C.',
                'Лікар вет. медицини Альошина В.С. М.П.', 'Лікар-рентгенолог Семенець Андрій', 'Лікар вет. медицини *Альошина* В.С.',
                'Лікар вет. медицини Альошина-Коваль В.С.'
              ].map(l=>parseSignature(['28.11.2026 ' + l]).doctor)""")
            T.check("лікар із зайвими словами й символами: посада, «КТ», підпис, М.П., _ / * ( ), пробіли в ініціалах, латинські двійники",
                    docs == ["Альошина В.С."] * 7 + ["Семенець Андрій", "Альошина В.С.", "Альошина-Коваль В.С."], docs)
            await pg.evaluate("(()=>{studies[0].doctor='Альошина В. С.'; saveStudies();})()")
            same = await pg.evaluate("parseSignature(['Лікар вет. медицини Альошина В.С.']).doctor")
            T.check("той самий лікар уже в журналі — береться його написання (без дублів у списку)", same == "Альошина В. С.", same)
            gap = await pg.evaluate("checkIdGaps('X-5')")
            T.check("перше дослідження з новим префіксом — без попереджень", gap is None, gap)
            # ☰ → «🔢 Пропущені номери» — усі прогалини журналу
            await pg.evaluate("""(()=>{studies.length=0; trash.length=0; localStorage.removeItem(IDGAP_IGNORE_KEY);
              [['2384','2026-11-12'],['2386','2026-11-12'],['2390','2026-11-14'],['2394','2026-11-15'],['2395','2026-11-16'],['3001','2026-12-01'],['CT-0007','2026-11-01'],['CT-0009','2026-11-02']]
                .forEach(([id,d],i)=>studies.push({id,date:d,patientName:'Т'+i,species:'Собака',bodyParts:[],pathologies:[]}));
              trash.push({id:'2392',date:'2026-11-14',patientName:'Кошик',species:'Кіт',bodyParts:[],pathologies:[],deletedAt:new Date().toISOString()});
              renderStudiesTable();})()""")
            await pg.click("#appMenuBtn")
            T.check("у меню ☰ — «🔢 Пропущені номери» з лічильником", "Пропущені номери" in await pg.inner_text("#idGapsBtn") and "⚠ 7" in await pg.inner_text("#idGapsBtn"), await pg.inner_text("#idGapsBtn"))
            await pg.click("#idGapsBtn"); await pg.wait_for_selector(".idgaps-dialog")
            rows = await pg.evaluate("[...document.querySelectorAll('.idgaps-dialog tbody tr:not(.ig-jump) .ig-id')].map(t=>t.textContent)")
            T.check("пропуски по всьому журналу (кошик — зайнятий номер), свіжіші зверху, з префіксом і нулями",
                    rows == ["2393", "2391", "2387–23893 номери", "2385", "CT-0008"], rows)
            T.check("великий розрив — окремим рядком, не пропуск", "2395 → 3001" in await pg.inner_text(".idgaps-dialog .ig-jump"))
            T.check("кнопок «Додати» немає, є «Не пропуск»", await pg.locator(".idgaps-dialog .ig-skip").count() == 5 and "Додати" not in await pg.inner_text(".idgaps-dialog"))
            await pg.click(".idgaps-dialog tbody tr:not(.ig-jump) >> nth=3 >> .ig-skip")
            T.check("«Не пропуск» прибирає рядок і запам'ятовується", "2385" not in await pg.inner_text(".idgaps-dialog tbody") and "Позначено «не пропуск»: 1" in await pg.inner_text(".idgaps-dialog"))
            await pg.click(".idgaps-dialog .ig-show")
            T.check("«повернути всі»", "2385" in await pg.inner_text(".idgaps-dialog tbody"))
            await pg.click(".idgaps-dialog .ig-skipj")
            T.check("розрив можна сховати", await pg.locator(".idgaps-dialog .ig-jump").count() == 0)
            await pg.keyboard.press("Escape")
            T.check("Esc закриває", await pg.locator(".idgaps-dialog").count() == 0)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
