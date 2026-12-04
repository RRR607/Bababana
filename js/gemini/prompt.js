/* Gemini: промт (системна інструкція, повідомлення, схема відповіді) */
'use strict';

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
