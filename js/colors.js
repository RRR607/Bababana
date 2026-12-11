/* 🎨 Кольори груп («Пацієнт», «Власник і дата», «Дослідження», «Діагнози») і окремих полів форми.
   • 🎨 з'являється лише при наведенні на сам значок — місце одразу після назви групи чи поля (css/app.css, .paint).
   • Колір групи — CSS-змінна --c-<група> (картка + усі поля групи без власного кольору);
     колір поля — style="--c:…" на його обгортці (позначка «свій колір» біля назви).
   • ☰ → «🎨 Теми кольорів» — готові набори для 4 груп; тема скидає й кольори окремих полів.
   • Зберігається в браузері (CT_KEYS.colors); з власним сервером — ще й на сервері, спільно для клініки
     (js/server/client.js, запис shared/colors), тож на кожному комп'ютері кольори однакові. */
'use strict';

var CT_COLOR_GROUPS = { patient: 'Пацієнт', owner: 'Власник і дата', study: 'Дослідження', dx: 'Діагнози' };
var CT_COLOR_DEF = { patient: '#185fa5', owner: '#5f5e5a', study: '#0f6e56', dx: '#854f0b' };
var CT_COLOR_PALETTE = [['Синій', '#185fa5'], ['Бірюзовий', '#0f6e56'], ['Зелений', '#3b6d11'], ['Бурштиновий', '#854f0b'],
  ['Кораловий', '#993c1d'], ['Рожевий', '#993556'], ['Фіолетовий', '#534ab7'], ['Сірий', '#5f5e5a']];
var CT_COLOR_THEMES = [
  ['Стандартна', CT_COLOR_DEF],
  ['Контрастна', { patient: '#0c447c', owner: '#2c2c2a', study: '#085041', dx: '#712b13' }],
  ['Тепла', { patient: '#993556', owner: '#5f5e5a', study: '#854f0b', dx: '#993c1d' }],
  ['Холодна', { patient: '#534ab7', owner: '#444441', study: '#185fa5', dx: '#0f6e56' }],
  ['Спокійна (сіра)', { patient: '#5f5e5a', owner: '#888780', study: '#444441', dx: '#5f5e5a' }]
];

/* Кнопка 🎨 для заголовка картки (js/view/detail.js): ctPaintBtn('patient') → html`…` */
function ctPaintBtn(group) {
  return html`<button type="button" class="paint" data-paint="g:${group}" aria-expanded="false" aria-label="Змінити колір групи «${CT_COLOR_GROUPS[group]}»" title="Змінити колір">🎨</button>`;
}

