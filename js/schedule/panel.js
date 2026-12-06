/* 📅 Графік лікарів — бічна панель із календарями закріплених лікарів.
   Кольори комірок — оригінальні з файлу графіка. Набір і порядок закріплених — з аркуша «Кеш графіка»
   (колонка «Порядок» редагується прямо в таблиці; нові закріплені додаються в кінець).
   Вигляд: 1 або 2 календарі в рядку (за замовчуванням 1; запам'ятовується в браузері). */
'use strict';

var SCHED_COLS_KEY = 'ctScheduleCols';
var SCHED_MONTHS_UA = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
var SCHED_MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
var schedView = { y: 0, m: 0, open: false, timer: null, status: '', err: '', pinsMsg: '', syncTimer: null };

function schedCols() { try { return localStorage.getItem(SCHED_COLS_KEY) === '2' ? 2 : 1; } catch (e) { return 1; } }
function schedReadable(hex) {
  var m = /^#([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '';
  var n = parseInt(m[1], 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 < 0.5 ? '#fff' : '#1b1b1b';
}
function schedYm(y, m) { return y + '-' + (m < 9 ? '0' : '') + (m + 1); }
function schedTime(iso) { var d = new Date(iso); if (isNaN(d)) return ''; var p = function(n) { return (n < 10 ? '0' : '') + n; }; var t = new Date(); return (d.toDateString() === t.toDateString() ? '' : p(d.getDate()) + '.' + p(d.getMonth() + 1) + ' ') + p(d.getHours()) + ':' + p(d.getMinutes()); }

function schedEnsureDom() {
  var el = document.getElementById('schedDrawer');
  if (el) return el;
  el = document.createElement('aside');
  el.id = 'schedDrawer'; el.className = 'sched-drawer'; el.hidden = true;
  el.setAttribute('aria-label', 'Графік лікарів');
  el.innerHTML =
    '<header class="sched-head"><h2>📅 Графік</h2>' +
      '<span class="sched-seg" role="group" title="Графіків у рядку"><button type="button" data-cols="1" title="Один графік у рядку">▭</button><button type="button" data-cols="2" title="Два графіки в рядку">▭▭</button></span>' +
      '<button type="button" class="sched-add" id="schedAddBtn">＋ Лікар</button>' +
      '<button type="button" class="sched-close" id="schedCloseBtn" title="Закрити (Esc)" aria-label="Закрити">✕</button></header>' +
    '<div class="sched-nav"><button type="button" data-step="-1" title="Попередній місяць">‹</button><div class="sched-month" id="schedMonth"></div>' +
      '<button type="button" data-step="1" title="Наступний місяць">›</button><button type="button" id="schedTodayBtn">Сьогодні</button></div>' +
    '<div class="sched-upd" id="schedUpd"></div>' +
    '<div class="sched-msg" id="schedMsg" hidden></div>' +
    '<div class="sched-body" id="schedBody"></div>' +
    '<footer class="sched-foot"><span id="schedPinsInfo"></span><a href="#" id="schedSettingsLink" title="Адреса графіка й пароль">⚙ Налаштування</a></footer>';
  document.body.appendChild(el);
  el.querySelector('.sched-seg').addEventListener('click', function(e) {
    var b = e.target.closest('[data-cols]'); if (!b) return;
    try { localStorage.setItem(SCHED_COLS_KEY, b.dataset.cols); } catch (x) {}
    schedRender();
  });
  el.querySelectorAll('[data-step]').forEach(function(b) { b.addEventListener('click', function() { schedStep(+b.dataset.step); }); });
  el.querySelector('#schedTodayBtn').addEventListener('click', function() { var n = new Date(); schedView.y = n.getFullYear(); schedView.m = n.getMonth(); schedRender(); });
  el.querySelector('#schedCloseBtn').addEventListener('click', schedClose);
  el.querySelector('#schedAddBtn').addEventListener('click', function(e) { e.stopPropagation(); schedTogglePicker(); });
  el.querySelector('#schedSettingsLink').addEventListener('click', function(e) { e.preventDefault(); schedSettings(); });
  el.querySelector('#schedBody').addEventListener('click', schedCardClick);
  schedTipSetup(el.querySelector('#schedBody'));
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape' || !schedView.open || document.querySelector('.ui-dialog')) return;
    var p = document.getElementById('schedPick');
    if (p) p.remove(); else schedClose();
  });
  document.addEventListener('click', function(e) {
    var p = document.getElementById('schedPick');
    if (p && e.target.isConnected && !p.contains(e.target) && e.target.id !== 'schedAddBtn') p.remove();
  });
  return el;
}
function schedStep(d) { schedView.m += d; if (schedView.m < 0) { schedView.m = 11; schedView.y--; } if (schedView.m > 11) { schedView.m = 0; schedView.y++; } schedRender(); }

