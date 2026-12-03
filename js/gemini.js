'use strict';

/* ── Gemini: діагнози з заключення протоколу ───────────────────────────────── */
var GEMINI_KEY = 'ctGemini';
var GEMINI_DEFAULT_MODEL = 'auto';
var GEMINI_BASE = window.CT_GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';
var pendingAi = null; // { status: 'loading'|'done'|'error', items, text, error, targetId }
function geminiCfg() {
  try {
    var c = Object.assign({ key: '', model: GEMINI_DEFAULT_MODEL, auto: true }, JSON.parse(localStorage.getItem(GEMINI_KEY) || '{}'));
    if (!c.model || c.model === 'gemini-flash-latest') c.model = 'auto'; // старе значення за замовчуванням → авто
    return c;
  }
  catch (e) { return { key: '', model: GEMINI_DEFAULT_MODEL, auto: true }; }
}
function setGeminiCfg(c) { try { if (c) localStorage.setItem(GEMINI_KEY, JSON.stringify(c)); else localStorage.removeItem(GEMINI_KEY); } catch (e) {} updateGeminiBtn(); if (window.updateProtocolFileUI) updateProtocolFileUI(); }
function geminiReady() { return !!geminiCfg().key; }
function updateGeminiBtn() {
  var b = document.getElementById('geminiBtn');
  if (!b) return;
  var c = geminiCfg();
  b.classList.toggle('on', !!c.key);
  b.classList.toggle('off', !!c.key && !c.auto);
  if (!c.key) { b.innerHTML = '✨ Gemini'; b.title = 'Gemini: налаштувати'; return; }
  var sum = geminiSummary();
  var pct = sum.best ? Math.round((1 - sum.best.left / sum.best.limit) * 100) : null;
  b.innerHTML = '✨ Gemini <span class="gm-count">' + (sum.best ? sum.best.left + ' лишилось' : sum.req + ' сьогодні') + '</span>' +
    (pct !== null ? '<span class="gm-mini"><i style="width:' + pct + '%" class="' + (pct >= 90 ? 'hi' : pct >= 60 ? 'mid' : '') + '"></i></span>' : '');
  b.title = 'Gemini: ' + (c.auto ? 'автоаналіз увімкнено' : 'автоаналіз вимкнено') + '. Сьогодні ' + sum.req + ' запитів, ' + fmtTokens(sum.tok) + ' токенів. Натисніть, щоб побачити ліміти.';
}
/* Текст для аналізу — ЛИШЕ розділ «Висновок» («Висновок по протоколу: … ознакам:» + перелік).
   Опис знахідок, шапка (власник, кличка, ID, дата) і рекомендації в Gemini не надсилаються.
   Якщо розділу немає — повертаємо '' і запит не робиться. */
var CONCL_HEAD = /^(?:висновок|висновки|заключення|заключение|кт[- ]?висновок)(?:\s+(?:по\s+протоколу|кт|кт-дослідження|дослідження))?\s*[:.\-–—]?\s*/i;
var CONCL_STOP = /^(?:рекомендовано|рекомендації|рекомендується|лікар|підпис|рис\.?\s*\d|дата\s+видачі)/i;
function extractConclusion(lines) {
  if (!lines || !lines.length) return '';
  var flat = [];
  lines.forEach(function(l) { String(l).split('\n').forEach(function(x) { x = x.trim(); if (x) flat.push(x); }); });
  var out = [], on = false;
  for (var i = 0; i < flat.length; i++) {
    var l = flat[i];
    if (!on) {
      if (!CONCL_HEAD.test(l)) continue;
      on = true;
      l = l.replace(CONCL_HEAD, '');
      // вступна фраза «сукупність результатів … відповідає … ознакам:» — шаблон, не знахідка
      if (/:\s*$/.test(l) && l.length < 220) l = '';
      if (l) out.push(l);
      continue;
    }
    if (CONCL_STOP.test(l)) break;
    out.push(l);
  }
  return out.map(function(l) {
    // зайва літера після крапки наприкінці («хвороби.І») — помилка набору
    return l.replace(/([.!?…])\s*[A-Za-zА-ЯҐЄІЇа-яґєії]$/, '$1');
  }).join('\n').trim().slice(0, 6000);
}
/* ── Знеособлення висновку ──────────────────────────────────────────────────
   Якщо лікар вписав у висновок кличку, ID дослідження чи прізвище власника — перед відправкою в Gemini
   вони замінюються: ID → «№ 123» (порядковий номер), кличка → «[тварина]», власник → «[власник]».
   Кличку й прізвище шукаємо разом із відмінковими закінченнями («Мурка» → «Мурки», «Муркою»). */
