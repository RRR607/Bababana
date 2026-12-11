"""Картка тварини: історія пацієнта в деталях, мітка в таблиці, фільтр, «той самий / ні», історія для Gemini."""
import asyncio, json, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright


def st(id, date, name, owner, parts, dx, contrast=False, age="", weight="", species="Собака"):
    return dict(id=id, date=date, patientName=name, species=species, breed="Лабрадор", age=age, weight=weight, sex="Самець", owner=owner,
                bodyParts=parts, withContrast=contrast, contrastType="Внутрішньовенне" if contrast else "", protocolFile=None,
                pathologies=[{"id": id + str(i), "shortId": "D-%d" % (i + 1), "diagnosis": d, "location": "", "notes": ""} for i, d in enumerate(dx)])


STUDIES = [
    st("2391", "2026-11-27", "Рекс", "Іваненко", ["Грудна клітка", "Черевна порожнина"], ["Новоутворення селезінки", "Метастазування в легені"], True, "9 р", "32"),
    st("2210", "2026-05-14", "рекс ", "Іваненко Олена", ["Черевна порожнина"], ["Новоутворення селезінки"], True, "8 р", "34"),
    st("2034", "2025-09-02", "Рекс", "іваненко", ["Голова"], ["Отит"], False, "8 р", "35"),
    st("1876", "2025-03-11", "Рекс", "Іваненко О.", ["Хребет (поперек)"], ["Екструзія міжхребцевого диска"], False, "7 р", "35"),
    st("2302", "2026-08-20", "Рексі", "Іваненко", ["Голова"], ["Риніт"], False, "8 р"),
    st("2303", "2026-08-21", "Рекс", "Іваненко", ["Голова"], ["Отит"], species="Кішка"),
    st("2392", "2026-11-27", "Бусь", "Коваленко", ["Хребет (шия)"], ["Спондильоз"]),
    st("2393", "2026-11-26", "Бусі", "Коваленко", ["Голова"], []),
]


