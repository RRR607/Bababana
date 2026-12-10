/* Запуск застосунку: обробники подій, оновлення сторінки, помилки сховища. Дії з дослідженнями — у form.js. */
'use strict';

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
        var del = e.target.closest && e.target.closest('.dx-del, .dx-ren');
        if (!del) return;
        e.preventDefault(); e.stopPropagation();
        if (del.classList.contains('dx-ren')) renameDiagnosisDialog(del.dataset.dx);
        else deleteDiagnosisFromList(del.dataset.dx);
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
      okText: 'Змінити', hint: 'Новий пароль діятиме на всіх комп\'ютерах після «Зберегти».',
      validate: function(v) {
        if (!checkPassword(v[0])) return 'Поточний пароль невірний.';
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
    searchQuery = filterSpecies = filterBreed = filterAge = filterOwner = filterBodyPart = filterContrast = '';   // перемикач КТ / Рентген / Усі — окремий вибір, не скидається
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
