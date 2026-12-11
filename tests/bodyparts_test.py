"""Ділянки тіла: ✎ перейменувати (і в дослідженнях), ✕ прибрати зі списку, ⬇ .md; фільтр у списку."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8143", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8143/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await pg.evaluate("""(()=>{studies.length=0;
              studies.push({id:'1',date:'2026-12-01',patientName:'А',species:'Собака',bodyParts:['Голова','Шия'],withContrast:true,pathologies:[]});
              studies.push({id:'2',date:'2026-12-02',patientName:'Б',species:'Кіт',bodyParts:['Голова'],pathologies:[]});
              saveStudies(); renderStudiesTable(); refreshBodyPartFilter();})()""")
            opts = lambda: pg.evaluate("[...document.querySelectorAll('#pickerOptions .ms-option:not(.custom)')].map(o=>o.dataset.value)")
            await pg.click("#bodyPartInput"); await pg.wait_for_selector("#pickerModal:not(.hidden)")
            T.check("у списку ділянок кнопки ✎ і ✕ (без «⬇ .md» — список є на аркуші «Довідники»)", await pg.locator("#pickerOptions .ms-act[data-act=rename]").count() >= 13 and await pg.locator("#pickerMdBtn").count() == 0)
            # перейменувати «Голова» → «Голова / череп», і в дослідженнях
            await pg.click("#pickerOptions .ms-option[data-value='Голова'] .ms-act[data-act=rename]")
            await pg.wait_for_selector(".ui-dialog input[type=text]")
            T.check("діалог: назва заповнена, галочка «Замінити й у 2 збережених дослідженнях»", await pg.input_value(".ui-dialog input[type=text]") == "Голова"
                    and "у 2 збережених дослідженнях" in await pg.inner_text(".ui-dialog") and await pg.is_checked(".ui-dialog input[type=checkbox]"))
            await pg.fill(".ui-dialog input[type=text]", "Шия"); await pg.click(".ui-dialog .ui-ok")
            T.check("дубль назви не дозволено", "вже є" in await pg.inner_text(".ui-dialog .ui-err"))
            await pg.fill(".ui-dialog input[type=text]", "Голова / череп"); await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(200)
            o = await opts()
            T.check("у списку нова назва на тому самому місці", o[0] == "Голова / череп" and "Голова" not in o, o[:3])
            T.check("у дослідженнях теж замінено", await pg.evaluate("studies.map(s=>s.bodyParts.join('|'))") == ["Голова / череп|Шия", "Голова / череп"])
            T.check("фільтр списку оновився", "Голова / череп" in await pg.inner_text("#bodyPartFilter") and "Голова\n" not in await pg.inner_text("#bodyPartFilter"))
            # перейменувати лише у списку
            await pg.click("#pickerOptions .ms-option[data-value='Шия'] .ms-act[data-act=rename]")
            await pg.fill(".ui-dialog input[type=text]", "Шия (м'які тканини)"); await pg.uncheck(".ui-dialog input[type=checkbox]"); await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(200)
            T.check("без галочки — дослідження не змінюються", await pg.evaluate("studies[0].bodyParts[1]") == "Шия" and "Шия (м'які тканини)" in await opts())
            # прибрати
            await pg.click("#pickerOptions .ms-option[data-value='Таз'] .ms-act[data-act=remove]")
            await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(200)
            T.check("✕ прибирає зі списку", "Таз" not in await opts())
            # свій варіант + повернення прибраної
            await pg.fill("#pickerSearch", "Таз"); await pg.click("#pickerOptions .ms-option.custom"); await pg.fill("#pickerSearch", "")
            await pg.click("#pickerDoneBtn")
            T.check("прибрану можна повернути через «Додати свій варіант»", "Таз" in await pg.evaluate("bodyPartOptions()") and "Таз" in await pg.inner_text("#bodyPartChips"))
            await pg.reload(); await pg.wait_for_timeout(600)
            T.check("зміни списку зберігаються після перезавантаження", (await pg.evaluate("bodyPartOptions()"))[:2] == ["Голова / череп", "Шия (м'які тканини)"])
            # діагнози: ✎ перейменувати
            if await pg.is_visible("#pickerModal"): await pg.keyboard.press("Escape")
            await pg.evaluate("studies[0].pathologies=[{id:'p1',diagnosis:'Остеоартроз'}]; saveStudies(); openDiagnosisModal()")
            await pg.fill("#diagnosisModalSearch", "Остеоартроз"); await pg.evaluate("renderDiagnosisOptions('Остеоартроз')")
            await pg.click("#diagnosisOptions .ms-option[data-value='Остеоартроз'] .dx-ren")
            await pg.wait_for_selector(".ui-dialog input[type=text]")
            T.check("діагноз: ✎ — діалог із назвою і галочкою «у 1 збереженому дослідженні»", await pg.input_value(".ui-dialog input[type=text]") == "Остеоартроз" and "у 1 збереженому дослідженні" in await pg.inner_text(".ui-dialog"))
            await pg.fill(".ui-dialog input[type=text]", "Остеоартроз суглобів"); await pg.click(".ui-dialog .ui-ok"); await pg.wait_for_timeout(200)
            T.check("діагноз перейменовано в списку й у дослідженні", await pg.evaluate("[allDiagnoses().includes('Остеоартроз суглобів'), allDiagnoses().includes('Остеоартроз'), studies[0].pathologies[0].diagnosis]") == [True, False, "Остеоартроз суглобів"])
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