var AN_L = "A-Za-zА-ЯҐЄІЇа-яґєії'ʼ’";
function anEsc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function anReplaceWord(text, word, repl) {
  word = String(word || '').trim();
  if (word.length < 3) return text;
  var stem = word.length >= 4 && /[аяоеєиіїуюйь]$/i.test(word) ? word.slice(0, -1) : word;
  var re = new RegExp('(^|[^' + AN_L + '])(' + anEsc(stem) + '[' + AN_L + ']{0,4})(?=$|[^' + AN_L + '])', 'gi');
  return text.replace(re, function(m, pre) { return pre + repl; });
}
function anonymizeConclusion(text, who) {
  if (!text || !who) return text;
  var out = String(text), num = who.seq ? '№ ' + who.seq : '[номер]';
  var id = String(who.id || '').trim();
  if (id) {
    var parts = [id].concat(id.split(/[\s\-_/\\.]+/).filter(function(p) { return p !== id && p.length >= 4 && /\d/.test(p); }));
    parts.sort(function(a, b) { return b.length - a.length; }).forEach(function(p) {
      out = out.replace(new RegExp('(^|[^0-9A-Za-zА-Яа-я])' + anEsc(p) + '(?=$|[^0-9A-Za-zА-Яа-я])', 'g'), function(m, pre) { return pre + num; });
    });
  }
  String(who.patientName || '').split(/[\s,()«»"]+/).forEach(function(w) { out = anReplaceWord(out, w, '[тварина]'); });
  String(who.owner || '').split(/[\s,()«»".]+/).forEach(function(w) { out = anReplaceWord(out, w, '[власник]'); });
  return out;
}
/* meta — лише вид тварини й вік (інших даних про пацієнта й власника в Gemini не надсилаємо). */
function geminiMeta(species, age, history) {
  var m = {};
  if (species && String(species).trim()) m.species = String(species).trim();
  if (age && String(age).trim()) m.age = String(age).trim();
  if (history && history.length) m.history = history;
  return m;
}
/* Попередні дослідження тієї ж тварини для Gemini — лише дата, ділянки тіла й діагнози (без кличок, ID, власника).
   who — дослідження або дані з форми {patientName, owner, species, date, id}. До 5 останніх, раніших за поточне. */
function geminiHistory(who) {
  if (!who || typeof patientKeyOf !== 'function') return [];
  var base = who.id ? findStudyById(who.id) : null;
  var k = patientKeyOf(base || who);
  if (!k) return [];
  var date = String(who.date || (base && base.date) || '9999');
  return studies.filter(function(s) { return s.id !== who.id && patientKeyOf(s) === k && String(s.date || '') < date; })
    .sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); }).slice(0, 5)
    .map(function(s) {
      var dx = (s.pathologies || []).filter(function(p) { return p && p.diagnosis; }).map(function(p) { return p.diagnosis + (p.location ? ' (' + p.location + ')' : ''); });
      return (s.date || 'дата невідома') + ((s.bodyParts || []).length ? ', ' + s.bodyParts.join(', ') : '') + ': ' + (dx.join('; ') || 'без патологій');
    });
}
function geminiMetaLine(meta) {
  meta = meta || {};
  var parts = [];
  if (meta.species) parts.push('вид тварини: ' + meta.species);
  if (meta.age) parts.push('вік: ' + meta.age);
  if ((meta.history || []).length) parts.push('попередніх досліджень: ' + meta.history.length);
  return parts.join('; ');
}
/* ── Промт ──────────────────────────────────────────────────────────────────
   Системна інструкція (роль, правила, приклад, довідник) — завжди однакова, тож Gemini може
   кешувати її між запитами. У повідомленні — лише вид, вік і текст висновку. */
var GEMINI_RULES =
  'Ти — асистент ветеринарного лікаря-рентгенолога. Твоє завдання — перетворити висновок КТ-протоколу тварини ' +
  'на список діагнозів для журналу. Ти не ставиш діагнози самостійно, а лише структуруєш те, що написав лікар.\n\n' +
  'ПРАВИЛА\n' +
  '1. Бери лише знахідки, які лікар описав як наявні. Норму, «без патологічних змін», «не виявлено» не включай.\n' +
  '2. «Підозра на X», «не виключено X», «ознаки, характерні для X» — включай X, у notes допиши «підозра».\n' +
  '3. Диференційний ряд («A або B», «диференціювати між A та B») — один запис з назвою A, у notes: «диф.: B».\n' +
  '4. Одна знахідка, згадана кілька разів або різними словами, — один запис.\n' +
  '5. Різні органи — різні записи, навіть якщо вони в одному реченні.\n' +
  '6. Динаміка («негативна/позитивна динаміка», порівняння з попереднім дослідженням) і «стан після операції» ' +
  'не є окремими діагнозами — допиши їх у notes відповідного запису.\n' +
  '7. diagnosis — ТОЧНО як у довіднику, якщо там є відповідник за змістом; інакше — коротка назва українською, ' +
  '2–6 слів, з великої літери.\n' +
  '8. location — анатомічна локалізація з тексту (сторона, орган, відділ) або порожньо. ' +
  'notes — до 120 символів: розмір, характер, контрастування та позначки з правил 2, 3, 6; або порожньо.\n' +
  '9. Якщо патологій немає — один запис «Норма (без патологічних змін)».\n' +
  '10. Нічого не вигадуй і не додавай від себе. Вид і вік тварини — лише для контексту.\n' +
  '11. Якщо надано попередні дослідження цієї тварини — це лише контекст. Включай тільки знахідки з поточного висновку; ' +
  'не переноси діагнози з попередніх досліджень. Якщо висновок порівнює з попереднім («без змін», «збільшення»), допиши це в notes.\n\n' +
  'ПРИКЛАД\n' +
  'Висновок: «Об\'ємне утворення лівої носової порожнини з поширенням у ретробульбарний простір, ' +
  'не виключені метастази в легені. Отит лівого середнього вуха, негативна динаміка. Печінка без патологічних змін.»\n' +
  'Відповідь: {"diagnoses":[' +
  '{"diagnosis":"Новоутворення носової порожнини","location":"ліва носова порожнина, ретробульбарний простір","notes":""},' +
  '{"diagnosis":"Метастазування в легені","location":"легені","notes":"підозра"},' +
  '{"diagnosis":"Отит","location":"ліве середнє вухо","notes":"негативна динаміка"}]}\n\n';
function geminiSystemPrompt() {
  return GEMINI_RULES + 'ДОВІДНИК ДІАГНОЗІВ\n' + DIAGNOSIS_LIST.join('; ');
}
function geminiUserText(text, meta) {
  var m = meta || {}, a = [];
  if (m.species) a.push(m.species);
  if (m.age) a.push(m.age);
  var h = (m.history || []).length ? 'Попередні дослідження цієї тварини (лише контекст):\n' + m.history.map(function(x) { return '- ' + x; }).join('\n') + '\n' : '';
  return (a.length ? 'Тварина: ' + a.join(', ') + '.\n' : '') + h + 'ВИСНОВОК ПРОТОКОЛУ:\n"""\n' + text + '\n"""';
}
/* Жорстка схема відповіді — модель не може повернути зайві поля чи інший формат. */
var GEMINI_SCHEMA = {
  type: 'OBJECT', required: ['diagnoses'],
  properties: { diagnoses: { type: 'ARRAY', items: {
    type: 'OBJECT', required: ['diagnosis', 'location', 'notes'], propertyOrdering: ['diagnosis', 'location', 'notes'],
    properties: { diagnosis: { type: 'STRING' }, location: { type: 'STRING' }, notes: { type: 'STRING' } } } } }
};
function geminiRequestBody(text, meta) {
  return {
    systemInstruction: { parts: [{ text: geminiSystemPrompt() }] },
    contents: [{ role: 'user', parts: [{ text: geminiUserText(text, meta) }] }],
    generationConfig: { temperature: 0.1, responseMimeType: 'application/json', responseSchema: GEMINI_SCHEMA }
  };
}
function parseGeminiJson(t) {
  t = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch (e) {}
  var a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a !== -1 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {} }
  a = t.indexOf('['); b = t.lastIndexOf(']');
  if (a !== -1 && b > a) { try { return { diagnoses: JSON.parse(t.slice(a, b + 1)) }; } catch (e) {} }
  throw new Error('Gemini повернув відповідь у незрозумілому форматі');
}
function normalizeAiItems(list) {
  var base = baseDiagnoses(), seen = {}, out = [];
  (Array.isArray(list) ? list : []).forEach(function(x) {
    if (!x) return;
    var d = String(x.diagnosis || x.name || '').replace(/\s+/g, ' ').trim().replace(/[.;]+$/, '');
    if (!d) return;
    var canon = base.filter(function(b) { return b.toLowerCase() === d.toLowerCase(); })[0];
    if (canon) d = canon; else d = d.charAt(0).toUpperCase() + d.slice(1);
    if (seen[d.toLowerCase()]) return;
    seen[d.toLowerCase()] = 1;
    out.push({ diagnosis: d,
               location: String(x.location || '').trim().slice(0, 200), notes: String(x.notes || '').trim().slice(0, 300) });
  });
  return out;
}
/* Помилка Gemini з типом: key | billing | denied | notfound | unsupported | quota | overload | server | network | other */
function geminiError(status, raw, data) {
  var msg = raw || ('HTTP ' + status), kind = 'other', retryMs = 0;
  var details = (data && data.error && data.error.details) || [];
  var quotas = [];
  details.forEach(function(d) {
    var m = /^(\d+(?:\.\d+)?)s$/.exec(d && d.retryDelay || ''); if (m) retryMs = Math.ceil(parseFloat(m[1]) * 1000);
    (d && d.violations || []).forEach(function(v) { if (v.quotaId || v.quotaMetric) quotas.push(v); });
  });
  if (status === 0) { kind = 'network'; msg = 'немає зв\'язку з Gemini (перевірте інтернет)'; }
  else if (/API key not valid|API_KEY_INVALID|invalid api key/i.test(raw) || (status === 400 && /API key/i.test(raw))) { kind = 'key'; msg = 'ключ Gemini недійсний'; }
  else if (/free tier is not available|set up billing|billing to upgrade|access is restricted/i.test(raw)) { kind = 'billing'; msg = 'Google не дає безкоштовний доступ до Gemini для проєкту цього ключа. Створіть ключ в іншому проєкті (особистий Gmail) або увімкніть оплату на aistudio.google.com/billing'; }
  else if (status === 403 || /denied access|PERMISSION_DENIED/i.test(raw)) { kind = 'denied'; msg = 'Google заблокував доступ до Gemini для проєкту цього ключа. Створіть новий ключ з особистого Gmail-акаунта'; }
  else if (status === 404 || /is not found|not supported for generateContent|no longer available|deprecated/i.test(raw)) { kind = 'notfound'; msg = 'модель недоступна'; }
  else if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) { kind = 'quota'; msg = 'вичерпано безкоштовний ліміт запитів'; }
  else if (status === 503 || /high demand|overloaded|UNAVAILABLE/i.test(raw)) { kind = 'overload'; msg = 'сервери Gemini перевантажені'; }
  else if (status >= 500) { kind = 'server'; msg = 'тимчасова помилка на боці Gemini (' + status + ')'; }
  else if (status === 400 && /not supported|unsupported|invalid argument.*(mime|schema|system)/i.test(raw)) { kind = 'unsupported'; msg = 'модель не підтримує потрібний формат відповіді'; }
  var err = new Error(msg); err.status = status; err.kind = kind; err.raw = raw; err.retryMs = retryMs;
  err.daily = /per\s*day|PerDay|daily/i.test(raw) || quotas.some(function(v) { return /PerDay/i.test(v.quotaId || ''); });
  err.zeroLimit = /limit:\s*0\b/.test(raw); err.quotas = quotas;
  return err;
}
async function geminiFetch(path, opts) {
  var c = geminiCfg();
  var r;
  try {
    r = await fetch(GEMINI_BASE + path, Object.assign({}, opts, { headers: Object.assign({ 'x-goog-api-key': c.key, 'Content-Type': 'application/json' }, (opts && opts.headers) || {}) }));
  } catch (e) { throw geminiError(0, ''); }
  var data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) throw geminiError(r.status, (data && data.error && (data.error.message || data.error.status)) || '', data);
  return data;
}

