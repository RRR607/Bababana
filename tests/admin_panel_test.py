"""⚙️ Панель «Сервер»: лише адміністратор, нагадування про копії, розклад, копія зараз, перевірка, журнал.
Справжній ct-server з копіями в теку (--backup-dir, без дисків і ct-helper). Дані — синтетичні."""
import asyncio, os, shutil, socket, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(__file__))
import e2e_site as T
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "server", "target", "debug", "ct-server")


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


async def until(pg, js, what, timeout=15):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if await pg.evaluate(js):
                return True
        except Exception:
            pass
        await asyncio.sleep(0.15)
    T.check(what, False, "не дочекались")
    return False


async def login(ctx, base, who, pw):
    pg = await ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "401" not in m.text and "Failed to load resource" not in m.text else None)
    await pg.goto(base + "/"); await pg.wait_for_selector("#ctLogin:not([hidden])")
    await pg.fill("[name=username]", who); await pg.fill("[name=password]", pw); await pg.click("#ctLogin .lg-btn")
    await until(pg, "document.getElementById('ctLogin').hidden && !!window.CTServer", "увійшли: " + who)
    return pg, errs


async def main():
    subprocess.run(["cargo", "build", "-q"], cwd=os.path.join(ROOT, "server"), check=True)
    data = tempfile.mkdtemp(prefix="ct-adm-"); bdir = tempfile.mkdtemp(prefix="ct-bk-")
    subprocess.run([BIN, "--data", data, "init-data", "--allow-root-disk"], check=True, capture_output=True)
    for login_, role, pw in (("boss", "admin", "admin-pass-1"), ("doc", "doctor", "doctor-pass-1")):
        subprocess.run([BIN, "--data", data, "user", "add", login_, "--name", login_.title(), "--role", role], env=dict(os.environ, CT_PASSWORD=pw), check=True, capture_output=True)
    port = free_port(); base = f"http://127.0.0.1:{port}"
    srv = subprocess.Popen([BIN, "--data", data, "serve", "--listen", f"127.0.0.1:{port}", "--insecure-cookie", "--backup-dir", bdir], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", port), 0.2).close(); break
        except OSError:
            time.sleep(0.1)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(channel="chrome")
            mk = lambda: b.new_context(viewport={"width": 1280, "height": 860})
            cd = await mk(); await cd.route("https://accounts.google.com/**", lambda r: r.abort())
            pd, ed = await login(cd, base, "doc", "doctor-pass-1")
            await pd.click("#appMenuBtn")
            T.check("лікар не бачить «⚙️ Сервер»", not await pd.query_selector("#ctAdminBtn"))
            T.check("і API панелі йому закрите", await pd.evaluate("fetch('/api/admin/backup').then(r => r.status)") == 403)

            ca = await mk(); await ca.route("https://accounts.google.com/**", lambda r: r.abort())
            pa, ea = await login(ca, base, "boss", "admin-pass-1")
            await until(pa, "getComputedStyle(document.getElementById('ctToast')).display !== 'none' && document.getElementById('ctToast').textContent.indexOf('копі') !== -1", "адміністраторові — нагадування, що копій ще не було")
            await pa.click("#appMenuBtn")
            T.check("адміністратор бачить «⚙️ Сервер»", await pa.is_visible("#ctAdminBtn"))
            await pa.click("#ctAdminBtn")
            await pa.wait_for_selector(".srv-kv")
            txt = await pa.inner_text(".srv-pane")
            T.check("Стан: досліджень, диск, температура, остання копія", all(w in txt for w in ("Досліджень", "Основний диск", "Остання вдала копія")), txt[:200])
            T.check("Стан: попередження про відсутні копії", "Вдалої резервної копії ще не було" in txt)
            await pa.click(".srv-warn [data-go=backup]")
            await pa.wait_for_selector("#srvDaily")
            T.check("Резервні копії: режим теки (перевірка)", "Режим перевірки" in await pa.inner_text(".srv-pane"))
            await pa.fill("#srvDaily", "03:45"); await pa.select_option("#srvEvery", "3")
            await pa.fill("#srvFrom", "21:00"); await pa.fill("#srvTo", "09:00")
            await pa.click("#srvSave")
            await pa.wait_for_selector("#srvErr:not([hidden])")
            T.check("неправильний проміжок — зрозуміла помилка", "раніше" in await pa.inner_text("#srvErr"))
            await pa.fill("#srvFrom", "09:00"); await pa.fill("#srvTo", "19:00"); await pa.click("#srvSave")
            await until(pa, "fetch('/api/admin/backup').then(r => r.json()).then(j => j.settings.daily_at === '03:45' && j.settings.day_every_h === 3)", "налаштування збережено на сервері")
            await pa.wait_for_selector("#srvRun:not([disabled])")
            await pa.click("#srvRun")
            await until(pa, "!!document.querySelector('.srv-table .srv-ok')", "копія зараз — у журналі з ✓", 20)
            row = await pa.inner_text(".srv-table tbody tr")
            T.check("у журналі: вручну, що скопійовано", "вручну" in row and ("нових файлів" in row or "база" in row), row)
            snaps = os.listdir(os.path.join(bdir, "ct-backup"))
            T.check("копія лежить у теці копій", len(snaps) == 1 and os.path.exists(os.path.join(bdir, "ct-backup", snaps[0], "journal.db")), snaps)
            await pa.click("#srvVerify")
            await until(pa, "document.getElementById('srvVerifyRes').textContent.indexOf('✓') === 0", "перевірка останньої копії — ціла")
            await pa.click("[data-tab=state]")
            T.check("після копії попередження зникло", "Вдалої резервної копії ще не було" not in await pa.inner_text(".srv-pane"))
            await pa.click("[data-tab=disks]")
            T.check("Диски: без ct-helper — пояснення, а не помилка", "ct-helper" in await pa.inner_text(".srv-pane") or "теку" in await pa.inner_text(".srv-pane"))
            await pa.click("[data-tab=backup]"); await pa.wait_for_selector(".srv-table")
            await pa.screenshot(path="/tmp/admin_backup.png")
            T.check("без помилок у консолі", not ea and not ed, (ea + ed)[:5])
            await b.close()
    finally:
        srv.terminate(); srv.wait()
        shutil.rmtree(data, ignore_errors=True); shutil.rmtree(bdir, ignore_errors=True)
    print(f"{sum(r for _, r in T.RESULTS)}/{len(T.RESULTS)}")
    sys.exit(0 if all(r for _, r in T.RESULTS) else 1)

asyncio.run(main())
