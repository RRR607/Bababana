/* Додавання, редагування й видалення досліджень і діагнозів; запуск застосунку. */
'use strict';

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
  if (editingId) {
    var st = null;
    for (var i = 0; i < studies.length; i++) if (studies[i].id === editingId) { st = studies[i]; break; }
    if (!st) { uiAlert('Дослідження ' + editingId + ' більше не існує.'); cancelEditStudy(); return; }
    Object.assign(st, data);
    saveStudies();
    var savedId = editingId;
    setEditMode(null);
    resetStudyForm(form);
    clearStudyDraft();
    setPendingProtocol(null);
    renderBodyPartChips();
    populateBreedFilter();
    selectedStudyId = savedId;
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
  var newStudy = Object.assign({ id: id }, data, { pathologies: [], conclusion: '', protocolFile: null });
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
    fields: [{ label: 'Пароль', type: 'password' }], okText: 'Видалити', danger: true, hint: passwordHint(),
    validate: function(v) { return v[0] === getPassword() ? '' : 'Невірний пароль.'; }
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

function safeCall(fn) {
  try { fn(); } catch (e) { console.error('[init error]', e); }
}

var storeErrorShown = false;
CTStore.onError(function(e) {
  if (storeErrorShown) return;
  storeErrorShown = true;
  var full = e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''));
  uiAlert(full ? 'Не вистачає місця на диску для журналу. Звільніть місце на комп\'ютері й натисніть «Зберегти» ще раз — дані поки що є в пам\'яті сторінки, не закривайте її.'
               : 'Не вдалося записати журнал у сховище браузера: ' + (e && e.message || e) + '. Не закривайте сторінку й спробуйте ще раз.', 'Помилка збереження')
    .then(function() { storeErrorShown = false; });
});
// Зміни з іншої вкладки цього ж браузера
CTStore.onChange(function(keys) {
  if (keys.indexOf('studies') === -1) return;
  loadStudies();
  populateBreedFilter(); renderStudiesTable(); renderDetail();
});

document.addEventListener('DOMContentLoaded', function() {
  CTStore.ready.then(startApp, function(e) { console.error(e); startApp(); });
});
/* Примусове оновлення: дописуємо дані в сховище, оновлюємо в кеші браузера сторінку й усі її скрипти/стилі
   (запити з cache: 'reload' ідуть повз кеш), і перезавантажуємо з міткою в адресі, щоб обійти й кеш GitHub Pages.
   Дані журналу не втрачаються — вони в IndexedDB; після завантаження сайт сам отримає зміни з Google. */
var hardReloading = false;
async function hardReload() {
  if (hardReloading) return;
  hardReloading = true;
  var btn = document.getElementById('hardReloadBtn');
  if (btn) { btn.disabled = true; btn.classList.add('spin'); }
  try { await CTStore.flush(); } catch (e) { console.warn(e); }
  try {
    var base = location.pathname;
    var html = await (await fetch(base, { cache: 'reload' })).text();
    var urls = [];
    html.replace(/<(?:script[^>]+src|link[^>]+href)="([^"]+)"/g, function(_, u) { if (!/^(https?:)?\/\//.test(u)) urls.push(u); });
    await Promise.all(urls.map(function(u) {
      return fetch(new URL(u, location.href).href, { cache: 'reload' }).catch(function() {});
    }));
  } catch (e) { console.warn('Оновлення кешу не вдалося, просто перезавантажую:', e); }
  var q = new URLSearchParams(location.search);
  q.set('r', Date.now().toString(36));
  location.replace(location.pathname + '?' + q.toString() + location.hash);
}
// прибираємо мітку ?r=… з адреси після примусового оновлення
(function() {
  var q = new URLSearchParams(location.search);
  if (!q.has('r')) return;
  q.delete('r');
  var rest = q.toString();
  try { history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash); } catch (e) {}
})();

