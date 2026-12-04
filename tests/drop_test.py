"""📄 Перетягування протоколу: на сторінку — новий протокол; на деталі — прикріпити; підсвічування; один файл."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
import make_fixtures
from playwright.async_api import async_playwright

DRAG = """async ([sel, type, names]) => {
  const dt = new DataTransfer();
  for (const n of names) { const b = await (await fetch('/tests/fixture_protocol.docx')).blob(); dt.items.add(new File([b], n, {type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'})); }
  const el = document.querySelector(sel);
  el.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: dt}));
}"""

async def main():
    make_fixtures.make()
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8112", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": int(os.environ.get("W", "1440")), "height": 1000})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8112/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
            await pg.evaluate(DRAG, ["#study-list-section", "dragenter", ["p.docx"]])
            await pg.evaluate(DRAG, ["#study-list-section", "dragover", ["p.docx"]])
            T.check("під час перетягування — підсвічування «Відпустіть, щоб додати протокол»", await pg.is_visible("#dropOverlay")
                    and "Відпустіть, щоб додати протокол" in await pg.inner_text("#dropOverlay"))
            await pg.screenshot(path="/tmp/drop_page.png")
            await pg.evaluate(DRAG, ["#study-list-section", "drop", ["33564732-2393 протокол.docx"]]); await pg.wait_for_timeout(800)
            if await pg.locator(".ui-dialog").count(): await pg.click(".ui-dialog button >> nth=-1")
            T.check("кинуто на сторінку — форма заповнена з протоколу, підсвічування зникло",
                    await pg.input_value("[name=studyId]") == "33564732-2393" and await pg.input_value("[name=patientName]") == "Мурка" and not await pg.locator("#dropOverlay").count())
            await pg.click("#studySubmitBtn"); await pg.wait_for_timeout(400)
            await T.fill_study(pg, "CT-0300", "Без файлу", "2026-11-20")
            await pg.click("#studiesTable tbody tr[data-id='CT-0300']"); await pg.wait_for_timeout(200)
            await pg.evaluate(DRAG, ["#detail-panel", "dragenter", ["p.docx"]])
            await pg.evaluate(DRAG, ["#detail-panel", "dragover", ["p.docx"]])
            T.check("над деталями — «прикріпити до CT-0300»", await pg.evaluate("document.getElementById('detail-panel').classList.contains('drop-over')")
                    and "CT-0300" in await pg.evaluate("document.getElementById('detail-panel').dataset.dropLabel"))
            await pg.screenshot(path="/tmp/drop_detail.png")
            await pg.evaluate(DRAG, ["#detail-panel", "drop", ["протокол-0300.docx"]]); await pg.wait_for_timeout(800)
            T.check("кинуто на деталі — файл прикріплено до обраного дослідження, форма не чіпається",
                    await pg.evaluate("studies.find(s=>s.id==='CT-0300').protocolFile && studies.find(s=>s.id==='CT-0300').protocolFile.name") == "протокол-0300.docx"
                    and await pg.input_value("[name=studyId]") == "")
            await pg.evaluate(DRAG, ["body", "dragenter", ["a.docx", "b.docx"]])
            await pg.evaluate(DRAG, ["body", "drop", ["a.docx", "b.docx"]]); await pg.wait_for_timeout(300)
            T.check("кілька файлів — підказка «по одному»", "один протокол за раз" in await pg.inner_text(".ui-dialog"))
            await pg.click(".ui-dialog button >> nth=-1")
            await pg.evaluate(DRAG, ["body", "dragenter", ["a.docx"]])
            await pg.evaluate("document.body.dispatchEvent(new DragEvent('dragleave', {bubbles:true, relatedTarget:null}))")
            T.check("вивели файл за межі вікна — підсвічування зникло", not await pg.locator("#dropOverlay").count())
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