function schedOpen() {
  var el = schedEnsureDom();
  if (!schedView.y) { var n = new Date(); schedView.y = n.getFullYear(); schedView.m = n.getMonth(); }
  el.hidden = false; schedView.open = true;
  document.body.classList.add('sched-open');
  schedRender();
  schedLoad(true);
  schedPinsSync(false);
  clearInterval(schedView.timer);
  schedView.timer = setInterval(function() { if (schedView.open && !document.hidden) schedLoad(false); }, 5 * 60 * 1000);
}
function schedClose() {
  var el = document.getElementById('schedDrawer'); if (el) el.hidden = true;
  schedView.open = false; clearInterval(schedView.timer);
  document.body.classList.remove('sched-open');
  var tp = document.getElementById('schedTip'); if (tp) tp.hidden = true;
  var p = document.getElementById('schedPick'); if (p) p.remove();
}
function schedAskPass(wrong) {
  return uiDialog({ title: '📅 Пароль графіка', okText: 'Відкрити',
    message: wrong ? 'Невірний пароль. Спробуйте ще раз.' : 'Графік зашифрований. Введіть пароль — той самий, що на сайті графіка. Він збережеться лише в цьому браузері.',
    fields: [{ label: 'Пароль', type: 'password' }] }).then(function(r) { return r.ok ? r.values[0] : null; });
}
function schedLoad(interactive) {
  schedView.status = schedData() ? 'checking' : 'loading'; schedView.err = '';
  schedRender();
  return schedRefresh(interactive ? schedAskPass : null).then(function() {
    schedView.status = ''; schedRender();
  }, function(e) {
    schedView.status = '';
    schedView.err = e.offline ? (schedData() ? '' : 'Немає зв\'язку з сайтом графіка.') : (e.message || String(e));
    if (e.noPass && !interactive) schedView.err = '';
    schedRender();
  });
}

/* ── закріплені ── */
function schedPins() { return window.CTSchedPins ? CTSchedPins.list() : []; }
function schedSetPins(list) {
  CTSchedPins.set(list);
  schedRender();
  clearTimeout(schedView.syncTimer);
  schedView.syncTimer = setTimeout(function() { schedPinsSync(false); }, 1200);
}
function schedIsPinned(name) { var k = schedNameKey(name); return schedPins().some(function(p) { return schedNameKey(p.name) === k; }); }
function schedTogglePin(name) {
  var k = schedNameKey(name), list = schedPins();
  if (schedIsPinned(name)) list = list.filter(function(p) { return schedNameKey(p.name) !== k; });
  else list.push({ name: name });
  schedSetPins(list);
}
function schedPinsSync(interactive) {
  if (!window.CTSchedPins) return Promise.resolve();
  if (!CTSchedPins.configured()) { schedView.pinsMsg = 'local'; schedRender(); return Promise.resolve(); }
  schedView.pinsMsg = 'sync'; schedRenderFoot();
  return CTSchedPins.sync(interactive).then(function(list) {
    schedView.pinsMsg = list === null ? 'nosheet' : 'ok'; schedRender();
  }, function(e) {
    schedView.pinsMsg = e && e.needLogin ? 'login' : 'err'; schedRenderFoot();
  });
}

