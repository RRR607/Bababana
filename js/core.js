/* Стан застосунку, діалоги, пароль, власні списки, чернетки, збереження журналу, фільтри. */
'use strict';

var studies = [];
var selectedStudyId = null;
var filterPatient = '';   // ключ пацієнта (кнопка «Показати всі в списку» в історії)
var searchQuery = '', filterSpecies = '', filterBreed = '', filterAge = '', filterOwner = '', filterBodyPart = '', filterContrast = '';
var bodyPartsBuffer = [];
/* Залежності шару model/ від решти сайту (довідники, реєстр типів, формат дат) — підставляються під час виклику. */
CTModel.env = {
  canonBodyPart: function(b) { return canonBodyPart(b); },
  canonDx: function(d) { return canonDx(d); },
  modalityOf: function(s) { return modalityOf(s); },
  modalityDef: function(x) { return modalityDef(x); },
  modalityKeys: function() { return MODALITY_ORDER.slice(); },
  idLabel: function(s) { return studyIdLabel(s); },
  typeSearch: function(s) { return modalityCall(s, 'searchText', s); },
  localDay: function(d) { return localDay(d); },
  uaDate: function(v) { return uaDate(v); }
};
var selectedDiagnoses = new Set();

var PASSWORD_KEY = CT_KEYS.password;
var NO_CONTRAST = 'Без контрастування';
var CONTRAST_TYPES = ["Внутрішньовенно","Орального","Фістулографія","Сіалографія","Ретроградна цистографія","Дакріоцистографія","Мієлографія","Лімфографія","Інше"];
var CUSTOM_KEY = CT_KEYS.dicts;
/* Перейменування в довідниках (стара → нова). Статистика, фільтри й огляди рахують за актуальною назвою,
   навіть якщо в старих дослідженнях лишилась стара. Ланцюжки (А→Б→В) розгортаються. */
var canonCache = { v: '', bodyPart: {}, diagnosis: {} };
function canonName(kind, name) {
  if (!name) return name;
  var raw = localStorage.getItem(CUSTOM_KEY) || '';
  if (canonCache.v !== raw) { var c = getCustomOptions(); canonCache = { v: raw, bodyPart: c.bodyPartRename || {}, diagnosis: c.diagnosisRename || {} }; }
  var r = canonCache[kind] || {}, n = 0;
  while (Object.prototype.hasOwnProperty.call(r, name) && r[name] && r[name] !== name && n++ < 20) name = r[name];
  return name;
}
function canonBodyPart(n) { return canonName('bodyPart', n); }
function canonDx(n) { return canonName('diagnosis', n); }
var STUDY_DRAFT_KEY = CT_KEYS.draftStudy;
var DX_DRAFT_KEY = CT_KEYS.draftDx;

/* ── Пароль на видалення ──
   Зберігається не сам пароль, а його хеш із «сіллю» ({h, s, at} у CT_KEYS.password) — у коді й браузері
   відкритого пароля немає. Однаковий на всіх комп'ютерах: синхронізується через аркуш «Налаштування»
   (js/sync/settings.js). Поки пароль не змінювали — діє стандартний (його хеш нижче).
   Це захист від випадкового видалення, а не шифрування даних. */
var DEFAULT_PASSWORD_HASH = '45bac195adbfd33baa5819506146dc5618ae28e858b0e41280176134967e7b70';   // sha256('ct-journal|' + стандартний)
function passwordRecord() {
  var raw = CTSettings.get('password');
  if (!raw) return null;
  try { var r = JSON.parse(raw); if (r && r.h && r.s) return r; } catch (e) {}
  // старий формат — пароль відкритим текстом: одразу переводимо в хеш
  var rec = makePasswordRecord(raw, '1970-01-01T00:00:00.000Z');
  CTSettings.setJson('password', rec);
  return rec;
}
function makePasswordRecord(p, at) {
  var salt = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(12)), function(x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  return { h: sha256(salt + '|' + p), s: salt, at: at || new Date().toISOString() };
}
function checkPassword(p) {
  var r = passwordRecord();
  return r ? sha256(r.s + '|' + p) === r.h : sha256('ct-journal|' + p) === DEFAULT_PASSWORD_HASH;
}
function setPassword(p) {
  CTSettings.setJson('password', makePasswordRecord(p));
  CTServices.settings.changed('password');
}
function passwordHint() { return ''; }
/* Пароль на видалення: '' — правильний, інакше текст помилки. З власним сервером його зберігає й перевіряє сервер
   (Promise), і для studies видає дозвіл на видалення — без нього сервер видалення не прийме. */
