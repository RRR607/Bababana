"""Сховище IndexedDB: перенесення зі старого localStorage, знімки-хеші, вкладки, перезавантаження."""
import asyncio, os, subprocess, sys, time, json
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

STUDY = {"id": "CT-0900", "seq": 1, "date": "2026-11-20", "patientName": "Старий", "species": "Собака", "breed": "", "age": "3 р", "weight": "",
         "sex": "Самець", "owner": "Олег", "bodyParts": ["Таз"], "withContrast": False, "contrastType": "", "pathologies": [],
         "conclusion": "", "protocolFile": None}

def canon(o):  # як старий canon() у sync.js: ключі за абеткою, без пробілів
    return json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8106", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1366, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            # старий браузер: усе в localStorage
            await pg.goto("http://127.0.0.1:8106/__blank__")
            await pg.evaluate("""(a) => {
              localStorage.setItem('vetCTJournal', JSON.stringify([a.study]));
              localStorage.setItem('ctSyncState', JSON.stringify({meta:{}, rec:{'CT-0900':{dirty:false,ver:1,row:2}}, tomb:{}, files:{}, snap:{'CT-0900': a.snap}}));
              localStorage.setItem('ctBackups', JSON.stringify([{at:'2026-11-01', kind:'overwritten', study:a.study}]));
              localStorage.setItem('ctGoogleSkip', '1');
            }""", {"study": STUDY, "snap": canon(STUDY)})
            await pg.goto("http://127.0.0.1:8106/"); await pg.wait_for_timeout(800)
            T.check("старі дані перенесено й видно в таблиці", await pg.evaluate("[...document.querySelectorAll('#studiesTable tbody tr')].map(t=>t.dataset.id)") == ["CT-0900"])
            T.check("працює через IndexedDB", await pg.evaluate("CTStore.mode()") == "idb")
            T.check("великі ключі прибрано з localStorage, дрібні лишились",
                    await pg.evaluate("['vetCTJournal','ctSyncState','ctBackups'].every(k => localStorage.getItem(k) === null) && localStorage.getItem(CT_KEYS.googleSkip) === '1' && localStorage.getItem('ctGoogleSkip') === null"))
            T.check("старий знімок перетворено на хеш (ключ — uid «id:CT-0900»), запис не став «незбереженим»",
                    await pg.evaluate("CTStore.get('syncState').snap['id:CT-0900'].startsWith('#') && CTSync.unsaved() === 0"),
                    await pg.evaluate("[CTStore.get('syncState').snap['id:CT-0900'], CTSync.unsaved()]"))
            T.check("резервні копії перенесено", await pg.evaluate("CTStore.get('backups').length") == 1)
            # нове дослідження → у базі після перезавантаження
            await T.fill_study(pg, "CT-0901", "Новий", "2026-11-21")
            await pg.reload(); await pg.wait_for_timeout(600)
            T.check("після перезавантаження дані з IndexedDB", sorted(await pg.evaluate("studies.map(s=>s.id)")) == ["CT-0900", "CT-0901"])
            T.check("нове — «незбережене» (1)", await pg.evaluate("CTSync.unsaved()") == 1)
            T.check("новому дослідженню дано наступний № (2)", await pg.evaluate("studies.find(s=>s.id==='CT-0901').seq") == 2)
            dup = await pg.evaluate("""(()=>{const a=studies.find(s=>s.id==='CT-0900'), b=studies.find(s=>s.id==='CT-0901');
                b.seq = a.seq; const ch = ensureStudySeq(); return [ch, a.seq, b.seq, ensureStudySeq()]})()""")
            T.check("однаковий № з двох ПК: старіше лишає номер, інше — наступний вільний", dup == [True, 1, 3, False], dup)
            # дві вкладки: зміна в одній з'являється в іншій
            p2 = await ctx.new_page(); p2.on("pageerror", lambda e: errs.append(str(e)))
            await p2.goto("http://127.0.0.1:8106/"); await p2.wait_for_timeout(600)
            await T.fill_study(p2, "CT-0902", "З вкладки 2", "2026-11-22")
            await pg.wait_for_timeout(600)
            T.check("інша вкладка підхопила зміну без перезавантаження", "CT-0902" in await pg.evaluate("studies.map(s=>s.id)"))
            T.check("у першій вкладці лічильник незбережених оновився", await pg.evaluate("CTSync.unsaved()") == 2, await pg.evaluate("CTSync.unsaved()"))
            # великий журнал: 3000 досліджень — запис і читання без помилок
            await pg.evaluate("""(() => { for (let i = 0; i < 3000; i++) studies.push({id:'BIG-'+i, date:'2026-01-01', patientName:'Т'+i, species:'Кішка', breed:'', age:'1', weight:'',
                sex:'Самка', owner:'В', bodyParts:['Голова'], withContrast:false, contrastType:'', pathologies:[{id:'p'+i,shortId:'D-1',category:'Інше',diagnosis:'Діагноз '+i,location:'x'.repeat(200),notes:'y'.repeat(400)}],
                conclusion:'z'.repeat(1500), protocolFile:null}); saveStudies(); })()""")
            await pg.evaluate("CTStore.flush()")
            await pg.reload(); await pg.wait_for_timeout(1500)
            n = await pg.evaluate("studies.length")
            T.check("3000+ досліджень (~7 МБ) зберігаються — більше, ніж вміщав localStorage", n == 3003, n)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