function startApp() {
  safeCall(loadStudies);
  window.ctStudiesLoaded = true;
  window.dispatchEvent(new Event('ct:studies-loaded'));
  safeCall(populateBreedFilter);
  safeCall(renderStudiesTable);
  safeCall(renderDetail);
  safeCall(restoreStudyDraft);
  safeCall(renderBodyPartChips);

  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}

  var form = document.getElementById('newStudyForm');
  if (form) {
    form.addEventListener('input', saveStudyDraft);
    form.addEventListener('change', saveStudyDraft);
    form.addEventListener('submit', addStudy);
  }

  try {
    var pickerBox = document.getElementById('pickerOptions');
    var pickerSearch = document.getElementById('pickerSearch');
    var pickerModal = document.getElementById('pickerModal');

    if (pickerBox) {
      pickerBox.addEventListener('click', function(e) {
        var act = e.target.closest('.ms-act');
        if (act && picker.cfg && picker.cfg.editable) {
          e.preventDefault(); e.stopPropagation();
          picker.cfg.editable[act.dataset.act](act.closest('.ms-option').dataset.value);
          return;
        }
        var lab = e.target.closest('.ms-option');
        if (!lab) return;
        e.preventDefault();
        pickerChoose(lab.dataset.custom !== undefined ? lab.dataset.custom : lab.dataset.value);
        if (picker.cfg && picker.cfg.multi && lab.dataset.custom !== undefined) {
          if (pickerSearch) pickerSearch.value = '';
          pickerRender();
        }
      });
    }
    if (pickerSearch) {
      pickerSearch.addEventListener('input', pickerRender);
      pickerSearch.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          var first = pickerBox && pickerBox.querySelector('.ms-option');
          if (first) pickerChoose(first.dataset.custom !== undefined ? first.dataset.custom : first.dataset.value);
        }
      });
    }
    var pickerMdBtn = document.getElementById('pickerMdBtn');
    if (pickerMdBtn) pickerMdBtn.addEventListener('click', function() { if (picker.cfg && picker.cfg.editable) picker.cfg.editable.exportMd(); });
    var pickerDoneBtn = document.getElementById('pickerDoneBtn');
    if (pickerDoneBtn) pickerDoneBtn.addEventListener('click', function() { pickerClose(true); });
    var pickerCloseBtn = document.getElementById('pickerCloseBtn');
    if (pickerCloseBtn) pickerCloseBtn.addEventListener('click', function() { pickerClose(false); });
    var pickerClearBtn = document.getElementById('pickerClearBtn');
    if (pickerClearBtn) pickerClearBtn.addEventListener('click', function() {
      picker.selected.clear();
      pickerRender();
      if (picker.cfg && !picker.cfg.multi) pickerClose(true);
    });
    if (pickerModal) {
      pickerModal.addEventListener('mousedown', function(e) {
        if (e.target === pickerModal) pickerClose(picker.cfg && picker.cfg.multi);
      });
    }
  } catch (e) { console.error('picker modal init error:', e); }

  try {
    var chipsContainer = document.getElementById('bodyPartChips');
    if (chipsContainer) {
      chipsContainer.addEventListener('click', function(e) {
        if (e.target.tagName === 'BUTTON') {
          var i = parseInt(e.target.dataset.idx, 10);
          bodyPartsBuffer.splice(i, 1);
          renderBodyPartChips();
          saveStudyDraft();
        }
      });
    }
  } catch (e) { console.error('chips init error:', e); }

  try {
    loadDiagnosisDraft();
    updateDiagnosisTrigger();

    var diagModal = document.getElementById('diagnosisModal');
    var diagOptions = document.getElementById('diagnosisOptions');
    var diagModalSearch = document.getElementById('diagnosisModalSearch');
    document.getElementById('dxExportBtn').addEventListener('click', exportDiagnosesMd);

    if (diagModalSearch) {
      diagModalSearch.addEventListener('input', function() { renderDiagnosisOptions(diagModalSearch.value); });
      diagModalSearch.addEventListener('keydown', function(e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var q = diagModalSearch.value.trim();
        if (!q) return;
        var first = diagOptions && diagOptions.querySelector('.ms-option input');
        if (first && first.dataset.custom) addCustomDiagnosis(q);
        else if (first && !first.checked) first.click();
      });
    }
    if (diagOptions) {
      diagOptions.addEventListener('click', function(e) {
        var del = e.target.closest && e.target.closest('.dx-del');
        if (!del) return;
        e.preventDefault(); e.stopPropagation();
        deleteDiagnosisFromList(del.dataset.dx);
      });
      diagOptions.addEventListener('change', function(e) {
        if (e.target && e.target.type === 'checkbox') {
          var v = e.target.value;
          if (e.target.dataset.custom) { addCustomDiagnosis(v); return; }
          if (e.target.checked) selectedDiagnoses.add(v);
          else selectedDiagnoses.delete(v);
          var l = e.target.closest('.ms-option');
          if (l) l.classList.toggle('selected', e.target.checked);
          var msCount = document.getElementById('msCount');
          if (msCount) msCount.textContent = 'Обрано: ' + selectedDiagnoses.size;
          renderDiagnosisChips();
          saveDiagnosisDraft();
        }
      });
    }
    var dxDoneBtn = document.getElementById('dxDoneBtn');
    if (dxDoneBtn) dxDoneBtn.addEventListener('click', closeDiagnosisModal);
    var dxCloseBtn = document.getElementById('dxCloseBtn');
    if (dxCloseBtn) dxCloseBtn.addEventListener('click', closeDiagnosisModal);
    if (diagModal) {
      diagModal.addEventListener('mousedown', function(e) { if (e.target === diagModal) closeDiagnosisModal(); });
    }
    var msClearBtn = document.getElementById('msClearBtn');
    if (msClearBtn) msClearBtn.addEventListener('click', function() {
      selectedDiagnoses.clear();
      renderDiagnosisOptions(diagModalSearch ? diagModalSearch.value : '');
      renderDiagnosisChips();
      saveDiagnosisDraft();
    });
  } catch (e) { console.error('diagnosis init error:', e); }

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      var pm = document.getElementById('pickerModal');
      if (pm && !pm.classList.contains('hidden')) pickerClose(false);
      var dm = document.getElementById('diagnosisModal');
      if (dm && !dm.classList.contains('hidden')) closeDiagnosisModal();
    }
  });

  var fileInput = document.getElementById('protocolFileInput');
  var attachBtn = document.getElementById('attachProtocolBtn');
  if (attachBtn && fileInput) {
    attachBtn.addEventListener('click', function() {
      if (!selectedStudyId) { uiAlert('Спочатку оберіть дослідження.'); return; }
      fileInput.click(); // заміну підтверджуємо після вибору файлу
    });
    fileInput.addEventListener('change', async function() {
      var f = fileInput.files && fileInput.files[0];
      if (f) await attachProtocolFile(f);
      fileInput.value = '';
    });
  }
  var raBtn = document.getElementById('reanalyzeProtocolBtn');
  if (raBtn) raBtn.addEventListener('click', reanalyzeProtocol);
  var dlBtn = document.getElementById('downloadProtocolBtn');
  if (dlBtn) dlBtn.addEventListener('click', function() { downloadProtocolFile(false); });
  var pdfBtn = document.getElementById('downloadPdfBtn');
  if (pdfBtn) pdfBtn.addEventListener('click', function() { downloadProtocolFile(true); });
  var rmBtn = document.getElementById('removeProtocolBtn');
  if (rmBtn) rmBtn.addEventListener('click', removeProtocolFile);
  var opBtn = document.getElementById('openProtocolBtn');
  if (opBtn) opBtn.addEventListener('click', openProtocolFile);
  var editBtn = document.getElementById('editStudyBtn');
  if (editBtn) editBtn.addEventListener('click', function() { if (selectedStudyId) startEditStudy(selectedStudyId); });
  var delBtn = document.getElementById('deleteStudyBtn');
  if (delBtn) delBtn.addEventListener('click', function() { if (selectedStudyId) deleteStudy(selectedStudyId); });
  var cancelEditBtn = document.getElementById('cancelEditBtn');
  if (cancelEditBtn) cancelEditBtn.addEventListener('click', cancelEditStudy);

  document.querySelectorAll('#studiesTable th.sortable').forEach(function(th) {
    th.title = 'Сортувати';
    th.addEventListener('click', function() { toggleStudySort(th.dataset.sort); });
    th.addEventListener('keydown', function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleStudySort(th.dataset.sort); } });
  });
  var dp = document.getElementById('detail-panel');
  if (dp && window.MutationObserver) new MutationObserver(syncLayout).observe(dp, { attributes: true, attributeFilter: ['class'] });
  syncLayout();
  var hrBtn = document.getElementById('hardReloadBtn');
  if (hrBtn) hrBtn.addEventListener('click', hardReload);
  var igBtn = document.getElementById('idGapsBtn');
  if (igBtn) igBtn.addEventListener('click', openIdGaps);
  var gmBtn = document.getElementById('geminiBtn');
  if (gmBtn) {
    gmBtn.addEventListener('click', function() { if (geminiReady()) openGeminiUsage(); else openGeminiSettings(); });
    updateGeminiBtn();
    setInterval(updateGeminiBtn, 60000); // нова Google-доба / закінчився «відпочинок»
  }
  var impBtn = document.getElementById('importProtocolBtn');
  if (impBtn) {
    var impInput = document.createElement('input');
    impInput.type = 'file'; impInput.id = 'importProtocolInput'; impInput.style.display = 'none';
    impInput.accept = '.docx,.pdf,.doc,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    document.body.appendChild(impInput);
    impBtn.addEventListener('click', function() { impInput.value = ''; impInput.click(); });
    impInput.addEventListener('change', function() { var f = impInput.files[0]; if (f) importProtocol(f); });
  }
  var newPathForm = document.getElementById('newPathologyForm');
  if (newPathForm) newPathForm.addEventListener('submit', addPathologies);

  var chPwdBtn = document.getElementById('changePasswordBtn');
  if (chPwdBtn) chPwdBtn.addEventListener('click', async function() {
    var r = await uiDialog({
      title: 'Змінити пароль',
      message: 'Цей пароль потрібен для видалення досліджень і діагнозів.',
      fields: [{ label: 'Поточний пароль', type: 'password' }, { label: 'Новий пароль', type: 'password' }, { label: 'Повторіть новий пароль', type: 'password' }],
      okText: 'Змінити', hint: passwordHint(),
      validate: function(v) {
        if (v[0] !== getPassword()) return 'Поточний пароль невірний.';
        if (!v[1].trim()) return 'Введіть новий пароль.';
        if (v[1] !== v[2]) return 'Нові паролі не збігаються.';
        return '';
      }
    });
    if (!r.ok) return;
    setPassword(r.values[1]);
    notify('Пароль змінено.');
  });

  var searchInput = document.getElementById('searchInput');
  if (searchInput) searchInput.addEventListener('input', function(e) { searchQuery = e.target.value.trim(); renderStudiesTable(); });
  var speciesF = document.getElementById('speciesFilter');
  if (speciesF) speciesF.addEventListener('change', function(e) { filterSpecies = e.target.value; renderStudiesTable(); });
  var breedF = document.getElementById('breedFilter');
  if (breedF) breedF.addEventListener('change', function(e) { filterBreed = e.target.value; renderStudiesTable(); });
  var ageF = document.getElementById('ageFilter');
  if (ageF) ageF.addEventListener('input', function(e) { filterAge = e.target.value.trim(); renderStudiesTable(); });
  var ownerF = document.getElementById('ownerFilter');
  if (ownerF) ownerF.addEventListener('input', function(e) { filterOwner = e.target.value.trim(); renderStudiesTable(); });
  var bodyPartF = document.getElementById('bodyPartFilter');
  refreshBodyPartFilter();
  if (bodyPartF) bodyPartF.addEventListener('change', function(e) { filterBodyPart = e.target.value; renderStudiesTable(); });
  var contrastF = document.getElementById('contrastFilter');
  if (contrastF) contrastF.addEventListener('change', function(e) { filterContrast = e.target.value; renderStudiesTable(); });

  var trashBtnEl = document.getElementById('trashBtn');
  if (trashBtnEl) trashBtnEl.addEventListener('click', openTrash);
  var resetBtn = document.getElementById('resetFilters');
  if (resetBtn) resetBtn.addEventListener('click', function() {
    filterPatient = '';
    searchQuery = filterSpecies = filterBreed = filterAge = filterOwner = filterBodyPart = filterContrast = '';
    ['searchInput','speciesFilter','breedFilter','ageFilter','ownerFilter','bodyPartFilter','contrastFilter'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.value = '';
    });
    renderStudiesTable();
  });

  // 🕘 Історія пацієнта: перехід до дослідження, «показати всі в списку», «той самий / ні»
  var rcEl = document.getElementById('resultCount');
  if (rcEl) rcEl.addEventListener('click', function(e) {
    if (e.target.closest('.patient-filter-x')) { filterPatient = ''; renderStudiesTable(); }
  });
  var detEl = document.getElementById('studyDetails');
  if (detEl) detEl.addEventListener('click', function(e) {
    var go = e.target.closest('[data-goto]');
    if (go) {
      e.preventDefault();
      selectStudy(go.dataset.goto);
      var row = document.querySelector('#studiesTable tbody tr[data-id="' + CSS.escape(go.dataset.goto) + '"]');
      if (row) row.scrollIntoView({ block: 'nearest' });
      return;
    }
    var f = e.target.closest('.hist-filter');
    if (f) { filterPatient = f.dataset.key; renderStudiesTable(); var t = document.getElementById('studiesTable'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    var y = e.target.closest('.hist-yes');
    if (y) { linkSamePatient(selectedStudyId, y.dataset.other); renderStudiesTable(); renderDetail(); notify('Дослідження ' + y.dataset.other + ' додано до історії пацієнта.'); return; }
    var n = e.target.closest('.hist-no');
    if (n) { rejectSamePatient(selectedStudyId, n.dataset.other); renderDetail(); }
  });

  var tbody = document.querySelector('#studiesTable tbody');
  if (tbody) {
    tbody.addEventListener('click', function(e) {
      var tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      var id = tr.dataset.id;
      if (e.target.closest('.delete-study')) deleteStudy(id);
      else if (e.target.closest('.edit-study')) startEditStudy(id);
      else selectStudy(id);
    });
  }
  var pathList = document.getElementById('pathologyList');
  if (pathList) {
    pathList.addEventListener('click', function(e) {
      if (e.target.classList.contains('delete-pathology')) {
        deletePathology(e.target.dataset.studyId, e.target.dataset.pathologyId);
      }
    });
  }
}

/* ── 🗑 Кошик: список видалених, відновлення, остаточне видалення ─────────── */
/* ☰ → «🔢 Пропущені номери»: усі прогалини в ID по журналу. «Не пропуск» — номер свідомо не використано. */
function openIdGaps() {
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog idgaps-dialog';
  var who = function(s) { return '<b>' + escapeHtml(s.id) + '</b> ' + escapeHtml([s.patientName, s.species].filter(Boolean).join(' · ')) + (trash.indexOf(s) !== -1 ? ' <span class="ig-trash">(у кошику)</span>' : ''); };
  var dd = function(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.date || ''); return m ? m[3] + '.' + m[2] : '—'; };
  var render = function() {
    var r = findIdGaps(), ign = idGapIgnored().filter(function(x) { return x.indexOf('far:') !== 0; });
    var rows = r.gaps.map(function(g, i) {
      var m = g.missing, label = m.length === 1 ? escapeHtml(m[0]) : escapeHtml(m[0]) + '–' + escapeHtml(m[m.length - 1]) + '<em>' + m.length + ' ' + plural(m.length, 'номер', 'номери', 'номерів') + '</em>';
      if (m.length > 1 && +idParts(m[m.length - 1]).n - idParts(m[0]).n + 1 !== m.length) label = m.map(escapeHtml).join(', ') + '<em>' + m.length + ' ' + plural(m.length, 'номер', 'номери', 'номерів') + '</em>';
      return '<tr data-i="' + i + '"><td class="ig-id">' + label + '</td><td class="ig-nb">' + who(g.a) + ' &nbsp;→&nbsp; ' + who(g.b) + '</td><td class="ig-d">' + dd(g.a) + ' → ' + dd(g.b) + '</td>' +
        '<td class="row-btns"><button type="button" class="ig-skip" title="Номер свідомо не використано — більше не показувати">Не пропуск</button></td></tr>';
    }).join('') + r.jumps.map(function(j, i) {
      return '<tr class="ig-jump" data-j="' + i + '"><td>ℹ ' + escapeHtml(j.a.id) + ' → ' + escapeHtml(j.b.id) + '</td><td colspan="2">великий розрив нумерації (' + (j.diff - 1) + ') — не рахується як пропуск (нова серія номерів?)</td>' +
        '<td class="row-btns"><button type="button" class="ig-skipj">Не показувати</button></td></tr>';
    }).join('');
    var ranges = Object.keys(r.ranges).map(function(k) { return r.ranges[k][0] + '–' + r.ranges[k][1]; }).join(', ');
    ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>🔢 Пропущені номери' + (r.count ? ' · ' + r.count : '') + '</h3></div><div class="ui-body">' +
      '<p class="ui-msg">' + (r.count ? 'Номерів, яких немає в журналі (ні серед досліджень, ні в кошику): <b>' + r.count + '</b> у ' + r.gaps.length + ' ' + plural(r.gaps.length, 'місці', 'місцях', 'місцях') + '. Можливо, їх пропустили під час внесення.'
        : '✓ Пропусків немає' + (ranges ? ' — номери ' + escapeHtml(ranges) + ' ідуть підряд.' : '.')) + '</p>' +
      (rows ? '<div class="trash-wrap"><table class="trash-table ig-table"><thead><tr><th>Пропущено</th><th>Між дослідженнями</th><th>Дати</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '') +
      '<p class="ui-hint">«Не пропуск» — номер свідомо не використано: більше не показується (і в попередженні після додавання дослідження).' +
      (ign.length ? ' <a href="#" class="ig-show">Позначено «не пропуск»: ' + ign.length + ' · повернути всі</a>' : '') + '</p>' +
      '</div><div class="ms-footer" style="justify-content:flex-end"><button type="button" class="ig-copy"' + (r.count ? '' : ' disabled') + '>⧉ Скопіювати список</button><button type="button" class="ui-cancel">Закрити</button></div></div>';
    ov._r = r;
  };
  render();
  document.body.appendChild(ov);
  var close = function() { if (ov.parentNode) ov.parentNode.removeChild(ov); document.removeEventListener('keydown', esc); };
  var esc = function(e) { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc);
  ov.addEventListener('click', function(e) {
    if (e.target === ov || e.target.closest('.ui-cancel')) { close(); return; }
    var r = ov._r, tr = e.target.closest('tr');
    if (e.target.closest('.ig-skip')) { ignoreIdGaps(r.gaps[+tr.dataset.i].missing); render(); updateIdGapsMenu(); renderIdGapBanner(); }
    else if (e.target.closest('.ig-skipj')) { ignoreIdGaps([r.jumps[+tr.dataset.j].key]); render(); }
    else if (e.target.closest('.ig-show')) { e.preventDefault(); unignoreIdGaps(idGapIgnored().filter(function(x) { return x.indexOf('far:') !== 0; })); render(); updateIdGapsMenu(); }
    else if (e.target.closest('.ig-copy')) {
      var txt = r.gaps.map(function(g) { return g.missing.join(', '); }).join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function() { notify('Список пропущених номерів скопійовано.'); }, function() { uiAlert(txt); });
    }
  });
}
/* Лічильник на пункті меню. */
function updateIdGapsMenu() {
  var b = document.getElementById('idGapsBtn'); if (!b) return;
  var n = findIdGaps().count, s = b.querySelector('.am-s');
  if (!s) { s = document.createElement('span'); s.className = 'am-s'; b.appendChild(s); }
  s.textContent = n ? '⚠ ' + n : '✓ немає'; s.classList.toggle('warn', !!n); s.classList.toggle('ok', !n);
}