/* ── Автоматичний вибір моделі ──────────────────────────────────────────────
   Список моделей береться з Gemini API (оновлюється раз на добу), з нього відбираються
   текстові Flash / Flash-Lite, сортуються від найновішої. Якщо модель не відповіла —
   сайт сам переходить до наступної. Модель, що вичерпала ліміт, «відпочиває»
   до скидання ліміту; зникла модель викидається зі списку. */
var GEMINI_STATE_KEY = 'ctGeminiModels';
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
var GEMINI_USAGE_KEY = 'ctGeminiUsage';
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
  var btn = document.getElementById('geminiBtn'), r = btn.getBoundingClientRect();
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
function addPathologiesToStudy(st, items, model, key) {
  if (!st.pathologies) st.pathologies = [];
  if (key) st.aiKey = key;
  var aiAt = new Date().toISOString(), aiModel = model || geminiLastModel || 'gemini';
  var n = 0;
  items.forEach(function(it) {
    if (st.pathologies.some(function(p) { return p.diagnosis === it.diagnosis && (p.location || '') === (it.location || ''); })) return;
    st.pathologies.push({ id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5), shortId: 'D-' + (st.pathologies.length + 1),
                          diagnosis: it.diagnosis, location: it.location || '', notes: it.notes || '',
                          source: 'gemini', aiModel: aiModel, aiAt: aiAt });
    n++;
  });
  return n;
}
function aiBannerHtml() {
  if (!pendingAi) return '';
  var h = '<div style="flex-basis:100%">';
  if (pendingAi.status === 'loading') h += '<span class="ai-status">✨ ' + escapeHtml(pendingAi.note || 'Gemini аналізує висновок…') + '</span>';
  else if (pendingAi.status === 'skip') h += '<span class="ai-status">✨ У протоколі немає розділу «Висновок» — у Gemini нічого не надсилалось, діагнози додайте вручну.</span>';
  else if (pendingAi.status === 'error') h += '<span class="ai-status err">✨ Gemini: ' + escapeHtml(pendingAi.error) + '</span> <button type="button" class="small" id="aiRetry">Повторити</button>';
  else if (!pendingAi.items.length) h += '<span class="ai-status">✨ Gemini не знайшов діагнозів у висновку.</span>';
  else {
    h += '<span class="ai-status">' + (pendingAi.cached
           ? '♻️ Діагнози з кешу протоколів (' + escapeHtml(cacheSourceText(pendingAi.cached)) + ') — без запиту до Gemini. Додадуться разом із дослідженням (зайве приберіть ✕):'
           : '✨ Діагнози від Gemini' + (pendingAi.model ? ' (' + escapeHtml(pendingAi.model) + ')' : '') + ' додадуться разом із дослідженням (зайве приберіть ✕):') +
         (pendingAi.cached ? ' <button type="button" class="small" id="aiFresh">Запитати Gemini заново</button>' : '') + '</span><div class="ai-chips">' +
      pendingAi.items.map(function(it, i) {
        return '<span class="ai-chip" title="' + escapeHtml([it.location, it.notes].filter(Boolean).join(' · ')) + '">' + escapeHtml(it.diagnosis) +
          (it.location ? ' <small>· ' + escapeHtml(it.location) + '</small>' : '') +
          '<button type="button" data-ai-drop="' + i + '" aria-label="Прибрати">✕</button></span>';
      }).join('') + '</div>';
  }
  if (pendingAi.text) h += sentDetailsHtml(pendingAi.text, pendingAi.meta, pendingAi.status === 'done' && pendingAi.cached);
  return h + '</div>';
}
/* «Що надіслано в Gemini» — для перевірки: вид, вік і текст висновку, більше нічого. */
function sentDetailsHtml(text, meta, cached) {
  var ml = geminiMetaLine(meta);
  return '<details class="ai-sent"><summary>' + (cached ? 'Висновок, за яким знайдено в кеші (у Gemini нічого не надсилалось)' : 'Що надіслано в Gemini') + '</summary>' +
    (ml ? '<div class="ai-sent-meta">' + escapeHtml(ml.charAt(0).toUpperCase() + ml.slice(1)) + '</div>' : '') +
    ((meta && meta.history || []).length && !cached ? '<div class="ai-sent-meta">Попередні дослідження:<br>' + meta.history.map(escapeHtml).join('<br>') + '</div>' : '') +
    '<pre class="ai-src">' + escapeHtml(text) + '</pre></details>';
}
/* ── Кеш протоколів ─────────────────────────────────────────────────────────
   Спершу шукаємо висновок в аркуші «Кеш протоколів» (дочитавши нові рядки з Google), і лише якщо
   його там немає — питаємо Gemini, а відповідь записуємо в кеш. force = true — минаючи кеш. */