/* ── малювання ── */
function schedFull(iso) {
  var d = new Date(iso); if (isNaN(d)) return '';
  var p = function(n) { return (n < 10 ? '0' : '') + n; };
  return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() + ' о ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function schedAgo(iso) {
  var m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (isNaN(m)) return '';
  if (m < 1) return 'щойно'; if (m < 60) return m + ' хв тому';
  var h = Math.round(m / 60); if (h < 24) return h + ' год тому';
  return schedFull(iso);
}
function schedRenderUpd() {
  var u = document.getElementById('schedUpd'); if (!u) return;
  var d = schedData();
  if (!d) { u.innerHTML = '<span>Графік ще не завантажено</span>'; return; }
  var busy = schedView.status === 'checking';
  u.innerHTML = '<span class="su-main">Графік оновлено: <b>' + escapeHtml(schedFull(d.fileAt || d.loadedAt)) + '</b></span>' +
    '<span class="su-sub">' + (busy ? 'перевіряю…' : 'перевірено ' + escapeHtml(schedAgo(d.checkedAt || d.loadedAt))) +
    ' <button type="button" class="su-btn" id="schedCheckBtn" title="Перевірити, чи є новіший графік"' + (busy ? ' disabled' : '') + '>⟳</button></span>';
  u.title = 'Коли файл графіка востаннє змінено на сайті графіка. Журнал перевіряє його при відкритті панелі та кожні 5 хв.';
  u.querySelector('#schedCheckBtn').addEventListener('click', function() { schedLoad(true); });
}
function schedRenderFoot() {
  var pi = document.getElementById('schedPinsInfo');
  if (!pi) return;
  var dirty = window.CTSchedPins && CTSchedPins.dirty();
  var m = schedView.pinsMsg;
  pi.innerHTML = m === 'local' ? '💻 Закріплені — лише в цьому браузері (Google не налаштовано)' :
    m === 'sync' ? '☁️ Синхронізація…' :
    m === 'login' ? (dirty ? '☁️ Зміни ще не записані в Google · ' : '☁️ ') + '<a href="#" id="schedLogin">увійти в Google</a>' :
    m === 'err' ? '⚠️ Не вдалося записати в Google · <a href="#" id="schedLogin">повторити</a>' :
    m === 'nosheet' ? '☁️ Таблиця з\'явиться після першого «Зберегти»' :
    dirty ? '☁️ Записується…' : '☁️ Закріплені збережено в Google Таблиці';
  var a = document.getElementById('schedLogin');
  if (a) a.addEventListener('click', function(e) { e.preventDefault(); schedPinsSync(true); });
  schedRenderUpd();
}
function schedRender() {
  var el = document.getElementById('schedDrawer');
  if (!el || el.hidden) return;
  var cols = schedCols();
  el.classList.toggle('two', cols === 2);
  el.querySelectorAll('.sched-seg [data-cols]').forEach(function(b) { b.classList.toggle('on', +b.dataset.cols === cols); });
  el.querySelector('#schedMonth').textContent = SCHED_MONTHS_UA[schedView.m] + ' ' + schedView.y;
  var msg = el.querySelector('#schedMsg');
  var data = schedData();
  if (schedView.err) { msg.hidden = false; msg.className = 'sched-msg err'; msg.innerHTML = '⚠️ ' + escapeHtml(schedView.err) + ' <a href="#" id="schedRetry">Спробувати ще</a>'; }
  else if (schedView.status === 'loading') { msg.hidden = false; msg.className = 'sched-msg'; msg.textContent = '⏳ Завантажую графік…'; }
  else msg.hidden = true;
  var rt = el.querySelector('#schedRetry'); if (rt) rt.addEventListener('click', function(e) { e.preventDefault(); schedLoad(true); });
  var pins = schedPins(), body = el.querySelector('#schedBody');
  if (!pins.length) {
    body.innerHTML = '<div class="sched-empty"><b>Немає закріплених лікарів</b><p>Натисніть «＋ Лікар», знайдіть потрібного й натисніть 📌. Порядок карток — колонка «Порядок» на аркуші «Кеш графіка» в Google Таблиці.</p></div>';
  } else {
    var mk = schedYm(schedView.y, schedView.m), M = (data && data.months && data.months[mk]) || {};
    body.innerHTML = pins.map(function(p, i) { return schedCardHtml(p, i, pins.length, M[schedNameKey(p.name)], cols); }).join('');
  }
  schedRenderFoot();
}
function schedCardHtml(p, i, n, e, cols) {
  var head = '<div class="sc-head"><b title="' + escapeHtml(p.name) + '">' + escapeHtml(p.name) + '</b>' +
    '<button type="button" class="sc-ib sc-pin" data-act="unpin" title="Відкріпити">📌</button></div>';
  var y = schedView.y, m = schedView.m, dim = new Date(y, m + 1, 0).getDate();
  var sub, grid = '';
  if (!e) {
    sub = '<div class="sc-sub">' + (schedData() ? 'немає в графіку за цей місяць' : 'графік ще не завантажено') + '</div>';
  } else {
    var vac = schedVacationDays(e.days), vd = Object.keys(vac).map(Number).sort(function(a, b) { return a - b; });
    sub = '<div class="sc-sub">змін: ' + schedShiftCount(e.days) + (vd.length ? ' · відпустка ' + (vd[0] === vd[vd.length - 1] ? vd[0] + '.' : vd[0] + '–' + vd[vd.length - 1] + '.') + String(m + 1).padStart(2, '0') : '') +
      (e.sheets && e.sheets.length ? ' · ' + escapeHtml(e.sheets.join(', ')) : '') + '</div>';
  }
  var lead = (new Date(y, m, 1).getDay() + 6) % 7, now = new Date();
  var todayWd = y === now.getFullYear() && m === now.getMonth() ? (now.getDay() + 6) % 7 : -1;
  grid = '<div class="sc-grid">' + ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'].map(function(w, wi) { return '<div class="sc-wd' + (wi === todayWd ? ' today' : '') + '">' + w + '</div>'; }).join('');
  for (var k = 0; k < lead; k++) grid += '<div class="sc-c sc-e"></div>';
  for (var d = 1; d <= dim; d++) {
    var x = e && e.days[d], st = '', cls = 'sc-c';
    if (x && x.c) { st = ' style="background:' + x.c + ';color:' + schedReadable(x.c) + '"'; cls += ' has'; }
    if (x && x.t) cls += ' txt';
    if (y === now.getFullYear() && m === now.getMonth() && d === now.getDate()) cls += ' today';
    grid += '<div class="' + cls + '"' + st + ' data-tip="' + escapeHtml(x && x.t ? x.t : '') + '" data-day="' + d + '">' + d + '</div>';
  }
  grid += '</div>';
  return '<div class="sc-card" data-i="' + i + '">' + head + sub + grid + '</div>';
}
function schedCardClick(e) {
  var b = e.target.closest('[data-act]'); if (!b) return;
  var i = +b.closest('.sc-card').dataset.i, list = schedPins();
  if (b.dataset.act === 'unpin') { list.splice(i, 1); schedSetPins(list); }
}
/* Підказка з текстом комірки при наведенні (одразу, без затримки системної підказки). */
function schedTipSetup(body) {
  var tip = document.createElement('div');
  tip.id = 'schedTip'; tip.className = 'sched-tip'; tip.hidden = true;
  document.body.appendChild(tip);
  function hide() { tip.hidden = true; }
  body.addEventListener('mouseover', function(e) {
    var c = e.target.closest('.sc-c[data-day]');
    if (!c) { hide(); return; }
    var t = c.dataset.tip;
    if (!t) { hide(); return; }
    tip.innerHTML = '<b>' + c.dataset.day + ' ' + SCHED_MONTHS_GEN[schedView.m] + '</b>' + escapeHtml(t);
    tip.hidden = false;
    var r = c.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    var left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2));
    var top = r.top - h - 8;
    tip.classList.toggle('below', top < 6);
    if (top < 6) top = r.bottom + 8;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
    tip.style.setProperty('--ax', (r.left + r.width / 2 - left) + 'px');
  });
  body.addEventListener('mouseleave', hide);
  body.addEventListener('scroll', hide, { passive: true });
}

