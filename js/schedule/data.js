/* 📅 Графік лікарів — дані.
   Джерело: зашифрований schedule.enc із сайту графіка (той самий, що читає https://gbal7848.github.io/schedule/).
   Файл: «SCH1» + сіль(16) + iv(12) + AES-GCM(xlsx); ключ з пароля через PBKDF2-SHA256 (600 000 ітерацій).
   Розшифровка й розбір — у браузері; розібраний графік кешується (CTStore «scheduleData»),
   тож без мережі видно останній завантажений. Розбір Excel повторює логіку сайту графіка
   (блоки «дні тижня → дати → рядки лікарів», місяці, відпустка, правила rules.json). */
'use strict';

var SCHED_DEFAULT_URL = 'https://gbal7848.github.io/schedule/schedule.enc';
var SCHED_XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
var SCHED_PBKDF2_ITER = 600000;
var SCHED_CFG_KEY = 'ctSchedule';           // {url}
var SCHED_PASS_KEY = 'ctSchedulePass';      // пароль графіка (лише в цьому браузері)
var SCHED_SITE_PASS_KEY = 'scheduleApp:pass'; // пароль, збережений сайтом графіка (той самий домен)
var SCHED_MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
var SCHED_WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
var SCHED_THEME = ['FFFFFF', '000000', 'EEECE1', '1F497D', '4F81BD', 'C0504D', '9BBB59', '8064A2', '4BACC6', 'F79646'];

