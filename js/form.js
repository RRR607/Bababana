/* Форма дослідження: вибір у списку, перевірка полів, режим редагування. */
'use strict';

function selectStudy(id) {
  selectedStudyId = id;
  if (typeof ensureModVisible === 'function') ensureModVisible(studies.filter(function(s) { return s.id === id; })[0]);
  renderStudiesTable();
  renderDetail();
}
var editingId = null;
var STUDY_FIELDS = [
  ['studyId', 'ID дослідження'], ['patientName', 'Кличка'], ['species', 'Вид'], ['age', 'Вік'],
  ['sex', 'Стать'], ['owner', 'Власник'], ['date', 'Дата']
];
function validateStudyForm(form) {
  var missing = [];
  form.querySelectorAll('.invalid').forEach(function(el) { el.classList.remove('invalid'); });
  STUDY_FIELDS.forEach(function(f) {
    var el = form.elements[f[0]];
    if (!el || !String(el.value || '').trim()) { missing.push(f[1]); if (el) el.classList.add('invalid'); }
  });
  var w = form.elements.weight;
  if (w && w.value.trim() && !(parseFloat(w.value.replace(',', '.')) > 0)) { missing.push('Вага (число, кг)'); w.classList.add('invalid'); }
  var bpEl = document.getElementById('bodyPartInput');
  var pendingBp = bpEl ? bpEl.value.trim() : '';
  if (pendingBp && bodyPartsBuffer.indexOf(pendingBp) === -1) bodyPartsBuffer.push(pendingBp);
  if (!modalityDef(formModality).ownParts && !bodyPartsBuffer.length) { missing.push('Ділянка тіла'); if (bpEl) bpEl.classList.add('invalid'); }
  modalityValidate(form, missing);
  return missing;
}
function resetStudyForm(form) {
  form.reset();
  form.querySelectorAll('.invalid').forEach(function(el) { el.classList.remove('invalid'); });
  var cEl = document.getElementById('contrastInput');
  if (cEl) cEl.value = NO_CONTRAST;
  bodyPartsBuffer = [];
  modalityFormReset();
  renderBodyPartChips();
}
/* Новий ID для наявного дослідження: старий запам'ятовується в prevIds (пошук його знаходить), позначка «дубль» знімається;
   усе, що в браузері прив'язане до ID (обране, черга Telegram), переходить на новий. */