(function () {
  var KEY = (window.CT_KEYS || {}).colors || 'ct.colors';
  var HEX = /^#[0-9a-f]{6}$/i;
  var MAX_CUSTOM = 8;   // свої кольори (коло «+»): найстаріший витісняється
  var st = load(), pop = null, openFor = null;

  function load() {
    var v = {};
    try { v = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) {}
    var clean = function (o) { var r = {}; Object.keys(o || {}).forEach(function (k) { if (HEX.test(o[k])) r[k] = o[k]; }); return r; };
    var custom = (Array.isArray(v.custom) ? v.custom : []).filter(function (c) { return HEX.test(c); }).slice(-MAX_CUSTOM);
    return { groups: clean(v.groups), fields: clean(v.fields), custom: custom };
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {}
    if (window.CTServer && window.CTServer.schedule) window.CTServer.schedule();   // на сервер — для всіх комп'ютерів
  }
  function groupColor(k) { return st.groups[k] || CT_COLOR_DEF[k]; }

  // поля форми: обгортка з класом групи, ключ — name/id першого поля всередині
  var BOX = '.f-blue, .f-gray, .f-teal';
  function boxGroup(box) { return box.classList.contains('f-blue') ? 'patient' : box.classList.contains('f-gray') ? 'owner' : 'study'; }
  function boxKey(box) { var c = box.querySelector('[name], input[id], select[id], [id]'); return c ? (c.getAttribute('name') || c.id) : ''; }
  function boxLabel(box) { return box.querySelector(':scope > span:first-child, :scope > label, :scope > .proj-label'); }
  function boxByKey(k) { var r = null; document.querySelectorAll(BOX).forEach(function (b) { if (!r && boxKey(b) === k) r = b; }); return r; }
  function boxName(box) {
    var l = boxLabel(box); if (!l) return '';
    var t = ''; l.childNodes.forEach(function (n) { if (n.nodeType === 3) t += n.textContent; });
    return t.trim();
  }

  function apply() {
    Object.keys(CT_COLOR_DEF).forEach(function (k) {
      if (st.groups[k]) document.documentElement.style.setProperty('--c-' + k, st.groups[k]);
      else document.documentElement.style.removeProperty('--c-' + k);
    });
    document.querySelectorAll(BOX).forEach(function (box) {
      var k = boxKey(box), l = boxLabel(box);
      if (!k || !l) return;
      // 🎨 — кнопка всередині <label>: без явного for мітка прив'язалась би до неї, а не до поля
      // (клік по назві відкривав би палітру, поле втратило б назву для читачів екрана)
      var lab = box.tagName === 'LABEL' ? box : l.tagName === 'LABEL' ? l : null;
      var ctl = box.querySelector('input:not([type=color]), select, textarea');
      if (lab && ctl && !lab.htmlFor) { if (!ctl.id) ctl.id = 'ctf-' + k; lab.htmlFor = ctl.id; }
      if (st.fields[k]) box.style.setProperty('--c', st.fields[k]); else box.style.removeProperty('--c');
      var dot = l.querySelector('.paint-own');
      if (st.fields[k] && !dot) { dot = document.createElement('i'); dot.className = 'paint-own'; dot.title = 'Свій колір поля'; l.appendChild(dot); }
      if (!st.fields[k] && dot) dot.remove();
      if (!l.querySelector('.paint')) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'paint'; b.textContent = '🎨'; b.title = 'Змінити колір';
        b.dataset.paint = 'f:' + k; b.setAttribute('aria-expanded', 'false');
        b.setAttribute('aria-label', 'Змінити колір поля «' + boxName(box) + '»');
        l.appendChild(b);
      }
      var p = l.querySelector('.paint'), d = l.querySelector('.paint-own');
      if (d && p && d.nextSibling !== p) l.insertBefore(d, p);   // крапка «свій колір» — перед 🎨
    });
  }

  /* ── палітра біля 🎨 ── */
  function current(target) {
    var k = target.slice(2);
    if (target[0] === 'g') return groupColor(k);
    var box = boxByKey(k);
    return st.fields[k] || groupColor(box ? boxGroup(box) : 'patient');
  }
  /* Палітра без підписів: готові кольори, збережені свої, «+» (свій колір — запам'ятовується), «↺» (повернути). */
  function renderPop() {
    var k = openFor.slice(2), isG = openFor[0] === 'g', cur = current(openFor).toLowerCase();
    var dot = function (c, name) {
      return html`<button type="button" data-c="${c}" title="${name}" aria-label="${name}" style="background:${c}"${c.toLowerCase() === cur ? raw(' class="on" aria-pressed="true"') : ''}></button>`;
    };
    var canReset = isG ? !!st.groups[k] : !!st.fields[k];
    setHtml(pop, html`<div class="paint-sw">${CT_COLOR_PALETTE.map(function (p) { return dot(p[1], p[0]); })}${st.custom.map(function (c) { return html`<span class="paint-mine">${dot(c, 'Свій колір ' + c)}<button type="button" class="paint-del" data-del="${c}" title="Прибрати з палітри" aria-label="Прибрати свій колір ${c} з палітри">×</button></span>`; })}<label class="paint-add" title="Додати свій колір" aria-label="Додати свій колір">+<input type="color" value="${cur}"></label>${canReset ? html`<button type="button" class="paint-reset" data-reset title="${isG ? 'Стандартний колір' : 'Як у групи'}" aria-label="${isG ? 'Стандартний колір' : 'Як у групи'}">↺</button>` : ''}</div>`);
  }
  function openPop(btn) {
    closePop();
    openFor = btn.dataset.paint;
    pop = document.createElement('div');
    var kk = openFor.slice(2), bx = openFor[0] === 'f' ? boxByKey(kk) : null;
    pop.className = 'paint-pop'; pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', openFor[0] === 'g' ? 'Колір групи «' + CT_COLOR_GROUPS[kk] + '»' : 'Колір поля «' + (bx ? boxName(bx) : kk) + '»');
    document.body.appendChild(pop);
    renderPop();
    var r = btn.getBoundingClientRect();
    var left = Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - pop.offsetWidth - 8);
    pop.style.left = Math.max(8, left) + 'px';
    pop.style.top = (r.bottom + window.scrollY + 6) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    var first = pop.querySelector('.on') || pop.querySelector('[data-c]');
    if (first) first.focus();
  }
  function closePop() {
    if (pop) pop.remove();
    pop = null; openFor = null;
    document.querySelectorAll('.paint[aria-expanded="true"]').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
  }
  function setColor(color) {
    var k = openFor.slice(2);
    if (openFor[0] === 'g') { if (color && color.toLowerCase() !== CT_COLOR_DEF[k]) st.groups[k] = color; else delete st.groups[k]; }
    else if (color) st.fields[k] = color; else delete st.fields[k];
    save(); apply(); renderPop();
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('.paint');
    if (b) { e.preventDefault(); e.stopPropagation(); if (openFor === b.dataset.paint) closePop(); else openPop(b); return; }
    if (!pop) return;
    if (!pop.contains(e.target)) { closePop(); return; }
    var del = e.target.closest('[data-del]');
    if (del) { st.custom = st.custom.filter(function (x) { return x !== del.dataset.del; }); save(); renderPop(); return; }   // поля з цим кольором його не втрачають
    var c = e.target.closest('[data-c]');
    if (c) setColor(c.dataset.c);
    else if (e.target.closest('[data-reset]')) setColor(null);
  }, true);
  // «+»: свій колір застосовується й запам'ятовується в палітрі (до MAX_CUSTOM)
  document.addEventListener('change', function (e) {
    if (!pop || !pop.contains(e.target) || e.target.type !== 'color' || !HEX.test(e.target.value)) return;
    var c = e.target.value.toLowerCase();
    var known = CT_COLOR_PALETTE.some(function (p) { return p[1] === c; });
    if (!known) st.custom = st.custom.filter(function (x) { return x !== c; }).concat([c]).slice(-MAX_CUSTOM);
    setColor(c);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && pop) { closePop(); } });

  /* ── ☰ → «🎨 Теми кольорів» ── */
  function themeOn(t) { return Object.keys(CT_COLOR_DEF).every(function (k) { return t[k] === groupColor(k); }) && !Object.keys(st.fields).length; }
  function openThemes() {
    if (typeof closeAppMenu === 'function') closeAppMenu();
    var m = uiModal({ title: '🎨 Теми кольорів', width: '560px',
      body: html`<div class="theme-list"></div>`,
      footer: html`<span></span><span><button type="button" class="ui-cancel">Закрити</button></span>` });
    var list = m.root.querySelector('.theme-list');
    var draw = function () {
      setHtml(list, html`${CT_COLOR_THEMES.map(function (t, i) {
        return html`<button type="button" class="theme-card${themeOn(t[1]) ? ' on' : ''}" data-theme="${i}" aria-pressed="${themeOn(t[1])}"><b>${t[0]}</b><span class="theme-bars">${Object.keys(CT_COLOR_DEF).map(function (k) {
          return html`<i title="${CT_COLOR_GROUPS[k]}" style="background:${t[1][k]}"></i>`;
        })}</span></button>`;
      })}`);
    };
    draw();
    list.addEventListener('click', function (e) {
      var c = e.target.closest('[data-theme]'); if (!c) return;
      var t = CT_COLOR_THEMES[+c.dataset.theme][1];
      st.groups = {}; Object.keys(CT_COLOR_DEF).forEach(function (k) { if (t[k] !== CT_COLOR_DEF[k]) st.groups[k] = t[k]; });
      st.fields = {};
      save(); apply(); draw();
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    apply();
    var b = document.getElementById('colorThemesBtn');
    if (b) b.addEventListener('click', openThemes);
  });
  // кольори прийшли з сервера (інший комп'ютер змінив) — перечитати й перефарбувати
  function reload() { st = load(); apply(); if (pop) renderPop(); }
  window.CTColors = { apply: apply, openThemes: openThemes, reload: reload };
})();