function passwordError(p, studies) {
  if (window.CTServer && window.CTServer.checkDeletePassword) return window.CTServer.checkDeletePassword(p, studies || []);
  return checkPassword(p) ? '' : 'Невірний пароль.';
}
async function requirePassword(a, studies) {
  var r = await uiDialog({ title: 'Потрібен пароль', message: 'Введіть пароль на видалення для дії: ' + a + '.', fields: [{ label: 'Пароль', type: 'password' }],
    okText: 'Підтвердити',
    validate: function(v) { return passwordError(v[0], studies); } });
  return r.ok;
}

function getCustomOptions() {
  try { return Object.assign({ breed: [], bodyPart: [], contrast: [], diagnosis: [], diagnosisHidden: [], bodyPartHidden: [], bodyPartRename: {}, diagnosisRename: {} }, JSON.parse(localStorage.getItem(CUSTOM_KEY) || '{}')); }
  catch (e) { return { breed: [], bodyPart: [], contrast: [], diagnosis: [] }; }
}
/* Журнал перейменувань: усі, що вели до старої назви, тепер ведуть до нової; повернення до вихідної — скасування. */
function renameInMap(ren, oldName, newName) {
  Object.keys(ren).forEach(function(k) { if (ren[k] === oldName) ren[k] = newName; });
  ren[oldName] = newName;
  delete ren[newName];
  Object.keys(ren).forEach(function(k) { if (ren[k] === k) delete ren[k]; });
}
function dictChanged() {
  CTServices.dicts.changed();
  dataChanged();   // пошук і фільтри — за новими назвами
  if (typeof renderStats === 'function') renderStats();
}
function saveCustomOptions(all) { try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(all)); } catch (e) {} dictChanged(); }
function withCustom(kind, base) {
  return base.concat((getCustomOptions()[kind] || []).filter(function(x) { return base.indexOf(x) === -1; }));
}
function rememberCustom(kind, values, base) {
  var all = getCustomOptions();
  var list = all[kind] || [];
  values.forEach(function(v) {
    if (v && v !== NO_CONTRAST && base.indexOf(v) === -1 && list.indexOf(v) === -1) list.push(v);
  });
  all[kind] = list;
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(all)); } catch (e) {}
  if (kind === 'bodyPart' || kind === 'diagnosis') CTServices.dicts.changed();
}
function listFromDatalist(id) {
  var opts = document.querySelectorAll('#' + id + ' option');
  var arr = [];
  for (var i = 0; i < opts.length; i++) arr.push(opts[i].value);
  return arr;
}
function saveStudyDraft() {
  if (editingId) return;
  try {
    var form = document.getElementById('newStudyForm');
    if (!form) return;
    var fields = {};
    for (var i = 0; i < form.elements.length; i++) {
      var el = form.elements[i];
      if (el.name) fields[el.name] = el.value;
    }
    localStorage.setItem(STUDY_DRAFT_KEY, JSON.stringify({ fields: fields, bodyParts: bodyPartsBuffer,
      modality: formModality, modParts: modalityDraftGet() }));
  } catch (e) {}
}
function restoreStudyDraft() {
  try {
    var d = JSON.parse(localStorage.getItem(STUDY_DRAFT_KEY) || 'null');
    if (!d) return;
    var form = document.getElementById('newStudyForm');
    for (var i = 0; i < form.elements.length; i++) {
      var el = form.elements[i];
      if (el.name && d.fields && d.fields[el.name] !== undefined) el.value = d.fields[el.name];
    }
    if (Array.isArray(d.bodyParts)) bodyPartsBuffer = d.bodyParts;
    // старі чернетки (до реєстру типів) зберігали частини окремо: proj — рентген, dys — дисплазія
    modalityDraftSet(d.modParts || { xray: Array.isArray(d.proj) ? { proj: d.proj } : undefined, dysplasia: d.dys || undefined });
    setFormModality(d.modality);
  } catch (e) {}
}
function clearStudyDraft() { try { localStorage.removeItem(STUDY_DRAFT_KEY); } catch (e) {} }

