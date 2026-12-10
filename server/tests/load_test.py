"""Навантажувальний тест ct-server: журнал «за 5 років» і кілька ПК одночасно.
Запуск: python3 tests/load_test.py target/release/ct-server
Дані синтетичні. Критерії з плану: API < 100 мс, відкриття журналу < 1 с."""
import concurrent.futures as cf, json, os, random, statistics, subprocess, sys, tempfile, time, urllib.request, http.cookiejar

BIN = sys.argv[1] if len(sys.argv) > 1 else "target/release/ct-server"
N_STUDIES, CLIENTS, WRITES_PER_CLIENT = 36_000, 5, 200
PORT = 8188
data = tempfile.mkdtemp()
env = dict(os.environ, CT_PASSWORD="load-test-pass")
subprocess.run([BIN, "--data", data, "user", "add", "load", "--name", "Навантаження", "--role", "admin"], env=env, check=True, capture_output=True)
srv = subprocess.Popen([BIN, "--data", data, "serve", "--listen", f"127.0.0.1:{PORT}", "--insecure-cookie"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
BASE = f"http://127.0.0.1:{PORT}"

def opener():
    o = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    o.open(req("/api/login", {"login": "load", "password": "load-test-pass"}))
    return o

def req(path, body=None, headers=None):
    h = {"x-ct": "1", "content-type": "application/json", **(headers or {})}
    return urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(), headers=h)

def call(o, path, body=None, headers=None):
    t = time.perf_counter()
    with o.open(req(path, body, headers)) as r:
        raw = r.read()
    return (time.perf_counter() - t) * 1000, raw

def study(i):
    y, d = 2022 + i // 7200, i % 7200
    return {"id": f"CT-{i:06d}", "date": f"{y}-{1 + d % 12:02d}-{1 + d % 28:02d}", "species": random.choice(["Собака", "Кіт"]),
            "breed": "Синтетична", "age": f"{1 + i % 15} р.", "patientName": f"Пацієнт {i}", "owner": f"Власник {i}",
            "bodyParts": random.sample(["Голова", "Грудна клітка", "Черевна порожнина", "Хребет", "Таз"], 2),
            "diagnoses": random.sample(["Діагноз А", "Діагноз Б", "Діагноз В", "Діагноз Г"], 2), "contrast": i % 3 == 0,
            "conclusion": "Синтетичний текст заключення для навантажувального тесту. " * 6}

def pct(xs, p):
    xs = sorted(xs); return xs[min(len(xs) - 1, int(len(xs) * p))]

try:
    for _ in range(50):
        try: urllib.request.urlopen(BASE + "/healthz"); break
        except Exception: time.sleep(0.1)
    o = opener()
    t = time.perf_counter()
    for b in range(0, N_STUDIES, 1000):
        call(o, "/api/changes", {"ops": [{"kind": "study", "key": f"CT-{i:06d}", "patch": study(i)} for i in range(b, b + 1000)]})
    print(f"Наповнення: {N_STUDIES} досліджень за {time.perf_counter() - t:.1f} с")

    # 1) перше відкриття на новому ПК: увесь журнал сторінками (стиснення gzip, як у браузері)
    import gzip
    t = time.perf_counter(); since, total, size, plain = 0, 0, 0, 0
    while True:
        ms, raw = call(o, f"/api/changes?since={since}", headers={"accept-encoding": "gzip"})
        size += len(raw); raw = gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw; plain += len(raw)
        j = json.loads(raw); total += len(j["items"]); since = j["rev"]
        if not j["more"]: break
    full = time.perf_counter() - t
    print(f"Повна синхронізація нового ПК: {total} записів, {plain/1e6:.1f} МБ JSON → {size/1e6:.1f} МБ по мережі, {full:.2f} с")

    # 2) звичайне відкриття: лише нове
    lat = [call(o, f"/api/changes?since={since}")[0] for _ in range(200)]
    print(f"Відкриття журналу (лише зміни): медіана {statistics.median(lat):.1f} мс, p95 {pct(lat, .95):.1f} мс")

    # 3) кілька ПК одночасно пишуть і читають
    def worker(k):
        c = opener(); w, r = [], []
        my_since = since
        for n in range(WRITES_PER_CLIENT):
            key = f"CT-{random.randrange(N_STUDIES):06d}"
            w.append(call(c, "/api/changes", {"ops": [{"kind": "study", "key": key, "base_rev": 0, "patch": {"note": f"ПК{k} правка {n}"}}]})[0])
            ms, raw = call(c, f"/api/changes?since={my_since}", headers={"accept-encoding": "gzip"})
            r.append(ms); my_since = json.loads(__import__("gzip").decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)["rev"]
        return w, r
    t = time.perf_counter()
    with cf.ThreadPoolExecutor(CLIENTS) as ex:
        res = list(ex.map(worker, range(CLIENTS)))
    dur = time.perf_counter() - t
    W = [x for w, _ in res for x in w]; R = [x for _, r in res for x in r]
    print(f"{CLIENTS} ПК одночасно, {len(W)} записів + {len(R)} читань за {dur:.1f} с ({(len(W)+len(R))/dur:.0f} запитів/с)")
    print(f"  запис: медіана {statistics.median(W):.1f} мс, p95 {pct(W, .95):.1f} мс, макс {max(W):.1f} мс")
    print(f"  читання: медіана {statistics.median(R):.1f} мс, p95 {pct(R, .95):.1f} мс")

    ms, raw = call(o, "/", headers={"accept-encoding": "br"})
    st = json.loads(call(o, "/api/admin/status")[1])
    print(f"index.html: {ms:.1f} мс; база {st['db_bytes']/1e6:.1f} МБ; записів у журналі змін {st['rev']}")
    ok = full < 15 and pct(W, .95) < 100 and pct(R, .95) < 100 and statistics.median(lat) < 100
    print("РЕЗУЛЬТАТ:", "OK" if ok else "ПОВІЛЬНО")
finally:
    srv.terminate()
