/* 📊 Статистика: плитки з числами за обраний період і порівняння з попереднім таким самим періодом.
   Лише активні дослідження (кошик не враховується). Період і згортання запам'ятовуються в браузері. */
'use strict';

var STATS_KEY = CT_KEYS.stats;
function statsState() {
  var s = {};
  try { s = JSON.parse(localStorage.getItem(STATS_KEY) || '{}') || {}; } catch (e) {}
  if (['month', '3m', 'year', 'all', 'custom'].indexOf(s.p) === -1) s.p = 'year';
  return s;
}
function statsSave(s) { try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch (e) {} }
function isoDay(d) { return localDay(d); }
function addMonths(d, n) { var r = new Date(d); var day = r.getDate(); r.setDate(1); r.setMonth(r.getMonth() + n); r.setDate(Math.min(day, new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate())); return r; }
/* Межі періоду: [from, to] включно (рядки YYYY-MM-DD) і попередній такий самий період. */
function statsRange(s, now) {
  now = now || new Date();
  var to = new Date(now.getFullYear(), now.getMonth(), now.getDate()), from, prevFrom, prevTo;
  if (s.p === 'all') return { from: '', to: '', prev: null };
  if (s.p === 'custom') {
    var f = s.from ? new Date(s.from) : null, t = s.to ? new Date(s.to) : null;
    if (!f || isNaN(f) || !t || isNaN(t) || f > t) return { from: s.from || '', to: s.to || '', prev: null };
    var days = Math.round((t - f) / 864e5) + 1;
    prevTo = new Date(f.getTime() - 864e5); prevFrom = new Date(prevTo.getTime() - (days - 1) * 864e5);
    return { from: isoDay(f), to: isoDay(t), prev: { from: isoDay(prevFrom), to: isoDay(prevTo) } };
  }
  if (s.p === 'year') {
    // поточний календарний рік: з 1 січня до сьогодні; порівняння — той самий відрізок минулого року
    var py = to.getFullYear() - 1, pd = Math.min(to.getDate(), new Date(py, to.getMonth() + 1, 0).getDate());
    return { from: isoDay(new Date(to.getFullYear(), 0, 1)), to: isoDay(to),
      prev: { from: isoDay(new Date(py, 0, 1)), to: isoDay(new Date(py, to.getMonth(), pd)) } };
  }
  var m = s.p === 'month' ? 1 : 3;
  from = new Date(addMonths(to, -m).getTime() + 864e5);
  prevTo = new Date(from.getTime() - 864e5);
  prevFrom = new Date(addMonths(prevTo, -m).getTime() + 864e5);
  return { from: isoDay(from), to: isoDay(to), prev: { from: isoDay(prevFrom), to: isoDay(prevTo) } };
}
function inRange(st, r) {
  var d = String(st.date || '');
  if (!r.from && !r.to) return true;
  if (!d) return false;
  return (!r.from || d >= r.from) && (!r.to || d <= r.to);
}
var STAT_CAT = /^(кіт|кішка|кот|кошка)$/i;
function statsCount(list) {
  var c = { all: list.length, ct: 0, xray: 0, dysplasia: 0, contrast: 0, noContrast: 0, dogs: 0, cats: 0 };
  list.forEach(function(s) {
    var m = modalityOf(s);
    if (m !== 'ct') c[m]++;
    else { c.ct++; if (s.withContrast) c.contrast++; else c.noContrast++; }   // контраст — лише для КТ
    var sp = String(s.species || '').trim();
    if (/^собака$/i.test(sp)) c.dogs++;
    else if (STAT_CAT.test(sp)) c.cats++;
  });
  return c;
}
function statsCompute(s, now) {
  var r = statsRange(s, now);
  var cur = statsCount(studies.filter(function(x) { return inRange(x, r); }));
  var prev = r.prev ? statsCount(studies.filter(function(x) { return inRange(x, r.prev); })) : null;
  return { range: r, cur: cur, prev: prev };
}
var STAT_PREV = { month: 'попередній місяць', '3m': 'попередні 3 міс', year: 'той самий період минулого року', custom: 'попередній такий період' };
var STAT_PCT_MIN = 10;   // відсоток — лише від 10 досліджень у попередньому періоді, інакше різниця числом
/* Дата першого дослідження в журналі (з кошиком) — з неї журнал ведеться. */
function journalStart() {
  var first = '';
  studies.concat(typeof trash !== 'undefined' ? trash : []).forEach(function(x) {
    var d = String(x.date || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!first || d < first)) first = d;
  });
  return first;
}
/* Порівняння для плитки. Без даних за весь попередній період — не порівнюємо (журнал почали вести пізніше). */
function statsCmp(v, p, covered) {
  if (!covered) return null;
  if (v === p) return '<b class="eq">= без змін</b>';
  var up = v > p, diff = Math.abs(v - p);
  return '<b class="' + (up ? 'up' : 'down') + '">' + (up ? '▲ +' : '▼ −') + diff + (p >= STAT_PCT_MIN ? ' (' + (up ? '+' : '−') + Math.round(diff / p * 100) + '%)' : '') + '</b>';
}
function fmtUa(iso) { return uaDateOrEmpty(iso); }
function renderStats() {
  var box = document.getElementById('statsTiles');
  if (!box) return;
  var s = statsState(), res = statsCompute(s);
  var open = !!s.details, btn = document.getElementById('statsCollapse');
  btn.textContent = open ? '▴ Сховати детальну статистику' : '▾ Детальна статистика';
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  var det = document.getElementById('statsDetails');
  det.hidden = !open;
  if (open) det.innerHTML = statsDetailsHtml(res.range);
  document.querySelectorAll('#statsPeriods [data-p]').forEach(function(b) { b.classList.toggle('on', b.dataset.p === s.p); });
  var cu = document.getElementById('statsCustom');
  cu.hidden = s.p !== 'custom';
  if (s.p === 'custom') { document.getElementById('statsFrom').value = s.from || ''; document.getElementById('statsTo').value = s.to || ''; }
  var r = res.range;
  document.getElementById('statsRange').textContent = s.p === 'all' ? 'увесь журнал' : (r.from && r.to ? fmtUa(r.from) + ' – ' + fmtUa(r.to) : 'оберіть дати');
  var start = journalStart(), covered = !!(r.prev && start && start <= r.prev.from);
  var tile = function(key, label, baseKey) {
    var v = res.cur[key], sub, base = res.cur[baseKey || 'all'];
    if (res.prev && !covered) {
      sub = '<span class="na" title="За ' + STAT_PREV[s.p] + ' (' + fmtUa(r.prev.from) + ' – ' + fmtUa(r.prev.to) + ') даних у журналі немає або вони неповні">немає даних для порівняння · журнал з ' + (fmtUa(start) || '—') + '</span>';
    } else if (res.prev) {
      var p = res.prev[key];
      sub = 'за ' + STAT_PREV[s.p] + ': ' + p + ' · ' + statsCmp(v, p, true);
    } else sub = key === 'all' ? 'усього в журналі' : (base ? Math.round(100 * v / base) + (baseKey === 'ct' ? '% від КТ' : '% від усіх') : '—');
    return '<div class="st-kpi" data-k="' + key + '"><div class="k">' + label + '</div><div class="v">' + v + '</div><div class="s">' + sub + '</div></div>';
  };
  var has = { xray: false, dysplasia: false };
  studies.forEach(function(x) { var m = modalityOf(x); if (m !== 'ct') has[m] = true; });
  var hasXray = has.xray || has.dysplasia;
  box.innerHTML = tile('all', 'Досліджень') + (hasXray ? tile('ct', 'КТ') + (has.xray ? tile('xray', 'Рентген') : '') + (has.dysplasia ? tile('dysplasia', 'Дисплазія') : '') : '') + tile('contrast', hasXray ? 'КТ з контрастом' : 'З контрастом', hasXray ? 'ct' : 'all') + tile('noContrast', hasXray ? 'КТ без контрасту' : 'Без контрасту', hasXray ? 'ct' : 'all') + tile('dogs', 'Собаки') + tile('cats', 'Коти');
}
document.addEventListener('DOMContentLoaded', function() {
  var per = document.getElementById('statsPeriods');
  if (!per) return;
  per.addEventListener('click', function(e) {
    var b = e.target.closest('[data-p]');
    if (!b) return;
    var s = statsState();
    s.p = b.dataset.p;
    if (s.p === 'custom' && !s.from) { var r = statsRange({ p: 'month' }); s.from = r.from; s.to = r.to; }
    statsSave(s); renderStats();
  });
  ['statsFrom', 'statsTo'].forEach(function(id) {
    document.getElementById(id).addEventListener('change', function() {
      var s = statsState(); s.from = document.getElementById('statsFrom').value; s.to = document.getElementById('statsTo').value;
      statsSave(s); renderStats();
    });
  });
  document.getElementById('statsCollapse').addEventListener('click', function() {
    var s = statsState(); s.details = !s.details; statsSave(s); renderStats();
  });
  // клік по рядку деталей — фільтр у «Списку досліджень»
  document.getElementById('statsDetails').addEventListener('click', function(e) {
    var row = e.target.closest('[data-f]');
    if (!row) return;
    var v = row.dataset.v, f = row.dataset.f, el;
    if (f === 'species') { filterSpecies = v; el = document.getElementById('speciesFilter'); }
    else if (f === 'part') { filterBodyPart = v; el = document.getElementById('bodyPartFilter'); }
    else if (f === 'dx') { searchQuery = v; el = document.getElementById('searchInput'); }
    if (el) el.value = v;
    renderStudiesTable();
    var t = document.getElementById('study-list-section');
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

/* Середнє навантаження за днями тижня: досліджень у цей день тижня / скільки таких днів у періоді.
   Період рахується не раніше першого дослідження в журналі (журнал почали вести недавно). */
var WD_UA = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
var WD_FULL = ['Понеділок', 'Вівторок', 'Середа', 'Четвер', 'Пʼятниця', 'Субота', 'Неділя'];
var WD_ACC = ['понеділок', 'вівторок', 'середу', 'четвер', 'пʼятницю', 'суботу', 'неділю'];
var wdPl = function(one, few, many) { return function(n) { return plural(n, one, few, many); }; };
var WD_PL = [wdPl('понеділок', 'понеділки', 'понеділків'), wdPl('вівторок', 'вівторки', 'вівторків'), wdPl('середу', 'середи', 'серед'),
  wdPl('четвер', 'четверги', 'четвергів'), wdPl('пʼятницю', 'пʼятниці', 'пʼятниць'), wdPl('суботу', 'суботи', 'субот'), wdPl('неділю', 'неділі', 'неділь')];
function statsWeekdayHtml(list, r) {
  var dates = list.map(function(x) { return String(x.date || '').slice(0, 10); }).filter(function(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).sort();
  if (!dates.length) return '';
  // від початку ведення журналу (найраніше дослідження), щоб дні до нього не занижували середнє
  var first = studies.map(function(x) { return String(x.date || '').slice(0, 10); }).filter(function(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).sort()[0] || dates[0];
  var from = r.from && r.from > first ? r.from : first, to = r.to || isoDay(new Date());
  if (to < dates[dates.length - 1]) to = dates[dates.length - 1];
  var days = [0, 0, 0, 0, 0, 0, 0], cnt = [0, 0, 0, 0, 0, 0, 0];
  var a = new Date(from + 'T12:00:00'), b = new Date(to + 'T12:00:00');
  for (var d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) days[(d.getDay() + 6) % 7]++;
  dates.forEach(function(x) { cnt[(new Date(x + 'T12:00:00').getDay() + 6) % 7]++; });
  var avg = cnt.map(function(c, i) { return days[i] ? c / days[i] : 0; });
  var mx = Math.max.apply(null, avg.concat([0.0001])), best = avg.indexOf(Math.max.apply(null, avg));
  var big = function(v) { return !v ? '—' : v < 1 ? 'менше 1' : '≈ ' + Math.round(v); };
  var rows = avg.map(function(v, i) {
    return '<div class="wd-row' + (i === best && v ? ' best' : '') + '"><div class="wd-n">' + WD_FULL[i] + '</div>' +
      '<div class="wd-bar"><i style="width:' + (v ? Math.max(3, Math.round(v / mx * 100)) : 0) + '%"></i></div>' +
      '<div class="wd-v">' + big(v) + '</div>' +
      '<div class="wd-t">' + cnt[i] + ' досл. за ' + days[i] + ' ' + WD_PL[i](days[i]) + '</div></div>';
  }).join('');
  var head = avg[best] ? 'Найбільше досліджень — у ' + WD_ACC[best] + ': ' + big(avg[best]).replace('≈ ', 'приблизно ') + ' за день.' : '';
  return '<div class="st-card st-wd-card"><h3>Навантаження за днями тижня<span>' + fmtUa(from) + ' – ' + fmtUa(to) + '</span></h3>' +
    '<p class="wd-lead">Скільки досліджень у середньому припадає на один такий день. ' + head + '</p>' +
    '<div class="wd">' + rows + '</div></div>';
}

/* ── Детальна статистика (згорнута за замовчуванням) ── */
var MONTHS_UA = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
var MONTHS_FULL = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
function statsDetailsHtml(r) {
  var list = studies.filter(function(x) { return inRange(x, r); });
  if (!list.length) return '<p class="ui-hint">За цей період досліджень немає.</p>';
  // місяці періоду (для «Усе» — від першого дослідження; не більше 24 останніх)
  var keys = list.map(function(x) { return String(x.date || '').slice(0, 7); }).filter(function(k) { return /^\d{4}-\d{2}$/.test(k); }).sort();
  var first = r.from ? r.from.slice(0, 7) : keys[0], last = r.to ? r.to.slice(0, 7) : keys[keys.length - 1];
  var months = [];
  if (first && last) {
    var y = +first.slice(0, 4), m = +first.slice(5, 7);
    while ((y + '-' + (m < 10 ? '0' : '') + m) <= last && months.length < 400) { months.push(y + '-' + (m < 10 ? '0' : '') + m); m++; if (m > 12) { m = 1; y++; } }
  }
  months = months.slice(-24);
  var by = {};
  list.forEach(function(x) {
    var k = String(x.date || '').slice(0, 7), e = by[k] || (by[k] = { n: 0, c: 0, dx: 0 });
    e.n++; if (x.withContrast) e.c++; if ((x.pathologies || []).length) e.dx++;
  });
  var mx = Math.max.apply(null, months.map(function(k) { return (by[k] || {}).n || 0; }).concat([1]));
  var cols = months.map(function(k) {
    var e = by[k] || { n: 0, c: 0, dx: 0 }, mi = +k.slice(5, 7) - 1;
    return '<div class="c" tabindex="0"><div class="tip"><b>' + MONTHS_FULL[mi] + ' ' + k.slice(0, 4) + '</b> · ' + e.n + ' досл.<br>з контрастом: ' + e.c + ' · з діагнозами: ' + e.dx + '</div>' +
      '<b>' + (e.n || '') + '</b><i style="height:' + Math.round(e.n / mx * 140) + 'px"></i></div>';
  }).join('');
  var xs = months.map(function(k, i) { var mi = +k.slice(5, 7) - 1; return '<span>' + MONTHS_UA[mi] + (mi === 0 || i === 0 ? '<br><small>' + k.slice(0, 4) + '</small>' : '') + '</span>'; }).join('');
  var count = function(fn) {
    var m = {};
    list.forEach(function(x) { fn(x).forEach(function(v) { v = String(v || '').trim(); if (v) m[v] = (m[v] || 0) + 1; }); });
    return Object.keys(m).map(function(k) { return [k, m[k]]; }).sort(function(a, b) { return b[1] - a[1] || a[0].localeCompare(b[0], 'uk'); });
  };
  var hbars = function(rows, title, sub, f) {
    if (!rows.length) return '<div class="st-card"><h3>' + title + '</h3><p class="ui-hint">—</p></div>';
    var m = rows[0][1];
    return '<div class="st-card"><h3>' + title + '<span>' + sub + '</span></h3><div class="hb">' + rows.map(function(r) {
      return '<div class="hb-row" data-f="' + f + '" data-v="' + escapeHtml(r[0]) + '" title="Показати в списку досліджень"><div class="l">' + escapeHtml(r[0]) + '</div>' +
        '<div class="b"><i style="width:' + Math.max(2, Math.round(r[1] / m * 100)) + '%"></i></div><div class="n">' + r[1] + '</div></div>';
    }).join('') + '</div></div>';
  };
  var species = count(function(x) { return [x.species]; });
  // за актуальними назвами довідників (після перейменування старі й нові рахуються разом)
  var uniq = function(a) { return a.filter(function(v, i) { return v && a.indexOf(v) === i; }); };
  var parts = count(function(x) { return uniq((x.bodyParts || []).map(canonBodyPart)); });
  var dxAll = 0, dx = count(function(x) { var a = uniq((x.pathologies || []).map(function(p) { return p && canonDx(p.diagnosis); })); dxAll += a.length; return a; });
  return '<div class="st-grid"><div class="st-card"><h3>Досліджень за місяць<span>наведіть на стовпчик — деталі</span></h3><div class="cols">' + cols + '</div><div class="cols-x">' + xs + '</div></div>' +
    hbars(species, 'Вид тварини', list.length + ' досл.', 'species') + '</div>' +
    '<div class="st-bottom">' + hbars(parts.slice(0, 10), 'Ділянки тіла', 'одне дослідження — кілька ділянок', 'part') +
    hbars(dx.slice(0, 10), 'Топ-10 діагнозів', 'з ' + dxAll + ' записів', 'dx') + '</div>' +
    statsWeekdayHtml(list, r) +
    '<p class="st-foot">Клік по рядку — фільтр у «Списку досліджень».</p>';
}