async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8109", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8109/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await pg.evaluate("(a)=>{studies.length=0; a.forEach(s=>studies.push(s)); saveStudies(); renderStudiesTable();}", STUDIES)
            badges = await pg.evaluate("Object.fromEntries([...document.querySelectorAll('#studiesTable tbody tr')].map(tr=>[tr.dataset.id, (tr.querySelector('.name-hist')||{}).textContent||'']))")
            T.check("мітка 🕘 4 у таблиці лише в пацієнта з кількома дослідженнями (регістр, пробіли, ініціали, ім'я власника не заважають)",
                    badges == {"2391": "🕘 4", "2210": "🕘 4", "2034": "🕘 4", "1876": "🕘 4", "2302": "", "2303": "", "2392": "", "2393": ""}, badges)
            await pg.click("#studiesTable tbody tr[data-id='2391']"); await pg.wait_for_timeout(200)
            T.check("блок «Історія пацієнта» між «Дослідженням» і «Діагнозами»", await pg.is_visible("#patientHistory")
                    and await pg.evaluate("document.querySelector('#studyDetails .grp-study').nextElementSibling.id") == "patientHistory")
            hist = " ".join((await pg.inner_text("#patientHistory")).lower().split())
            T.check("заголовок, зведення: під наглядом, вага, контраст",
                    "4 дослідження" in hist and "під наглядом 1 р 8 міс 16 дн" in hist and "вага 35 → 35 → 34 → 32 кг" in hist and "з контрастом: 2 з 4" in hist, hist[:300])
            items = await pg.evaluate("[...document.querySelectorAll('#patientHistory .hist li')].map(li=>[li.querySelector('.h-date').textContent, (li.querySelector('.h-id,.h-id-cur')||{}).textContent, li.classList.contains('cur'), li.querySelector('.h-gap').textContent, [...li.querySelectorAll('.h-dx span.new')].map(x=>x.textContent)])")
            T.check("хронологія від нового: поточне, інтервали, нові діагнози позначено",
                    items == [["27.11.2026", "CT-2391", True, "+6 міс 13 дн", ["● Метастазування в легені"]],
                              ["14.05.2026", "CT-2210", False, "+8 міс 12 дн", ["● Новоутворення селезінки"]],
                              ["02.09.2025", "CT-2034", False, "+5 міс 22 дн", ["● Отит"]],
                              ["11.03.2025", "CT-1876", False, "перше", []]], items)
            T.check("кішка з тією ж кличкою — не той пацієнт", "2303" not in hist)
            T.check("підказка «можливо, та сама тварина» — Рексі", await pg.locator("#patientHistory .hist-maybe").count() == 1 and "Рексі" in await pg.inner_text("#patientHistory .hist-maybe"))
            await pg.screenshot(path="/tmp/patient.png", full_page=True)
            # перехід за ID
            await pg.click("#patientHistory .hist a[data-goto='2034']"); await pg.wait_for_timeout(200)
            T.check("клік по ID відкриває те дослідження", await pg.evaluate("selectedStudyId") == "2034" and await pg.locator("#patientHistory li.cur .h-id-cur").inner_text() == "CT-2034")
            # фільтр
            await pg.click("#patientHistory .hist-filter"); await pg.wait_for_timeout(200)
            ids = await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr')].map(tr=>tr.dataset.id)")
            T.check("«Показати всі в списку»: у таблиці лише цей пацієнт + мітка фільтра", sorted(ids) == ["1876", "2034", "2210", "2391"]
                    and "Пацієнт: Рекс" in await pg.inner_text("#resultCount"), [ids, await pg.inner_text("#resultCount")])
            await pg.click(".patient-filter-x"); await pg.wait_for_timeout(100)
            T.check("✕ знімає фільтр пацієнта", await pg.locator("#studiesTable tbody tr").count() == 8)
            # «Ні» для Бусь/Бусі, «Так» для Рекс/Рексі
            await pg.click("#studiesTable tbody tr[data-id='2392']"); await pg.wait_for_timeout(100)
            T.check("пацієнт з одним дослідженням: лише підказка", await pg.locator("#patientHistory .hist").count() == 0 and await pg.locator("#patientHistory .hist-maybe").count() == 1)
            await pg.click("#patientHistory .hist-no"); await pg.wait_for_timeout(100)
            T.check("«Ні» — підказка зникає й не повертається, блок прибрано", await pg.locator("#patientHistory").count() == 0)
            await pg.click("#studiesTable tbody tr[data-id='2393']"); await pg.wait_for_timeout(100)
            T.check("«Ні» діє і з іншого боку", await pg.locator("#patientHistory").count() == 0)
            await pg.click("#studiesTable tbody tr[data-id='2391']"); await pg.wait_for_timeout(100)
            await pg.click("#patientHistory .hist-yes"); await pg.wait_for_timeout(200)
            hist = " ".join((await pg.inner_text("#patientHistory")).lower().split())
            T.check("«Так, той самий» — дослідження в історії (5), підказки нема, мітка 🕘 5",
                    "5 досліджень" in hist and "2302" in hist and await pg.locator("#patientHistory .hist-maybe").count() == 0
                    and await pg.inner_text("#studiesTable tbody tr[data-id='2302'] .name-hist") == "🕘 5", hist[:200])
            T.check("зв'язок збережено в даних (синхронізується)", await pg.evaluate("studies.find(s=>s.id==='2302').linkedTo") == await pg.evaluate("patientKeyOf(studies.find(s=>s.id==='2391'))")
                    and await pg.evaluate("CTSync.unsaved()") > 0)
            # Gemini: попередні дослідження в запиті
            h = await pg.evaluate("geminiHistory(studies.find(s=>s.id==='2391'))")
            T.check("історія для Gemini: лише раніші дослідження, дата/ділянки/діагнози", h == [
                "2026-08-20, Голова: Риніт", "2026-05-14, Черевна порожнина: Новоутворення селезінки", "2025-09-02, Голова: Отит",
                "2025-03-11, Хребет (поперек): Екструзія міжхребцевого диска"], h)
            hf = await pg.evaluate("geminiHistory({id:'NEW-1', patientName:'Рекс', owner:'Іваненко', species:'Собака', date:'2025-10-01'})")
            T.check("історія для нового протоколу з форми — до його дати", hf == ["2025-09-02, Голова: Отит", "2025-03-11, Хребет (поперек): Екструзія міжхребцевого диска"], hf)
            ut = await pg.evaluate("geminiUserText('Без змін.', geminiMeta('Собака','9 р', geminiHistory(studies.find(s=>s.id==='2391'))))")
            T.check("у повідомленні Gemini — блок попередніх досліджень, без кличок/ID/власника",
                    "Попередні дослідження цієї тварини (лише контекст):\n- 2026-08-20, Голова: Риніт" in ut and all(x not in ut for x in ["Рекс", "Іваненко", "2391", "2210"]), ut)
            sp = await pg.evaluate("geminiSystemPrompt()")
            T.check("правило 11: не переносити діагнози з попередніх", "11. Якщо надано попередні дослідження" in sp)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
