/* 🔄 Версія сайту.
   1) Після оновлення один раз звіряє, що всі файли з version.json завантажені повністю (той самий SHA-256).
      Якщо на GitHub якийсь файл не завантажився або порожній — показує, яких бракує.
   2) Раз на 30 хв і при поверненні на вкладку перевіряє version.json: якщо вийшла нова версія — пропонує оновити. */
(function () {
  'use strict';
  var meta = document.querySelector('meta[name="ct-version"]');
  var CUR = window.CT_VERSION = meta ? meta.content : '';
  var OK_KEY = (window.CT_KEYS && CT_KEYS.versionOk) || 'ct.version.ok', CHECK_MS = 30 * 60 * 1000, lastCheck = 0, offered = '';

  function bar(id, html, cls) {
    var el = document.getElementById(id);
    if (!el) { el = document.createElement('div'); el.id = id; el.className = 'ver-bar ' + (cls || ''); el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.innerHTML = html;
    return el;
  }
  async function getManifest() {
    var r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('version.json: HTTP ' + r.status);
    return r.json();
  }
  async function hashUrl(url) {
    var r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return 'http-' + r.status;
    var buf = await r.arrayBuffer();
    if (!buf.byteLength) return 'empty';
    var h = await crypto.subtle.digest('SHA-256', buf);
    return Array.prototype.map.call(new Uint8Array(h), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  async function verifyFiles(m) {
    var bad = [], files = Object.keys(m.files || {});
    for (var i = 0; i < files.length; i += 6) {
      await Promise.all(files.slice(i, i + 6).map(async function (f) {
        try { if ((await hashUrl(f + '?t=' + Date.now())) !== m.files[f]) bad.push(f); } catch (e) { bad.push(f); }
      }));
    }
    return bad.sort();
  }
  function offerUpdate(v) {
    if (offered === v) return;
    offered = v;
    var el = bar('verNew', '🔄 Вийшла нова версія журналу. <button type="button" class="ver-go">Оновити</button><button type="button" class="ver-x" aria-label="Пізніше" title="Пізніше">×</button>', 'ver-new');
    el.querySelector('.ver-go').onclick = function () { if (window.hardReload) hardReload(); else location.reload(); };
    el.querySelector('.ver-x').onclick = function () { el.remove(); };
  }
  async function check(first) {
    lastCheck = Date.now();
    var m;
    try { m = await getManifest(); } catch (e) { return; }   // офлайн або файлу ще немає — мовчимо
    if (m.version && m.version !== CUR) { offerUpdate(m.version); return; }
    if (!first || localStorage.getItem(OK_KEY) === CUR) return;
    var bad = await verifyFiles(m);
    if (!bad.length) { localStorage.setItem(OK_KEY, CUR); var w = document.getElementById('verBad'); if (w) w.remove(); return; }
    var el = bar('verBad', '⚠ Завантажено не всі файли оновлення ' + escapeHtml(CUR) + '. Бракує або пошкоджено: <b>' +
      bad.map(escapeHtml).join(', ') + '</b>. Завантажте їх на GitHub ще раз і оновіть сторінку. <button type="button" class="ver-x" aria-label="Закрити" title="Закрити">×</button>', 'ver-bad');
    el.querySelector('.ver-x').onclick = function () { el.remove(); };
  }
  window.CTVersion = { check: check, verifyFiles: verifyFiles };
  if (location.protocol === 'file:') return;
  window.addEventListener('load', function () { setTimeout(function () { check(true); }, 1500); });
  setInterval(function () { check(false); }, CHECK_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastCheck > 5 * 60 * 1000) check(false); });
})();
