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
  var e = function(v) { return v || '—'; };
  var kv = function(label, val) { return html`<div><span>${label}</span>${val}</div>`; };   // val — текст або html`…`
  var parts = (study.bodyParts || []).length ? html`${study.bodyParts.map(function(b) { return html`<span class="tagc tag-part">${b}</span>`; })}` : '—';
  var contrast = study.withContrast
    ? html`<span class="tagc tag-yes">ТАК · ${study.contrastType || 'вид не вказано'}</span>`
    : html`<span class="tagc tag-no">НІ</span>`;
  var md = modalityDef(study);
  setHtml(document.getElementById('studyDetails'), html`<div class="grp grp-patient"><div class="grp-h">🐾 Пацієнт ${ctPaintBtn('patient')}<span class="id-cell grp-h-id">${studyIdLabel(study)}</span></div><div class="grp-kv">${[
      kv('Кличка', e(study.patientName)), kv('Вид / порода', e(study.species) + ' · ' + e(study.breed)),
      kv('Вік', e(study.age)), kv('Вага', study.weight ? study.weight + ' кг' : '—'), kv('Стать', e(study.sex))]}</div></div>
    <div class="grp grp-owner"><div class="grp-h">👤 Власник і дата ${ctPaintBtn('owner')}</div><div class="grp-kv">${[
      kv('Власник', e(study.owner)), kv('Дата', e(uaDate(study.date))), kv('Лікар', e(study.doctor)),
      kv('Дата заповнення', study.protocolCreated ? fmtDateTimeUa(study.protocolCreated) : '—')]}</div></div>
    <div class="grp grp-study"><div class="grp-h">🩻 Дослідження · ${md.name} ${ctPaintBtn('study')}</div><div class="grp-kv">${kv(md.partsLabel, parts)}${modalityCall(study, 'detailKv', study, kv, contrast) || ''}</div></div>
    ${modalityCall(study, 'detailHtml', study) || ''}${patientHistoryHtml(study)}`);
  var n = (study.pathologies || []).length;
  var dxTitle = document.getElementById('dxGroupTitle');
  if (dxTitle) dxTitle.textContent = '🩺 Діагнози / знахідки · ' + n;
  var ul = document.getElementById('pathologyList');
  setHtml(ul, n > 0 ? html`${study.pathologies.map(function(p, idx) {
    return html`<li><span><span class="dx-code">${p.shortId || ('D-' + (idx + 1))}</span> <strong>${highlight(p.diagnosis || '', searchQuery)}</strong> ${aiTag(p)}${p.location ? html` <span class="dx-meta">· ${highlight(p.location, searchQuery)}</span>` : ''}${p.notes ? html` <span class="dx-meta">· ${highlight(p.notes, searchQuery)}</span>` : ''}</span><button class="danger delete-pathology" data-study-id="${study.id}" data-pathology-id="${p.id}">Видалити</button></li>`;
  })}` : html`<li class="dx-meta">Немає записаних діагнозів</li>`);
  updateProtocolFileUI();
}

function aiTitle(p) {
  var d = p.aiAt ? new Date(p.aiAt) : null;
  return 'Згенеровано Gemini' + (p.aiModel ? ' (' + p.aiModel + ')' : '') + (d && !isNaN(d) ? ', ' + d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
}
function aiTag(p) {   // → html`…`
  return p && p.source === 'gemini' ? html` <span class="ai-tag" title="${aiTitle(p)}">✨ Gemini</span>` : '';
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
