/* Gemini: 📄 журнал навчання в .md */
'use strict';

/* ── 📄 Журнал навчання в .md для аналізу ─────────────────────────────────
   Зведення (що Gemini пропонує зайве, що пропускає) + кожен висновок із рішеннями лікаря.
   Висновки вже знеособлені; кличок, власників, ID у журналі немає. */
var LEARN_ICON = { 'прийнято': '✓ прийнято', 'відхилено': '✗ відхилено', 'вже було': '＝ вже було в дослідженні',
                   'додано лікарем': '➕ додав лікар (Gemini пропустив)', 'видалено лікарем': '🗑 видалив лікар пізніше' };
function learningReport(log) {
  log = (log || []).slice().sort(function(a, b) { return String(a.at).localeCompare(String(b.at)); });
  var cnt = {}, by = {};
  log.forEach(function(e) {
    cnt[e.event] = (cnt[e.event] || 0) + 1;
    var m = by[e.event] || (by[e.event] = {});
    var d = String(e.diagnosis || '').trim();
    if (d) m[d] = (m[d] || 0) + 1;
  });
  var c = function(x) { return cnt[x] || 0; };
  var good = c('прийнято'), bad = c('відхилено') + c('видалено лікарем'), miss = c('додано лікарем');
  var top = function(ev, n) {
    var m = by[ev] || {};
    var ks = Object.keys(m).sort(function(a, b) { return m[b] - m[a] || a.localeCompare(b, 'uk'); }).slice(0, n);
    return ks.length ? ks.map(function(x) { return '- ' + x + ' — ' + m[x]; }).join('\n') : '- —';
  };
  var groups = {}, order = [];
  log.forEach(function(e) {
    var g = e.key || ('без ключа ' + e.num);
    if (!groups[g]) { groups[g] = { key: e.key, num: e.num, species: e.species, age: e.age, model: e.model, at: e.at, text: '', ev: [] }; order.push(g); }
    var G = groups[g];
    if (e.text && !G.text) G.text = e.text;
    if (e.model && !G.model) G.model = e.model;
    if (e.num && !G.num) G.num = e.num;
    G.ev.push(e);
  });
  var now = new Date(), pad = function(n) { return (n < 10 ? '0' : '') + n; };
  var out = ['# Навчання Gemini — рішення лікаря', '',
    'Дата: ' + now.toLocaleString('uk-UA') + ' · подій: ' + log.length + ' · висновків: ' + order.length,
    'Клички, власники та ID досліджень у файл не потрапляють; висновки знеособлені. Дослідження позначені порядковим № (пошук на сайті — «№ 123»).', '',
    '## Підсумок',
    '- прийнято лікарем: ' + good,
    '- відхилено одразу: ' + c('відхилено') + ' · видалено пізніше: ' + c('видалено лікарем'),
    '- Gemini пропустив (лікар додав сам): ' + miss,
    '- вже були в дослідженні: ' + c('вже було'),
    '- точність пропозицій Gemini: ' + (good + bad ? Math.round(100 * good / (good + bad)) + '%' : '—') +
      ' · повнота: ' + (good + miss ? Math.round(100 * good / (good + miss)) + '%' : '—'), '',
    '## Gemini пропонує зайве (відхилено + видалено пізніше)'];
  var bad2 = {};
  ['відхилено', 'видалено лікарем'].forEach(function(ev) { var m = by[ev] || {}; Object.keys(m).forEach(function(d) { bad2[d] = (bad2[d] || 0) + m[d]; }); });
  by['_зайве'] = bad2;
  out.push(top('_зайве', 30), '', '## Gemini пропускає (лікар додав сам)', top('додано лікарем', 30), '',
           '## Найчастіше прийняте', top('прийнято', 30), '', '## Висновки й рішення');
  order.slice().reverse().forEach(function(g) {
    var G = groups[g];
    out.push('', '### № ' + (G.num || '—') + ' · ' + ([G.species, G.age].filter(Boolean).join(', ') || '—') +
      (G.model ? ' · ' + G.model : '') + ' · ' + String(G.at || '').slice(0, 10));
    out.push(G.text ? '```\n' + G.text + '\n```' : '_Текст висновку не збережено (подія з пізніших правок)._');
    G.ev.forEach(function(e) {
      out.push('- ' + (LEARN_ICON[e.event] || e.event) + ': ' + e.diagnosis + (e.location ? ' — ' + e.location : ''));
    });
  });
  out.push('');
  return { name: 'navchannia-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + '.md',
           text: out.join('\n') };
}
function exportLearningMd() {
  var log = window.CTSync && CTSync.learnLog ? CTSync.learnLog() : [];
  if (!log.length) { uiAlert('Журнал навчання порожній: він наповнюється, коли ви приймаєте чи відхиляєте діагнози Gemini, а також додаєте або видаляєте діагнози в таких дослідженнях.'); return; }
  var f = learningReport(log);
  downloadTextFile(f.name, f.text);
  notify('Журнал навчання збережено: ' + f.name);
}
