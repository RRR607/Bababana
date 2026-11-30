import asyncio, os, subprocess, sys, time, json
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8102", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1366, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8102/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            T.check("кнопка «Додати протокол» поруч із «Зберегти»",
                    await pg.evaluate("(()=>{const t=[...document.querySelector('.toolbar').children].map(b=>b.id);return t.indexOf('importProtocolBtn')===t.indexOf('ctSaveBtn')+1})()"))
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.docx"))
            await pg.wait_for_timeout(800)
            vals = await pg.evaluate("Object.fromEntries(['studyId','patientName','species','breed','age','weight','sex','owner','date'].map(n=>[n,document.forms.newStudyForm.elements[n].value]))")
            chips = await pg.evaluate("bodyPartsBuffer")
            print(vals, chips)
            T.check("поля заповнено з протоколу", vals == {"studyId": "33564732-2393", "patientName": "Мурка", "species": "Кішка", "breed": "Британська короткошерста",
                     "age": "12 років", "weight": "", "sex": "Самка", "owner": "Петренко Ірина", "date": "2026-11-14"}, vals)
            T.check("зона обстеження → ділянки тіла", chips == ["Голова", "Шия"], chips)
            pos = await pg.evaluate("(()=>{const b=document.querySelector('[name=contrastValue]').closest('.contrast-block').getBoundingClientRect(), p=document.getElementById('pendingProtocol').getBoundingClientRect(), bp=document.querySelector('[name=date]').getBoundingClientRect(); return [Math.round(b.top), Math.round(p.top), Math.round(bp.top)]})()")
            T.check("контраст поруч із ділянкою тіла, банер під ним", pos[0] < pos[1] and abs(pos[0] - pos[2]) < 45, pos)
            T.check("банер «протокол прикріпиться»", "fixture_protocol.docx" in await pg.inner_text("#pendingProtocol"))
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(800)
            pf = await pg.evaluate("JSON.stringify(studies.find(s=>s.id==='33564732-2393').protocolFile)")
            T.check("без ваги дослідження створено, протокол прикріплено", pf and "fixture_protocol.docx" in pf, pf)
            T.check("протокол чекає «Зберегти»", "Ще не на Google Диску" in await pg.inner_text("#protocolFileInfo"))
            T.check("банер зник", await pg.locator("#pendingProtocol.hidden").count() == 1)
            # оригінальний файл користувача (поля порожні) — ID з назви файлу, вид і стать з випадних списків
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "33564732-2393_____.docx"))
            await pg.wait_for_timeout(800)
            v2 = await pg.evaluate("Object.fromEntries(['studyId','species','sex','patientName'].map(n=>[n,document.forms.newStudyForm.elements[n].value]))")
            T.check("порожній протокол: ID з назви, кішка/female", v2 == {"studyId": "33564732-2393", "species": "Кішка", "sex": "Самка", "patientName": ""}, v2)
            T.check("повторний ID — попередження", "вже є в журналі" in await pg.inner_text(".ui-dialog"))
            res = await pg.evaluate("""() => [
              parseProtocolLines(['Порода – британська','Кличка: Мурка']).breed,
              parseProtocolLines(['Порода','такса','Кличка: Рекс']).breed,
              parseProtocolLines(['Порода тварини: йоркширський терєр']).breed,
              normalizeBreed('метис'), normalizeBreed('мейн кун'), normalizeBreed('йоркширський терєр'), normalizeBreed('британська')]""")
            print(res)
            T.check("порода: різні підписи", res[:3] == ["британська", "такса", "йоркширський терєр"], res)
            T.check("порода: нормалізація до списку", res[3] == "Метис" and res[4] == "Мейн-кун" and res[5] == "Йоркширський тер'єр" and res[6] == "Британська короткошерста", res)
            # протокол як на фото: ОЧП + контраст
            await pg.reload(); await pg.wait_for_timeout(500)
            if await pg.is_visible("#ctSetup"): await pg.click("#ctSetupSkip")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol2.docx"))
            await pg.wait_for_timeout(800)
            v3 = await pg.evaluate("Object.fromEntries(['studyId','patientName','species','age','sex','owner','date','contrastValue'].map(n=>[n,document.forms.newStudyForm.elements[n].value]))")
            print(v3, await pg.evaluate("bodyPartsBuffer"))
            T.check("протокол з фото: поля і контраст", v3 == {"studyId": "4512", "patientName": "Айк", "species": "Собака", "age": "5 р", "sex": "Самець",
                     "owner": "Коваль Олег", "date": "2026-11-25", "contrastValue": "Внутрішньовенно"}, v3)
            T.check("ОЧП → Черевна порожнина", await pg.evaluate("bodyPartsBuffer") == ["Черевна порожнина"])
            cres = await pg.evaluate("""() => [
              mapContrast('В / в контрастування: без контрастного посилення та з контрастним (iohexol) 350мг'),
              mapContrast('В / в контрастування: без контрастного посилення'),
              mapContrast('Контрастування: не проводилось'),
              mapContrast('Контраст: Омніпак 350 внутрішньовенно'),
              mapContrast('Мієлографія з контрастним препаратом'),
              mapContrast('Дослідження проведено на томографі'),
              mapBodyParts('ОГП, ОЧП').join('|'), mapBodyParts('ОГК та ОЧП').join('|')]""")
            print(cres)
            T.check("варіанти контрасту і зон", cres == ["Внутрішньовенно", "Без контрастування", "Без контрастування", "Внутрішньовенно", "Мієлографія", "",
                    "Грудна клітка|Черевна порожнина", "Грудна клітка|Черевна порожнина"], cres)
            await pg.screenshot(path="/tmp/proto.png")
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