/* ── 🗑 Кошик ─────────────────────────────────────────────────────────────
   Видалене дослідження не зникає, а отримує deletedAt і лежить у кошику 30 днів (синхронізується як звичайна
   зміна, тож відновити можна з будь-якого комп'ютера; файл протоколу на Диску лишається). Через 30 днів —
   видаляється остаточно (тоді й з Google, і файл протоколу). Усе, що працює з дослідженнями, бачить лише studies. */
var trash = [];
var TRASH_DAYS = 30;
function trashDaysLeft(s) {
  var t = Date.parse(s.deletedAt || '');
  if (isNaN(t)) return TRASH_DAYS;
  return Math.max(0, Math.ceil((t + TRASH_DAYS * 864e5 - Date.now()) / 864e5));
}
function purgeTrash() {
  var before = trash.length;
  trash = trash.filter(function(s) { return trashDaysLeft(s) > 0; });
  return trash.length !== before;
}
function findTrashed(id) { for (var i = 0; i < trash.length; i++) if (trash[i].id === id) return trash[i]; return null; }
function idTaken(id) { return studies.some(function(s) { return s.id === id; }) ? 'active' : findTrashed(id) ? 'trash' : ''; }
function moveToTrash(id) {
  var st = findStudyById(id);
  if (!st) return null;
  st.deletedAt = new Date().toISOString();
  studies = studies.filter(function(s) { return s !== st; });
  trash.push(st);
  saveStudies();
  return st;
}
function restoreFromTrash(id) {
  var st = findTrashed(id);
  if (!st || findStudyById(id)) return false;
  delete st.deletedAt;
  trash = trash.filter(function(s) { return s !== st; });
  studies.push(st);
  saveStudies();
  return true;
}
function deleteForever(id) {
  var before = trash.length;
  trash = trash.filter(function(s) { return s.id !== id; });
  if (trash.length !== before) saveStudies();
  return trash.length !== before;
}

/* ── Версія даних і кеші ───────────────────────────────────────────────────
   dataVersion зростає при кожній зміні журналу (saveStudies, завантаження, зміни з інших комп'ютерів).
   Похідні дані (ключ пацієнта, текст для пошуку, індекс пацієнтів) рахуються один раз на версію. */
var dataVersion = 0;
function dataChanged() { dataVersion++; }
window.ctDataChanged = dataChanged;
var studyMemoMap = typeof WeakMap === 'function' ? new WeakMap() : null;
function studyMemo(s) {
  if (!studyMemoMap) return {};
  var m = studyMemoMap.get(s);
  if (!m || m.v !== dataVersion) { m = { v: dataVersion }; studyMemoMap.set(s, m); }
  return m;
}
function studySearchText(s) {
  var m = studyMemo(s);
  if (m.text === undefined) m.text = CTModel.searchText(s);   // правило — js/model/search.js; тут лише кеш на версію даних
  return m.text;
}

/* Однакові ID у різних досліджень (з двох комп'ютерів) — друге отримує «-дубль» і позначку idClash (js/model/ids.js). */
function resolveStudyIdClashes() {
  var r = CTModel.resolveIdClashes(studies.concat(trash));
  if (r.length) { dataChanged(); console.warn('[id] однакові ID — перейменовано:', r.map(function(x) { return x.was + ' → ' + x.study.id; }).join(', ')); }
  return r.length;
}
window.resolveStudyIdClashes = resolveStudyIdClashes;
function loadStudies() {
  var all = CTStore.get('studies');
  if (!Array.isArray(all)) all = [];
  studies = all.filter(function(s) { return s && !s.deletedAt; });
  trash = all.filter(function(s) { return s && s.deletedAt; });
  var purged = purgeTrash();
  dataChanged();
  // усі записи — у поточний формат (js/model/schema.js); підсумок — для діагностики
  if (window.ctRememberLegacy) window.ctRememberLegacy(studies.concat(trash));   // відбитки до нормалізації — для синхронізації
  var norm = normalizeStudies(studies.concat(trash));
  if (norm.changed) console.info('[schema] записів приведено до формату v' + STUDY_SCHEMA + ': ' + norm.changed, norm.notes);
  var clashes = resolveStudyIdClashes();
  if (ensureStudySeq() || purged || clashes) CTStore.set('studies', studies.concat(trash));   // піде в Google як зміна при «Зберегти»
}
/* ── Порядковий № дослідження ─────────────────────────────────────────────
   Замість ID для всього, що стосується Gemini (кеш протоколів, звіти, текст висновку).
   Номер не змінюється й не використовується повторно; відповідність № ↔ ID знає лише сайт.
   Наявним дослідженням номери даються один раз — за датою, потім за ID (на всіх комп'ютерах однаково).
   Якщо два комп'ютери дали один номер різним дослідженням — старіше лишає номер, інше отримує наступний вільний. */
