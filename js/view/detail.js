/* 🔍 Панель деталей обраного дослідження (шар view/). */
'use strict';

function syncLayout() {
  var panel = document.getElementById('detail-panel'), main = document.querySelector('main');
  if (main && panel) main.classList.toggle('no-detail', panel.classList.contains('hidden'));
  var hdr = document.querySelector('.app-header');
  if (hdr) document.documentElement.style.setProperty('--hdr', hdr.offsetHeight + 'px');
}
window.addEventListener('resize', syncLayout);
function renderDetail() {
  try { return renderDetailInner(); } finally { syncLayout(); }
}
function renderDetailInner() {
  var panel = document.getElementById('detail-panel');
  if (!panel) return;
  if (!selectedStudyId) { panel.classList.add('hidden'); return; }
  var study = null;
  for (var i = 0; i < studies.length; i++) if (studies[i].id === selectedStudyId) { study = studies[i]; break; }
  if (!study) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  var e = function(v) { return v ? escapeHtml(v) : '—'; };
  var kv = function(label, val) { return '<div><span>' + label + '</span>' + val + '</div>'; };
  var parts = (study.bodyParts || []).map(function(b) { return '<span class="tagc tag-part">' + escapeHtml(b) + '</span>'; }).join('') || '—';
  var contrast = study.withContrast
    ? '<span class="tagc tag-yes">ТАК · ' + escapeHtml(study.contrastType || 'вид не вказано') + '</span>'
    : '<span class="tagc tag-no">НІ</span>';
  document.getElementById('studyDetails').innerHTML =
    '<div class="grp grp-patient"><div class="grp-h">🐾 Пацієнт <span class="id-cell grp-h-id">' + escapeHtml(studyIdLabel(study)) + '</span></div><div class="grp-kv">' +
      kv('Кличка', e(study.patientName)) + kv('Вид / порода', e(study.species) + ' · ' + e(study.breed)) +
      kv('Вік', e(study.age)) + kv('Вага', study.weight ? escapeHtml(study.weight) + ' кг' : '—') + kv('Стать', e(study.sex)) + '</div></div>' +
    '<div class="grp grp-owner"><div class="grp-h">👤 Власник і дата</div><div class="grp-kv">' +
      kv('Власник', e(study.owner)) + kv('Дата', e(uaDate(study.date))) + kv('Лікар', e(study.doctor)) +
      kv('Дата заповнення', study.protocolCreated ? escapeHtml(fmtDateTimeUa(study.protocolCreated)) : '—') + '</div></div>' +
    '<div class="grp grp-study"><div class="grp-h">🩻 Дослідження · ' + modalityDef(study).name + '</div><div class="grp-kv">' +
      kv(modalityDef(study).partsLabel, parts) +
      (modalityCall(study, 'detailKv', study, kv, contrast) || '') + '</div></div>' +
    (modalityCall(study, 'detailHtml', study) || '') + patientHistoryHtml(study);
  var n = (study.pathologies || []).length;
  var dxTitle = document.getElementById('dxGroupTitle');
  if (dxTitle) dxTitle.textContent = '🩺 Діагнози / знахідки · ' + n;
  var ul = document.getElementById('pathologyList');
  ul.innerHTML = '';
  if (n > 0) {
    study.pathologies.forEach(function(p, idx) {
      var li = document.createElement('li');
      li.innerHTML = '<span><span class="dx-code">' + escapeHtml(p.shortId || ('D-' + (idx + 1))) + '</span> <strong>' + highlight(p.diagnosis || '', searchQuery) + '</strong> ' +
        aiTag(p) +
        (p.location ? ' <span class="dx-meta">· ' + highlight(p.location, searchQuery) + '</span>' : '') +
        (p.notes ? ' <span class="dx-meta">· ' + highlight(p.notes, searchQuery) + '</span>' : '') + '</span>' +
        '<button class="danger delete-pathology" data-study-id="' + escapeHtml(study.id) + '" data-pathology-id="' + escapeHtml(p.id) + '">Видалити</button>';
      ul.appendChild(li);
    });
  } else ul.innerHTML = '<li class="dx-meta">Немає записаних діагнозів</li>';
  updateProtocolFileUI();
}

function aiTitle(p) {
  var d = p.aiAt ? new Date(p.aiAt) : null;
  return 'Згенеровано Gemini' + (p.aiModel ? ' (' + p.aiModel + ')' : '') + (d && !isNaN(d) ? ', ' + d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
}
function aiTag(p) {
  return p && p.source === 'gemini' ? ' <span class="ai-tag" title="' + escapeHtml(aiTitle(p)) + '">✨ Gemini</span>' : '';
}
function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / 1024 / 1024).toFixed(2) + ' МБ';
}
function currentStudy() {
  for (var i = 0; i < studies.length; i++) if (studies[i].id === selectedStudyId) return studies[i];
  return null;
}
