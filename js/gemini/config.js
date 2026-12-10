/* Gemini: налаштування, витяг висновку, знеособлення */
'use strict';

/* ── Gemini: діагнози з заключення протоколу ───────────────────────────────── */
var GEMINI_KEY = CT_KEYS.gemini;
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
var CONCL_STOP = /^(?:рекомендовано|рекомендації|рекомендується|лікар|підпис|рис\.?\s*\d|дата\s+видачі|увага!?|\d{1,2}[.\/]\d{1,2}[.\/]\d{4}(?:\s|$))/i;
function extractConclusion(lines) {
  if (!lines || !lines.length) return '';
  var flat = [];
  lines.forEach(function(l) { String(l).split('\n').forEach(function(x) { x = x.trim(); if (x) flat.push(x); }); });
  var out = [], on = false, intro = 0;
  for (var i = 0; i < flat.length; i++) {
    var l = flat[i];
    if (!on) {
      if (!CONCL_HEAD.test(l)) continue;
      on = true;
      l = l.replace(CONCL_HEAD, '');
      // вступна фраза «сукупність результатів … відповідає … ознакам:» — шаблон, не знахідка
      if (/:\s*$/.test(l) && l.length < 220) l = '';
      // у PDF вона переноситься на кілька рядків — пропускаємо до рядка з «:» наприкінці
      else if (/^(?:сукупність|відповідно|за\s+результатами)/i.test(l)) {
        for (var k = 1; k <= 3 && i + k < flat.length; k++) if (/:\s*$/.test(flat[i + k])) { intro = k; l = ''; break; }
      }
      if (l) out.push(l);
      continue;
    }
    if (intro) { intro--; continue; }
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