var seqOrder = CTModel.seqOrder;
function maxStudySeq() {
  return Math.max(CTModel.maxSeq(studies.concat(trash)), +(localStorage.getItem(CT_KEYS.seqMax) || 0) || 0);
}
function ensureStudySeq() {
  var r = CTModel.assignSeq(studies, maxStudySeq());   // правило — js/model/ids.js
  try { if (r.max > +(localStorage.getItem(CT_KEYS.seqMax) || 0)) localStorage.setItem(CT_KEYS.seqMax, String(r.max)); } catch (e) {}
  return r.changed;
}
window.ensureStudySeq = ensureStudySeq;
/* № для дослідження з таким ID (ще не створене — наступний вільний). */
function seqForId(id) {
  var s = studies.filter(function(x) { return x.id === id; })[0];
  return s && s.seq ? s.seq : maxStudySeq() + 1;
}
/* Журнал зберігається в IndexedDB (js/store.js): тут лише оновлюємо кеш, запис відбувається пакетом.
   Помилки запису (напр. диск заповнено) показує обробник CTStore.onError у app.js. */
function saveStudies() {
  normalizeStudies(studies.concat(trash));   // нові й змінені записи — у поточному форматі
  dataChanged();
  ensureStudySeq();
  CTStore.set('studies', studies.concat(trash));
  CTServices.journal.changed();
  return true;
}

/* Поточні фільтри таблиці одним об'єктом (правила — js/model/search.js). */
function currentFilters() {
  return { patient: filterPatient, species: filterSpecies, breed: filterBreed, age: filterAge, owner: filterOwner,
           bodyPart: filterBodyPart, modality: filterModality, contrast: filterContrast, query: searchQuery };
}
var FILTER_OPT = { patientKey: function(s) { return patientKeyOf(s); }, text: function(s) { return studySearchText(s); } };
// без другого параметра: викликається як studies.filter(studyMatchesFilters) — другим прийшов би індекс
function studyMatchesFilters(study) { return CTModel.matches(study, currentFilters(), FILTER_OPT); }
/* Чому дослідження не видно в таблиці: ['bodyPart', 'query'…] (назви — CTModel.FILTER_REASONS). */
function studyHiddenBy(study) { return CTModel.hiddenBy(study, currentFilters(), FILTER_OPT); }
/* Текст для HTML з підсвіченим запитом. Приймає СИРИЙ текст (не екранований): спершу шукає збіги в сирому тексті,
   потім екранує кожен шматок — тож дані з протоколів («<», «&», теги) показуються як текст, а не виконуються,
   і підсвітка не ламає коди на кшталт «&amp;». */
function highlight(text, query) {   // → html`…`
  var s = text == null ? '' : String(text);
  var q = String(query || '').toLowerCase(), low = s.toLowerCase(), out = '', i = 0, j;
  if (!q || !s || low.length !== s.length) return raw(escapeHtml(s));   // рідкісні літери, що змінюють довжину, — без підсвітки
  while ((j = low.indexOf(q, i)) !== -1) {
    out += escapeHtml(s.slice(i, j)) + '<mark>' + escapeHtml(s.slice(j, j + q.length)) + '</mark>';
    i = j + q.length;
  }
  return raw(out + escapeHtml(s.slice(i)));
}
function populateBreedFilter() {
  var sel = document.getElementById('breedFilter');
  if (!sel) return;
  var cur = sel.value;
  var breeds = {};
  studies.forEach(function(s) { if (s.breed) breeds[s.breed] = true; });
  var list = Object.keys(breeds).sort(function(a, b) { return a.localeCompare(b, 'uk'); });
  setHtml(sel, html`<option value="">Усі породи</option>${list.map(function(b) { return html`<option value="${b}">${b}</option>`; })}`);
  if (cur && list.indexOf(cur) !== -1) sel.value = cur;
}
var SORT_KEY = CT_KEYS.sort;
var studySort = (function() { try { return JSON.parse(localStorage.getItem(SORT_KEY)) || { key: '', dir: 1 }; } catch (e) { return { key: '', dir: 1 }; } })();
function toggleStudySort(key) {
  studySort = CTModel.nextSort(studySort, key);
  try { localStorage.setItem(SORT_KEY, JSON.stringify(studySort)); } catch (e) {}
  renderStudiesTable();
}