function protoCacheAvailable() { return !!(window.CTSync && CTSync.protoKey); }
async function diagnosesWithCache(text, meta, num, onNote, force) {
  var key = protoCacheAvailable() ? CTSync.protoKey(text) : '';
  if (key && !force) {
    if (onNote) onNote('Шукаю протокол у кеші таблиці…');
    await CTSync.protoCacheRefresh();
    var hit = CTSync.protoCacheGet(key);
    if (hit) {
      var items = normalizeAiItems(hit.items);
      return { items: items, key: key, cached: hit, model: hit.model || '' };
    }
  }
  if (onNote) onNote('Gemini аналізує висновок…');
  var got = await geminiDiagnoses(text, onNote, meta);
  var model = geminiLastModel;
  if (key) CTSync.protoCachePut({ key: key, num: num || '', source: 'Gemini', model: model, items: got });
  return { items: got, key: key, cached: null, model: model };
}
function sameDiagnoses(a, b) {
  var k = function(list) { return (list || []).map(function(x) { return (x.diagnosis + '|' + (x.location || '')).toLowerCase(); }).sort().join('\n'); };
  return k(a) === k(b);
}
/* Лікар змінив запропоноване — у кеш іде його варіант («Лікар»), він і діятиме для цього протоколу. */
/* ── Навчання: що лікар зробив із пропозицією Gemini ────────────────────────
   Пишеться лише для пропозицій від Gemini (свіжих або з кешу «Gemini»), не для збережених рішень лікаря. */
