"""🛡 Небезпечні дані в полях (з DOCX, Google, іншого ПК, Gemini) показуються як текст і НЕ виконуються:
таблиця, пошук із підсвіткою, фільтр порід, деталі, діагнози, історія пацієнта, «можливо, та сама», кошик, пропущені ID, рентген, дисплазія."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

SEED = r"""() => {
  // рядок спрацює лише якщо потрапить у сторінку як HTML; ще й ламає атрибути (" ') і таблицю (</td>)
  window.bad = (tag) => '<img src=x onerror="window.__xss=(window.__xss||[]).concat(\'' + tag + '\')">&amp;"\'</td>' + tag;
  const mk = (id, extra) => Object.assign({ id, date: '2026-12-0' + id.slice(-1), bodyParts: [bad('part')], withContrast: true, protocolFile: null,
    pathologies: [{ id: 'p1', shortId: bad('short'), diagnosis: bad('dx'), location: bad('loc'), notes: bad('notes'), source: 'gemini', aiModel: bad('model') }] }, extra);
  const s1 = mk('CT-0001', {});
  ['breed', 'age', 'weight', 'sex', 'doctor', 'contrastType', 'conclusion'].forEach(f => s1[f] = bad(f));
  Object.assign(s1, { species: 'Собака', owner: bad('owner'), patientName: bad('name') });
  const s2 = mk('CT-0002', { patientName: bad('name'), species: 'Собака', owner: bad('owner') });            // той самий пацієнт — історія
  const s3 = mk('CT-0003', { patientName: bad('name') + 'x', species: 'Собака', owner: bad('owner') });     // «можливо, та сама»
  const s4 = mk('RG-0004', { modality: 'xray', patientName: 'Р', owner: 'Власник', xray: { projections: [bad('proj')], images: 2, description: bad('xrdesc') }, conclusion: bad('xrconcl') });
  const s5 = mk('DYS-0006', { modality: 'dysplasia', patientName: 'Д', owner: 'Власник', bodyParts: ['Кульшові суглоби'],
    dysplasia: { hip: { grade: 'B', norberg: { l: 106, r: 101 } }, elbow: null, birthDate: '2023-01-01', pedigree: bad('ped'), microchip: bad('chip') }, conclusion: bad('dysconcl') });
  const t = mk('CT-0009', { patientName: bad('trash'), owner: bad('trashowner'), deletedAt: new Date().toISOString() });
  studies.push(s1, s2, s3, s4, s5); trash.push(t); saveStudies(); populateBreedFilter(); renderStudiesTable();
}"""

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8134", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1600, "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8134/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await pg.evaluate(SEED)
            xss = lambda: pg.evaluate("(window.__xss || []).join(',')")
            imgs = lambda sel: pg.evaluate(f"document.querySelectorAll('{sel} img[src=\"x\"]').length")
            await pg.wait_for_timeout(300)
            T.check("таблиця: нічого не виконалось, тегів немає", await xss() == "" and await imgs("#studiesTable") == 0, await xss())
            T.check("таблиця: текст видно як є (кличка, власник, порода)", await pg.evaluate("""(() => { const t = document.querySelector('#studiesTable tr[data-id="CT-0001"]').innerText;
                     return t.includes('<img src=x') && t.includes('&amp;"\\'</td>name') && t.includes('owner') && t.includes('breed'); })()"""))
            T.check("рядки таблиці не «розвалились» (колонок стільки ж)", await pg.evaluate("""(() => { const r = [...document.querySelectorAll('#studiesTable tbody tr[data-id]')].map(tr => tr.children.length);
                     return r.length === 5 && r.every(n => n === r[0]); })()"""))
            T.check("фільтр порід: тексти без тегів", await pg.evaluate("[...document.querySelectorAll('#breedFilter option')].some(o => o.textContent.includes('<img src=x'))") and await xss() == "")
            await pg.fill("#searchInput", "src=x"); await pg.wait_for_timeout(400)
            T.check("пошук із підсвіткою: <mark> лише навколо тексту, нічого не виконалось", await xss() == "" and await imgs("#studiesTable") == 0
                    and await pg.evaluate("document.querySelectorAll('#studiesTable mark').length") > 5
                    and await pg.evaluate("[...document.querySelectorAll('#studiesTable mark')].every(m => m.textContent.toLowerCase() === 'src=x')"))
            await pg.fill("#searchInput", "amp"); await pg.wait_for_timeout(400)
            T.check("підсвітка не ламає «&amp;» у тексті", await pg.evaluate("""[...document.querySelectorAll('#studiesTable tr[data-id="CT-0001"] mark')].length > 0
                     && document.querySelector('#studiesTable tr[data-id="CT-0001"]').innerText.includes('&amp;')"""))
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(300)
            for sid, what in [("CT-0001", "деталі, діагнози, історія пацієнта, «можливо, та сама»"), ("RG-0004", "рентген: проєкції, опис, заключення"), ("DYS-0006", "дисплазія: родовід, мікрочіп, висновок")]:
                await pg.click(f"#studiesTable tr[data-id='{sid}'] td.c-date"); await pg.wait_for_timeout(300)
                T.check(f"{what} — без виконання й тегів", await xss() == "" and await imgs("#detail-panel") == 0, await xss())
            await pg.click("#studiesTable tr[data-id='CT-0001'] td.c-date"); await pg.wait_for_timeout(300)
            T.check("історія пацієнта й «можливо, та сама» є і безпечні", await pg.locator("#patientHistory .hist li").count() == 2
                    and await pg.locator("#patientHistory .hist-maybe").count() == 1 and await xss() == "")
            await pg.fill("#searchInput", "dx"); await pg.wait_for_timeout(300)
            await pg.click("#studiesTable tr[data-id='CT-0001'] td.c-date"); await pg.wait_for_timeout(300)
            T.check("діагнози в деталях з підсвіткою — безпечні", await xss() == "" and await imgs("#pathologyList") == 0
                    and await pg.evaluate("document.querySelectorAll('#pathologyList mark').length") > 0, [await xss(), await imgs("#pathologyList"), await pg.evaluate("document.querySelector('#pathologyList').innerHTML.slice(0,300)")])
            await pg.fill("#searchInput", ""); await pg.wait_for_timeout(200)
            await pg.click("#trashBtn"); await pg.wait_for_timeout(300)
            T.check("кошик — безпечний", await xss() == "" and await imgs(".dx-overlay") == 0 and "trash" in await pg.locator(".dx-overlay").last.inner_text(), [await xss(), await imgs(".dx-overlay"), (await pg.locator(".dx-overlay").last.inner_text())[:200]])
            await pg.evaluate("document.querySelectorAll('.dx-overlay .ui-cancel, .dx-overlay .dx-close').forEach(b=>b.click())"); await pg.wait_for_timeout(200)
            await pg.evaluate("openIdGaps()"); await pg.wait_for_timeout(300)
            T.check("пропущені ID — безпечні", await xss() == "" and await imgs(".dx-overlay") == 0 and "CT-0004" in await pg.locator(".dx-overlay").last.inner_text(), [await xss(), await imgs(".dx-overlay"), (await pg.locator(".dx-overlay").last.inner_text())[:300]])
            await pg.evaluate("document.querySelectorAll('.dx-overlay .ui-cancel, .dx-overlay .dx-close').forEach(b=>b.click())")
            await pg.click("#statsPeriods [data-p=all]"); await pg.wait_for_timeout(300)
            T.check("статистика — безпечна", await xss() == "" and await imgs("#statsBox, .stats") == 0)
            T.check("підсумок: жодного виконаного рядка за весь тест", await xss() == "", await xss())
            T.check("ніде не вставлено рядок замість html`…`", await pg.evaluate("(window.__htmlUnsafe || []).length") == 0, await pg.evaluate("window.__htmlUnsafe || []"))
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