/* ── Картка тварини: усі дослідження того ж пацієнта ──────────────────────
   Пацієнт = вид + кличка + власник (без регістру, пробілів, ініціалів; власник — за найдовшим словом,
   тож «Іваненко О.» = «Іваненко» = «Олена Іваненко»). Лікар може вручну приєднати дослідження
   («Так, той самий» → linkedTo) або відхилити підказку («Ні» → notSame). Обидва поля синхронізуються. */
// правила — js/model/patients.js; тут кеш на версію даних
var normWords = CTModel.normWords, normPetName = CTModel.normPetName, normOwner = CTModel.normOwner, basePatientKey = CTModel.basePatientKey, nearlySame = CTModel.nearlySame;
function patientKeyOf(s) {
  if (!s) return '';
  var m = studyMemo(s);
  if (m.pk === undefined) m.pk = CTModel.patientKey(s);
  return m.pk;
}
function ownerKeyOf(s) {
  var m = studyMemo(s);
  if (m.ok === undefined) m.ok = CTModel.ownerKey(s);
  return m.ok;
}
/* Індекс пацієнтів перебудовується лише після змін журналу. */
var patientIdx = null;
function patientIndex() {
  var stamp = dataVersion + ':' + studies.length;
  if (patientIdx && patientIdx.stamp === stamp && patientIdx.arr === studies) return patientIdx;
  patientIdx = CTModel.buildPatientIndex(studies, patientKeyOf, ownerKeyOf);
  patientIdx.stamp = stamp; patientIdx.arr = studies;
  return patientIdx;
}
function patientHistory(study) { return CTModel.patientHistory(patientIndex(), study); }
function patientCounts() { return patientIndex().counts; }
function patientMaybeSame(study) { return CTModel.patientMaybeSame(patientIndex(), study); }
function linkSamePatient(studyId, otherId) {
  var a = findStudyById(studyId), b = findStudyById(otherId);
  if (!a || !b) return;
  var k = patientKeyOf(a), ok = patientKeyOf(b);
  studies.forEach(function(s) { if (patientKeyOf(s) === ok) s.linkedTo = k; });
  saveStudies();
}
function rejectSamePatient(studyId, otherId) {
  var a = findStudyById(studyId), b = findStudyById(otherId);
  if (!a || !b) return;
  var ok = patientKeyOf(b);
  a.notSame = (a.notSame || []).filter(function(x) { return x !== ok; }).concat([ok]);
  saveStudies();
}
function findStudyById(id) { for (var i = 0; i < studies.length; i++) if (studies[i].id === id) return studies[i]; return null; }
var dateGap = CTModel.dateGap;   // «+1 р 2 міс 5 дн» — js/model/patients.js

/* ── Перевірка ID: пропуски серед 10 найближчих досліджень ────────────────
   ID розбивається на префікс і число в кінці («33564732-2393» → «33564732-» + 2393). Серед досліджень з тим самим
   префіксом (і в кошику теж) беремо 10 найближчих за номером; номери між ними, яких немає в журналі, — можливі
   пропуски. Якщо таких понад 10 — нумерація, мабуть, не суцільна, і нічого не показуємо. Якщо найближчий
   номер далі, ніж за 50, — можлива помилка в ID. Номери, про які сказали «не нагадувати», — в localStorage. */
var IDGAP_IGNORE_KEY = CT_KEYS.idgapIgnore;
var lastIdGap = null;
var idParts = CTModel.idParts;   // правила пропусків — js/model/ids.js
function idGapIgnored() { try { return JSON.parse(localStorage.getItem(IDGAP_IGNORE_KEY) || '[]') || []; } catch (e) { return []; } }
function ignoreIdGaps(ids) {
  var cur = idGapIgnored();
  ids.forEach(function(x) { if (cur.indexOf(x) === -1) cur.push(x); });
  try { localStorage.setItem(IDGAP_IGNORE_KEY, JSON.stringify(cur.slice(-2000))); } catch (e) {}
}
function checkIdGaps(id) { return CTModel.checkIdGaps(id, studies.concat(trash), idGapIgnored()); }

/* Усі прогалини в нумерації журналу (дослідження + кошик вважаються зайнятими).
   Номери групуються за префіксом (усе до останнього числа). Розрив > 50 — не пропуск, а «стрибок» (нова серія?).
   Повертає { gaps:[{missing:[ID], a, b}], jumps:[{a, b, diff, key}], count, ranges:{префікс:[мін, макс]} }. */