function learnAvailable() { return !!(window.CTSync && CTSync.learnEvents); }
function learnBase(st, key, model, meta) {
  return { num: st && st.seq || '', species: (meta && meta.species) || (st && st.species) || '', age: (meta && meta.age) || (st && st.age) || '',
           model: model || '', key: key || '' };
}
function learnReview(st, r, text, meta, proposed, chosen, existing) {
  if (!learnAvailable() || !r || !r.key) return;
  if (r.cached && /^Лікар/.test(r.cached.source || '')) return;
  var k = function(x) { return String(x || '').trim().toLowerCase(); };
  var ch = (chosen || []).map(function(x) { return k(x.diagnosis); });
  var ex = (existing || []).map(function(x) { return k(x.diagnosis); });
  var base = learnBase(st, r.key, r.model || (r.cached && r.cached.model), meta);
  var evs = (proposed || []).map(function(it) {
    var ev = ch.indexOf(k(it.diagnosis)) !== -1 ? 'прийнято' : ex.indexOf(k(it.diagnosis)) !== -1 ? 'вже було' : 'відхилено';
    return Object.assign({}, base, { event: ev, diagnosis: it.diagnosis, location: it.location || '' });
  });
  if (evs.length) evs[0].text = text || '';
  CTSync.learnEvents(evs);
}
/* Пізніші дії лікаря в дослідженні, діагнози якого пропонував Gemini. */
function learnLater(st, event, p) {
  if (!learnAvailable() || !st || !st.aiKey || !p) return;
  CTSync.learnEvents([Object.assign(learnBase(st, st.aiKey, p.aiModel || '', null),
    { event: event, diagnosis: p.diagnosis, location: p.location || '' })]);
}
window.learnLater = learnLater;
function rememberDoctorChoice(key, num, model, original, final) {
  if (!key || !protoCacheAvailable() || sameDiagnoses(original, final)) return;
  CTSync.protoCachePut({ key: key, num: num || '', source: 'Лікар', model: model || '', items: final });
}
function cacheSourceText(hit) {
  if (!hit) return '';
  var d = hit.at ? new Date(hit.at) : null;
  return (/^Лікар/.test(hit.source || '') ? 'Лікар' : 'Gemini' + (hit.model ? ' · ' + hit.model : '')) +
         (d && !isNaN(d) ? ', ' + d.toLocaleDateString('uk-UA') : '') + (hit.num ? ', № ' + hit.num : '');
}
function runPendingAi(text, meta, force, num) {
  var job = { status: 'loading', items: [], text: text, meta: meta || {}, num: num || '', targetId: (pendingAi && pendingAi.targetId) || null };
  pendingAi = job;
  if (pendingProtocolFile) setPendingProtocol(pendingProtocolFile);
  return diagnosesWithCache(text, job.meta, job.num, function(note) {
    job.note = note;
    if (pendingAi === job && pendingProtocolFile) setPendingProtocol(pendingProtocolFile);
  }, force).then(function(r) {
    job.status = 'done'; job.items = r.items; job.model = r.model; job.key = r.key; job.cached = r.cached;
    job.original = r.items.slice();
  },
                                    function(e) { job.status = 'error'; job.error = e.message; })
    .then(function() {
      if (job.targetId) { // дослідження вже створено, поки Gemini думав
        var st = studies.filter(function(x) { return x.id === job.targetId; })[0];
        if (st && job.status === 'done' && job.items.length) {
          var n = addPathologiesToStudy(st, job.items, job.model, job.key); saveStudies(); renderStudiesTable(); renderDetail();
          notify('Gemini: додано діагнозів до ' + st.id + ': ' + n);
        } else if (job.status === 'error') uiAlert('Gemini не зміг визначити діагнози для ' + job.targetId + ': ' + job.error + '\nДодайте їх вручну.');
      } else if (pendingAi === job && pendingProtocolFile) setPendingProtocol(pendingProtocolFile);
    });
}
/* Файл прикріплено в деталях наявного дослідження → показуємо знайдені діагнози на підтвердження. */
/* manual = true — запуск кнопкою «✨ Діагнози з протоколу»: тоді пояснюємо, чому нічого не сталося. */
async function analyzeFileForStudy(file, studyId, manual, force) {
  var text;
  try { text = extractConclusion(docxLines(await readZipEntry(await file.arrayBuffer(), 'word/document.xml'))); }
  catch (e) { if (manual) uiAlert('Не вдалося прочитати протокол: ' + e.message); return; }
  if (!text) {
    if (manual) uiAlert('У протоколі не знайдено розділу «Висновок» — у Gemini нічого не надсилалось.');
    else notify('У протоколі немає розділу «Висновок» — Gemini не викликався.');
    return;
  }
  var st0 = studies.filter(function(x) { return x.id === studyId; })[0];
  var meta = geminiMeta(st0 && st0.species, st0 && st0.age, geminiHistory(st0));
  var num = st0 && st0.seq || '';
  text = anonymizeConclusion(text, st0);
  var r;
  try { r = await diagnosesWithCache(text, meta, num, function(n) { notify('✨ ' + n); }, force); }
  catch (e) { uiAlert('Gemini: ' + e.message); return; }
  var items = r.items;
  var st = studies.filter(function(x) { return x.id === studyId; })[0];
  if (!st) return;
  if (!items.length) { (manual ? uiAlert : notify)('Gemini не знайшов діагнозів у висновку.'); return; }
  var res = await reviewAiDiagnoses(items, st.id, text, st.pathologies || [], meta, r);
  if (res === 'fresh') return analyzeFileForStudy(file, studyId, manual, true);
  if (!res) return;
  rememberDoctorChoice(r.key, num, r.model, items, res.kept);
  learnReview(st, r, text, meta, items, res.chosen, st.pathologies || []);
  var chosen = res.chosen;
  if (!chosen.length) return;
  var n = addPathologiesToStudy(st, chosen, r.model, r.key);
  saveStudies(); renderStudiesTable(); renderDetail();
  notify('Додано діагнозів до ' + st.id + ': ' + n + '. Щоб відправити в Google — «💾 Зберегти».');
}
/* Повторний аналіз кнопкою: протокол береться з цього браузера (ще не вивантажений) або з Google Диска. */
var reanalyzing = false;
async function reanalyzeProtocol() {
  var st = currentStudy();
  if (!st || !st.protocolFile || reanalyzing) return;
  if (!geminiReady()) { openGeminiSettings(); return; }
  if (isPdf(st.protocolFile)) { uiAlert('Дані з PDF не зчитуються — прикріпіть протокол у форматі DOCX.'); return; }
  var btn = document.getElementById('reanalyzeProtocolBtn');
  reanalyzing = true;
  if (btn) { btn.disabled = true; btn.textContent = '✨ Аналізую…'; }
  try {
    var got = await window.CTSync.downloadBlob(st);       // для Google Документа — експорт у DOCX
    await analyzeFileForStudy(got.blob, st.id, true);
  } catch (e) {
    uiAlert('Не вдалося отримати протокол: ' + (e && e.message || e));
  } finally {
    reanalyzing = false;
    if (btn) { btn.disabled = false; btn.textContent = '✨ Діагнози з протоколу'; }
  }
}
/* Повертає { chosen: що додати, kept: що лікар визнав правильним (для кешу) } або 'fresh' / null. */
function reviewAiDiagnoses(items, sid, text, existing, meta, r) {
  var cached = r && r.cached;
  return new Promise(function(resolve) {
    var ov = document.createElement('div');
    ov.className = 'dx-overlay ui-dialog';
    ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>✨ Діагнози з заключення · ' + escapeHtml(sid) + '</h3></div>' +
      '<div class="ui-body"><p class="ui-msg" style="margin-bottom:8px">' + (cached
        ? '♻️ З кешу протоколів (' + escapeHtml(cacheSourceText(cached)) + ') — без запиту до Gemini. Зніміть позначки з зайвого:'
        : 'Gemini (' + escapeHtml((r && r.model) || geminiLastModel || '') + ') знайшов у протоколі. Зніміть позначки з зайвого:') + '</p><div class="ai-review">' +
      items.map(function(it, i) {
        var dup = (existing || []).some(function(p) { return String(p.diagnosis || '').toLowerCase() === it.diagnosis.toLowerCase(); });
        return '<label' + (dup ? ' class="dup"' : '') + '><input type="checkbox"' + (dup ? '' : ' checked') + ' data-i="' + i + '"><span><strong>' + escapeHtml(it.diagnosis) + '</strong>' +
          (dup ? ' <em class="dup-tag">уже є в дослідженні</em>' : '') +
          '<small>' + escapeHtml([it.location, it.notes].filter(Boolean).join(' · ') || '—') + '</small></span></label>';
      }).join('') + '</div>' + sentDetailsHtml(text, meta, cached) + '</div>' +
      '<div class="ms-footer"><span>' + (cached ? '<button type="button" class="ai-fresh">Запитати Gemini заново</button>' : '') + '</span><span><button type="button" class="ui-cancel">Скасувати</button><button type="button" class="ui-ok" style="background:var(--accent);border-color:var(--accent);color:#fff">Додати обрані</button></span></div></div>';
    document.body.appendChild(ov);
    var close = function(v) { if (ov.parentNode) ov.parentNode.removeChild(ov); resolve(v); };
    ov.querySelector('.ui-cancel').onclick = function() { close(null); };
    var fresh = ov.querySelector('.ai-fresh');
    if (fresh) fresh.onclick = function() { close('fresh'); };
    ov.querySelector('.ui-ok').onclick = function() {
      var inputs = Array.prototype.slice.call(ov.querySelectorAll('.ai-review input'));
      var chosen = [], kept = [];
      inputs.forEach(function(x) {
        var it = items[+x.dataset.i], dup = x.closest('label').classList.contains('dup');
        if (x.checked) chosen.push(it);
        if (x.checked || dup) kept.push(it);   // «уже є» не відмічено, але це не відмова
      });
      close({ chosen: chosen, kept: kept });
    };
    ov.addEventListener('click', function(e) { if (e.target === ov) close(null); });
  });
}
function openGeminiSettings() {
  var c = geminiCfg();
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog';
  ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>✨ Gemini — діагнози з протоколу</h3></div><div class="ui-body">' +
    '<p class="ui-msg">Коли ви додаєте протокол DOCX, сайт бере з нього заключення (або опис знахідок), надсилає в Gemini і додає знайдені діагнози до дослідження. Дані власника в Gemini не надсилаються.</p>' +
    '<label class="field"><span>API-ключ Gemini</span><input type="password" id="gmKey" autocomplete="off" placeholder="AIza…"></label>' +
    '<p class="ui-hint">Ключ можна створити безкоштовно в Google AI Studio: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>. Зберігається лише в цьому браузері.</p>' +
    '<label class="field"><span>Модель</span><select id="gmModel"></select></label>' +
    '<p class="ui-hint" id="gmChain"></p>' +
    '<label style="display:flex;gap:8px;align-items:center;font-size:14px;margin-top:6px"><input type="checkbox" id="gmAuto" style="width:17px;height:17px;min-height:0"> Аналізувати заключення автоматично при додаванні протоколу</label>' +
    '<p class="ui-err" hidden></p><p class="ui-hint" id="gmOk" hidden></p></div>' +
    '<div class="ms-footer" style="flex-wrap:wrap;gap:8px"><span>' + (c.key ? '<button type="button" class="danger" id="gmDel">Видалити ключ</button>' : '') + '</span><span style="display:flex;flex-wrap:wrap;gap:8px;margin-left:auto">' +
    '<button type="button" id="gmLearnExport" title="Рішення лікаря щодо пропозицій Gemini — у файл .md для аналізу">📄 Навчання в MD</button>' +
    '<button type="button" id="gmPromptTest" title="Порівняти відповіді Gemini з діагнозами лікаря на останніх дослідженнях">🧪 Тест промту</button>' +
    '<button type="button" id="gmTest">Перевірити</button><button type="button" class="ui-cancel">Скасувати</button>' +
    '<button type="button" class="ui-ok" style="background:var(--accent);border-color:var(--accent);color:#fff">Зберегти</button></span></div></div>';
  document.body.appendChild(ov);
  var $ = function(id) { return ov.querySelector('#' + id); };
  $('gmKey').value = c.key; $('gmAuto').checked = c.auto !== false;
  var fillModels = function(sel) {
    var st = geminiState(), now = Date.now();
    var opts = ['<option value="auto">Авто — сама обирає й перемикає (рекомендовано)</option>'];
    st.models.forEach(function(n) { opts.push('<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + (st.cool[n] > now ? ' — відпочиває' : '') + '</option>'); });
    if (sel && sel !== 'auto' && st.models.indexOf(sel) === -1) opts.push('<option value="' + escapeHtml(sel) + '">' + escapeHtml(sel) + '</option>');
    $('gmModel').innerHTML = opts.join('');
    $('gmModel').value = sel || 'auto';
    var chainTxt = st.models.slice(0, GEMINI_MAX_TRIES).map(function(n) {
      return n + (n === st.lastOk ? ' ✓' : '') + (st.cool[n] > now ? ' (відпочиває до ' + new Date(st.cool[n]).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }) + ')' : '');
    });
    $('gmChain').textContent = chainTxt.length ? 'Порядок у режимі «Авто»: ' + chainTxt.join(' → ') + (st.fetchedAt ? '. Список оновлено ' + new Date(st.fetchedAt).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '.' : '')
                                         : 'Список моделей завантажиться автоматично під час «Перевірити» або першого аналізу.';
  };
  fillModels(c.model);
  var err = ov.querySelector('.ui-err'), ok = $('gmOk');
  var show = function(e, m) { err.hidden = !e; err.textContent = e || ''; ok.hidden = !m; ok.textContent = m || ''; };
  var read = function() { return { key: $('gmKey').value.trim(), model: $('gmModel').value || 'auto', auto: $('gmAuto').checked }; };
  var close = function() { if (ov.parentNode) ov.parentNode.removeChild(ov); };
  ov.querySelector('.ui-cancel').onclick = close;
  $('gmLearnExport').onclick = function() { exportLearningMd(); };
  $('gmPromptTest').onclick = function() {
    var n = read();
    if (!n.key) { show('Спершу вставте API-ключ і натисніть «Зберегти».'); return; }
    if (n.key !== geminiCfg().key || n.model !== geminiCfg().model) { if (n.key !== geminiCfg().key) saveGeminiState({}); setGeminiCfg(n); }
    close(); openPromptTest();
  };
  if ($('gmDel')) $('gmDel').onclick = function() { setGeminiCfg(null); close(); notify('Ключ Gemini видалено з браузера'); };
  $('gmTest').onclick = async function() {
    var n = read(); if (!n.key) { show('Вставте API-ключ.'); return; }
    var old = geminiCfg(); setGeminiCfg(n); show(null, 'Перевіряю…');
    try {
      if (old.key !== n.key) saveGeminiState({});                 // новий ключ — новий список і ліміти
      var list = await refreshGeminiModels(true);
      fillModels(n.model);
      show(null, '✓ Ключ працює. Знайдено моделей Flash: ' + list.length + '. Перша в черзі: ' + (list[0] || '—') + '.');
    } catch (e) { show('Не вдалося: ' + e.message); }
    setGeminiCfg(old.key ? old : null);
  };
  ov.querySelector('.ui-ok').onclick = function() {
    var n = read();
    if (!n.key) { show('Вставте API-ключ або натисніть «Скасувати».'); return; }
    if (n.key !== geminiCfg().key) saveGeminiState({});
    setGeminiCfg(n); close(); notify('Gemini налаштовано');
  };
  ov.addEventListener('click', function(e) { if (e.target === ov) close(); });
}

/* ── 🧪 Тест промту ─────────────────────────────────────────────────────────
   Бере останні дослідження з протоколом DOCX і збереженими діагнозами, заново надсилає їхні висновки
   в Gemini (минаючи кеш і нічого не змінюючи) і порівнює відповідь з тим, що зберіг лікар. */
function promptTestCandidates() {
  return studies.filter(function(s) {
    return s.protocolFile && !isPdf(s.protocolFile) && (s.pathologies || []).some(function(p) { return p && p.diagnosis; });
  }).sort(function(a, b) {
    var da = a.date || '', db = b.date || '';
    return da !== db ? (da < db ? 1 : -1) : String(b.id).localeCompare(String(a.id), 'uk', { numeric: true });
  });
}
function compareDiagnoses(doctor, ai) {
  var k = function(x) { return String(x || '').trim().toLowerCase(); };
  var d = [], seen = {};
  doctor.forEach(function(x) { if (x && x.diagnosis && !seen[k(x.diagnosis)]) { seen[k(x.diagnosis)] = 1; d.push(x.diagnosis); } });
  var aiNames = ai.map(function(x) { return x.diagnosis; });
  var aiK = aiNames.map(k), dK = d.map(k);
  return { match: d.filter(function(x) { return aiK.indexOf(k(x)) !== -1; }),
           missing: d.filter(function(x) { return aiK.indexOf(k(x)) === -1; }),
           extra: aiNames.filter(function(x) { return dK.indexOf(k(x)) === -1; }) };
}
/* Звіт тесту промту для аналізу: без кличок, власників і ID — лише вид, вік, висновок і діагнози. */
function promptTestReport(rows, tot) {
  var now = new Date(), pad = function(n) { return (n < 10 ? '0' : '') + n; };
  var dx = function(list) {
    return (list || []).length ? list.map(function(x) {
      return '- ' + x.diagnosis + (x.location ? ' | локалізація: ' + x.location : '') + (x.notes ? ' | примітки: ' + x.notes : '');
    }).join('\n') : '- (немає)';
  };
  var prec = tot.ai ? Math.round(100 * tot.match / tot.ai) : 0, rec = tot.doctor ? Math.round(100 * tot.match / tot.doctor) : 0;
  var out = ['# Тест промту Gemini — Журнал КТ',
    '', 'Дата: ' + now.toLocaleString('uk-UA') + ' · версія сайту: ' + ((document.querySelector('script[src*="gemini.js"]') || { getAttribute: function() { return ''; } }).getAttribute('src').split('v=')[1] || '—'),
    'Перевірено: ' + tot.done + ' · повний збіг: ' + tot.exact + ' · знайдено з діагнозів лікаря: ' + rec + '% · зайвого в Gemini: ' + (tot.ai ? 100 - prec : 0) + '%' + (tot.err ? ' · помилок: ' + tot.err : ''),
    'Клички, власники, породи та ID досліджень у файл не потрапляють; дослідження позначені порядковим № (знайти на сайті — пошуком «№ 123»).', ''];
  rows.forEach(function(r, i) {
    out.push('## ' + (r.seq ? '№ ' + r.seq : 'Випадок ' + (i + 1)) + (r.error ? ' — ПОМИЛКА' : r.exact ? ' — збіг' : ' — розбіжність'));
    out.push('Тварина: ' + ([r.species, r.age].filter(Boolean).join(', ') || '—') + (r.model ? ' · модель: ' + r.model : ''));
    if (r.error) { out.push('Помилка: ' + r.error, ''); return; }
    out.push('', '### Висновок (надіслано в Gemini)', '```', r.text, '```');
    out.push('', '### Лікар зберіг', dx(r.doctor));
    out.push('', '### Gemini відповів', dx(r.ai));
    out.push('', '### Порівняння',
      '- збіглося: ' + (r.cmp.match.join('; ') || '—'),
      '- пропустив Gemini: ' + (r.cmp.missing.join('; ') || '—'),
      '- зайве в Gemini: ' + (r.cmp.extra.join('; ') || '—'), '');
  });
  var hist = promptHistoryList().slice(0, 20);
  if (hist.length) {
    out.push('## Історія тестів (останні ' + hist.length + ')', '| Дата | Версія | Промт | Досл. | Повний збіг | Знайдено, % | Зайве, % |', '|---|---|---|---|---|---|---|');
    hist.forEach(function(r) { out.push('| ' + String(r.at).slice(0, 16).replace('T', ' ') + ' | ' + (r.version || '') + ' | ' + (r.prompt || '') + ' | ' + r.n + ' | ' + r.exact + ' | ' + r.recall + ' | ' + r.extra + ' |'); });
    out.push('');
  }
  out.push('Промт цього тесту: ' + geminiPromptId(), '');
  out.push('## Системна інструкція', '```', GEMINI_RULES.trim(), '```', '',
           '## Довідник (' + DIAGNOSIS_LIST.length + ' назв)', DIAGNOSIS_LIST.join('; '), '');
  return { name: 'gemini-test-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + '.md',
           text: out.join('\n') };
}
function downloadTextFile(name, text) {
  var url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  var a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function() { URL.revokeObjectURL(url); }, 4000);
}
/* ── Історія тестів промту ── */
function siteVersion() {
  var el = document.querySelector('script[src*="gemini.js"]');
  return (el && el.getAttribute('src').split('v=')[1]) || '—';
}
function geminiPromptId() {
  try { return window.CTSync && CTSync.protoKey ? CTSync.protoKey(geminiSystemPrompt()).replace(/^#/, '').slice(0, 6) : ''; } catch (e) { return ''; }
}
function promptTestPercents(tot) {
  return { recall: tot.doctor ? Math.round(100 * tot.match / tot.doctor) : 0, extra: tot.ai ? 100 - Math.round(100 * tot.match / tot.ai) : 0 };
}
function promptHistoryList() {
  var h = window.CTSync && CTSync.promptTestHistory ? CTSync.promptTestHistory() : [];
  return h.slice().sort(function(a, b) { return String(b.at).localeCompare(String(a.at)); });
}
function promptHistoryHtml() {
  var h = promptHistoryList().slice(0, 12);
  if (!h.length) return '<p class="ui-hint">Історії ще немає — вона з\'явиться після першого тесту.</p>';
  var delta = function(cur, prev, better) {
    if (prev === undefined || prev === null || cur === prev) return '';
    var up = cur > prev, good = better === 'up' ? up : !up;
    return ' <span class="pt-d ' + (good ? 'good' : 'bad') + '">' + (up ? '▲' : '▼') + Math.abs(cur - prev) + '</span>';
  };
  return '<table class="pt-hist"><thead><tr><th>Дата</th><th>Версія</th><th>Промт</th><th>Досл.</th><th>Повний збіг</th><th>Знайдено</th><th>Зайве</th></tr></thead><tbody>' +
    h.map(function(r, i) {
      var p = h[i + 1], d = new Date(r.at);
      var ex = r.n ? Math.round(100 * r.exact / r.n) : 0, exP = p && p.n ? Math.round(100 * p.exact / p.n) : undefined;
      return '<tr' + (i === 0 ? ' class="last"' : '') + '><td>' + (isNaN(d) ? '—' : d.toLocaleDateString('uk-UA') + ' ' + d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })) + '</td>' +
        '<td>' + escapeHtml(r.version || '—') + '</td><td><code' + (p && p.prompt !== r.prompt ? ' class="changed" title="Промт змінився порівняно з попереднім тестом"' : '') + '>' + escapeHtml(r.prompt || '—') + '</code></td>' +
        '<td>' + r.n + (r.errors ? ' <span class="pt-d bad" title="Помилок">!' + r.errors + '</span>' : '') + '</td>' +
        '<td>' + r.exact + ' з ' + r.n + ' (' + ex + '%)' + delta(ex, exP, 'up') + '</td>' +
        '<td>' + r.recall + '%' + delta(r.recall, p && p.recall, 'up') + '</td>' +
        '<td>' + r.extra + '%' + delta(r.extra, p && p.extra, 'down') + '</td></tr>';
    }).join('') + '</tbody></table>';
}
function openPromptTest() {
  if (!geminiReady()) { openGeminiSettings(); return; }
  var all = promptTestCandidates();
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog pt-dialog';
  ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>🧪 Тест промту Gemini</h3></div><div class="ui-body">' +
    '<p class="ui-msg">Висновки останніх досліджень заново надсилаються в Gemini з поточним промтом (минаючи кеш), а відповідь порівнюється з діагнозами, які зберіг лікар. Дані в журналі й кеші не змінюються.</p>' +
    (all.length
      ? '<label class="field"><span>Скільки досліджень перевірити (є ' + all.length + ')</span><input type="number" id="ptN" min="1" max="' + Math.min(20, all.length) + '" value="' + Math.min(5, all.length) + '"></label>' +
        '<p class="ui-hint">Кожне дослідження — один запит до Gemini з денного ліміту.</p>'
      : '<p class="ui-err">Немає досліджень із протоколом DOCX і збереженими діагнозами — тестувати нема на чому.</p>') +
    '<div id="ptSummary" class="pt-summary" hidden></div><div id="ptOut" class="pt-out"></div>' +
    '<details class="pt-hist-box" open><summary>📈 Історія тестів</summary><div id="ptHist">' + promptHistoryHtml() + '</div></details></div>' +
    '<div class="ms-footer" style="gap:8px;justify-content:flex-end">' +
    (all.length ? '<button type="button" id="ptSave" disabled title="Звіт у файлі .md — без кличок, власників і ID">💾 Зберегти звіт</button>' : '') +
    '<button type="button" class="ui-cancel">Закрити</button>' +
    (all.length ? '<button type="button" class="ui-ok" id="ptRun" style="background:var(--accent);border-color:var(--accent);color:#fff">Запустити</button>' : '') + '</div></div>';
  document.body.appendChild(ov);
  var $ = function(id) { return ov.querySelector('#' + id); };
  var stop = false, running = false;
  var close = function() { stop = true; if (ov.parentNode) ov.parentNode.removeChild(ov); };
  ov.querySelector('.ui-cancel').onclick = close;
  ov.addEventListener('click', function(e) { if (e.target === ov && !running) close(); });
  if (!all.length) return;
  var report = null;
  $('ptSave').onclick = function() {
    if (!report || !report.rows.length) return;
    var f = promptTestReport(report.rows, report.tot);
    downloadTextFile(f.name, f.text);
    notify('Звіт збережено: ' + f.name);
  };
  $('ptRun').onclick = async function() {
    var n = Math.max(1, Math.min(20, all.length, parseInt($('ptN').value, 10) || 1));
    var list = all.slice(0, n), out = $('ptOut'), sum = $('ptSummary');
    running = true; stop = false;
    $('ptRun').disabled = true; $('ptN').disabled = true; out.innerHTML = '';
    var tot = { done: 0, exact: 0, match: 0, doctor: 0, ai: 0, err: 0 };
    report = { rows: [], tot: tot }; $('ptSave').disabled = true;
    var showSum = function() {
      sum.hidden = false;
      var prec = tot.ai ? Math.round(100 * tot.match / tot.ai) : 0, rec = tot.doctor ? Math.round(100 * tot.match / tot.doctor) : 0;
      sum.innerHTML = '<b>Повний збіг: ' + tot.exact + ' з ' + tot.done + '</b>' +
        ' · знайдено з діагнозів лікаря: ' + rec + '% · зайвого в Gemini: ' + (tot.ai ? 100 - prec : 0) + '%' +
        (tot.err ? ' · помилок: ' + tot.err : '') + (tot.done < list.length && !stop ? ' · перевіряю ' + (tot.done + 1) + ' з ' + list.length + '…' : '');
    };
    showSum();
    for (var i = 0; i < list.length && !stop; i++) {
      var st = list[i], row = document.createElement('div');
      row.className = 'pt-row'; row.dataset.id = st.id;
      row.innerHTML = '<div class="pt-id">' + escapeHtml(st.id) + ' <span>' + escapeHtml([st.patientName, st.species].filter(Boolean).join(', ')) + '</span></div><div class="pt-res">…</div>';
      out.appendChild(row);
      var res = row.querySelector('.pt-res');
      var rep = { species: st.species || '', age: st.age || '', seq: st.seq || '' };
      report.rows.push(rep);
      try {
        var got = await window.CTSync.downloadBlob(st);
        var text = extractConclusion(docxLines(await readZipEntry(await got.blob.arrayBuffer(), 'word/document.xml')));
        if (!text) throw new Error('у протоколі немає розділу «Висновок»');
        text = anonymizeConclusion(text, st);
        var items = await geminiDiagnoses(text, null, geminiMeta(st.species, st.age, geminiHistory(st)));
        var c = compareDiagnoses(st.pathologies || [], items);
        var exact = !c.missing.length && !c.extra.length;
        rep.text = text; rep.model = geminiLastModel || ''; rep.ai = items; rep.cmp = c; rep.exact = exact;
        rep.doctor = (st.pathologies || []).filter(function(p) { return p && p.diagnosis; })
          .map(function(p) { return { diagnosis: p.diagnosis, location: p.location || '', notes: p.notes || '' }; });
        tot.done++; tot.match += c.match.length; tot.doctor += c.match.length + c.missing.length; tot.ai += c.match.length + c.extra.length;
        if (exact) tot.exact++;
        row.classList.add(exact ? 'ok' : 'diff');
        res.innerHTML = (exact ? '<span class="pt-ok">✓ збігається</span> ' : '') +
          c.match.map(function(x) { return '<span class="pt-m">' + escapeHtml(x) + '</span>'; }).join('') +
          c.missing.map(function(x) { return '<span class="pt-miss" title="Є в лікаря, Gemini не знайшов">− ' + escapeHtml(x) + '</span>'; }).join('') +
          c.extra.map(function(x) { return '<span class="pt-extra" title="Gemini додав, у лікаря немає">+ ' + escapeHtml(x) + '</span>'; }).join('') +
          '<span class="pt-model">' + escapeHtml(geminiLastModel || '') + '</span>';
      } catch (e) {
        tot.done++; tot.err++;
        row.classList.add('err');
        rep.error = String(e && e.message || e);
        res.textContent = 'Помилка: ' + (e && e.message || e);
        if (e && (e.kind === 'quota' || e.kind === 'key' || e.kind === 'billing')) stop = true;
      }
      showSum();
      $('ptSave').disabled = false;
    }
    running = false;
    if (tot.done > tot.err && window.CTSync && CTSync.promptTestSave) {
      var models = report.rows.map(function(r) { return r.model; }).filter(Boolean).filter(function(m, i, a) { return a.indexOf(m) === i; });
      var pp = promptTestPercents(tot);
      CTSync.promptTestSave({ version: siteVersion(), prompt: geminiPromptId(), models: models.join(', '), n: tot.done, exact: tot.exact,
                              recall: pp.recall, extra: pp.extra, errors: tot.err });
      var hb = $('ptHist'); if (hb) hb.innerHTML = promptHistoryHtml();
    }
    if (ov.parentNode) { $('ptRun').disabled = false; $('ptN').disabled = false; $('ptRun').textContent = 'Запустити ще раз'; }
    updateGeminiBtn && updateGeminiBtn();
  };
}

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
