/* Стан застосунку, діалоги, пароль, власні списки, чернетки, збереження журналу, фільтри. */
'use strict';

var studies = [];
var selectedStudyId = null;
var filterPatient = '';   // ключ пацієнта (кнопка «Показати всі в списку» в історії)
var searchQuery = '', filterSpecies = '', filterBreed = '', filterAge = '', filterOwner = '', filterBodyPart = '', filterContrast = '';
var bodyPartsBuffer = [];
var selectedDiagnoses = new Set();

var DEFAULT_PASSWORD = '2508';
var PASSWORD_KEY = 'vetCTJournalPassword';
var NO_CONTRAST = 'Без контрастування';
var CONTRAST_TYPES = ["Внутрішньовенно","Орального","Фістулографія","Сіалографія","Ретроградна цистографія","Дакріоцистографія","Мієлографія","Лімфографія","Інше"];
var CUSTOM_KEY = 'vetCTJournalCustomOptions';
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
var STUDY_DRAFT_KEY = 'vetCTJournalStudyDraft';
var DX_DRAFT_KEY = 'vetCTJournalDraftDiagnoses';

function getPassword() { return localStorage.getItem(PASSWORD_KEY) || DEFAULT_PASSWORD; }
function setPassword(p) { localStorage.setItem(PASSWORD_KEY, p); }

/* Вікна підтвердження всередині сторінки (однаково працюють у Windows, macOS і браузері). */
function uiDialog(o) {
  return new Promise(function(resolve) {
    var ov = document.createElement('div');
    ov.className = 'dx-overlay ui-dialog';
    var fields = (o.fields || []).map(function(f, i) {
      if (f.type === 'checkbox') return '<label class="field field-check"><input type="checkbox" data-i="' + i + '"' + (f.checked ? ' checked' : '') + '> <span>' + escapeHtml(f.label) + '</span></label>';
      return '<label class="field"><span>' + escapeHtml(f.label) + '</span><input type="' + (f.type || 'text') + '" data-i="' + i + '" autocomplete="off"></label>';
    }).join('');
    ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true">' +
      '<div class="dx-head"><h3></h3></div>' +
      '<div class="ui-body"><p class="ui-msg"></p>' + fields + (o.hint ? '<p class="ui-hint"></p>' : '') + '<p class="ui-err" hidden></p></div>' +
      '<div class="ms-footer"><span></span><span>' +
      (o.cancelText === null ? '' : '<button type="button" class="ui-cancel">' + escapeHtml(o.cancelText || 'Скасувати') + '</button>') +
      '<button type="button" class="ui-ok ' + (o.danger ? 'danger' : '') + '">' + escapeHtml(o.okText || 'OK') + '</button></span></div></div>';
    ov.querySelector('h3').textContent = o.title || 'Журнал КТ';
    ov.querySelector('.ui-msg').textContent = o.message || '';
    if (o.hint) ov.querySelector('.ui-hint').textContent = o.hint;
    var okBtn = ov.querySelector('.ui-ok');
    if (!o.danger) { okBtn.style.background = 'var(--accent)'; okBtn.style.borderColor = 'var(--accent)'; okBtn.style.color = '#fff'; }
    document.body.appendChild(ov);
    var inputs = ov.querySelectorAll('input');
    function values() { return Array.prototype.map.call(inputs, function(x) { return x.type === 'checkbox' ? x.checked : x.value; }); }
    function done(ok) {
      if (ok && o.validate) {
        var err = o.validate(values());
        if (err) { var e = ov.querySelector('.ui-err'); e.textContent = err; e.hidden = false; return; }
      }
      document.removeEventListener('keydown', onKey, true);
      if (ov.parentNode) ov.parentNode.removeChild(ov);
      resolve({ ok: ok, values: values() });
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(o.cancelText === null); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
    }
    document.addEventListener('keydown', onKey, true);
    okBtn.addEventListener('click', function() { done(true); });
    var c = ov.querySelector('.ui-cancel'); if (c) c.addEventListener('click', function() { done(false); });
    (inputs[0] || okBtn).focus();
  });
}
function uiAlert(message, title) { return uiDialog({ title: title || 'Журнал КТ', message: String(message), cancelText: null }); }
function uiConfirm(message, okText, danger, title) {
  return uiDialog({ title: title || 'Підтвердження', message: message, okText: okText || 'OK', danger: !!danger }).then(function(r) { return r.ok; });
}
/* Коротке повідомлення про успіх (не блокує роботу). */
function notify(message) {
  if (typeof window.ctToast === 'function') window.ctToast(message, 'ok'); else uiAlert(message);
}
function passwordHint() {
  return localStorage.getItem(PASSWORD_KEY) ? '' : 'Якщо пароль ще не змінювали, він: ' + DEFAULT_PASSWORD + '. Змінити — кнопка «Змінити пароль» угорі.';
}
async function requirePassword(a) {
  var r = await uiDialog({ title: 'Потрібен пароль', message: 'Введіть пароль для дії: ' + a + '.', fields: [{ label: 'Пароль', type: 'password' }],
    okText: 'Підтвердити', hint: passwordHint(),
    validate: function(v) { return v[0] === getPassword() ? '' : 'Невірний пароль.'; } });
  return r.ok;
}