function schedCfg() { var c = {}; try { c = JSON.parse(localStorage.getItem(SCHED_CFG_KEY) || '{}') || {}; } catch (e) {} c.url = c.url || SCHED_DEFAULT_URL; return c; }
function schedSaveCfg(c) { try { localStorage.setItem(SCHED_CFG_KEY, JSON.stringify({ url: c.url && c.url !== SCHED_DEFAULT_URL ? c.url : '' })); } catch (e) {} }
function schedPass() {
  try { return localStorage.getItem(SCHED_PASS_KEY) || localStorage.getItem(SCHED_SITE_PASS_KEY) || ''; } catch (e) { return ''; }
}
function schedSetPass(p) { try { if (p) localStorage.setItem(SCHED_PASS_KEY, p); else localStorage.removeItem(SCHED_PASS_KEY); } catch (e) {} }
function schedBase(url) { return String(url || '').replace(/[^\/]*$/, ''); }
function schedNameKey(n) { return String(n || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

/* ── правила (як на сайті графіка): відпустка, «не зміна» ── */
var SCHED_DEFAULT_RULES = [
  { id: 'trinity', match: [{ word: 'триніті', type: 'fuzzy' }, { word: 'triniti', type: 'fuzzy' }, { word: 'trinity', type: 'fuzzy' }], effects: {} },
  { id: 'care', match: [{ word: 'care', type: 'exact' }, { word: 'кейр', type: 'prefix' }], effects: {} },
  { id: 'vacation', match: [{ word: 'відпустка', type: 'fuzzy' }], effects: { vacation: true, countAsShift: false } },
  { id: 'night', match: [{ word: 'ніч', type: 'prefix' }, { word: 'черг', type: 'prefix' }], effects: { night: true } },
  { id: 'conferences', match: [{ word: 'конф', type: 'prefix' }, { word: 'коф', type: 'prefix' }, { word: 'ортонейро', type: 'prefix' },
    { word: 'vetspace', type: 'contains' }, { word: 'ветспейс', type: 'contains' }, { word: 'vetseminar', type: 'contains' },
    { word: 'ветсемінар', type: 'contains' }, { word: 'ветсемінра', type: 'contains' }], effects: { countAsShift: false } }
];
var schedRules = SCHED_DEFAULT_RULES;
function schedNormRules(j) {
  if (!j || !Array.isArray(j.rules)) return null;
  var out = j.rules.filter(function(r) { return r && r.enabled !== false && Array.isArray(r.match); }).map(function(r) {
    var e = r.effects || {};
    return { id: r.id, match: r.match.filter(function(m) { return m && m.word; }).map(function(m) { return { word: String(m.word).trim().toLowerCase(), type: m.type || 'prefix' }; }),
      effects: { vacation: !!e.vacation, countAsShift: e.countAsShift !== false } };
  });
  return out.length ? out : null;
}
function schedLev(a, b) {
  var n = b.length, dp = [], i, j;
  for (j = 0; j <= n; j++) dp[j] = j;
  for (i = 1; i <= a.length; i++) {
    var prev = dp[0]; dp[0] = i;
    for (j = 1; j <= n; j++) { var t = dp[j]; dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]); prev = t; }
  }
  return dp[n];
}
function schedHits(text) {
  if (!text) return [];
  var low = text.toLowerCase(), tokens = low.split(/[^a-zа-яіїєґ']+/i).filter(Boolean);
  var flat = low.replace(/[^a-zа-яіїєґ0-9]+/g, '');
  return schedRules.filter(function(r) {
    return r.match.some(function(m) {
      if (m.type === 'exact') return tokens.indexOf(m.word) !== -1;
      if (m.type === 'contains') return flat.indexOf(m.word.replace(/[^a-zа-яіїєґ0-9]+/g, '')) !== -1;
      if (m.type === 'fuzzy') {
        var md = Math.max(1, Math.round(m.word.length * 0.25));
        return tokens.some(function(w) { return Math.abs(w.length - m.word.length) <= md + 1 && schedLev(w, m.word) <= md; });
      }
      return tokens.some(function(w) { return w.indexOf(m.word) === 0; });
    });
  });
}
function schedIsVacationText(t) { return schedHits(t).some(function(r) { return r.effects.vacation; }); }
function schedNotShift(t) { return schedHits(t).some(function(r) { return r.effects.countAsShift === false; }); }

/* ── розбір Excel (логіка сайту графіка) ── */
function schedThemeColor(f) {
  var base = SCHED_THEME[f.theme]; if (!base) return null;
  var t = f.tint || 0;
  var adj = function(v) { return Math.max(0, Math.min(255, Math.round(t < 0 ? v * (1 + t) : v * (1 - t) + 255 * t))); };
  return '#' + [0, 2, 4].map(function(i) { return adj(parseInt(base.slice(i, i + 2), 16)).toString(16).padStart(2, '0'); }).join('').toUpperCase();
}
function schedGrid(ws) {
  if (!ws || !ws['!ref']) return [];
  var X = window.XLSX, range = X.utils.decode_range(ws['!ref']), grid = [];
  for (var r = range.s.r; r <= range.e.r; r++) {
    var row = [];
    for (var c = range.s.c; c <= range.e.c; c++) {
      var cell = ws[X.utils.encode_cell({ r: r, c: c })], v = '', bg = null;
      if (cell) v = cell.w !== undefined ? cell.w : (cell.v !== undefined ? String(cell.v) : '');
      if (cell && cell.s) {
        var f = cell.s.fgColor || cell.s.bgColor;
        if (f && f.rgb && !/^(FFFFFFFF|00000000|FFFFFF)$/i.test(f.rgb)) bg = '#' + f.rgb.slice(-6).toUpperCase();
        else if (f && f.rgb === undefined && f.theme !== undefined) { var th = schedThemeColor(f); if (th && th !== '#FFFFFF') bg = th; }
      }
      row.push({ v: String(v || '').trim(), bg: bg });
    }
    grid.push(row);
  }
  return grid;
}
function schedIsWdRow(row) { return row.filter(function(c) { var v = (c.v || '').toLowerCase(); return SCHED_WD.some(function(w) { return v.indexOf(w) === 0; }); }).length >= 4; }
function schedIsDateRow(row) { return row.filter(function(c) { return /^([1-9]|[12][0-9]|3[01])$/.test(c.v || ''); }).length >= 4; }
function schedIsMonth(l) { return SCHED_MONTHS.indexOf(String(l || '').trim().toLowerCase()) !== -1; }
function schedIsSection(l) { var t = l.trim(); return !!t && (/:$/.test(t) || !/\s/.test(t)); }
function schedBlocks(grid) {
  var blocks = [], i = 0, month = null;
  while (i < grid.length) {
    if (!schedIsWdRow(grid[i])) { i++; continue; }
    var wd = grid[i], head = (wd[0] && wd[0].v || '').trim();
    if (schedIsMonth(head)) month = head;
    var dRow = null, j = i + 1;
    if (j < grid.length && schedIsDateRow(grid[j])) { dRow = grid[j]; j++; }
    var cols = [], maxLen = Math.max(wd.length, dRow ? dRow.length : 0);
    for (var c = 1; c < maxLen; c++) {
      var day = dRow && dRow[c] ? (dRow[c].v || '').trim() : '', w = ((wd[c] && wd[c].v) || '').trim().toLowerCase().slice(0, 2);
      if (/^\d{1,2}$/.test(day) && SCHED_WD.indexOf(w) !== -1) cols.push({ idx: c, day: parseInt(day, 10) });
    }
    var block = { month: month, cols: cols, rows: [] }, k = j;
    while (k < grid.length && !schedIsWdRow(grid[k])) {
      var r = grid[k], label = ((r[0] && r[0].v) || '').trim();
      if (label) {
        if (schedIsMonth(label)) month = label;
        else if (!schedIsSection(label)) {
          var marks = {};
          cols.forEach(function(col) { var cell = r[col.idx]; if (cell && (cell.v || cell.bg)) marks[col.day] = { t: cell.v || '', c: cell.bg }; });
          block.rows.push({ label: label, marks: marks });
        }
      }
      k++;
    }
    if (cols.length) blocks.push(block);
    i = k;
  }
  var first = -1;
  blocks.some(function(b, x) { if (b.month) { first = x; return true; } return false; });
  if (first === -1) blocks.forEach(function(b) { b.month = 'Січень'; });
  else for (var x = 0; x < first; x++) blocks[x].month = 'Січень';
  return blocks;
}
/* Робочий зошит → { months: { 'YYYY-MM': { 'ключ лікаря': {name, sheet, days:{d:{c,t}}} } }, doctors: {ключ: ім'я} }.
   Рік — з назви аркуша (4 цифри), інакше поточний. Якщо лікар є на кількох аркушах того самого року —
   день береться з першого аркуша, де комірка не порожня. */
function schedParseWorkbook(wb, now) {
  now = now || new Date();
  var months = {}, doctors = {};
  wb.SheetNames.forEach(function(sheet) {
    var ym = /(20\d\d)/.exec(sheet), year = ym ? +ym[1] : now.getFullYear();
    schedBlocks(schedGrid(wb.Sheets[sheet])).forEach(function(b) {
      var mi = SCHED_MONTHS.indexOf(String(b.month || '').trim().toLowerCase());
      if (mi === -1) return;
      var mk = year + '-' + (mi < 9 ? '0' : '') + (mi + 1), M = months[mk] || (months[mk] = {});
      b.rows.forEach(function(row) {
        var key = schedNameKey(row.label);
        if (!doctors[key]) doctors[key] = row.label.replace(/\s+/g, ' ').trim();
        var e = M[key] || (M[key] = { sheets: [], days: {} });
        if (e.sheets.indexOf(sheet) === -1) e.sheets.push(sheet);
        Object.keys(row.marks).forEach(function(d) { if (!e.days[d]) e.days[d] = row.marks[d]; });
      });
    });
  });
  return { months: months, doctors: doctors };
}
/* Відпустка (як на сайті графіка): від комірки зі словом «відпустка» діапазон розширюється в обидва боки,
   поки колір той самий; чорні комірки не займаються. Повертає {день: true}. */
function schedVacationDays(days) {
  var list = Object.keys(days).map(Number).sort(function(a, b) { return a - b; }), vac = {};
  var isBlack = function(d) { return days[d] && days[d].c === '#000000'; };
  list.forEach(function(d, i) {
    if (isBlack(d) || !schedIsVacationText(days[d].t)) return;
    var ref = days[d].c, lo = i, hi = i;
    while (lo > 0 && list[lo - 1] === list[lo] - 1 && !isBlack(list[lo - 1]) && days[list[lo - 1]].c === ref) lo--;
    while (hi < list.length - 1 && list[hi + 1] === list[hi] + 1 && !isBlack(list[hi + 1]) && days[list[hi + 1]].c === ref) hi++;
    for (var k = lo; k <= hi; k++) vac[list[k]] = true;
  });
  return vac;
}
function schedShiftCount(days) {
  var vac = schedVacationDays(days);
  return Object.keys(days).filter(function(d) { var x = days[d]; return (x.t || x.c) && !vac[d] && !schedNotShift(x.t); }).length;
}
function schedVacationFrom(days) {
  var vac = Object.keys(schedVacationDays(days)).map(Number).sort(function(a, b) { return a - b; });
  return vac.length ? vac : null;
}

/* ── завантаження ── */
var schedXlsxPromise = null;
function schedLoadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (schedXlsxPromise) return schedXlsxPromise;
  schedXlsxPromise = new Promise(function(resolve, reject) {
    var s = document.createElement('script');
    s.src = SCHED_XLSX_URL; s.async = true;
    s.onload = function() { window.XLSX ? resolve(window.XLSX) : reject(new Error('Бібліотека Excel не завантажилась')); };
    s.onerror = function() { schedXlsxPromise = null; reject(new Error('Не вдалося завантажити бібліотеку Excel — перевірте інтернет')); };
    document.head.appendChild(s);
  });
  return schedXlsxPromise;
}
async function schedDecrypt(buf, password) {
  var b = new Uint8Array(buf);
  if (b.length < 33 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'SCH1') throw new Error('Невірний формат файлу графіка');
  var km = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  var key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b.slice(4, 20), iterations: SCHED_PBKDF2_ITER, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(20, 32) }, key, b.slice(32));
}
async function schedDigest(buf) {
  var h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.prototype.map.call(h.slice(0, 12), function(x) { return x.toString(16).padStart(2, '0'); }).join('');
}
function schedData() { return (window.CTStore && CTStore.get('scheduleData')) || null; }

