"""🗜 Стиснення великих записів у IndexedDB (gzip) і відновлення всіх ключів після перезавантаження."""
import asyncio, os, subprocess, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

RAW = """(k)=>new Promise(res=>{const r=indexedDB.open('ctjournal');r.onsuccess=()=>{const t=r.result.transaction('kv','readonly').objectStore('kv').get(k);
  t.onsuccess=()=>{const v=t.result; res(v&&v.__ctgz?{gz:true,size:v.u.byteLength}:{gz:false,size:JSON.stringify(v===undefined?null:v).length});}}})"""
FILL = """(()=>{const ev=[];for(let i=0;i<3000;i++)ev.push({id:'l'+i,at:'2026-12-0'+(i%9+1),event:'accepted',diagnosis:'Остеоартроз',num:String(i),
  text:'Висновок: ознаки дегенеративних змін кульшових суглобів, кістково-деструктивних змін не виявлено. Рекомендовано контроль '+i});
  CTStore.set('learning',ev); CTStore.set('ptHistory',[{id:'p1',n:3}]); return CTStore.flush();})()"""


async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8141", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            errs = []

            async def page(no_gz=False):
                ctx = await b.new_context()
                await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
                if no_gz:
                    await ctx.add_init_script("delete window.CompressionStream; delete window.DecompressionStream;")
                pg = await ctx.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)))
                await pg.goto("http://127.0.0.1:8141/"); await pg.wait_for_selector("#ctSetup"); await pg.click("#ctSetupSkip")
                return ctx, pg

            ctx, pg = await page()
            T.check("браузер уміє стискати", await pg.evaluate("CTStore.compressed()"))
            await pg.wait_for_timeout(300)
            T.check("попросили браузер зберігати базу постійно (navigator.storage.persist)", await pg.evaluate("typeof CTStore.persistent") == "boolean")
            await pg.evaluate(FILL)
            plain = await pg.evaluate("JSON.stringify(CTStore.get('learning')).length")
            lr = await pg.evaluate(RAW, "learning")
            T.check("«Навчання» в базі стиснуте, щонайменше в 5 разів менше", lr["gz"] and lr["size"] * 5 < plain, [lr, plain]); print("   ratio", plain, "->", lr["size"])
            T.check("дрібне (історія тестів) не стискається", not (await pg.evaluate(RAW, "ptHistory"))["gz"])
            T.check("дослідження не стискаються", not (await pg.evaluate(RAW, "studies"))["gz"])
            await pg.evaluate("CTStore.set('backups', Array.from({length:150},(_, i)=>({at:'2026-12-06', kind:'edit', study:{id:'CT-'+i, patientName:'Рекс', conclusion:'Висновок '.repeat(40)}}))); CTStore.flush()")
            T.check("резервні копії стиснуті", (await pg.evaluate(RAW, "backups"))["gz"])
            await pg.evaluate("CTStore.set('schedulePins',{list:[{name:'Альошина В.С.'}],dirty:false}); CTStore.flush()")
            await pg.reload(); await pg.wait_for_timeout(800)
            got = await pg.evaluate("[CTStore.get('learning').length, CTStore.get('learning')[2999].text.slice(-4), CTStore.get('ptHistory')[0].n, CTStore.get('backups').length, CTStore.get('schedulePins').list[0].name]")
            T.check("після перезавантаження все на місці: «Навчання», тести промту, резервні копії, закріплені лікарі",
                    got == [3000, "2999", 3, 150, "Альошина В.С."], got)
            # закриття вкладки пише без стиснення, потім доущільнюється
            await pg.evaluate("CTStore.get('learning').push({id:'new'}); CTStore.set('learning', CTStore.get('learning')); window.dispatchEvent(new Event('pagehide'))")
            await pg.wait_for_timeout(300)
            T.check("закриття вкладки: запис без стиснення (встигає)", not (await pg.evaluate(RAW, "learning"))["gz"])
            await pg.reload(); await pg.wait_for_timeout(800)
            T.check("прочитано й незжатий запис", await pg.evaluate("CTStore.get('learning').length") == 3001)
            await pg.wait_for_timeout(3600)
            T.check("через кілька секунд доущільнено", (await pg.evaluate(RAW, "learning"))["gz"])
            await ctx.close()

            ctx2, p2 = await page(no_gz=True)
            T.check("старий браузер без CompressionStream: працює без стиснення", not await p2.evaluate("CTStore.compressed()"))
            await p2.evaluate(FILL)
            T.check("запис як є", not (await p2.evaluate(RAW, "learning"))["gz"])
            await p2.reload(); await p2.wait_for_timeout(800)
            T.check("і читається після перезавантаження", await p2.evaluate("CTStore.get('learning').length") == 3000)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")

asyncio.run(main())