var IDGAP_JUMP = CTModel.IDGAP_JUMP;
function findIdGaps() { return CTModel.findIdGaps(studies.concat(trash), idGapIgnored(), IDGAP_JUMP); }
function unignoreIdGaps(ids) {
  var cur = idGapIgnored().filter(function(x) { return ids.indexOf(x) === -1; });
  try { localStorage.setItem(IDGAP_IGNORE_KEY, JSON.stringify(cur)); } catch (e) {}
}

/* uaDate, uaDateTime, localDay… — у js/util.js. */

/* ── ⚙ Колонки таблиці досліджень ─────────────────────────────────────────
   Які колонки показувати — запам'ятовується в цьому браузері. ID завжди видно. */
var TABLE_COLS = [['mod', 'Тип (CT / рентген / дисплазія)'], ['date', 'Дата'], ['name', 'Кличка'], ['species', 'Вид'], ['breed', 'Порода'], ['age', 'Вік'], ['weight', 'Вага, кг'],
                  ['sex', 'Стать'], ['owner', 'Власник'], ['doctor', 'Лікар'], ['parts', 'Ділянки тіла'], ['contrast', 'Контраст'],
                  ['dx', 'Діагнози'], ['actions', 'Дії (Редагувати / Видалити)']];
var COLS_KEY = CT_KEYS.cols;
var COLS_DEFAULT_HIDDEN = ['sex', 'doctor'];
function hiddenCols() {
  try { var v = JSON.parse(localStorage.getItem(COLS_KEY) || 'null'); if (Array.isArray(v)) return v; } catch (e) {}
  return COLS_DEFAULT_HIDDEN.slice();
}
function setHiddenCols(list) { try { localStorage.setItem(COLS_KEY, JSON.stringify(list)); } catch (e) {} applyHiddenCols(); }
function applyHiddenCols() {
  var el = document.getElementById('colsStyle');
  if (!el) { el = document.createElement('style'); el.id = 'colsStyle'; document.head.appendChild(el); }
  var h = hiddenCols();
  el.textContent = h.map(function(k) { return '#studiesTable .c-' + k; }).join(',\n') + (h.length ? ' { display:none; }' : '');
  var b = document.getElementById('colsBtn');
  if (b) b.textContent = '⚙ Колонки' + (h.length ? ' · ' + (TABLE_COLS.length - h.length + 1) + ' з ' + (TABLE_COLS.length + 1) : '');
}
function renderColsPop() {
  var pop = document.getElementById('colsPop'), h = hiddenCols();
  setHtml(pop, html`<div class="cols-h">Показувати колонки</div><label class="cols-i disabled"><input type="checkbox" checked disabled> ID</label>${TABLE_COLS.map(function(c) {
      return html`<label class="cols-i"><input type="checkbox" data-col="${c[0]}"${h.indexOf(c[0]) === -1 ? raw(' checked') : ''}> ${c[1]}</label>`;
    })}<div class="cols-f"><button type="button" class="small" data-cols="all">Усі</button><button type="button" class="small" data-cols="default">Як спочатку</button></div>`);
}
document.addEventListener('DOMContentLoaded', function() {
  applyHiddenCols();
  var btn = document.getElementById('colsBtn'), pop = document.getElementById('colsPop');
  if (!btn || !pop) return;
  var close = function() { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', function(e) {
    e.stopPropagation();
    if (!pop.hidden) { close(); return; }
    renderColsPop(); pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
  });
  pop.addEventListener('click', function(e) { e.stopPropagation(); });
  pop.addEventListener('change', function(e) {
    var cb = e.target.closest('input[data-col]');
    if (!cb) return;
    var h = hiddenCols().filter(function(k) { return k !== cb.dataset.col; });
    if (!cb.checked) h.push(cb.dataset.col);
    setHiddenCols(h);
  });
  pop.addEventListener('click', function(e) {
    var b = e.target.closest('[data-cols]');
    if (!b) return;
    setHiddenCols(b.dataset.cols === 'all' ? [] : COLS_DEFAULT_HIDDEN.slice());
    renderColsPop();
  });
  document.addEventListener('click', function() { if (!pop.hidden) close(); });
  document.addEventListener('keydown', function(e) { if (e.key === 'Escape' && !pop.hidden) close(); });
});