/* ── «＋ Лікар»: пошук по всіх лікарях графіка ── */
function schedTogglePicker() {
  var old = document.getElementById('schedPick'); if (old) { old.remove(); return; }
  var el = document.getElementById('schedDrawer'), data = schedData();
  var p = document.createElement('div'); p.id = 'schedPick'; p.className = 'sched-pick';
  p.innerHTML = '<input type="search" placeholder="🔍 Знайти лікаря в графіку…" autocomplete="off"><div class="sp-list"></div>';
  el.appendChild(p);
  var inp = p.querySelector('input'), listEl = p.querySelector('.sp-list');
  function draw() {
    var q = inp.value.trim().toLowerCase();
    var all = data && data.doctors ? Object.keys(data.doctors).map(function(k) { return data.doctors[k]; }) : [];
    schedPins().forEach(function(pp) { if (!all.some(function(n) { return schedNameKey(n) === schedNameKey(pp.name); })) all.push(pp.name); });
    all.sort(function(a, b) { return a.localeCompare(b, 'uk'); });
    var list = all.filter(function(n) { return !q || n.toLowerCase().indexOf(q) !== -1; });
    if (!all.length) { listEl.innerHTML = '<p class="sp-none">Графік ще не завантажено.</p>'; return; }
    if (!list.length) { listEl.innerHTML = '<p class="sp-none">Нікого не знайдено.</p>'; return; }
    listEl.innerHTML = list.slice(0, 200).map(function(n) {
      var on = schedIsPinned(n);
      return '<div class="sp-row' + (on ? ' on' : '') + '" data-name="' + escapeHtml(n) + '"><span>' + escapeHtml(n) + '</span><em>' + (on ? 'закріплено' : '') + '</em>' +
        '<button type="button" class="sc-ib sc-pin" title="' + (on ? 'Відкріпити' : 'Закріпити') + '">📌</button></div>';
    }).join('');
  }
  listEl.addEventListener('click', function(e) {
    var r = e.target.closest('.sp-row'); if (!r) return;
    schedTogglePin(r.dataset.name); draw();
  });
  inp.addEventListener('input', draw);
  draw(); inp.focus();
}

