/* Спільні допоміжні функції для всього сайту (підключається першим).
   Тут — те, що раніше було написано в кількох місцях по-різному: екранування, відмінювання,
   формати дат, підвантаження бібліотек, діалог перейменування. */
'use strict';

/* Текст → безпечний для вставки в HTML. */
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ── 🛡 Безпечна збірка HTML ─────────────────────────────────────────────
   html`<td>${a}</td>` — кожне значення всередині ${} екранується автоматично; забути екранування неможливо.
     • html`…` повертає SafeHtml — його можна вкладати в інший html`…` без повторного екранування;
     • масив значень склеюється (кожен елемент — за тими самими правилами);
     • null / undefined / false — порожньо;
     • raw(рядок) — свідомо готовий HTML (лише для власної розмітки сайту, ніколи для даних).
   Вставляти в сторінку — лише setHtml(el, h) / addHtml(el, де, h): вони приймають SafeHtml; звичайний рядок
   показують ЯК ТЕКСТ (і запам'ятовують у window.__htmlUnsafe — тести перевіряють, що таких немає).
   Тест tests/unit_html.js стежить, щоб .innerHTML / insertAdjacentHTML ніде, крім цього файлу, не з'явились. */
function SafeHtml(s) { this.s = s; }
SafeHtml.prototype.toString = function() { return this.s; };
function raw(s) { return s instanceof SafeHtml ? s : new SafeHtml(s == null ? '' : String(s)); }
function htmlValue(v) {
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(htmlValue).join('');
  if (v == null || v === false) return '';
  return escapeHtml(v);
}
function html(strings) {
  var out = strings[0];
  for (var i = 1; i < strings.length; i++) out += htmlValue(arguments[i]) + strings[i];
  return new SafeHtml(out);
}
/* Багаторядковий текст → html`…` з <br> (текст екранується). */
function htmlLines(t) { return raw(escapeHtml(t == null ? '' : t).replace(/\n/g, '<br>')); }
function htmlJoin(list, sep) { return new SafeHtml((list || []).map(htmlValue).join(sep == null ? '' : htmlValue(sep))); }
function asSafeHtml(h, where) {
  if (h instanceof SafeHtml) return h.s;
  if (h == null || h === '') return '';
  try { (window.__htmlUnsafe = window.__htmlUnsafe || []).push(where + ': ' + String(h).slice(0, 80)); } catch (e) {}
  if (typeof console !== 'undefined') console.warn('[html] рядок замість html`…` — показано як текст:', where, String(h).slice(0, 80));
  return escapeHtml(h);
}
function setHtml(el, h) { if (el) el.innerHTML = asSafeHtml(h, (el.id || el.className || el.tagName)); return el; }
function addHtml(el, where, h) { if (el) el.insertAdjacentHTML(where, asSafeHtml(h, (el.id || el.className || el.tagName))); return el; }

/* Відмінювання за числом: plural(3, 'раз', 'рази', 'разів') → 'рази'. */
function plural(n, one, few, many) {
  var a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
/* Те саме з числом попереду: pluralN(2, 'раз', 'рази', 'разів') → '2 рази'. */
function pluralN(n, one, few, many) { return n + ' ' + plural(n, one, few, many); }

/* ── Дати ──
   У даних дати зберігаються як «РРРР-ММ-ДД» (дослідження) або ISO-час UTC (позначки «коли»).
   Показуємо по-українськи й завжди в місцевому часі. */
function pad2(n) { return (n < 10 ? '0' : '') + n; }
/* Date → «РРРР-ММ-ДД» за місцевим часом. */
function localDay(d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
/* «2026-11-27» (або ISO-час) → «27.11.2026». ISO-час із «Z»/зсувом спершу переводиться в місцевий. */
function uaDate(v) {
  var s = String(v || '');
  if (/T\d{2}:\d{2}/.test(s) && /(Z|[+-]\d{2}:?\d{2})$/.test(s)) { var d = new Date(s); if (!isNaN(d)) s = localDay(d); }
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[3] + '.' + m[2] + '.' + m[1] : s;
}
/* Як uaDate, але порожнє для нерозпізнаного. */
function uaDateOrEmpty(v) { var r = uaDate(v); return /^\d{2}\.\d{2}\.\d{4}$/.test(r) ? r : ''; }
/* ISO-час / Date → «27.11.2026 14:05» (місцевий час). Рядок «РРРР-ММ-ДДTГГ:ХХ» без зсуву — як є. */
function uaDateTime(v) {
  if (!v) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return uaDate(v);
  var s = String(v), m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (m) return m[3] + '.' + m[2] + '.' + m[1] + ' ' + m[4] + ':' + m[5];
  var d = v instanceof Date ? v : new Date(s);
  if (isNaN(d)) return uaDate(s);
  return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
/* ISO-час → «РРРР-ММ-ДДTГГ:ХХ» місцевого часу (для полів datetime-local). */
function localDateTime(iso) {
  var d = new Date(iso);
  if (!iso || isNaN(d)) return '';
  return localDay(d) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
/* ISO-час → «14:05» сьогодні, інакше «27.11 14:05». */
function shortWhen(iso) {
  var d = new Date(iso); if (isNaN(d)) return '';
  var t = new Date(), hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  return d.toDateString() === t.toDateString() ? hm : pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + ' ' + hm;
}

/* ── Підвантаження сторонньої бібліотеки на вимогу (один раз). ──
   loadScript(url, 'XLSX', {integrity}) → Promise<window.XLSX>. integrity — SRI-хеш (перевірка, що CDN віддав саме той файл). */
var loadedScripts = {};
function loadScript(url, globalName, opts) {
  opts = opts || {};
  if (globalName && window[globalName]) return Promise.resolve(window[globalName]);
  if (loadedScripts[url]) return loadedScripts[url];
  loadedScripts[url] = new Promise(function(resolve, reject) {
    var s = document.createElement('script');
    s.src = url; s.async = true;
    if (opts.integrity) { s.integrity = opts.integrity; s.crossOrigin = 'anonymous'; }
    s.onload = function() {
      if (globalName && !window[globalName]) { delete loadedScripts[url]; reject(new Error(opts.name ? opts.name + ' не завантажилась' : 'бібліотека не завантажилась')); return; }
      resolve(globalName ? window[globalName] : true);
    };
    s.onerror = function() { delete loadedScripts[url]; reject(new Error('не вдалося завантажити ' + (opts.name || 'бібліотеку') + ' — перевірте інтернет')); };
    document.head.appendChild(s);
  });
  return loadedScripts[url];
}

/* ── ✎ Діалог перейменування елемента довідника (ділянки тіла, діагнози). ──
   o: { title, oldName, used (скільки досліджень), exists(name) → true, якщо така назва вже є }
   → Promise<{ name, inStudies } | null> */
function renameDialog(o) {
  var used = o.used || 0;
  var pr = uiDialog({ title: o.title || '✎ Перейменувати', okText: 'Зберегти', message: 'Нова назва для «' + o.oldName + '».',
    fields: [{ label: 'Назва', value: o.oldName, select: true }].concat(used ? [{ label: 'Замінити й у ' + used + ' ' + plural(used, 'збереженому дослідженні', 'збережених дослідженнях', 'збережених дослідженнях'), type: 'checkbox', checked: true }] : []),
    validate: function(v) {
      var n = v[0].trim();
      if (!n) return 'Введіть назву';
      if (n !== o.oldName && o.exists && o.exists(n)) return o.existsMsg || 'Така назва вже є в списку';
      return '';
    } });
  return pr.then(function(r) {
    if (!r.ok) return null;
    var n = r.values[0].trim();
    return n === o.oldName ? null : { name: n, inStudies: used ? !!r.values[1] : false };
  });
}

/* SHA-256 (рядок UTF-8 → hex). Синхронна, без бібліотек — для перевірки пароля у вікні без очікування. */
function sha256(str) {
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  var bytes = Array.prototype.slice.call(new TextEncoder().encode(String(str)));
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (var i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 255);
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], W = new Array(64);
  var rotr = function(x, n) { return (x >>> n) | (x << (32 - n)); };
  for (var off = 0; off < bytes.length; off += 64) {
    for (var t = 0; t < 16; t++) W[t] = (bytes[off + t * 4] << 24) | (bytes[off + t * 4 + 1] << 16) | (bytes[off + t * 4 + 2] << 8) | bytes[off + t * 4 + 3];
    for (t = 16; t < 64; t++) {
      var s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3), s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (t = 0; t < 64; t++) {
      var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), ch = (e & f) ^ (~e & g), t1 = (h + S1 + ch + K[t] + W[t]) | 0;
      var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), maj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map(function(x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
}
