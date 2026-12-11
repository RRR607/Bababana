"""🧱 Формат запису: старі записи при завантаженні приводяться до поточного формату, але НЕ стають «незбереженими»
(інакше після оновлення сайту весь журнал пішов би в Google заново); дані типів (рентген, дисплазія) виправляються."""
import asyncio, os, subprocess, sys, time, json
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

OLD = [
    {"id": "2393", "seq": 1, "date": "20.11.2026", "patientName": "Старий", "species": "Собака", "owner": "Олег", "bodyPart": "Таз", "withContrast": False},
    {"id": "RG-0005", "seq": 2, "date": "2026-11-21", "patientName": "Рентген", "species": "Кіт", "owner": "Іра", "bodyParts": ["Груди", ""], "modality": "xray",
     "xray": {"projections": "Права бічна", "images": "2", "description": None}, "pathologies": [None], "conclusion": "", "protocolFile": None},
    {"id": "DYS-0003", "seq": 3, "date": "2026-11-22", "patientName": "Дисп", "species": "Собака", "owner": "Петро", "bodyParts": ["Кульшові суглоби"], "modality": "dysplasia",
     "dysplasia": {"hip": {"grade": "B", "norberg": {"l": "106,4", "r": ""}, "rim": {"l": "Округла"}}, "pedigree": None}, "pathologies": [], "conclusion": "HD-B", "protocolFile": None},
]
def canon(o):
    return json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

async def main():
    web = subprocess.Popen([sys.executable, "-m", "http.server", "8132", "-d", T.SITE, "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            ctx = await b.new_context(viewport={"width": 1366, "height": 900})
            await ctx.route("https://accounts.google.com/**", lambda r: r.abort())
            pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto("http://127.0.0.1:8132/__blank__")
            await pg.evaluate("""(a) => {
              localStorage.setItem('vetCTJournal', JSON.stringify(a.studies));
              const rec = {}, snap = {};
              a.studies.forEach((s, i) => { rec[s.id] = {dirty:false, ver:1, row:i+2}; snap[s.id] = a.snaps[i]; });
              localStorage.setItem('ctSyncState', JSON.stringify({meta:{}, rec, tomb:{}, files:{}, snap}));
              localStorage.setItem('ctGoogleSkip', '1');
            }""", {"studies": OLD, "snaps": [canon(s) for s in OLD]})
            await pg.goto("http://127.0.0.1:8132/"); await pg.wait_for_timeout(900)
            get = lambda i: pg.evaluate(f"JSON.parse(JSON.stringify(studies.find(s=>s.id==='{i}')))")
            a, x, d = await get("2393"), await get("RG-0005"), await get("DYS-0003")
            T.check("усі записи — у поточному форматі", [s["schema"] for s in (a, x, d)] == [await pg.evaluate("STUDY_SCHEMA")] * 3)
            T.check("старий КТ: bodyPart → bodyParts, дата ДД.ММ.РРРР → ISO, висновок і файл", a["bodyParts"] == ["Таз"] and "bodyPart" not in a and a["date"] == "2026-11-20"
                    and a["conclusion"] == "" and a["protocolFile"] is None and a["pathologies"] == [], a)
            T.check("рентген: проєкції списком, знімків — число, опис — текст, порожні ділянки й діагнози прибрано",
                    x["xray"] == {"projections": ["Права бічна"], "images": 2, "description": ""} and x["bodyParts"] == ["Груди"] and x["pathologies"] == [], x)
            T.check("дисплазія: кут Норберга числом, порожній — null; старі знахідки не видалено",
                    d["dysplasia"]["hip"]["norberg"] == {"l": 106.4, "r": None} and d["dysplasia"]["hip"]["rim"] == {"l": "Округла"}
                    and d["dysplasia"]["elbow"] is None and d["dysplasia"]["pedigree"] == "", d)
            T.check("після оновлення формату нічого не стало «незбереженим»", await pg.evaluate("CTSync.unsaved()") == 0, await pg.evaluate("CTSync.unsaved()"))
            T.check("відбитки перераховано один раз", await pg.evaluate("CTStore.get('syncState').meta.canonV") == 2)
            T.check("старий запис у таблиці: дата й ділянка видно", "20.11.2026" in await pg.inner_text("#studiesTable tr[data-id='2393']") and "Таз" in await pg.inner_text("#studiesTable tr[data-id='2393']"))
            await pg.reload(); await pg.wait_for_timeout(700)
            T.check("після перезавантаження — так само нічого не «незбережене»", await pg.evaluate("CTSync.unsaved()") == 0)
            # справжня зміна — «незбережена», і лише вона
            await pg.evaluate("(()=>{studies.find(s=>s.id==='RG-0005').conclusion='Нове'; saveStudies();})()")
            T.check("справжня правка — 1 незбережена", await pg.evaluate("CTSync.unsaved()") == 1)
            T.check("без помилок JS", not errs, errs)
    finally:
        web.terminate()
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
asyncio.run(main())
