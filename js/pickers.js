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
    if (cfg.editable) {
      var act = document.createElement('span');
      act.className = 'ms-acts';
      act.innerHTML = '<button type="button" class="ms-act" data-act="rename" title="Перейменувати">✎</button><button type="button" class="ms-act del" data-act="remove" title="Прибрати зі списку">✕</button>';
      lab.appendChild(act);
    }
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
/* ── Ділянки тіла: список можна редагувати (✎ перейменувати, ✕ прибрати); спільний для ПК через аркуш «Довідники» ──
   Довідник — у index.html (#bodyPartList); зміни лікаря — у getCustomOptions():
   bodyPart (свої), bodyPartRename {стара: нова} (для довідника), bodyPartHidden (прибрані). */
function bodyPartOptions() {
  var c = getCustomOptions(), ren = c.bodyPartRename || {}, hid = (c.bodyPartHidden || []).map(function(x) { return x.toLowerCase(); });
  var seen = {}, out = [];
  listFromDatalist('bodyPartList').map(canonBodyPart).concat((c.bodyPart || []).map(canonBodyPart)).forEach(function(x) {
    x = String(x || '').trim(); var k = x.toLowerCase();
    if (!x || seen[k] || hid.indexOf(k) !== -1) return;
    seen[k] = 1; out.push(x);
  });
  return out;
}
/* Журнал перейменувань: усі, що вели до старої назви, тепер ведуть до нової; повернення до вихідної — скасування. */
function renameInMap(ren, oldName, newName) {
  Object.keys(ren).forEach(function(k) { if (ren[k] === oldName) ren[k] = newName; });
  ren[oldName] = newName;
  delete ren[newName];
  Object.keys(ren).forEach(function(k) { if (ren[k] === k) delete ren[k]; });
}
function dictChanged() {
  if (window.CTDicts) CTDicts.touch();
  dataChanged();   // пошук і фільтри — за новими назвами
  if (typeof renderStats === 'function') renderStats();
}
function saveCustomOptions(all) { try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(all)); } catch (e) {} dictChanged(); }
function bodyPartUsage(name) { return studies.filter(function(s) { return (s.bodyParts || []).indexOf(name) !== -1; }).length; }
function renameBodyPart(oldName, newName, inStudies) {
  var all = getCustomOptions(), base = listFromDatalist('bodyPartList'), ren = all.bodyPartRename || {};
  var fromBase = base.indexOf(oldName) !== -1 || Object.keys(ren).some(function(k) { return ren[k] === oldName && base.indexOf(k) !== -1; });
  renameInMap(ren, oldName, newName);
  all.bodyPart = (all.bodyPart || []).map(function(x) { return x === oldName ? newName : x; });
  if (!fromBase && all.bodyPart.indexOf(newName) === -1) all.bodyPart.push(newName);
  all.bodyPartHidden = (all.bodyPartHidden || []).filter(function(x) { return x.toLowerCase() !== newName.toLowerCase(); });
  all.bodyPartRename = ren;
  saveCustomOptions(all);
  var n = 0;
  if (inStudies) studies.forEach(function(st) {
    var i = (st.bodyParts || []).indexOf(oldName);
    if (i === -1) return;
    st.bodyParts.splice(i, 1);
    if (st.bodyParts.indexOf(newName) === -1) st.bodyParts.splice(i, 0, newName);
    n++;
  });
  if (n) { saveStudies(); renderStudiesTable(); if (typeof renderDetail === 'function') renderDetail(); }
  var bi = bodyPartsBuffer.indexOf(oldName);
  if (bi !== -1) { bodyPartsBuffer[bi] = newName; renderBodyPartChips(); saveStudyDraft(); }
  refreshBodyPartFilter();
  return n;
}
function removeBodyPart(name) {
  var all = getCustomOptions();
  all.bodyPart = (all.bodyPart || []).filter(function(x) { return x !== name; });
  var h = all.bodyPartHidden || [];
  if (h.indexOf(name) === -1) h.push(name);
  all.bodyPartHidden = h;
  saveCustomOptions(all);
  refreshBodyPartFilter();
}
function restoreBodyParts() {
  var all = getCustomOptions(); all.bodyPartHidden = []; saveCustomOptions(all); refreshBodyPartFilter();
}
/* Фільтр «Усі ділянки тіла» у списку — з актуального списку + те, що вже є в дослідженнях. */
function refreshBodyPartFilter() {
  var sel = document.getElementById('bodyPartFilter'); if (!sel) return;
  var names = bodyPartOptions(), seen = {};
  names.forEach(function(x) { seen[x] = 1; });
  studies.forEach(function(s) { (s.bodyParts || []).forEach(function(x) { if (x && !seen[x]) { seen[x] = 1; names.push(x); } }); });
  var cur = sel.value;
  sel.innerHTML = '<option value="">Усі ділянки тіла</option>' + names.map(function(x) { return '<option>' + escapeHtml(x) + '</option>'; }).join('');
  sel.value = names.indexOf(cur) !== -1 ? cur : '';
  if (sel.value !== cur && typeof filterBodyPart !== 'undefined') { filterBodyPart = ''; }
}
window.openBodyPartPicker = function() {
  var base = listFromDatalist('bodyPartList');
  pickerOpenConfig({
    title: 'Оберіть ділянки тіла',
    options: bodyPartOptions(),
    multi: true,
    allowCustom: true,
    editable: {
      rename: function(oldName) {
        var used = bodyPartUsage(oldName);
        var pr = uiDialog({ title: '✎ Перейменувати ділянку тіла', okText: 'Зберегти',
          message: 'Нова назва для «' + oldName + '».',
          fields: [{ label: 'Назва' }].concat(used ? [{ label: 'Замінити й у ' + used + ' ' + plural(used, 'збереженому дослідженні', 'збережених дослідженнях', 'збережених дослідженнях'), type: 'checkbox', checked: true }] : []),
          validate: function(v) {
            var n = v[0].trim();
            if (!n) return 'Введіть назву';
            if (n !== oldName && bodyPartOptions().some(function(x) { return x.toLowerCase() === n.toLowerCase(); })) return 'Така ділянка вже є в списку';
            return '';
          } });
        var ins = document.querySelectorAll('.ui-dialog input');
        if (ins[0]) { ins[0].value = oldName; ins[0].select(); }
        return pr.then(function(r) {
          if (!r.ok) return;
          var nn = r.values[0].trim();
          if (nn === oldName) return;
          var n = renameBodyPart(oldName, nn, used ? !!r.values[1] : false);
          if (picker.selected.has(oldName)) { picker.selected.delete(oldName); picker.selected.add(nn); }
          picker.cfg.options = bodyPartOptions();
          pickerRender();
          notify('«' + oldName + '» → «' + nn + '»' + (n ? ' (змінено в ' + n + ' ' + plural(n, 'дослідженні', 'дослідженнях', 'дослідженнях') + ')' : ''));
        });
      },
      remove: function(name) {
        var used = bodyPartUsage(name);
        return uiConfirm('Прибрати «' + name + '» зі списку ділянок тіла?' + (used ? '\nУ ' + used + ' ' + plural(used, 'збереженому дослідженні', 'збережених дослідженнях', 'збережених дослідженнях') + ' ділянка залишиться.' : '') +
          '\nПовернути можна, ввівши назву в пошуку й натиснувши «Додати свій варіант».', 'Прибрати зі списку').then(function(ok) {
          if (!ok) return;
          removeBodyPart(name);
          picker.selected.delete(name);
          picker.cfg.options = bodyPartOptions();
          pickerRender();
          notify('«' + name + '» прибрано зі списку');
        });
      }
    },
    selected: bodyPartsBuffer.slice(),
    onDone: function(arr) {
      bodyPartsBuffer = arr;
      renderBodyPartChips();
      var all = getCustomOptions();
      all.bodyPartHidden = (all.bodyPartHidden || []).filter(function(x) { return arr.indexOf(x) === -1; });   // знову додану — повертаємо
      saveCustomOptions(all);
      rememberCustom('bodyPart', arr.filter(function(x) { return bodyPartOptions().indexOf(x) === -1; }), base);
      refreshBodyPartFilter();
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
  var list = allDiagnoses();
  var known = list.slice();
  selectedDiagnoses.forEach(function(d) { known.push(d); });
  if (q && !known.some(function(d) { return d.toLowerCase() === f; })) {
    var add = document.createElement('label');
    add.className = 'ms-option custom';
    var acb = document.createElement('input'); acb.type = 'checkbox'; acb.value = q; acb.dataset.custom = '1';
    var asp = document.createElement('span'); asp.textContent = '➕ Додати свій діагноз: «' + q + '»';
    add.appendChild(acb); add.appendChild(asp);
    box.appendChild(add);
  }
  list.filter(function(d) { return !f || d.toLowerCase().indexOf(f) !== -1; }).forEach(function(d) {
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
      var ed = document.createElement('button');
      ed.type = 'button'; ed.className = 'dx-ren'; ed.dataset.dx = d;
      ed.title = 'Перейменувати'; ed.setAttribute('aria-label', 'Перейменувати «' + d + '»');
      ed.textContent = '✎';
      opt.appendChild(ed);
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'dx-del'; del.dataset.dx = d;
      del.title = 'Видалити зі списку'; del.setAttribute('aria-label', 'Видалити «' + d + '» зі списку');
      del.textContent = '✕';
      opt.appendChild(del);
      box.appendChild(opt);
      visible++;
  });
  if (!visible && !box.children.length) box.innerHTML = '<div class="ms-empty">Нічого не знайдено.</div>';
  var msCount = document.getElementById('msCount');
  if (msCount) msCount.textContent = 'Обрано: ' + selectedDiagnoses.size;
}
function hiddenDiagnoses() { return getCustomOptions().diagnosisHidden || []; }
function setHiddenDiagnosis(d, hide) {
  var all = getCustomOptions();
  var h = (all.diagnosisHidden || []).filter(function(x) { return x !== d; });
  if (hide) { h.push(d); all.diagnosis = (all.diagnosis || []).filter(function(x) { return x !== d; }); }
  all.diagnosisHidden = h;
  saveCustomOptions(all);
}
/* ✎ Перейменувати діагноз у списку (за бажанням — і в збережених дослідженнях). */
function renameDiagnosis(oldName, newName, inStudies) {
  var all = getCustomOptions(), ren = all.diagnosisRename || {};
  var fromBase = DIAGNOSIS_LIST.indexOf(oldName) !== -1 || Object.keys(ren).some(function(k) { return ren[k] === oldName && DIAGNOSIS_LIST.indexOf(k) !== -1; });
  renameInMap(ren, oldName, newName);
  all.diagnosisRename = ren;
  all.diagnosis = (all.diagnosis || []).map(function(x) { return x === oldName ? newName : x; });
  if (!fromBase && all.diagnosis.indexOf(newName) === -1) all.diagnosis.push(newName);
  all.diagnosisHidden = (all.diagnosisHidden || []).filter(function(x) { return x.toLowerCase() !== newName.toLowerCase(); });
  saveCustomOptions(all);
  var n = 0;
  if (inStudies) studies.forEach(function(st) {
    var hit = false;
    (st.pathologies || []).forEach(function(p) { if (p && p.diagnosis === oldName) { p.diagnosis = newName; hit = true; } });
    if (hit) n++;
  });
  if (n) { saveStudies(); renderStudiesTable(); if (typeof renderDetail === 'function') renderDetail(); }
  if (selectedDiagnoses.has(oldName)) { selectedDiagnoses.delete(oldName); selectedDiagnoses.add(newName); saveDiagnosisDraft(); renderDiagnosisChips(); }
  return n;
}
function diagnosisUsage(name) { return studies.filter(function(s) { return (s.pathologies || []).some(function(p) { return p && p.diagnosis === name; }); }).length; }
function renameDiagnosisDialog(oldName) {
  var used = diagnosisUsage(oldName);
  var pr = uiDialog({ title: '✎ Перейменувати діагноз', okText: 'Зберегти', message: 'Нова назва для «' + oldName + '».',
    fields: [{ label: 'Назва' }].concat(used ? [{ label: 'Замінити й у ' + used + ' ' + plural(used, 'збереженому дослідженні', 'збережених дослідженнях', 'збережених дослідженнях'), type: 'checkbox', checked: true }] : []),
    validate: function(v) {
      var n = v[0].trim();
      if (!n) return 'Введіть назву';
      if (n !== oldName && allDiagnoses().some(function(x) { return x.toLowerCase() === n.toLowerCase(); })) return 'Такий діагноз уже є в списку';
      return '';
    } });
  var ins = document.querySelectorAll('.ui-dialog input');
  if (ins[0]) { ins[0].value = oldName; ins[0].select(); }
  pr.then(function(r) {
    if (!r.ok) return;
    var nn = r.values[0].trim(); if (nn === oldName) return;
    var n = renameDiagnosis(oldName, nn, used ? !!r.values[1] : false);
    var q = document.getElementById('diagnosisModalSearch');
    renderDiagnosisOptions(q ? q.value : '');
    notify('«' + oldName + '» → «' + nn + '»' + (n ? ' (змінено в ' + n + ' ' + plural(n, 'дослідженні', 'дослідженнях', 'дослідженнях') + ')' : ''));
  });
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
function baseDiagnoses() { return DIAGNOSIS_LIST.slice(); }
/* Увесь список для вибору: довідник + свої (додані в цьому браузері та ті, що вже є в дослідженнях —
   з усіх комп'ютерів), без прихованих ✕. Один список за абеткою, без категорій. */
function allDiagnoses() {
  var seen = {}, out = [], hid = hiddenDiagnoses();
  var push = function(d) {
    d = String(d || '').trim();
    var k = d.toLowerCase();
    if (!d || seen[k] || hid.indexOf(d) !== -1) return;
    seen[k] = 1; out.push(d);
  };
  var cpush = function(d) { push(canonDx(d)); };
  DIAGNOSIS_LIST.forEach(cpush);
  (getCustomOptions().diagnosis || []).forEach(cpush);
  studies.forEach(function(s) { (s.pathologies || []).forEach(function(p) { cpush(p.diagnosis); }); });
  return out.sort(function(a, b) { return a.localeCompare(b, 'uk'); });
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
            weight: st.weight, sex: st.sex, owner: st.owner, date: st.date, doctor: st.doctor, protocolCreated: String(st.protocolCreated || '').slice(0, 10) };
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

/* ── 📄 Список діагнозів у .md для аналізу ─────────────────────────────────
   Довідник, свої, приховані й ті, що трапляються лише в дослідженнях — зі статистикою використання.
   Без кличок, власників, ID та приміток: лише назви діагнозів, вид тварини, локалізація. */
function diagnosesReport() {
  var k = function(x) { return String(x || '').trim().toLowerCase(); };
  var stat = {};
  studies.forEach(function(s) {
    (s.pathologies || []).forEach(function(p) {
      if (!p || !p.diagnosis) return;
      var e = stat[k(p.diagnosis)] || (stat[k(p.diagnosis)] = { name: p.diagnosis, n: 0, ai: 0, sp: {}, loc: {} });
      e.n++;
      if (p.source === 'gemini') e.ai++;
      var sp = s.species || 'вид не вказано';
      e.sp[sp] = (e.sp[sp] || 0) + 1;
      var l = String(p.location || '').trim().toLowerCase();
      if (l) e.loc[l] = (e.loc[l] || 0) + 1;
    });
  });
  var top = function(o, n) {
    return Object.keys(o).sort(function(a, b) { return o[b] - o[a] || a.localeCompare(b, 'uk'); }).slice(0, n)
      .map(function(x) { return x + ' (' + o[x] + ')'; }).join(', ');
  };
  var row = function(name) {
    var e = stat[k(name)];
    if (!e) return '| ' + name + ' | 0 | 0 | | |';
    return '| ' + name + ' | ' + e.n + ' | ' + e.ai + ' | ' + top(e.sp, 4) + ' | ' + top(e.loc, 3) + ' |';
  };
  var head = '| Діагноз | Разів | з них ✨ Gemini | Вид | Часті локалізації |\n|---|---|---|---|---|';
  var hidden = hiddenDiagnoses(), hidK = hidden.map(k);
  var std = DIAGNOSIS_LIST.filter(function(d) { return hidK.indexOf(k(d)) === -1; });
  var stdK = DIAGNOSIS_LIST.map(k);
  var custom = (getCustomOptions().diagnosis || []).filter(function(d) { return stdK.indexOf(k(d)) === -1 && hidK.indexOf(k(d)) === -1; });
  var known = stdK.concat(custom.map(k), hidK);
  var onlyStudies = Object.keys(stat).filter(function(x) { return known.indexOf(x) === -1; }).map(function(x) { return stat[x].name; });
  var byUse = function(a, b) { return ((stat[k(b)] || {}).n || 0) - ((stat[k(a)] || {}).n || 0) || a.localeCompare(b, 'uk'); };
  var used = std.filter(function(d) { return stat[k(d)]; }).sort(byUse);
  var unused = std.filter(function(d) { return !stat[k(d)]; }).sort(function(a, b) { return a.localeCompare(b, 'uk'); });
  var totalDx = 0, totalAi = 0, withDx = 0;
  studies.forEach(function(s) {
    var p = (s.pathologies || []).filter(function(x) { return x && x.diagnosis; });
    if (p.length) withDx++;
    totalDx += p.length;
    totalAi += p.filter(function(x) { return x.source === 'gemini'; }).length;
  });
  var now = new Date(), pad = function(n) { return (n < 10 ? '0' : '') + n; };
  var ver = (document.querySelector('script[src*="js/app.js"]') || { getAttribute: function() { return ''; } }).getAttribute('src').split('v=')[1] || '—';
  var out = ['# Список діагнозів — Журнал КТ', '',
    'Дата: ' + now.toLocaleString('uk-UA') + ' · версія сайту: ' + ver,
    'Досліджень: ' + studies.length + ' (з діагнозами: ' + withDx + ') · записів діагнозів: ' + totalDx + ' (✨ Gemini: ' + totalAi + ')',
    'Клички, власники, ID досліджень і примітки у файл не потрапляють.', '',
    '## Довідник — використовувані (' + used.length + ')', head].concat(used.map(row));
  out.push('', '## Свої діагнози, додані лікарем (' + custom.length + ')', head);
  out = out.concat(custom.slice().sort(byUse).map(row));
  out.push('', '## Трапляються в дослідженнях, але немає в довіднику (' + onlyStudies.length + ')',
    '_Назви, які прийшли від Gemini або з імпорту й не збігаються з довідником — кандидати в синоніми чи нові назви._', head);
  out = out.concat(onlyStudies.sort(byUse).map(row));
  out.push('', '## Довідник — жодного разу не використані (' + unused.length + ')', unused.join('; ') || '—');
  out.push('', '## Приховані лікарем (✕) (' + hidden.length + ')', head);
  out = out.concat(hidden.slice().sort(byUse).map(row));
  out.push('');
  return { name: 'diagnozy-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + '.md',
           text: out.join('\n') };
}
function exportDiagnosesMd() {
  var f = diagnosesReport();
  downloadTextFile(f.name, f.text);
  notify('Список діагнозів збережено: ' + f.name);
}
