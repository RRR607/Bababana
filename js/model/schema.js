/* 🧱 Формат запису дослідження і його міграції.
   Записи журналу накопичувались роками й приходять з різних місць (IndexedDB цього браузера, Google, інші комп'ютери
   зі старішою чи новішою версією сайту). normalizeStudy приводить будь-який запис до поточного формату:
     • проганяє міграції від записаної версії (study.schema, без поля — 0) до STUDY_SCHEMA;
     • лише додає й виправляє — нічого не видаляє (невідомі поля, напр. з новішої версії, лишаються як є);
     • ідемпотентна: повторний виклик нічого не змінює;
     • запис із новішої версії (schema > STUDY_SCHEMA) не чіпає зовсім.
   Чиста логіка без DOM і сховища — працює і в браузері, і в Node (tests/unit_schema.js).
   Нова міграція: додати функцію в STUDY_MIGRATIONS і збільшити STUDY_SCHEMA. */
'use strict';

var STUDY_SCHEMA = 2;

var STUDY_TEXT_FIELDS = ['patientName', 'species', 'breed', 'age', 'weight', 'sex', 'owner', 'doctor', 'conclusion', 'contrastType'];

/* «09.12.2026», «9/12/2026» → «2026-12-09»; ISO і порожнє — без змін. */
function normStudyDate(v) {
  if (v == null) return v;
  var s = String(v).trim(), m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return s;
}

/* Міграції: індекс = версія, З ЯКОЇ переходимо (0 → 1, 1 → 2 …). note(text) — для звіту про зміни. */
var STUDY_MIGRATIONS = [
  // 0 → 1: найстаріший формат — одна ділянка тіла в bodyPart, висновку/файлу могло не бути
  function(s, note) {
    if (!Array.isArray(s.bodyParts)) {
      s.bodyParts = s.bodyPart ? [s.bodyPart] : [];
      note('bodyPart → bodyParts');
    }
    if ('bodyPart' in s) delete s.bodyPart;
    if (typeof s.conclusion !== 'string') { s.conclusion = s.conclusion == null ? '' : String(s.conclusion); note('conclusion'); }
    if (!('protocolFile' in s)) s.protocolFile = null;
  },
  // 1 → 2: типи полів (числа замість тексту, дати «ДД.ММ.РРРР», порожні елементи списків), тип дослідження
  function(s, note) {
    var id = String(s.id == null ? '' : s.id).trim();
    if (id !== s.id) { s.id = id; note('id'); }
    STUDY_TEXT_FIELDS.forEach(function(k) {
      if (s[k] != null && typeof s[k] !== 'string') { s[k] = String(s[k]); note(k); }
    });
    var d = normStudyDate(s.date);
    if (d !== s.date && d != null) { s.date = d; note('date'); }
    var bp = (s.bodyParts || []).map(function(b) { return b == null ? '' : String(b).trim(); }).filter(Boolean);
    if (bp.length !== s.bodyParts.length || bp.some(function(b, i) { return b !== s.bodyParts[i]; })) { s.bodyParts = bp; note('bodyParts'); }
    if (!Array.isArray(s.pathologies)) { s.pathologies = []; note('pathologies'); }
    var pl = s.pathologies.filter(function(p) { return p && typeof p === 'object'; });
    if (pl.length !== s.pathologies.length) { s.pathologies = pl; note('pathologies'); }
    if ('withContrast' in s && typeof s.withContrast !== 'boolean') {
      s.withContrast = s.withContrast === true || s.withContrast === 'true' || s.withContrast === 1 || s.withContrast === 'так';
      note('withContrast');
    }
    if (s.protocolFile !== null && (typeof s.protocolFile !== 'object' || Array.isArray(s.protocolFile))) { s.protocolFile = null; note('protocolFile'); }
    if (s.modality === 'ct' || s.modality === null) { s.modality = ''; note('modality'); }   // КТ зберігається як '' (історично)
  }
];

/* 🔑 Постійний внутрішній ключ запису (uid) — не змінюється ніколи, на відміну від ID, який вводить лікар.
   За ним синхронізація розрізняє записи (два різні дослідження з однаковим ID більше не перезаписують одне одне),
   і він же — первинний ключ на власному сервері.
     • нові дослідження: 'u-' + випадковий UUID;
     • записи, створені до появи uid: 'id:' + ID — однаково на всіх комп'ютерах без жодного узгодження.
   'id:…' < 'u-…' за абеткою — тож у разі однакових ID старий запис завжди лишає свій ID (див. resolveIdClashes). */
function newStudyUid() {
  var c = typeof crypto !== 'undefined' ? crypto : null, u;
  if (c && c.randomUUID) u = c.randomUUID();
  else if (c && c.getRandomValues) { var b = new Uint8Array(16); c.getRandomValues(b); u = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join(''); }
  else u = Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return 'u-' + u;
}
function legacyStudyUid(id) { return 'id:' + String(id == null ? '' : id).trim(); }

/* Приводить запис до поточного формату (змінює його на місці). Повертає список змін (порожній — нічого не змінено).
   Після загальних міграцій тип дослідження нормалізує свої дані (хук normalize у реєстрі типів, js/modalities.js). */
function normalizeStudy(s) {
  var notes = [];
  if (!s || typeof s !== 'object') return notes;
  var v = +s.schema || 0;
  if (v > STUDY_SCHEMA) return notes;   // з новішої версії сайту — не чіпаємо
  var note = function(t) { if (notes.indexOf(t) === -1) notes.push(t); };
  for (var i = Math.max(0, v); i < STUDY_SCHEMA; i++) STUDY_MIGRATIONS[i](s, note);
  // поточна версія теж проходить останню міграцію: вона ідемпотентна і ловить зламані записи (напр. з ручних правок у Google)
  if (v === STUDY_SCHEMA) STUDY_MIGRATIONS[STUDY_SCHEMA - 1](s, note);
  if (!s.uid || typeof s.uid !== 'string') { s.uid = legacyStudyUid(s.id); note('uid'); }   // ключ не змінює номер версії формату
  if (typeof modalityCall === 'function') {
    var t = modalityCall(s, 'normalize', s, note);
    if (t) note(t);
  }
  if (s.schema !== STUDY_SCHEMA) { s.schema = STUDY_SCHEMA; if (v) note('schema ' + v + ' → ' + STUDY_SCHEMA); }
  return notes;
}
/* Нормалізує список; повертає { changed: кількість змінених, notes: {зміна: кількість} } — для журналу діагностики. */
function normalizeStudies(list) {
  var res = { changed: 0, notes: {} };
  (list || []).forEach(function(s) {
    var n = normalizeStudy(s);
    if (!n.length) return;
    res.changed++;
    n.forEach(function(t) { res.notes[t] = (res.notes[t] || 0) + 1; });
  });
  return res;
}

(function (root) {   // і в спільному об'єкті шару model/
  var M = root.CTModel || (root.CTModel = {});
  M.STUDY_SCHEMA = STUDY_SCHEMA; M.normalizeStudy = normalizeStudy; M.newStudyUid = newStudyUid; M.legacyStudyUid = legacyStudyUid; M.normalizeStudies = normalizeStudies; M.normStudyDate = normStudyDate;
})(typeof globalThis !== 'undefined' ? globalThis : this);
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { newStudyUid: newStudyUid, legacyStudyUid: legacyStudyUid, STUDY_SCHEMA: STUDY_SCHEMA, STUDY_MIGRATIONS: STUDY_MIGRATIONS, normalizeStudy: normalizeStudy, normalizeStudies: normalizeStudies, normStudyDate: normStudyDate };
}
