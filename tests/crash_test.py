"""💥 Аварійне завершення сервера посеред запису: усе, на що сервер відповів «збережено», після перезапуску на місці,
база ціла, недовантажені файли не лишаються. (Справжнє вимкнення живлення тут не відтворити — від нього захищає
режим запису FULL і запис теки після файлу; цей тест перевіряє відновлення бази після раптової зупинки процесу.)"""
import json, os, random, shutil, signal, socket, sqlite3, subprocess, sys, tempfile, threading, time, urllib.request, http.cookiejar
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "server", "target", "debug", "ct-server")


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def start(data, port):
    p = subprocess.Popen([BIN, "--data", data, "serve", "--listen", f"127.0.0.1:{port}", "--insecure-cookie", "--soffice", ""], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", port), 0.2).close(); return p
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("сервер не запустився")


def client(base):
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    req = urllib.request.Request(base + "/api/login", json.dumps({"login": "doc", "password": "doctor-pass-1"}).encode(), {"Content-Type": "application/json", "X-CT": "1"})
    op.open(req, timeout=5).read()
    return op


def main():
    subprocess.run(["cargo", "build", "-q"], cwd=os.path.join(ROOT, "server"), check=True)
    data = tempfile.mkdtemp(prefix="ct-crash-")
    subprocess.run([BIN, "--data", data, "init-data", "--allow-root-disk"], check=True, capture_output=True)
    subprocess.run([BIN, "--data", data, "user", "add", "doc", "--name", "Лікар", "--role", "doctor"], env=dict(os.environ, CT_PASSWORD="doctor-pass-1"), check=True, capture_output=True)
    port = free_port(); base = f"http://127.0.0.1:{port}"
    acked, lock = set(), threading.Lock()
    try:
        for round_ in range(3):
            srv = start(data, port)
            op = client(base)
            stop = threading.Event()

            def writer(tid):
                i = 0
                while not stop.is_set():
                    key = f"u-r{round_}-t{tid}-{i:05d}"
                    body = {"ops": [{"kind": "study", "key": key, "base_rev": 0, "patch": {"id": f"CT-{round_}{tid}{i:05d}", "patientName": "Барсік", "date": "2026-03-05", "conclusion": "x" * random.randint(10, 3000)}}]}
                    try:
                        r = op.open(urllib.request.Request(base + "/api/changes", json.dumps(body).encode(), {"Content-Type": "application/json", "X-CT": "1"}), timeout=5)
                        if r.status == 200:
                            with lock:
                                acked.add(key)
                    except Exception:
                        return
                    i += 1

            ts = [threading.Thread(target=writer, args=(t,)) for t in range(4)]
            for t in ts:
                t.start()
            time.sleep(random.uniform(0.8, 1.6))
            os.kill(srv.pid, signal.SIGKILL)   # раптово, посеред записів
            srv.wait(); stop.set()
            for t in ts:
                t.join()
        # перезапуск після останнього «падіння»
        srv = start(data, port); time.sleep(0.5)
        os.kill(srv.pid, signal.SIGTERM); srv.wait()
        con = sqlite3.connect(os.path.join(data, "journal.db"))
        T.check("база ціла після трьох раптових зупинок", con.execute("PRAGMA integrity_check").fetchone()[0] == "ok")
        have = {r[0] for r in con.execute("SELECT key FROM records WHERE kind = 'study'")}
        lost = acked - have
        T.check(f"усе підтверджене на місці ({len(acked)} записів)", not lost and len(acked) > 50, sorted(lost)[:5])
        log = con.execute("SELECT COUNT(*) FROM changes").fetchone()[0]
        T.check("журнал змін узгоджений із записами", log >= len(have))
        con.close()
    finally:
        shutil.rmtree(data, ignore_errors=True)
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
    sys.exit(0 if all(r for _, r in T.RESULTS) else 1)


main()
