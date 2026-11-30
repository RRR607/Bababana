/* Вікна вибору (порода, ділянки, контраст, діагнози), форма дослідження. */
'use strict';

var picker = { cfg: null, selected: new Set(), extra: [] };

function pickerShow() {
  var modal = document.getElementById('pickerModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  pickerRender();
  setTimeout(function() {
    var s = document.getElementById('pickerSearch');
    if (s) s.focus();
  }, 0);
}
function pickerRender() {
  var cfg = picker.cfg;
  if (!cfg) return;
  var box = document.getElementById('pickerOptions');
  if (!box) return;
  var searchEl = document.getElementById('pickerSearch');
  var q = (searchEl && searchEl.value || '').trim();
  var f = q.toLowerCase();
  box.innerHTML = '';
  var all = cfg.options.concat(picker.extra.filter(function(x) { return cfg.options.indexOf(x) === -1; }));
  var items = all.filter(function(o) { return !f || o.toLowerCase().indexOf(f) !== -1; });
  if (cfg.allowCustom && q && !all.some(function(o) { return o.toLowerCase() === f; })) {
    var lab = document.createElement('label');
    lab.className = 'ms-option custom';
    lab.dataset.custom = q;
    var sp = document.createElement('span');
    sp.textContent = '➕ Додати свій варіант: «' + q + '»';
    lab.appendChild(sp);
    box.appendChild(lab);
  }
  items.forEach(function(o) {
    var lab = document.createElement('label');
    var sel = picker.selected.has(o);
    lab.className = 'ms-option' + (sel ? ' selected' : '') + (!cfg.multi && sel ? ' radio-sel' : '');
    lab.dataset.value = o;
    if (cfg.multi) {
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = o;
      cb.checked = sel;
      lab.appendChild(cb);
    }
    var sp = document.createElement('span');
    sp.textContent = o;
    lab.appendChild(sp);
    box.appendChild(lab);
  });
  if (!box.children.length) box.innerHTML = '<div class="ms-empty">Нічого не знайдено.</div>';
  var pc = document.getElementById('pickerCount');
  if (pc) pc.textContent = cfg.multi ? ('Обрано: ' + picker.selected.size) : '';
}
function pickerOpenConfig(cfg) {
  picker.cfg = cfg;
  picker.selected = new Set(cfg.selected || []);
  picker.extra = Array.from(picker.selected).filter(function(x) { return cfg.options.indexOf(x) === -1; });
  var titleEl = document.getElementById('pickerTitle');
  if (titleEl) titleEl.textContent = cfg.title;
  var s = document.getElementById('pickerSearch');
  if (s) s.value = '';
  var doneBtn = document.getElementById('pickerDoneBtn');
  if (doneBtn) doneBtn.style.display = cfg.multi ? '' : 'none';
  pickerShow();
}
function pickerClose(apply) {
  if (picker.cfg && apply) picker.cfg.onDone(Array.from(picker.selected));
  var modal = document.getElementById('pickerModal');
  if (modal) modal.classList.add('hidden');
  picker.cfg = null;
}
function pickerChoose(val) {
  var cfg = picker.cfg;
  if (!cfg) return;
  if (cfg.multi) {
    if (picker.selected.has(val)) picker.selected.delete(val);
    else picker.selected.add(val);
    if (cfg.options.indexOf(val) === -1 && picker.extra.indexOf(val) === -1) picker.extra.push(val);
    pickerRender();
  } else {
    picker.selected = new Set([val]);
    pickerClose(true);
  }
}

window.openBreedPicker = function() {
  var base = listFromDatalist('breedList');
  var el = document.getElementById('breedInput');
  pickerOpenConfig({
    title: 'Оберіть породу',
    options: withCustom('breed', base),
    multi: false,
    allowCustom: true,
    selected: el && el.value ? [el.value] : [],
    onDone: function(arr) {
      if (el) el.value = arr[0] || '';
      rememberCustom('breed', arr, base);
      saveStudyDraft();
    }
  });
};
window.openBodyPartPicker = function() {
  var base = listFromDatalist('bodyPartList');
  pickerOpenConfig({
    title: 'Оберіть ділянки тіла',
    options: withCustom('bodyPart', base),
    multi: true,
    allowCustom: true,
    selected: bodyPartsBuffer.slice(),
    onDone: function(arr) {
      bodyPartsBuffer = arr;
      renderBodyPartChips();
      rememberCustom('bodyPart', arr, base);
      saveStudyDraft();
    }
  });
};
window.openContrastPicker = function() {
  var el = document.getElementById('contrastInput');
  pickerOpenConfig({
    title: 'Контрастування',
    options: [NO_CONTRAST].concat(withCustom('contrast', CONTRAST_TYPES)),
    multi: false,
    allowCustom: true,
    selected: el && el.value ? [el.value] : [NO_CONTRAST],
    onDone: function(arr) {
      if (el) el.value = arr[0] || NO_CONTRAST;
      rememberCustom('contrast', arr, CONTRAST_TYPES);
      saveStudyDraft();
    }
  });
};
window.openDiagnosisPicker = function() {
  openDiagnosisModal();
};

function renderBodyPartChips() {
  var c = document.getElementById('bodyPartChips');
  if (!c) return;
  c.innerHTML = '';
  bodyPartsBuffer.forEach(function(part, i) {
    var chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = escapeHtml(part) + ' <button type="button" data-idx="' + i + '">×</button>';
    c.appendChild(chip);
  });
}

function renderDiagnosisOptions(filter) {
  filter = filter || '';
  var box = document.getElementById('diagnosisOptions');
  if (!box) return;
  box.innerHTML = '';
  var q = filter.trim(), f = q.toLowerCase();
  var visible = 0;
  var groups = allDiagnosisGroups();
  var known = [];
  Object.keys(groups).forEach(function(g) { known = known.concat(groups[g]); });
  selectedDiagnoses.forEach(function(d) { known.push(d); });
  if (q && !known.some(function(d) { return d.toLowerCase() === f; })) {
    var add = document.createElement('label');
    add.className = 'ms-option custom';
    var acb = document.createElement('input'); acb.type = 'checkbox'; acb.value = q; acb.dataset.custom = '1';
    var asp = document.createElement('span'); asp.textContent = '➕ Додати свій діагноз: «' + q + '»';
    add.appendChild(acb); add.appendChild(asp);
    box.appendChild(add);
  }
  Object.keys(groups).forEach(function(group) {
    var items = groups[group].filter(function(d) { return !f || d.toLowerCase().indexOf(f) !== -1; });
    if (!items.length) return;
    var gd = document.createElement('div');
    gd.className = 'ms-group';
    gd.textContent = group;
    box.appendChild(gd);
    items.forEach(function(d) {
      var opt = document.createElement('label');
      opt.className = 'ms-option' + (selectedDiagnoses.has(d) ? ' selected' : '');
      opt.dataset.value = d;
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = d;
      cb.checked = selectedDiagnoses.has(d);
      var sp = document.createElement('span');
      sp.textContent = d;
      opt.appendChild(cb);
      opt.appendChild(sp);
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'dx-del'; del.dataset.dx = d;
      del.title = 'Видалити зі списку'; del.setAttribute('aria-label', 'Видалити «' + d + '» зі списку');
      del.textContent = '✕';
      opt.appendChild(del);
      box.appendChild(opt);
      visible++;
    });
  });
  if (!visible && !box.children.length) box.innerHTML = '<div class="ms-empty">Нічого не знайдено.</div>';
  var msCount = document.getElementById('msCount');
  if (msCount) msCount.textContent = 'Обрано: ' + selectedDiagnoses.size;
}
var CUSTOM_DX_GROUP = 'Свої діагнози';
/* Категорія — це група довідника; для своїх діагнозів — категорія з попередніх досліджень або «Інше». */
function diagnosisCategory(d) {
  var gs = Object.keys(DIAGNOSES);
  for (var i = 0; i < gs.length; i++) if (DIAGNOSES[gs[i]].indexOf(d) !== -1) return gs[i];
  for (var k = studies.length - 1; k >= 0; k--) {
    var ps = studies[k].pathologies || [];
    for (var j = 0; j < ps.length; j++) if (ps[j].diagnosis === d && ps[j].category) return ps[j].category;
  }
  return 'Інше';
}
function hiddenDiagnoses() { return getCustomOptions().diagnosisHidden || []; }
function setHiddenDiagnosis(d, hide) {
  var all = getCustomOptions();
  var h = (all.diagnosisHidden || []).filter(function(x) { return x !== d; });
  if (hide) { h.push(d); all.diagnosis = (all.diagnosis || []).filter(function(x) { return x !== d; }); }
  all.diagnosisHidden = h;
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(all)); } catch (e) {}
}
function deleteDiagnosisFromList(d) {
  uiConfirm('Прибрати «' + d + '» зі списку діагнозів?\nУ вже збережених дослідженнях діагноз залишиться. Повернути його можна, ввівши назву в пошуку й натиснувши «Додати свій діагноз».', 'Видалити діагноз зі списку').then(function(ok) {
    if (!ok) return;
    setHiddenDiagnosis(d, true);
    selectedDiagnoses.delete(d);
    saveDiagnosisDraft();
    renderDiagnosisChips();
    var q = document.getElementById('diagnosisModalSearch');
    renderDiagnosisOptions(q ? q.value : '');
    notify('«' + d + '» прибрано зі списку');
  });
}
function baseDiagnoses() {
  var all = [];
  Object.keys(DIAGNOSES).forEach(function(g) { all = all.concat(DIAGNOSES[g]); });
  return all;
}
/* Довідник + свої діагнози (додані в цьому браузері та ті, що вже є в дослідженнях — з усіх комп'ютерів). */
function allDiagnosisGroups() {
  var base = baseDiagnoses(), own = [];
  var push = function(d) { d = String(d || '').trim(); if (d && base.indexOf(d) === -1 && own.indexOf(d) === -1) own.push(d); };
  (getCustomOptions().diagnosis || []).forEach(push);
  studies.forEach(function(s) { (s.pathologies || []).forEach(function(p) { push(p.diagnosis); }); });
  var hid = hiddenDiagnoses();
  own = own.filter(function(d) { return hid.indexOf(d) === -1; });
  var out = {};
  if (own.length) out[CUSTOM_DX_GROUP] = own.sort(function(a, b) { return a.localeCompare(b, 'uk'); });
  Object.keys(DIAGNOSES).forEach(function(g) {
    var items = DIAGNOSES[g].filter(function(d) { return hid.indexOf(d) === -1; });
    if (items.length) out[g] = items;
  });
  return out;
}
function addCustomDiagnosis(v) {
  v = String(v || '').trim();
  if (!v) return;
  setHiddenDiagnosis(v, false);
  rememberCustom('diagnosis', [v], baseDiagnoses());
  selectedDiagnoses.add(v);
  var s = document.getElementById('diagnosisModalSearch');
  if (s) s.value = '';
  renderDiagnosisOptions('');
  renderDiagnosisChips();
  saveDiagnosisDraft();
}
function saveDiagnosisDraft() {
  try { localStorage.setItem(DX_DRAFT_KEY, JSON.stringify(Array.from(selectedDiagnoses))); } catch (e) {}
}
function loadDiagnosisDraft() {
  try {
    var arr = JSON.parse(localStorage.getItem(DX_DRAFT_KEY) || '[]');
    if (Array.isArray(arr)) arr.forEach(function(d) { selectedDiagnoses.add(d); });
  } catch (e) {}
}
function updateDiagnosisTrigger() {
  var inp = document.getElementById('diagnosisSearch');
  if (!inp) return;
  var n = selectedDiagnoses.size;
  if (n === 0) inp.value = '';
  else if (n === 1) inp.value = Array.from(selectedDiagnoses)[0];
  else inp.value = 'Обрано ' + n + ': ' + Array.from(selectedDiagnoses).join('; ');
  inp.title = Array.from(selectedDiagnoses).join('\n');
}
function renderDiagnosisChips() {
  var box = document.getElementById('dxChips');
  if (!box) return;
  box.innerHTML = '';
  selectedDiagnoses.forEach(function(d) {
    var c = document.createElement('span');
    c.className = 'dx-chip';
    c.textContent = d;
    box.appendChild(c);
  });
}
function openDiagnosisModal() {
  var modal = document.getElementById('diagnosisModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  var s = document.getElementById('diagnosisModalSearch');
  if (s) s.value = '';
  renderDiagnosisOptions('');
  renderDiagnosisChips();
  setTimeout(function() { if (s) s.focus(); }, 0);
}
function closeDiagnosisModal() {
  var modal = document.getElementById('diagnosisModal');
  if (modal) modal.classList.add('hidden');
  updateDiagnosisTrigger();
  saveDiagnosisDraft();
}

function selectStudy(id) {
  selectedStudyId = id;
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
  if (!bodyPartsBuffer.length) { missing.push('Ділянка тіла'); if (bpEl) bpEl.classList.add('invalid'); }
  var c = document.getElementById('contrastInput');
  if (c && !c.value.trim()) { missing.push('Контраст'); c.classList.add('invalid'); }
  return missing;
}
function resetStudyForm(form) {
  form.reset();
  form.querySelectorAll('.invalid').forEach(function(el) { el.classList.remove('invalid'); });
  var cEl = document.getElementById('contrastInput');
  if (cEl) cEl.value = NO_CONTRAST;
  bodyPartsBuffer = [];
  renderBodyPartChips();
}
function setEditMode(id) {
  editingId = id;
  var sec = document.getElementById('study-form-section');
  var idInput = document.getElementById('studyIdInput');
  document.getElementById('studyFormTitle').textContent = id ? 'Редагування дослідження ' + id : 'Нове дослідження';
  document.getElementById('studySubmitBtn').textContent = id ? 'Зберегти зміни' : 'Додати дослідження';
  document.getElementById('cancelEditBtn').classList.toggle('hidden', !id);
  if (sec) sec.classList.toggle('editing', !!id);
  if (idInput) { idInput.readOnly = !!id; idInput.title = id ? 'ID не змінюється' : ''; }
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
            weight: st.weight, sex: st.sex, owner: st.owner, date: st.date };
  Object.keys(v).forEach(function(k) { if (form.elements[k]) form.elements[k].value = v[k] || ''; });
  bodyPartsBuffer = (st.bodyParts || []).slice();
  renderBodyPartChips();
  var cEl = document.getElementById('contrastInput');
  if (cEl) cEl.value = st.withContrast ? (st.contrastType || 'Так') : NO_CONTRAST;
  selectedStudyId = id;
  renderStudiesTable();
  renderDetail();
  document.getElementById('study-form-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (form.elements.patientName) form.elements.patientName.focus();
}