/* ── ⚙ налаштування ── */
function schedSettings() {
  var cfg = schedCfg();
  var pr = uiDialog({ title: '📅 Графік — налаштування', okText: 'Зберегти',
    message: 'Звідки брати графік. Пароль зберігається лише в цьому браузері; порожнє поле — не змінювати.',
    hint: 'За замовчуванням: ' + SCHED_DEFAULT_URL,
    fields: [{ label: 'Адреса файлу графіка (schedule.enc)' }, { label: 'Пароль графіка', type: 'password' }],
    validate: function(v) { return /^https?:\/\/\S+$/.test(v[0].trim()) ? '' : 'Вкажіть адресу, що починається з https://'; } });
  var ins = document.querySelectorAll('.ui-dialog input');
  if (ins[0]) ins[0].value = cfg.url;
  pr.then(function(r) {
    if (!r.ok) return;
    var url = r.values[0].trim(), changed = url !== cfg.url;
    schedSaveCfg({ url: url });
    if (r.values[1]) { schedSetPass(r.values[1]); changed = true; }
    if (changed) { if (window.CTStore) CTStore.set('scheduleData', null); schedLoad(true); }
  });
}

document.addEventListener('DOMContentLoaded', function() {
  var b = document.getElementById('scheduleBtn');
  if (b) b.addEventListener('click', function() { var el = document.getElementById('schedDrawer'); if (el && !el.hidden) schedClose(); else schedOpen(); });
});
