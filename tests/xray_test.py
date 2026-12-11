"""🩻 Рентген: перемикач КТ/рентген, опис із шаблонами, розпізнавання типу протоколу, таблиця, фільтр, сортування, статистика."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
PORT = "8121"

async def import_file(pg, name):
    async with pg.expect_file_chooser() as fc:
        await pg.click("#importProtocolBtn")
    await (await fc.value).set_files(os.path.join(H, name))
    await pg.wait_for_timeout(900)
    await pg.evaluate("document.querySelectorAll('.ui-overlay').forEach(o=>{const b=o.querySelector('.ui-ok'); if(b) b.click();})")
    await pg.wait_for_timeout(150)

async def main():
    subprocess.run([sys.executable, os.path.join(H, "make_fixtures.py")], check=True, capture_output=True)
    web = subprocess.Popen([sys.executable, "-m", "http.server", PORT, "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1366, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(f"http://127.0.0.1:{PORT}/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            vis = lambda sel: pg.evaluate(f"(()=>{{const e=document.querySelector('{sel}'); return !!e && e.offsetParent!==null}})()")

            T.check("за замовчуванням КТ: контраст видно, блоку рентгену немає",
                    await pg.evaluate("formModality") == "ct" and await vis(".contrast-block") and not await vis(".xray-block"))
            await pg.click(".mod-switch button[data-mod=xray]")
            T.check("рентген: контраст сховано, проєкції й опис видно",
                    not await vis(".contrast-block") and await vis(".xray-block") and await vis("#xrProj") and await pg.locator("#xrProj .xr-chip").count() == 7)
            await pg.evaluate("bodyPartsBuffer=['Грудна клітка','Кінцівка (передня)']; renderBodyPartChips()")
            tpls = await pg.evaluate("[...document.querySelectorAll('#xrTemplates .xr-tpl')].map(b=>b.dataset.tpl)")
            T.check("шаблони — за обраними ділянками", tpls == ["chest", "limb"], tpls)
            await pg.click("#xrTemplates .xr-tpl[data-tpl=chest]"); await pg.click("#xrTemplates .xr-tpl[data-tpl=limb]")
            d = await pg.input_value("#xrDescription")
            T.check("шаблони вставляються один за одним", d.startswith("Грудна клітка:\nТрахея") and "\n\nКінцівка:\n" in d, d[:80])
            T.check("лічильник слів", "слів" in await pg.inner_text("#xrCounter"))

            # чернетка переживає перезавантаження сторінки
            await pg.click("#xrProj .xr-chip[data-proj='Коса']")
            await pg.fill("#newStudyForm [name=patientName]", "Чернетка")
            await pg.reload(); await pg.wait_for_timeout(600)
            T.check("чернетка: тип, проєкції й опис відновлено",
                    await pg.evaluate("formModality") == "xray" and await pg.evaluate("xrayProjBuf") == ["Коса"] and (await pg.input_value("#xrDescription")).startswith("Грудна клітка"))

            # ── розпізнавання типу протоколу ──
            await import_file(pg, "fixture_xray.docx")
            st = await pg.evaluate("({m: formModality, proj: xrayProjBuf, img: document.getElementById('xrImages').value, d: document.getElementById('xrDescription').value, c: document.getElementById('xrConclusion').value, bp: bodyPartsBuffer, auto: document.getElementById('modAuto').textContent, autoVis: !document.getElementById('modAuto').hidden, id: document.forms.newStudyForm.studyId.value})")
            T.check("протокол рентгену розпізнано сам", st["m"] == "xray" and st["autoVis"] and "рентген" in st["auto"], st)
            T.check("з протоколу: проєкції, кількість знімків, ділянка", st["proj"] == ["Права бічна", "Вентродорсальна"] and st["img"] == "2" and st["bp"] == ["Грудна клітка"], st)
            T.check("опис — від «Опис» до висновку, без шапки й висновку",
                    st["d"].startswith("Трахея звичайного") and "Діафрагма з чіткими контурами." in st["d"] and "Висновок" not in st["d"] and "Кличка" not in st["d"], st["d"])
            T.check("заключення — з розділу «Висновок»", st["c"] == "Ознаки інтерстиційного патерну (тестовий текст).", st["c"])
            await pg.fill("#newStudyForm [name=weight]", "24")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(400)
            s = await pg.evaluate("JSON.parse(JSON.stringify(studies.find(x=>x.id==='RG-0048')))")
            T.check("дослідження рентгену збережено з усіма полями",
                    s and s["modality"] == "xray" and s["xray"]["projections"] == ["Права бічна", "Вентродорсальна"] and s["xray"]["images"] == 2
                    and s["xray"]["description"].startswith("Трахея") and s["conclusion"].startswith("Ознаки") and not s["withContrast"]
                    and (s.get("protocolFile") or {}).get("name") == "fixture_xray.docx", s)
            T.check("після збереження форма знову КТ", await pg.evaluate("formModality") == "ct" and not await vis("#modAuto"))

            await import_file(pg, "fixture_protocol.docx")
            T.check("протокол КТ розпізнано як КТ", await pg.evaluate("formModality") == "ct" and "КТ" in await pg.inner_text("#modAuto"))
            await pg.evaluate("cancelEditStudy(); resetStudyForm(document.getElementById('newStudyForm')); setPendingProtocol(null); clearStudyDraft()")

            det = await pg.evaluate("""[
              detectModality(['Протокол КТ','аксіальних зрізах','на попередніх рентгенограмах — без змін'], 'x.docx').modality,
              detectModality(['Знімки грудної клітки'], 'RG-12.docx').modality,
              detectModality([], 'scan.pdf').modality,
              detectModality(['Рентгенографія тазу у вентродорсальній проекції'], '7.docx').modality,
              detectProjections('ліва бічна і дорсовентральна проекції').join('|')]""")
            T.check("розпізнавання: КТ із згадкою рентгену → КТ; назва RG → рентген; порожньо → КТ; «рентгенографія … проекції» → рентген",
                    det == ["ct", "xray", "ct", "xray", "Ліва бічна|Дорсовентральна"], det)

            # ── таблиця, фільтр, сортування, статистика ──
            await pg.evaluate("""(()=>{studies.push(
               {id:'CT-0050',date:'2026-12-08',patientName:'Мурка',species:'Кіт',owner:'Інший',bodyParts:['Голова'],withContrast:true,contrastType:'Омніпак',pathologies:[]},
               {id:'CT-0049',date:'2026-12-01',patientName:'Джек',species:'Собака',owner:'Тестовий Власник',bodyParts:['Грудна клітка'],pathologies:[]});
               saveStudies(); renderStudiesTable();})()""")
            T.check("колонка «Тип» з позначками", await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody td.c-mod')].map(t=>t.textContent).sort().join(',')") == "CT,CT,Rg")
            T.check("📝 біля ID, якщо є опис", "📝" in await pg.inner_text("#studiesTable tr[data-id='RG-0048'] .c-id"))
            ids = lambda: pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(r=>r.dataset.id)")
            await pg.click("#studiesTable th.c-mod")
            T.check("сортування за типом: спершу КТ (свіжі зверху), потім рентген", await ids() == ["CT-0050", "CT-0049", "RG-0048"], await ids())
            await pg.click("#studiesTable th.c-mod")
            T.check("повторний клік: спершу рентген", (await ids())[0] == "RG-0048", await ids())
            await pg.click("#modTabs [data-mt=xray]")
            T.check("перемикач «Рентген»: лише рентген, кількість на кнопках",
                    await ids() == ["RG-0048"] and await pg.evaluate("[...document.querySelectorAll('#modTabs .mt-n')].map(x=>x.textContent).join(',')") == "2,1,0,3")
            T.check("у режимі рентгену сховано «Тип», «Контраст» і фільтр контрасту",
                    not await vis("#studiesTable th.c-mod") and not await vis("#studiesTable th.c-contrast") and not await vis("#contrastFilter"))
            await pg.click("#resetFilters")
            T.check("«Скинути фільтри» не чіпає перемикач", await pg.evaluate("filterModality") == "xray" and await ids() == ["RG-0048"])
            await pg.reload(); await pg.wait_for_timeout(600)
            T.check("перемикач запам'ятовується після перезавантаження", await pg.evaluate("filterModality") == "xray" and await ids() == ["RG-0048"])
            await pg.click("#modTabs [data-mt=ct]")
            T.check("перемикач «КТ»: лише КТ, «Тип» сховано, контраст видно",
                    sorted(await ids()) == ["CT-0049", "CT-0050"] and not await vis("#studiesTable th.c-mod") and await vis("#studiesTable th.c-contrast"))
            await pg.evaluate("bodyPartsBuffer=[]")
            await pg.click(".mod-switch button[data-mod=xray]")
            for n, v in [("studyId", "RG-0060"), ("patientName", "Тест"), ("age", "1 р"), ("owner", "Т."), ("date", "2026-12-10")]:
                await pg.fill(f"#newStudyForm [name={n}]", v)
            await pg.select_option("#newStudyForm [name=species]", "Кіт"); await pg.select_option("#newStudyForm [name=sex]", "Самка")
            await pg.evaluate("bodyPartsBuffer=['Таз']; renderBodyPartChips()")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(300)
            T.check("додали рентген у режимі «КТ» — перемикач сам перейшов на «Рентген», дослідження видно",
                    await pg.evaluate("filterModality") == "xray" and "RG-0060" in await ids())
            await pg.evaluate("studies.splice(studies.findIndex(s=>s.id==='RG-0060'),1); saveStudies(); renderStudiesTable()")
            await pg.click("#modTabs [data-mt='']")
            T.check("«Усі»: усі дослідження й колонка «Тип»", len(await ids()) == 3 and await vis("#studiesTable th.c-mod"))
            await pg.fill("#searchInput", "інтерстиційного малюнка"); await pg.wait_for_timeout(300)
            T.check("пошук знаходить текст опису", await ids() == ["RG-0048"])
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(300)
            await pg.click("#statsPeriods [data-p=all]")
            kp = await pg.evaluate("Object.fromEntries([...document.querySelectorAll('.st-kpi')].map(k=>[k.dataset.k, k.querySelector('.v').textContent]))")
            T.check("статистика: КТ і рентген окремо, контраст лише для КТ", kp == {"all": "3", "ct": "2", "xray": "1", "contrast": "1", "noContrast": "1", "dogs": "2", "cats": "1"}, kp)
            T.check("колонку «Тип» можна сховати в ⚙ Колонки", await pg.evaluate("TABLE_COLS.some(c=>c[0]==='mod')"))

            # ── деталі, історія, редагування ──
            await pg.click("#studiesTable tr[data-id='RG-0048']"); await pg.wait_for_timeout(300)
            dt = await pg.inner_text("#studyDetails")
            T.check("деталі: проєкції, знімки, опис і заключення", "РЕНТГЕН" in dt.upper() and "Вентродорсальна" in dt and "Трахея звичайного" in dt and "Ознаки інтерстиційного" in dt)
            T.check("історія пацієнта: КТ і рентген разом", await pg.evaluate("[...document.querySelectorAll('#patientHistory .mod-badge')].map(b=>b.textContent).join(',')") == "Rg,CT")
            await pg.click("[data-xr=edit]"); await pg.wait_for_timeout(400)
            T.check("«Редагувати опис» відкриває форму рентгену з даними",
                    await pg.evaluate("editingId") == "RG-0048" and await pg.evaluate("formModality") == "xray" and (await pg.input_value("#xrDescription")).startswith("Трахея"))
            await pg.fill("#xrConclusion", "Оновлене заключення (тест).")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(300)
            s = await pg.evaluate("JSON.parse(JSON.stringify(studies.find(x=>x.id==='RG-0048')))")
            T.check("зміни збережено, тип не загубився", s["conclusion"] == "Оновлене заключення (тест)." and s["modality"] == "xray" and s["xray"]["images"] == 2, s)
            # КТ залишається КТ після редагування
            await pg.evaluate("startEditStudy('CT-0050')"); await pg.wait_for_timeout(200)
            T.check("редагування КТ: форма КТ, контраст на місці", await pg.evaluate("formModality") == "ct" and await pg.input_value("#contrastInput") == "Омніпак")
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(300)
            c = await pg.evaluate("JSON.parse(JSON.stringify(studies.find(x=>x.id==='CT-0050')))")
            T.check("КТ зберігся без полів рентгену", not c.get("modality") and not c.get("xray") and c["withContrast"], c)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
