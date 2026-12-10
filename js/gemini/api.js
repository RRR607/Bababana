/* Gemini: вибір моделі, облік лімітів, запит до API */
'use strict';

/* ── Автоматичний вибір моделі ──────────────────────────────────────────────
   Список моделей береться з Gemini API (оновлюється раз на добу), з нього відбираються
   текстові Flash / Flash-Lite, сортуються від найновішої. Якщо модель не відповіла —
   сайт сам переходить до наступної. Модель, що вичерпала ліміт, «відпочиває»
   до скидання ліміту; зникла модель викидається зі списку. */
var GEMINI_STATE_KEY = CT_KEYS.geminiModels;
var GEMINI_AUTO = 'auto';
var GEMINI_LIST_TTL = 24 * 3600 * 1000;
var GEMINI_ALIASES = ['gemini-flash-latest', 'gemini-flash-lite-latest'];
var GEMINI_MAX_TRIES = 6;
var GEMINI_RETRY_DELAYS = [1500];   // одна коротка повторна спроба на ту саму модель при 503
var geminiLastModel = '';
function geminiSleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }
function geminiState() {
  try { return Object.assign({ models: [], fetchedAt: 0, cool: {}, lastOk: '' }, JSON.parse(localStorage.getItem(GEMINI_STATE_KEY) || '{}')); }
  catch (e) { return { models: [], fetchedAt: 0, cool: {}, lastOk: '' }; }
}
function saveGeminiState(st) { try { localStorage.setItem(GEMINI_STATE_KEY, JSON.stringify(st)); } catch (e) {} }
/* Розбір назви: gemini-3.8-flash, gemini-3.5-flash-lite, gemini-2.5-flash-preview-09-2025 … */
function geminiModelInfo(name) {
  var n = String(name || '').replace(/^models\//, '');
  if (GEMINI_ALIASES.indexOf(n) !== -1) return { name: n, ver: 0, lite: /lite/.test(n), preview: false, alias: true };
  var m = /^gemini-(\d+(?:\.\d+)?)-(flash(?:-lite)?)(?:-(.+))?$/.exec(n);
  if (!m) return null;
  var suf = m[3] || '';
  if (/tts|image|live|audio|embed|exp|robotic|computer|thinking|nano|banana|veo|lyria|transcri|search|8b/i.test(suf)) return null;
  return { name: n, ver: parseFloat(m[1]), lite: m[2] === 'flash-lite', preview: /preview/i.test(suf), alias: false };
}
function rankGeminiModels(names) {
  var seen = {}, infos = [];
  names.forEach(function(n) { var i = geminiModelInfo(n); if (i && !seen[i.name]) { seen[i.name] = 1; infos.push(i); } });
  infos.sort(function(a, b) {
    var ga = (a.alias ? 2 : 0) + (a.preview ? 1 : 0), gb = (b.alias ? 2 : 0) + (b.preview ? 1 : 0);
    if (ga !== gb) return ga - gb;                 // стабільні → прев'ю → аліаси
    if (a.lite !== b.lite) return a.lite ? 1 : -1; // Flash раніше за Flash-Lite
    if (a.ver !== b.ver) return b.ver - a.ver;     // новіші раніше
    return a.name.length - b.name.length;          // «gemini-3.8-flash» раніше за «…-001»
  });
  // Flash і Flash-Lite чергуються: якщо перевантажена вся лінійка Flash, наступною піде Lite
  var flash = infos.filter(function(i) { return !i.lite && !i.preview && !i.alias; }),
      lite = infos.filter(function(i) { return i.lite && !i.preview && !i.alias; }),
      rest = infos.filter(function(i) { return i.preview || i.alias; });
  var out = [];
  for (var k = 0; k < Math.max(flash.length, lite.length); k++) {
    if (flash[k]) out.push(flash[k].name);
    if (lite[k]) out.push(lite[k].name);
  }
  return out.concat(rest.map(function(i) { return i.name; }));
}
async function refreshGeminiModels(force) {
  var st = geminiState();
  if (!force && st.models.length && Date.now() - st.fetchedAt < GEMINI_LIST_TTL) return st.models;
  var names = [], token = '', pages = 0;
  do {
    var d = await geminiFetch('/models?pageSize=1000' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { method: 'GET' });
    (d.models || []).forEach(function(m) {
      var acts = m.supportedGenerationMethods || m.supportedActions || [];
      if (!acts.length || acts.indexOf('generateContent') !== -1) names.push(m.name);
    });
    token = d.nextPageToken || '';
  } while (token && ++pages < 5);
  st = geminiState();
  st.models = rankGeminiModels(names);
  if (!st.models.length) st.models = GEMINI_ALIASES.slice();
  st.fetchedAt = Date.now();
  saveGeminiState(st);
  return st.models;
}
/* Черга моделей для запиту: вибрана вручну → остання успішна → решта за рейтингом; без тих, що «відпочивають». */
async function geminiModelChain() {
  var c = geminiCfg(), st = geminiState(), list;
  try { list = await refreshGeminiModels(false); }
  catch (e) { if (e.kind === 'key' || e.kind === 'billing' || e.kind === 'denied') throw e; list = st.models.length ? st.models : GEMINI_ALIASES.slice(); }
  st = geminiState();
  var chain = [];
  var add = function(n) { if (n && chain.indexOf(n) === -1) chain.push(n); };
  if (c.model && c.model !== GEMINI_AUTO) add(String(c.model).replace(/^models\//, ''));
  if (st.lastOk && list.indexOf(st.lastOk) !== -1) add(st.lastOk);
  list.forEach(add);
  var now = Date.now();
  var ready = chain.filter(function(n) { return !(st.cool[n] > now); });
  if (!ready.length) {
    // усі «відпочивають» — пробуємо ту, що звільниться найраніше
    ready = chain.slice().sort(function(a, b) { return (st.cool[a] || 0) - (st.cool[b] || 0); }).slice(0, 1);
  }
  return ready.slice(0, GEMINI_MAX_TRIES);
}
function coolGeminiModel(name, ms) {
  var st = geminiState();
  st.cool[name] = Date.now() + ms;
  saveGeminiState(st);
}
function dropGeminiModel(name) {
  var st = geminiState();
  st.models = st.models.filter(function(n) { return n !== name; });
  if (st.lastOk === name) st.lastOk = '';
  st.fetchedAt = 0; // наступного разу оновити список — можливо, вийшла нова версія
  saveGeminiState(st);
}
function msUntilPacificMidnight() {
  // добові ліміти безкоштовного Gemini скидаються опівночі за тихоокеанським часом
  try {
    var now = new Date();
    var pt = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
    var next = new Date(pt); next.setHours(24, 5, 0, 0);
    return Math.max(10 * 60000, next - pt);
  } catch (e) { return 6 * 3600000; }
}
/* ── Облік використання Gemini (у цьому браузері) ──────────────────────────────
   Google не повідомляє залишок лімітів наперед, тому сайт сам рахує запити й токени
   за «Google-добу» (скидання опівночі за тихоокеанським часом) і за останню хвилину,
   а точні значення лімітів запам'ятовує з відповіді Google, коли ліміт досягнуто. */
var GEMINI_USAGE_KEY = CT_KEYS.geminiUsage;
function geminiDayKey(t) {
  try { return new Date(t || Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }
  catch (e) { return new Date(t || Date.now()).toISOString().slice(0, 10); }
}
/* Використання за поточну Google-добу.
   Якщо підключено Google — лічильник спільний для всіх комп'ютерів (аркуш «Gemini» у таблиці, js/sync.js);
   інакше — лише цей браузер. Тут, у localStorage, лишаються тільки «останній запит» і старі відомі ліміти. */
function geminiLocal() {
  var u;
  try { u = JSON.parse(localStorage.getItem(GEMINI_USAGE_KEY) || '{}'); } catch (e) { u = {}; }
  return Object.assign({ limits: {}, last: null }, u);
}
function saveGeminiLocal(u) { try { localStorage.setItem(GEMINI_USAGE_KEY, JSON.stringify({ limits: u.limits || {}, last: u.last || null })); } catch (e) {} }
function geminiUsage() {
  var today = geminiDayKey(), loc = geminiLocal();
  var sh = window.CTSync && window.CTSync.geminiShared ? window.CTSync.geminiShared(today) : null;
  var limits = {};
  [loc.limits || {}, (sh && sh.limits) || {}].forEach(function(src) {
    Object.keys(src).forEach(function(m) { limits[m] = Object.assign({}, limits[m] || {}, src[m]); });
  });
  var now = Date.now(), models = {};
  Object.keys((sh && sh.models) || {}).forEach(function(m) {
    var x = sh.models[m];
    models[m] = { req: x.req || 0, tok: x.tok || 0, exhausted: !!x.exhausted,
                  minute: (x.minute || []).filter(function(t) { return now - t < 60000; }) };
  });
  return { day: today, models: models, limits: limits, last: loc.last, shared: !!(sh && sh.shared),
           pending: sh ? sh.pending : 0, readAt: sh ? sh.readAt : null };
}
function trackGeminiUse(model, meta, ms) {
  var tokens = (meta && meta.totalTokenCount) || 0;
  var loc = geminiLocal();
  loc.last = { model: model, at: Date.now(), tokens: tokens, ms: ms };
  saveGeminiLocal(loc);
  if (window.CTSync && CTSync.geminiEvent) CTSync.geminiEvent({ kind: 'ok', model: model, tokens: tokens, day: geminiDayKey() });
  updateGeminiBtn();
}
function learnGeminiLimits(model, e) {
  var L = {};
  (e.quotas || []).forEach(function(v) {
    var id = (v.quotaId || '') + ' ' + (v.quotaMetric || ''), val = parseInt(v.quotaValue, 10);
    if (!isFinite(val)) return;
    var tokens = /token/i.test(id);
    if (/PerDay/i.test(id)) L[tokens ? 'tpd' : 'rpd'] = val;
    else if (/PerMinute/i.test(id)) L[tokens ? 'tpm' : 'rpm'] = val;
  });
  var lm = /limit:\s*(\d+)/.exec(e.raw || '');
  if (lm && !(e.quotas || []).length) L[e.daily ? 'rpd' : 'rpm'] = parseInt(lm[1], 10);
  var loc = geminiLocal();
  loc.limits[model] = Object.assign({}, loc.limits[model] || {}, L);
  saveGeminiLocal(loc);
  // «вичерпано на сьогодні» і нові ліміти бачать усі комп'ютери
  if (window.CTSync && CTSync.geminiEvent) CTSync.geminiEvent({ kind: 'quota', model: model, limits: L, exhausted: !!e.daily, day: geminiDayKey() });
  updateGeminiBtn();
}
function geminiResetAt() { return Date.now() + msUntilPacificMidnight() - 5 * 60000; }
function geminiUsed(m, L) { m = m || {}; return m.exhausted && L && L.rpd ? Math.max(m.req || 0, L.rpd) : (m.req || 0); }
function fmtTokens(n) { return n >= 1e6 ? (n / 1e6).toFixed(1).replace('.0', '') + ' млн' : n >= 1000 ? Math.round(n / 1000) + ' тис.' : String(n); }
function fmtTime(t) { return new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }); }
function geminiSummary() {
  var u = geminiUsage(), req = 0, tok = 0, best = null;
  Object.keys(u.models).forEach(function(k) { req += u.models[k].req; tok += u.models[k].tok; });
  // «Скільки лишилось» — за найкращою відомою моделлю в черзі
  var st = geminiState(), now = Date.now();
  (st.models || []).forEach(function(n) {
    var L = u.limits[n] || {}, used = geminiUsed(u.models[n], L);
    if (L.rpd && !(st.cool[n] > now)) { var left = Math.max(0, L.rpd - used); if (!best || left > best.left) best = { model: n, left: left, limit: L.rpd }; }
  });
  return { req: req, tok: tok, best: best, u: u };
}
function openGeminiUsage() {
  var old = document.getElementById('gmUsagePop');
  if (old) { old.remove(); return; }
  var c = geminiCfg(), st = geminiState(), u = geminiUsage(), sum = geminiSummary(), now = Date.now();
  var pop = document.createElement('div');
  pop.id = 'gmUsagePop'; pop.className = 'gm-pop'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Використання Gemini');
  var models = (st.models && st.models.length ? st.models : Object.keys(u.models)).slice(0, GEMINI_MAX_TRIES);
  Object.keys(u.models).forEach(function(n) { if (models.indexOf(n) === -1) models.push(n); });
  var rows = models.map(function(n) {
    var m = u.models[n] || { req: 0, tok: 0, minute: [] }, L = u.limits[n] || {};
    var perMin = (m.minute || []).filter(function(t) { return now - t < 60000; }).length;
    var cool = st.cool[n] > now ? st.cool[n] : 0;
    var status = cool ? '<span class="gm-st warn">відпочиває до ' + fmtTime(cool) + '</span>'
               : n === st.lastOk ? '<span class="gm-st ok">✓ відповідала останньою</span>' : '<span class="gm-st">готова</span>';
    var used = geminiUsed(m, L);
    var pct = L.rpd ? Math.min(100, Math.round(used / L.rpd * 100)) : 0;
    var bar = L.rpd ? '<div class="gm-bar"><i style="width:' + pct + '%" class="' + (pct >= 90 ? 'hi' : pct >= 60 ? 'mid' : '') + '"></i></div>' : '';
    return '<div class="gm-row"><div class="gm-row-h"><code>' + escapeHtml(n) + '</code>' + status + '</div>' + bar +
      '<div class="gm-row-m">Сьогодні: <b>' + used + (L.rpd ? ' / ' + L.rpd : '') + '</b> запитів' +
      (L.rpd ? ' · лишилось <b>' + Math.max(0, L.rpd - used) + '</b>' : '') +
      ' · за хвилину: ' + perMin + (L.rpm ? ' / ' + L.rpm : '') +
      (m.tok ? ' · токенів: ' + fmtTokens(m.tok) : '') + '</div></div>';
  }).join('');
  var last = u.last ? 'Останній запит: <code>' + escapeHtml(u.last.model) + '</code>, ' + fmtTime(u.last.at) + ', ' + fmtTokens(u.last.tokens || 0) + ' токенів, ' + (u.last.ms / 1000).toFixed(1) + ' с' : 'Запитів ще не було.';
  pop.innerHTML =
    '<div class="gm-pop-h"><strong>✨ Gemini — використання</strong><button type="button" class="gm-x" aria-label="Закрити">✕</button></div>' +
    (c.key ? '' : '<p class="gm-note warn">Ключ Gemini не вказано. Натисніть «Налаштування».</p>') +
    '<div class="gm-tiles">' +
      '<div class="gm-tile"><span>Запитів сьогодні</span><b>' + sum.req + '</b></div>' +
      '<div class="gm-tile"><span>Токенів сьогодні</span><b>' + fmtTokens(sum.tok) + '</b></div>' +
      '<div class="gm-tile"><span>Лишилось запитів</span><b>' + (sum.best ? sum.best.left : '—') + '</b>' + (sum.best ? '<em>' + escapeHtml(sum.best.model) + '</em>' : '<em>ліміт ще невідомий</em>') + '</div>' +
      '<div class="gm-tile"><span>Скидання лімітів</span><b>' + fmtTime(geminiResetAt()) + '</b><em>опівночі за час. США (PT)</em></div>' +
    '</div>' +
    '<div class="gm-list">' + (rows || '<p class="gm-note">Список моделей з\'явиться після «Перевірити» в налаштуваннях або першого аналізу.</p>') + '</div>' +
    '<p class="gm-note">' + last + '</p>' +
    (u.shared
      ? '<p class="gm-note">Лічильник <b>спільний для всіх комп\'ютерів</b> — аркуш «Gemini» у Google-таблиці' + (u.readAt ? ', оновлено ' + fmtTime(u.readAt) : '') + (u.pending ? ' · ще не записано: ' + u.pending : '') + '. '
      : '<p class="gm-note">Лічильник рахує запити з <b>цього браузера</b> (підключіть Google, щоб він став спільним для всіх комп\'ютерів). ') +
    'Точні ліміти Google сайт дізнається, коли модель їх досягає (до того показується лише кількість запитів). Офіційна статистика — у <a href="https://aistudio.google.com/usage" target="_blank" rel="noopener">AI Studio</a>.</p>' +
    '<div class="gm-pop-f"><button type="button" id="gmPopSettings">Налаштування</button></div>';
  document.body.appendChild(pop);
  var btn = document.getElementById('geminiBtn');
  if (btn && btn.closest('.app-menu')) btn = document.getElementById('appMenuBtn') || btn;   // пункт меню — прив'язуємось до ☰
  var r = btn.getBoundingClientRect();
  pop.style.top = (r.bottom + 8) + 'px';
  pop.style.left = Math.max(12, Math.min(r.right - pop.offsetWidth, document.documentElement.clientWidth - pop.offsetWidth - 12)) + 'px';
  var close = function() { pop.remove(); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', esc, true); };
  var outside = function(e) { if (!pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(); };
  var esc = function(e) { if (e.key === 'Escape') close(); };
  setTimeout(function() { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', esc, true); }, 0);
  pop.querySelector('.gm-x').onclick = close;
  pop.querySelector('#gmPopSettings').onclick = function() { close(); openGeminiSettings(); };
}
async function geminiGenerate(body, onRetry) {
  var chain = await geminiModelChain();
  var lastErr = null, tried = [];
  for (var m = 0; m < chain.length; m++) {
    var model = chain[m];
    if (m > 0 && onRetry) onRetry('Пробую іншу модель: ' + model + '…');
    for (var a = 0; a <= GEMINI_RETRY_DELAYS.length; a++) {
      try {
        var t0 = Date.now();
        var data = await geminiFetch('/models/' + encodeURIComponent(model) + ':generateContent', { method: 'POST', body: body });
        trackGeminiUse(model, data && data.usageMetadata, Date.now() - t0);
        var st = geminiState(); st.lastOk = model; delete st.cool[model]; saveGeminiState(st);
        geminiLastModel = model;
        return data;
      } catch (e) {
        lastErr = e;
        if (e.kind === 'key' || e.kind === 'billing' || e.kind === 'denied' || e.kind === 'network') throw e; // інша модель не допоможе
        if (e.kind === 'notfound') { dropGeminiModel(model); break; }
        if (e.kind === 'unsupported') { coolGeminiModel(model, GEMINI_LIST_TTL); break; }
        if (e.kind === 'quota') {
          learnGeminiLimits(model, e);
          coolGeminiModel(model, e.zeroLimit ? GEMINI_LIST_TTL : e.daily ? msUntilPacificMidnight() : Math.max(e.retryMs, 60000));
          break;
        }
        if ((e.kind === 'overload' || e.kind === 'server') && a < GEMINI_RETRY_DELAYS.length) {
          if (onRetry) onRetry(model + ' перевантажена, ще одна спроба…');
          await geminiSleep(GEMINI_RETRY_DELAYS[a]);
          continue;
        }
        if (e.kind === 'overload' || e.kind === 'server') coolGeminiModel(model, 2 * 60000);
        break;
      }
    }
    tried.push(model);
  }
  if (!lastErr) throw new Error('немає доступних моделей Gemini');
  var allQuota = lastErr.kind === 'quota';
  var e2 = new Error(allQuota
    ? 'на всіх безкоштовних моделях Gemini вичерпано ліміт (' + tried.join(', ') + '). Спробуйте пізніше'
    : 'жодна модель Gemini зараз не відповіла (' + tried.join(', ') + '): ' + lastErr.message + '. Спробуйте трохи пізніше');
  e2.kind = lastErr.kind; e2.status = lastErr.status;
  throw e2;
}
async function geminiDiagnoses(text, onRetry, meta) {
  var c = geminiCfg();
  if (!c.key) throw new Error('не вказано ключ Gemini');
  var data = await geminiGenerate(JSON.stringify(geminiRequestBody(text, meta)), onRetry);
  var cand = data && data.candidates && data.candidates[0];
  if (!cand) throw new Error((data && data.promptFeedback && data.promptFeedback.blockReason) ? 'Gemini відхилив запит: ' + data.promptFeedback.blockReason : 'Gemini не повернув відповіді');
  var txt = ((cand.content && cand.content.parts) || []).filter(function(p) { return p.text && !p.thought; }).map(function(p) { return p.text; }).join('');
  var j = parseGeminiJson(txt);
  return normalizeAiItems(Array.isArray(j) ? j : j.diagnoses);
}