function getCustomOptions() {
  try { return Object.assign({ breed: [], bodyPart: [], contrast: [], diagnosis: [], diagnosisHidden: [], bodyPartHidden: [], bodyPartRename: {}, diagnosisRename: {} }, JSON.parse(localStorage.getItem(CUSTOM_KEY) || '{}')); }
  catch (e) { return { breed: [], bodyPart: [], contrast: [], diagnosis: [] }; }
}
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
  if ((kind === 'bodyPart' || kind === 'diagnosis') && window.CTDicts) CTDicts.touch();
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
    localStorage.setItem(STUDY_DRAFT_KEY, JSON.stringify({ fields: fields, bodyParts: bodyPartsBuffer }));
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
  if (m.text === undefined) {
    // \u0001 між частинами — щоб запит не «склеював» кінець одного поля з початком іншого діагнозу
    m.text = [s.id, uaDate(s.date), s.seq ? '№' + s.seq + ' № ' + s.seq : '', s.date, s.patientName, s.species, s.breed, s.age, s.weight, s.sex, s.owner, s.doctor,
      (s.bodyParts || []).map(function(b) { var c = canonBodyPart(b); return c !== b ? b + ' ' + c : b; }).join(' '), s.contrastType || '', s.conclusion || ''].filter(Boolean).join(' ').toLowerCase() +
      (Array.isArray(s.pathologies) ? s.pathologies.map(function(p) {
        var cd = p.diagnosis && canonDx(p.diagnosis);   // і за актуальною назвою з довідника
        return '\u0001' + [p.shortId, p.diagnosis, cd !== p.diagnosis ? cd : '', p.location, p.notes, p.source === 'gemini' ? 'gemini ✨' : ''].filter(Boolean).join(' ').toLowerCase();
      }).join('') : '');
  }
  return m.text;
}

function loadStudies() {
  var all = CTStore.get('studies');
  if (!Array.isArray(all)) all = [];
  studies = all.filter(function(s) { return s && !s.deletedAt; });
  trash = all.filter(function(s) { return s && s.deletedAt; });
  var purged = purgeTrash();
  dataChanged();
  studies.forEach(function(s) {
    if (!Array.isArray(s.bodyParts)) { s.bodyParts = s.bodyPart ? [s.bodyPart] : []; delete s.bodyPart; }
    if (typeof s.conclusion !== 'string') s.conclusion = '';
    if (!('protocolFile' in s)) s.protocolFile = null;
  });
  if (ensureStudySeq() || purged) CTStore.set('studies', studies.concat(trash));   // піде в Google як зміна при «Зберегти»
}
/* ── Порядковий № дослідження ─────────────────────────────────────────────
   Замість ID для всього, що стосується Gemini (кеш протоколів, звіти, текст висновку).
   Номер не змінюється й не використовується повторно; відповідність № ↔ ID знає лише сайт.
   Наявним дослідженням номери даються один раз — за датою, потім за ID (на всіх комп'ютерах однаково).
   Якщо два комп'ютери дали один номер різним дослідженням — старіше лишає номер, інше отримує наступний вільний. */