function renameStudyId(st, id) {
  var old = st.id;
  if (!old || old === id) return;
  st.prevIds = (st.prevIds || []).filter(function(x) { return x !== id; }).concat(old).slice(-10);
  delete st.idClash;
  st.id = id;
  if (selectedStudyId === old) selectedStudyId = id;
  if (editingId === old) editingId = id;
  if (typeof tgQueue === 'function') setTgQueue(tgQueue().map(function(x) { if (x.id === old) x.id = id; return x; }));
  if (pendingAi && pendingAi.targetId === old) pendingAi.targetId = id;
}
function setEditMode(id) {
  editingId = id;
  var sec = document.getElementById('study-form-section');
  var idInput = document.getElementById('studyIdInput');
  document.getElementById('studyFormTitle').textContent = id ? 'Редагування дослідження ' + id : 'Нове дослідження';
  document.getElementById('studySubmitBtn').textContent = id ? 'Зберегти зміни' : 'Додати дослідження';
  document.getElementById('cancelEditBtn').classList.toggle('hidden', !id);
  if (sec) sec.classList.toggle('editing', !!id);
  if (idInput) { idInput.readOnly = false; idInput.title = id ? 'ID можна виправити — дослідження лишиться тим самим (його історія, файл і синхронізація не губляться)' : ''; }
}
function startEditStudy(id) {
  var st = null;
  for (var i = 0; i < studies.length; i++) if (studies[i].id === id) { st = studies[i]; break; }
  if (!st) return;
  var form = document.getElementById('newStudyForm');
  if (!editingId) saveStudyDraft();
  setEditMode(id);
  resetStudyForm(form);
  var v = { studyId: st.id, patientName: st.patientName, species: st.species, breed: st.breed, age: st.age,
            weight: st.weight, sex: st.sex, owner: st.owner, date: st.date, doctor: st.doctor, protocolCreated: String(st.protocolCreated || '').slice(0, 10) };
  Object.keys(v).forEach(function(k) { if (form.elements[k]) form.elements[k].value = v[k] || ''; });
  bodyPartsBuffer = (st.bodyParts || []).slice();
  renderBodyPartChips();
  var cEl = document.getElementById('contrastInput');
  if (cEl) cEl.value = st.withContrast ? (st.contrastType || 'Так') : NO_CONTRAST;
  modalityFormFill(st);
  selectedStudyId = id;
  renderStudiesTable();
  renderDetail();
  document.getElementById('study-form-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (form.elements.patientName) form.elements.patientName.focus();
}

/* ── Дії: додати / зберегти / видалити дослідження й діагнози ── */
function cancelEditStudy() {
  var form = document.getElementById('newStudyForm');
  setEditMode(null);
  resetStudyForm(form);
  restoreStudyDraft();
  renderBodyPartChips();
}
function addStudy(e) {
  e.preventDefault();
  var form = e.target;
  var missing = validateStudyForm(form);
  if (missing.length) { uiAlert('Заповніть обов\'язкові поля:\n• ' + missing.join('\n• '), 'Не всі поля заповнено'); return; }
  var fd = new FormData(form);
  var id = (fd.get('studyId') || '').trim();
  var cv = (fd.get('contrastValue') || '').trim();
  var wc = !!cv && cv !== NO_CONTRAST;
  var data = {
    patientName: fd.get('patientName').trim(),
    species: fd.get('species'),
    breed: fd.get('breed'),
    age: fd.get('age').trim(),
    weight: fd.get('weight').trim().replace(',', '.'),
    sex: fd.get('sex'),
    owner: fd.get('owner').trim(),
    date: fd.get('date'),
    doctor: (fd.get('doctor') || '').trim(),
    protocolCreated: fd.get('protocolCreated') || '',
    bodyParts: bodyPartsBuffer.slice(),
    withContrast: wc,
    contrastType: wc ? cv : ''
  };
  Object.assign(data, modalityFormData());
  if (editingId) {
    var st = null;
    for (var i = 0; i < studies.length; i++) if (studies[i].id === editingId) { st = studies[i]; break; }
    if (!st) { uiAlert('Дослідження ' + editingId + ' більше не існує.'); cancelEditStudy(); return; }
    // виправлення ID: запис той самий (uid не змінюється), старий ID лишається для пошуку
    if (id && id !== st.id) {
      if (idTaken(id)) {
        form.elements.studyId.classList.add('invalid');
        uiAlert(idTaken(id) === 'trash' ? 'ID "' + id + '" має дослідження в кошику.' : 'ID "' + id + '" вже є в журналі.');
        return;
      }
      renameStudyId(st, id);
    }
    Object.assign(st, data);
    saveStudies();
    var savedId = st.id;
    setEditMode(null);
    resetStudyForm(form);
    clearStudyDraft();
    setPendingProtocol(null);
    renderBodyPartChips();
    populateBreedFilter();
    selectedStudyId = savedId;
    if (typeof ensureModVisible === 'function') ensureModVisible(st);
    renderStudiesTable();
    renderDetail();
    notify('Зміни в ' + savedId + ' збережено. Щоб відправити в Google — «💾 Зберегти».');
    return;
  }
  if (idTaken(id)) {
    form.elements.studyId.classList.add('invalid');
    uiAlert(idTaken(id) === 'trash' ? 'Дослідження з ID "' + id + '" лежить у кошику. Відновіть його або видаліть назавжди в «🗑 Кошик».' : 'ID "' + id + '" вже існує.');
    return;
  }
  var newStudy = Object.assign({ uid: newStudyUid(), id: id, conclusion: '' }, data, { pathologies: [], protocolFile: null });
  studies.push(newStudy);
  saveStudies();
  var protoFile = pendingProtocolFile;
  var ai = pendingAi;
  setPendingProtocol(null);
  if (ai) {
    if (ai.status === 'done') {
      rememberDoctorChoice(ai.key, newStudy.seq, ai.model, ai.original, ai.items || []);
      learnReview(newStudy, { key: ai.key, model: ai.model, cached: ai.cached }, ai.text, ai.meta, ai.original || [], ai.items || [], []);
    }
    if (ai.status === 'done' && ai.items && ai.items.length) {
      var na = addPathologiesToStudy(newStudy, ai.items, ai.model, ai.key);
      saveStudies();
      notify('Gemini: додано діагнозів до ' + newStudy.id + ': ' + na);
    } else if (ai.status === 'loading') ai.targetId = newStudy.id; // додамо, коли Gemini відповість
  }
  if (protoFile) attachImportedProtocol(newStudy, protoFile);
  resetStudyForm(form);
  clearStudyDraft();
  populateBreedFilter();
  selectedStudyId = newStudy.id;
  if (typeof ensureModVisible === 'function') ensureModVisible(newStudy);
  lastIdGap = checkIdGaps(newStudy.id);
  renderStudiesTable();
  renderDetail();
  notify('Створено: ' + newStudy.id);
}
function addPathologies(e) {
  if (e && e.preventDefault) e.preventDefault();
  commitPendingDiagnoses();
}
/* Викликається кнопкою «💾 Зберегти»: переносить обрані діагнози в дослідження й очищує поля.
   Повертає false, якщо збереження треба зупинити (неповно заповнено). */
function commitPendingDiagnoses() {
  var form = document.getElementById('newPathologyForm');
  if (!form) return true;
  var fd0 = new FormData(form);
  var loc0 = (fd0.get('location') || '').trim(), notes0 = (fd0.get('notes') || '').trim();
  if (!selectedDiagnoses.size && !loc0 && !notes0) return true; // нічого не додавали
  if (!selectedStudyId) { uiAlert('Оберіть дослідження, до якого додати діагнози.'); return false; }
  var st = null;
  for (var i = 0; i < studies.length; i++) if (studies[i].id === selectedStudyId) { st = studies[i]; break; }
  if (!st) return false;
  form.querySelectorAll('.invalid').forEach(function(el) { el.classList.remove('invalid'); });
  if (!selectedDiagnoses.size) { document.getElementById('diagnosisSearch').classList.add('invalid'); uiAlert('Оберіть діагноз або очистіть поля «Додати діагнози».'); return false; }
  var location = loc0, notes = notes0;
  if (!st.pathologies) st.pathologies = [];
  var n = 0;
  selectedDiagnoses.forEach(function(d) {
    var p = {
      id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
      shortId: 'D-' + (st.pathologies.length + 1),
      diagnosis: d,
      location: location,
      notes: notes
    };
    st.pathologies.push(p);
    learnLater(st, 'додано лікарем', p);
    n++;
  });
  saveStudies();
  selectedDiagnoses.clear();
  saveDiagnosisDraft();
  form.reset();
  updateDiagnosisTrigger();
  renderDiagnosisOptions('');
  renderStudiesTable();
  renderDetail();
  notify('Додано діагнозів до ' + st.id + ': ' + n);
  return true;
}
window.beforeCTSave = commitPendingDiagnoses;
async function deleteStudy(id) {
  var st = null;
  for (var i = 0; i < studies.length; i++) if (studies[i].id === id) { st = studies[i]; break; }
  if (!st) return;
  var r = await uiDialog({
    title: 'Видалити дослідження ' + id,
    message: 'Буде видалено дослідження ' + id + (st.patientName ? ' (' + st.patientName + ')' : '') +
      ' разом із діагнозами та файлом заключення.\nВоно ' + TRASH_DAYS + ' днів лежатиме в «🗑 Кошику» — звідти його можна відновити (і на інших комп\'ютерах після «Зберегти»).',
    fields: [{ label: 'Пароль', type: 'password' }], okText: 'Видалити', danger: true,
    validate: function(v) { return checkPassword(v[0]) ? '' : 'Невірний пароль.'; }
  });
  if (!r.ok) return;
  moveToTrash(id);
  if (selectedStudyId === id) selectedStudyId = null;
  if (editingId === id) cancelEditStudy();
  populateBreedFilter();
  renderStudiesTable();
  renderDetail();
  notify('Дослідження ' + id + ' переміщено в 🗑 Кошик (' + TRASH_DAYS + ' днів).');
}
async function deletePathology(studyId, pid) {
  if (!await requirePassword('видалення діагнозу')) return;
  var st = null;
  for (var i = 0; i < studies.length; i++) if (studies[i].id === studyId) { st = studies[i]; break; }
  if (!st || !st.pathologies) return;
  st.pathologies.forEach(function(p) { if (p.id === pid && p.source === 'gemini') learnLater(st, 'видалено лікарем', p); });
  st.pathologies = st.pathologies.filter(function(p) { return p.id !== pid; });
  st.pathologies.forEach(function(p, i) { p.shortId = 'D-' + (i + 1); });
  saveStudies();
  renderStudiesTable();
  renderDetail();
}