/* Завантажити свіжий графік. askPass(wrong) → Promise<пароль|null>. Повертає {changed, data} або кидає помилку
   ({offline}/{noPass}/{message}). Якщо файл не змінився — не розшифровує вдруге. */
var schedBusy = null;
function schedRefresh(askPass) {
  if (schedBusy) return schedBusy;
  schedBusy = (async function() {
    if (!(window.crypto && crypto.subtle)) throw new Error('Браузер не підтримує розшифрування (потрібен https)');
    var cfg = schedCfg(), res;
    try { res = await fetch(cfg.url + (cfg.url.indexOf('?') === -1 ? '?' : '&') + 't=' + Date.now(), { cache: 'no-store' }); }
    catch (e) { var off = new Error('Немає зв\'язку з сайтом графіка'); off.offline = true; throw off; }
    if (!res.ok) throw new Error('Файл графіка недоступний (HTTP ' + res.status + ')');
    var enc = await res.arrayBuffer(), hash = await schedDigest(enc), old = schedData();
    var lm = res.headers.get('Last-Modified'), fileAt = lm && !isNaN(new Date(lm)) ? new Date(lm).toISOString() : '';
    try {   // правила розпізнавання з сайту графіка (необов'язково)
      var rr = await fetch(schedBase(cfg.url) + 'rules.json', { cache: 'no-cache' });
      if (rr.ok) { var nr = schedNormRules(await rr.json()); if (nr) { schedRules = nr; try { localStorage.setItem('ctScheduleRules', JSON.stringify({ rules: nr })); } catch (e) {} } }
    } catch (e) {}
    if (old && old.hash === hash && old.months) { old.checkedAt = new Date().toISOString(); if (fileAt) old.fileAt = fileAt; CTStore.set('scheduleData', old); return { changed: false, data: old }; }
    var pass = schedPass(), plain = null, wrong = false;
    for (var attempt = 0; attempt < 3 && !plain; attempt++) {
      if (!pass) {
        pass = askPass ? await askPass(wrong) : null;
        if (!pass) { var np = new Error(wrong ? 'Невірний пароль графіка' : 'Потрібен пароль графіка'); np.noPass = true; throw np; }
      }
      try { plain = await schedDecrypt(enc, pass); schedSetPass(pass); }
      catch (e) { wrong = true; pass = ''; schedSetPass(''); }
    }
    if (!plain) { var wp = new Error('Невірний пароль графіка'); wp.noPass = true; throw wp; }
    var X = await schedLoadXlsx();
    var parsed = schedParseWorkbook(X.read(new Uint8Array(plain), { type: 'array', cellStyles: true }));
    var data = { hash: hash, fileAt: fileAt, loadedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), months: parsed.months, doctors: parsed.doctors };
    CTStore.set('scheduleData', data);
    return { changed: true, data: data };
  })();
  return schedBusy.finally(function() { schedBusy = null; });
}
(function() { try { var r = schedNormRules(JSON.parse(localStorage.getItem('ctScheduleRules') || 'null')); if (r) schedRules = r; } catch (e) {} })();