function seqOrder(a, b) {
  var da = a.date || '', db = b.date || '';
  if (da !== db) return da < db ? -1 : 1;
  return String(a.id).localeCompare(String(b.id), 'uk', { numeric: true });
}
function maxStudySeq() {
  var m = 0;
  studies.concat(trash).forEach(function(s) { var n = +s.seq; if (n > m) m = n; });
  return Math.max(m, +(localStorage.getItem('ctjournal_seq_max') || 0) || 0);
}
function ensureStudySeq() {
  var changed = false, byNum = {}, need = [];
  studies.slice().sort(seqOrder).forEach(function(s) {
    var n = +s.seq;
    if (!(n > 0) || Math.floor(n) !== n) { need.push(s); return; }
    if (byNum[n]) { need.push(s); return; }          // дубль — старіше вже тримає номер
    byNum[n] = s;
  });
  var next = maxStudySeq();
  need.forEach(function(s) { s.seq = ++next; changed = true; });
  try { if (next > +(localStorage.getItem('ctjournal_seq_max') || 0)) localStorage.setItem('ctjournal_seq_max', String(next)); } catch (e) {}
  return changed;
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
  dataChanged();
  ensureStudySeq();
  CTStore.set('studies', studies.concat(trash));
  if (window.CTSync) window.CTSync.noteLocal();
  return true;
}

