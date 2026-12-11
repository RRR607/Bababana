"""📕 Протокол PDF: дані зчитуються так само, як із DOCX (pdf.js підвантажується за потреби)."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
PDFJS = "/tmp/pdfjslib/package/build/"

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8144", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    loads = []
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1440, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            async def pdfjs(r):
                loads.append(r.request.url)
                await r.fulfill(path=PDFJS + r.request.url.rsplit("/", 1)[1], content_type="application/javascript", headers={"Access-Control-Allow-Origin": "*"})
            await ctx.route("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/**", pdfjs)
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8144/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            T.check("бібліотека PDF не вантажиться, поки не потрібна", not loads)
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_protocol.pdf"))
            await pg.wait_for_function("document.querySelector('[name=patientName]').value", timeout=20000)
            await pg.wait_for_timeout(300)
            vals = await pg.evaluate("Object.fromEntries(['studyId','patientName','species','breed','age','sex','owner','date','doctor','protocolCreated'].map(n=>[n,document.querySelector('#newStudyForm [name='+n+']').value]))")
            T.check("PDF: поля заповнено як із DOCX", vals == {"studyId": "33564732-2393", "patientName": "Мурка", "species": "Кішка", "breed": "Британська короткошерста",
                    "age": "12 років", "sex": "Самка", "owner": "Петренко Ірина", "date": "2026-11-14", "doctor": "Тестова Т.Т.", "protocolCreated": "2026-11-15"}, vals)
            T.check("PDF: зона обстеження → ділянки тіла", await pg.evaluate("bodyPartsBuffer") == ["Голова", "Шия"])
            T.check("бібліотеку PDF завантажено на вимогу (і воркер)", any(u.endswith("pdf.min.js") for u in loads))
            T.check("без вікна «з PDF дані не зчитуються»", await pg.locator(".ui-dialog").count() == 0 or "не зчитуються" not in await pg.inner_text(".ui-dialog"))
            T.check("банер: PDF прикріпиться", "fixture_protocol.pdf" in await pg.inner_text("#pendingProtocol"))
            concl = await pg.evaluate("""(async()=>{const r=await fetch('/tests/fixture_protocol.pdf').catch(()=>null); return null})()""")
            # висновок для Gemini
            txt = await pg.evaluate("""(async()=>{const inp=document.createElement('input');return 1})()""")
            data = open(os.path.join(H, "fixture_protocol.pdf"), "rb").read()
            concl = await pg.evaluate("""async (arr)=>{const f=new Blob([new Uint8Array(arr)]); return extractConclusion((await protocolLines(f)).lines)}""", list(data))
            T.check("висновок для Gemini читається з PDF (тип — за вмістом файлу)", "Новоутворення лівої носової порожнини" in concl and "Отиту лівого середнього вуха" in concl and "Тестова" not in concl, concl)
            # скан без тексту
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog .ui-ok")
            async with pg.expect_file_chooser() as fc:
                await pg.click("#importProtocolBtn")
            await (await fc.value).set_files(os.path.join(H, "fixture_scan.pdf"))
            await pg.wait_for_selector(".ui-dialog", timeout=20000)
            T.check("PDF-скан без тексту — пояснення, заповнити вручну", "немає тексту" in await pg.inner_text(".ui-dialog"), await pg.inner_text(".ui-dialog"))
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