function openTrash() {
  if (purgeTrash()) saveStudies();
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog trash-dialog';
  var render = function() {
    var list = trash.slice().sort(function(a, b) { return String(b.deletedAt).localeCompare(String(a.deletedAt)); });
    var rows = list.map(function(s) {
      var left = trashDaysLeft(s), d = new Date(s.deletedAt);
      return '<tr data-id="' + escapeHtml(s.id) + '"><td class="id-cell">' + escapeHtml(s.id) + '</td><td>' + escapeHtml(uaDate(s.date)) + '</td>' +
        '<td>' + escapeHtml(s.patientName || '') + '</td><td>' + escapeHtml(s.species || '') + '</td><td>' + escapeHtml(s.owner || '') + '</td>' +
        '<td>' + ((s.pathologies || []).length) + '</td>' +
        '<td>' + (isNaN(d) ? '—' : d.toLocaleDateString('uk-UA')) + '<div class="trash-left' + (left <= 3 ? ' soon' : '') + '">ще ' + left + ' ' + plural(left, 'день', 'дні', 'днів') + '</div></td>' +
        '<td class="row-btns"><button type="button" class="tr-restore">↩ Відновити</button><button type="button" class="danger tr-forever">Назавжди</button></td></tr>';
    }).join('');
    ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>🗑 Кошик · ' + list.length + '</h3></div><div class="ui-body">' +
      '<p class="ui-msg">Видалені дослідження зберігаються ' + TRASH_DAYS + ' днів разом із діагнозами й файлом протоколу, потім видаляються остаточно. ' +
      'Відновлення й видалення діють і на інших комп\'ютерах після «💾 Зберегти».</p>' +
      (list.length ? '<div class="trash-wrap"><table class="trash-table"><thead><tr><th>ID</th><th>Дата</th><th>Кличка</th><th>Вид</th><th>Власник</th><th>Діагнозів</th><th>Видалено</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
                   : '<p class="ui-hint">Кошик порожній.</p>') +
      '</div><div class="ms-footer" style="justify-content:flex-end"><button type="button" class="ui-cancel">Закрити</button></div></div>';
  };
  render();
  document.body.appendChild(ov);
  var close = function() { if (ov.parentNode) ov.parentNode.removeChild(ov); };
  ov.addEventListener('click', async function(e) {
    if (e.target === ov || e.target.closest('.ui-cancel')) { close(); return; }
    var tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    var id = tr.dataset.id;
    if (e.target.closest('.tr-restore')) {
      if (findStudyById(id)) { uiAlert('У журналі вже є дослідження з ID «' + id + '». Змініть його ID, а потім відновіть це.'); return; }
      restoreFromTrash(id);
      populateBreedFilter(); renderStudiesTable(); renderDetail(); render();
      notify('Дослідження ' + id + ' відновлено.');
    } else if (e.target.closest('.tr-forever')) {
      if (!await requirePassword('остаточного видалення ' + id)) return;
      deleteForever(id);
      renderStudiesTable(); render();
      notify('Дослідження ' + id + ' видалено назавжди.');
    }
  });
}