function studyMatchesFilters(study) {
  if (filterPatient && patientKeyOf(study) !== filterPatient) return false;
  if (filterSpecies && study.species !== filterSpecies) return false;
  if (filterBreed && (study.breed || '').toLowerCase() !== filterBreed.toLowerCase()) return false;
  if (filterAge && (study.age || '').toLowerCase().indexOf(filterAge.toLowerCase()) === -1) return false;
  if (filterOwner && (study.owner || '').toLowerCase().indexOf(filterOwner.toLowerCase()) === -1) return false;
  if (filterBodyPart && !(study.bodyParts || []).some(function(b) { return canonBodyPart(b) === filterBodyPart; })) return false;
  if (filterContrast === 'with' && !study.withContrast) return false;
  if (filterContrast === 'without' && study.withContrast) return false;
  if (!searchQuery) return true;
  return studySearchText(study).indexOf(searchQuery.toLowerCase()) !== -1;
}
function highlight(text, query) {
  if (!query || !text) return text || '';
  var safe = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return String(text).replace(new RegExp('(' + safe + ')', 'gi'), '<mark>$1</mark>'); }
  catch (e) { return String(text); }
}
function populateBreedFilter() {
  var sel = document.getElementById('breedFilter');
  if (!sel) return;
  var cur = sel.value;
  var breeds = {};
  studies.forEach(function(s) { if (s.breed) breeds[s.breed] = true; });
  var list = Object.keys(breeds).sort(function(a, b) { return a.localeCompare(b, 'uk'); });
  sel.innerHTML = '<option value="">Усі породи</option>' + list.map(function(b) {
    return '<option value="' + b.replace(/"/g, '&quot;') + '">' + b + '</option>';
  }).join('');
  if (cur && list.indexOf(cur) !== -1) sel.value = cur;
}
var SORT_KEY = 'vetCTJournalSort';
var studySort = (function() { try { return JSON.parse(localStorage.getItem(SORT_KEY)) || { key: '', dir: 1 }; } catch (e) { return { key: '', dir: 1 }; } })();
function toggleStudySort(key) {
  if (studySort.key !== key) studySort = { key: key, dir: key === 'date' ? -1 : 1 };
  else if ((key === 'date' && studySort.dir === -1) || (key !== 'date' && studySort.dir === 1)) studySort.dir = -studySort.dir;
  else studySort = { key: '', dir: 1 };
  try { localStorage.setItem(SORT_KEY, JSON.stringify(studySort)); } catch (e) {}
  renderStudiesTable();
}

/* ── Картка тварини: усі дослідження того ж пацієнта ──────────────────────
   Пацієнт = вид + кличка + власник (без регістру, пробілів, ініціалів; власник — за найдовшим словом,
   тож «Іваненко О.» = «Іваненко» = «Олена Іваненко»). Лікар може вручну приєднати дослідження
   («Так, той самий» → linkedTo) або відхилити підказку («Ні» → notSame). Обидва поля синхронізуються. */
function normWords(s) {
  return String(s || '').toLowerCase().replace(/[ʼ’`]/g, "'").replace(/[^a-zа-яґєії0-9' -]+/gi, ' ')
    .split(/[\s-]+/).filter(Boolean);
}
function normPetName(s) { return normWords(s).join(' '); }
function normOwner(s) {
  var w = normWords(s).filter(function(x) { return x.replace(/'/g, '').length >= 3; });
  return w.sort(function(a, b) { return b.length - a.length || (a < b ? -1 : 1); })[0] || '';
}
function basePatientKey(s) {
  var n = normPetName(s.patientName), o = normOwner(s.owner), sp = normWords(s.species).join(' ');
  return n && o ? sp + '|' + n + '|' + o : '';
}
function patientKeyOf(s) {
  if (!s) return '';
  var m = studyMemo(s);
  if (m.pk === undefined) m.pk = s.linkedTo || basePatientKey(s) || '';
  return m.pk;
}
function ownerKeyOf(s) {
  var m = studyMemo(s);
  if (m.ok === undefined) m.ok = normWords(s.species).join(' ') + '|' + normOwner(s.owner);
  return m.ok;
}
/* Індекс пацієнтів: ключ → дослідження (від нових), вид+власник → дослідження. Перебудовується лише після змін. */
var patientIdx = null;
function patientIndex() {
  var stamp = dataVersion + ':' + studies.length;
  if (patientIdx && patientIdx.stamp === stamp && patientIdx.arr === studies) return patientIdx;
  var byKey = {}, byOwner = {}, counts = {};
  studies.forEach(function(s) {
    var k = patientKeyOf(s);
    if (k) { (byKey[k] || (byKey[k] = [])).push(s); counts[k] = (counts[k] || 0) + 1; }
    var o = ownerKeyOf(s);
    if (o.slice(-1) !== '|') (byOwner[o] || (byOwner[o] = [])).push(s);
  });
  Object.keys(byKey).forEach(function(k) {
    byKey[k].sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')) || String(b.id).localeCompare(String(a.id), 'uk', { numeric: true }); });
  });
  patientIdx = { stamp: stamp, arr: studies, byKey: byKey, byOwner: byOwner, counts: counts };
  return patientIdx;
}
function patientHistory(study) {
  var k = patientKeyOf(study);
  if (!k) return [study];
  var list = patientIndex().byKey[k] || [];
  return list.indexOf(study) === -1 ? [study].concat(list) : list.slice();
}
function patientCounts() { return patientIndex().counts; }
function nearlySame(a, b) {
  if (a === b) return false;
  if (Math.abs(a.length - b.length) > 2) return false;
  if (a.length >= 3 && b.length >= 3 && (a.indexOf(b) === 0 || b.indexOf(a) === 0)) return true;
  if (a.length !== b.length && Math.abs(a.length - b.length) !== 1) return false;
  var i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}
/* «Можливо, та сама тварина»: той самий вид і власник, кличка відрізняється на 1 літеру або є початком іншої. */
function patientMaybeSame(study) {
  var k = patientKeyOf(study);
  if (!k) return [];
  var sp = normWords(study.species).join(' '), o = normOwner(study.owner), n = normPetName(study.patientName);
  var mine = patientHistory(study), mineIds = mine.map(function(s) { return s.id; });
  var no = {};
  mine.forEach(function(s) { (s.notSame || []).forEach(function(x) { no[x] = 1; }); });
  var groups = {};
  (patientIndex().byOwner[ownerKeyOf(study)] || []).forEach(function(s) {
    if (mineIds.indexOf(s.id) !== -1) return;
    var sk = patientKeyOf(s);
    if (!sk || sk === k) return;
    if (normWords(s.species).join(' ') !== sp || normOwner(s.owner) !== o) return;
    if (!nearlySame(n, normPetName(s.patientName))) return;
    if (no[sk] || (s.notSame || []).indexOf(k) !== -1) return;
    if (!groups[sk] || String(s.date || '') > String(groups[sk].date || '')) groups[sk] = s;
  });
  return Object.keys(groups).map(function(x) { return groups[x]; });
}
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
/* Різниця між датами «+1 р 2 міс 5 дн». */
function dateGap(from, to) {
  var a = new Date(from), b = new Date(to);
  if (isNaN(a) || isNaN(b) || b < a) return '';
  var m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  var d = b.getDate() - a.getDate();
  if (d < 0) { m--; d += new Date(b.getFullYear(), b.getMonth(), 0).getDate(); }
  var y = Math.floor(m / 12); m = m % 12;
  var p = [];
  if (y) p.push(y + ' р');
  if (m) p.push(m + ' міс');
  if (d || !p.length) p.push(d + ' дн');
  return p.join(' ');
}

/* ── Перевірка ID: пропуски серед 10 найближчих досліджень ────────────────
   ID розбивається на префікс і число в кінці («33564732-2393» → «33564732-» + 2393). Серед досліджень з тим самим
   префіксом (і в кошику теж) беремо 10 найближчих за номером; номери між ними, яких немає в журналі, — можливі
   пропуски. Якщо таких понад 10 — нумерація, мабуть, не суцільна, і нічого не показуємо. Якщо найближчий
   номер далі, ніж за 50, — можлива помилка в ID. Номери, про які сказали «не нагадувати», — в localStorage. */
var IDGAP_IGNORE_KEY = 'ctjournal_idgap_ignore';
var lastIdGap = null;
function idParts(id) { var m = /^(.*?)(\d+)$/.exec(String(id || '').trim()); return m ? { pre: m[1], n: parseInt(m[2], 10), w: m[2].length } : null; }
function idGapIgnored() { try { return JSON.parse(localStorage.getItem(IDGAP_IGNORE_KEY) || '[]') || []; } catch (e) { return []; } }
function ignoreIdGaps(ids) {
  var cur = idGapIgnored();
  ids.forEach(function(x) { if (cur.indexOf(x) === -1) cur.push(x); });
  try { localStorage.setItem(IDGAP_IGNORE_KEY, JSON.stringify(cur.slice(-2000))); } catch (e) {}
}
function checkIdGaps(id) {
  var p = idParts(id);
  if (!p) return null;
  var pad = /^0/.test(String(id).trim().slice(p.pre.length));
  var fmt = function(n) { var s = String(n); while (pad && s.length < p.w) s = '0' + s; return p.pre + s; };
  var others = studies.concat(trash).map(function(s) { return s.id === id ? null : idParts(s.id); })
    .filter(function(q) { return q && q.pre === p.pre; });
  if (!others.length) return null;
  var present = {};
  others.forEach(function(q) { present[q.n] = 1; });
  var near = others.map(function(q) { return q.n; }).filter(function(n, i, a) { return a.indexOf(n) === i; })
    .sort(function(a, b) { return Math.abs(a - p.n) - Math.abs(b - p.n) || a - b; }).slice(0, 10);
  var res = { id: id, missing: [], far: null };
  if (Math.abs(near[0] - p.n) > 50) { res.far = fmt(near[0]); return res; }
  var lo = Math.min.apply(null, near.concat([p.n])), hi = Math.max.apply(null, near.concat([p.n]));
  var ign = idGapIgnored(), miss = [];
  for (var k = lo + 1; k < hi && miss.length <= 10; k++) if (!present[k] && k !== p.n) miss.push(fmt(k));
  if (miss.length > 10) return res;
  res.missing = miss.filter(function(x) { return ign.indexOf(x) === -1; });
  return res;
}

/* Усі прогалини в нумерації журналу (дослідження + кошик вважаються зайнятими).
   Номери групуються за префіксом (усе до останнього числа). Розрив > 50 — не пропуск, а «стрибок» (нова серія?).
   Повертає { gaps:[{missing:[ID], a, b}], jumps:[{a, b, diff, key}], count, ranges:{префікс:[мін, макс]} }. */
var IDGAP_JUMP = 50;
function findIdGaps() {
  var groups = {}, all = studies.concat(trash), ign = idGapIgnored();
  all.forEach(function(s) {
    var p = idParts(s.id); if (!p) return;
    var pad = /^0/.test(String(s.id).trim().slice(p.pre.length));
    var g = groups[p.pre] || (groups[p.pre] = { byN: {}, w: p.w, pad: false });
    if (!g.byN[p.n]) g.byN[p.n] = s;
    if (pad) { g.pad = true; g.w = Math.max(g.w, p.w); }
  });
  var res = { gaps: [], jumps: [], count: 0, ranges: {} };
  Object.keys(groups).forEach(function(pre) {
    var g = groups[pre], ns = Object.keys(g.byN).map(Number).sort(function(a, b) { return a - b; });
    if (ns.length < 2) return;
    var fmt = function(n) { var x = String(n); while (g.pad && x.length < g.w) x = '0' + x; return pre + x; };
    res.ranges[pre] = [fmt(ns[0]), fmt(ns[ns.length - 1])];
    for (var i = 1; i < ns.length; i++) {
      var a = ns[i - 1], b = ns[i], diff = b - a;
      if (diff <= 1) continue;
      if (diff > IDGAP_JUMP + 1) {
        var key = 'jump:' + fmt(a) + '>' + fmt(b);
        if (ign.indexOf(key) === -1) res.jumps.push({ a: g.byN[a], b: g.byN[b], diff: diff, key: key });
        continue;
      }
      var miss = [];
      for (var k = a + 1; k < b; k++) { var id = fmt(k); if (ign.indexOf(id) === -1) miss.push(id); }
      if (miss.length) { res.gaps.push({ missing: miss, a: g.byN[a], b: g.byN[b] }); res.count += miss.length; }
    }
  });
  var dt = function(x) { return String(x.b.date || ''); };
  var num = function(x) { var q = idParts(x.b.id); return q ? q.n : 0; };
  res.gaps.sort(function(x, y) { return dt(y).localeCompare(dt(x)) || num(y) - num(x); });   // свіжіші — зверху
  return res;
}
function unignoreIdGaps(ids) {
  var cur = idGapIgnored().filter(function(x) { return ids.indexOf(x) === -1; });
  try { localStorage.setItem(IDGAP_IGNORE_KEY, JSON.stringify(cur)); } catch (e) {}
}

/* Дата для показу: «2026-11-27» → «27.11.2026» (зберігається як і раніше — РРРР-ММ-ДД). */
function uaDate(d) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  return m ? m[3] + '.' + m[2] + '.' + m[1] : String(d || '');
}

/* ── ⚙ Колонки таблиці досліджень ─────────────────────────────────────────
   Які колонки показувати — запам'ятовується в цьому браузері. ID завжди видно. */
var TABLE_COLS = [['date', 'Дата'], ['name', 'Кличка'], ['species', 'Вид'], ['breed', 'Порода'], ['age', 'Вік'], ['weight', 'Вага, кг'],
                  ['sex', 'Стать'], ['owner', 'Власник'], ['doctor', 'Лікар'], ['parts', 'Ділянки тіла'], ['contrast', 'Контраст'],
                  ['dx', 'Діагнози'], ['actions', 'Дії (Редагувати / Видалити)']];
var COLS_KEY = 'ctjournal_cols';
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
  pop.innerHTML = '<div class="cols-h">Показувати колонки</div>' +
    '<label class="cols-i disabled"><input type="checkbox" checked disabled> ID</label>' +
    TABLE_COLS.map(function(c) {
      return '<label class="cols-i"><input type="checkbox" data-col="' + c[0] + '"' + (h.indexOf(c[0]) === -1 ? ' checked' : '') + '> ' + c[1] + '</label>';
    }).join('') +
    '<div class="cols-f"><button type="button" class="small" data-cols="all">Усі</button><button type="button" class="small" data-cols="default">Як спочатку</button></div>';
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
