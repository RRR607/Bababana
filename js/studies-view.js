/* Таблиця досліджень, панель деталей, файл заключення. */
'use strict';

function renderStudiesTable() {
  var tbody = document.querySelector('#studiesTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  var filtered = studies.filter(studyMatchesFilters);
  if (studySort.key) {
    var k = studySort.key, dir = studySort.dir;
    filtered = filtered.map(function(s, i) { return [s, i]; }).sort(function(a, b) {
      var x = String(a[0][k] || ''), y = String(b[0][k] || '');
      if (!x !== !y) return x ? -1 : 1; // порожні — внизу
      var c = k === 'id' ? x.localeCompare(y, 'uk', { numeric: true, sensitivity: 'base' }) : (x < y ? -1 : x > y ? 1 : 0);
      return (c * dir) || (a[1] - b[1]);
    }).map(function(p) { return p[0]; });
  }
  document.querySelectorAll('#studiesTable th.sortable').forEach(function(th) {
    var on = th.dataset.sort === studySort.key;
    th.classList.toggle('sorted', on);
    th.setAttribute('aria-sort', on ? (studySort.dir > 0 ? 'ascending' : 'descending') : 'none');
    th.querySelector('.sort-ind').textContent = on ? (studySort.dir > 0 ? '▲' : '▼') : '↕';
  });
  var rc = document.getElementById('resultCount');
  if (rc) rc.textContent = 'Знайдено: ' + filtered.length + ' з ' + studies.length;
  filtered.forEach(function(study) {
    var tr = document.createElement('tr');
    if (study.id === selectedStudyId) tr.classList.add('selected');
    tr.dataset.id = study.id;
    var pc = (study.pathologies && study.pathologies.length) || 0;
    var bClass = pc === 0 ? 'badge zero' : 'badge';
    var dx;
    if (pc > 0) {
      var lines = study.pathologies.map(function(p) {
        return '<span class="dx-line">' + (p.source === 'gemini' ? '<span class="ai-mini" title="' + escapeHtml(aiTitle(p)) + '">✨</span>' : '') + highlight(p.diagnosis, searchQuery) + '</span>';
      }).join('');
      dx = '<div class="dx-badge-row"><span class="' + bClass + '">' + pc + '</span></div><div class="dx-list">' + lines + '</div>';
    } else dx = '<span class="' + bClass + '">0</span> —';
    var contrast = study.withContrast
      ? '<span class="badge contrast">+</span> ' + highlight(study.contrastType || 'так', searchQuery)
      : '<span class="badge nocontrast">—</span>';
    var fileIcon = study.protocolFile ? ' 📎' : '';
    tr.innerHTML =
      '<td class="id-cell">' + highlight(study.id, searchQuery) + fileIcon + '</td>' +
      '<td>' + highlight(study.date || '', searchQuery) + '</td>' +
      '<td>' + highlight(study.patientName || '', searchQuery) + '</td>' +
      '<td>' + highlight(study.species || '', searchQuery) + '</td>' +
      '<td>' + highlight(study.breed || '', searchQuery) + '</td>' +
      '<td>' + highlight(study.age || '', searchQuery) + '</td>' +
      '<td>' + highlight(study.weight || '', searchQuery) + '</td>' +
      '<td>' + highlight(study.owner || '', searchQuery) + '</td>' +
      '<td>' + highlight((study.bodyParts || []).join(', '), searchQuery) + '</td>' +
      '<td>' + contrast + '</td>' +
      '<td class="dx-cell">' + dx + '</td>' +
      '<td class="row-btns"><button class="edit-study" data-id="' + escapeHtml(study.id) + '">Редагувати</button>' +
      '<button class="danger delete-study" data-id="' + escapeHtml(study.id) + '">Видалити</button></td>';
    tbody.appendChild(tr);
  });
}
var CATEGORY_COLORS = {
  'Голова та ЦНС': ['#cecbf6', '#3c3489'], 'Хребет та спинний мозок': ['#f4c0d1', '#72243e'],
  'Грудна клітка': ['#b5d4f4', '#0c447c'], 'Черевна порожнина': ['#f5c4b3', '#712b13'],
  'Сечостатева система': ['#fac775', '#633806'], 'Опорно-руховий апарат': ['#d3d1c7', '#444441'],
  "М'які тканини": ['#c0dd97', '#27500a'], 'Лімфатична система': ['#9fe1cb', '#085041'],
  'Судини та серце': ['#f7c1c1', '#791f1f'], 'Онкоскринінг': ['#afa9ec', '#26215c'],
  'Загальні / Онкоскринінг': ['#afa9ec', '#26215c'], 'Новоутворення': ['#f0997b', '#4a1b0c'],
  'Метастазування': ['#ed93b1', '#4b1528'], 'Інше': ['#e7eaed', '#3d4650']
};
function categoryTag(cat) {
  var c = CATEGORY_COLORS[cat] || ['#e7eaed', '#3d4650'];
  return '<span class="tagc" style="background:' + c[0] + ';color:' + c[1] + ';margin-left:4px">' + escapeHtml(cat) + '</span>';
}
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
    '<div class="grp grp-patient"><div class="grp-h">🐾 Пацієнт <span class="id-cell" style="margin-left:auto;text-transform:none;letter-spacing:0">' + escapeHtml(study.id) + '</span></div><div class="grp-kv">' +
      kv('Кличка', e(study.patientName)) + kv('Вид / порода', e(study.species) + ' · ' + e(study.breed)) +
      kv('Вік', e(study.age)) + kv('Вага', study.weight ? escapeHtml(study.weight) + ' кг' : '—') + kv('Стать', e(study.sex)) + '</div></div>' +
    '<div class="grp grp-owner"><div class="grp-h">👤 Власник і дата</div><div class="grp-kv">' +
      kv('Власник', e(study.owner)) + kv('Дата', e(study.date)) + '</div></div>' +
    '<div class="grp grp-study"><div class="grp-h">🩻 Дослідження</div><div class="grp-kv">' +
      kv('Ділянки тіла', parts) + kv('Контраст', contrast) + '</div></div>';
  var n = (study.pathologies || []).length;
  var dxTitle = document.getElementById('dxGroupTitle');
  if (dxTitle) dxTitle.textContent = '🩺 Діагнози / знахідки · ' + n;
  var ul = document.getElementById('pathologyList');
  ul.innerHTML = '';
  if (n > 0) {
    study.pathologies.forEach(function(p, idx) {
      var li = document.createElement('li');
      li.innerHTML = '<span><span class="dx-code">' + escapeHtml(p.shortId || ('D-' + (idx + 1))) + '</span> <strong>' + highlight(escapeHtml(p.diagnosis || ''), searchQuery) + '</strong> ' +
        (p.category ? categoryTag(p.category) : '') + aiTag(p) +
        (p.location ? ' <span class="dx-meta">· ' + highlight(escapeHtml(p.location), searchQuery) + '</span>' : '') +
        (p.notes ? ' <span class="dx-meta">· ' + highlight(escapeHtml(p.notes), searchQuery) + '</span>' : '') + '</span>' +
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
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function currentStudy() {
  for (var i = 0; i < studies.length; i++) if (studies[i].id === selectedStudyId) return studies[i];
  return null;
}
function isPdf(f) { return /\.pdf$/i.test(f.name || '') || f.type === 'application/pdf'; }
function updateProtocolFileUI() {
  var st = currentStudy();
  var infoEl = document.getElementById('protocolFileInfo');
  var dlBtn = document.getElementById('downloadProtocolBtn');
  var rmBtn = document.getElementById('removeProtocolBtn');
  var atBtn = document.getElementById('attachProtocolBtn');
  var opBtn = document.getElementById('openProtocolBtn');
  if (!infoEl) return;
  var blockEl = infoEl.closest('.protocol-file-block');
  if (blockEl) {
    var hasF = !!(st && st.protocolFile);
    blockEl.classList.toggle('empty', !hasF);
    blockEl.classList.toggle('ok', hasF && !!st.protocolFile.docUrl && !st.protocolFile.pendingUpload);
  }
  if (st && st.protocolFile) {
    var f = st.protocolFile;
    var attachedDate = f.attachedAt ? new Date(f.attachedAt).toLocaleString('uk-UA') : '-';
    var status = f.docUrl && !f.pendingUpload
      ? '<div class="protocol-file-status ok">✓ На Google Диску — «Відкрити в браузері»' + (isPdf(f) ? '' : ', там його можна редагувати') + '.</div>'
      : '<div class="protocol-file-status wait">● Ще не на Google Диску — натисніть «💾 Зберегти» угорі.</div>';
    infoEl.innerHTML = '<div class="protocol-file-attached">' +
      '<div><strong>' + (isPdf(f) ? '📕 ' : '📄 ') + escapeHtml(f.name) + '</strong></div>' +
      '<div class="protocol-file-meta">' + (f.size ? 'Розмір: ' + formatFileSize(f.size) + ' · ' : '') + 'Прикріплено: ' + attachedDate + '</div>' +
      status + '</div>';
    opBtn.classList.remove('hidden');
    dlBtn.classList.remove('hidden');
    rmBtn.classList.remove('hidden');
    atBtn.textContent = '🔄 Замінити файл';
    var raBtn = document.getElementById('reanalyzeProtocolBtn');
    if (raBtn) raBtn.classList.toggle('hidden', isPdf(f) || !(window.geminiReady && geminiReady()));
  } else {
    infoEl.innerHTML = '<div class="protocol-file-empty">Заключення ще не прикріплено. Натисніть «Прикріпити файл» і виберіть DOCX або PDF.</div>';
    opBtn.classList.add('hidden');
    dlBtn.classList.add('hidden');
    rmBtn.classList.add('hidden');
    atBtn.textContent = '📎 Прикріпити файл';
    var raBtn0 = document.getElementById('reanalyzeProtocolBtn');
    if (raBtn0) raBtn0.classList.add('hidden');
  }
}
var PROTOCOL_EXT = ['docx', 'doc', 'pdf'];
async function attachProtocolFile(file) {
  var st = currentStudy();
  if (!st) { uiAlert('Спочатку оберіть дослідження.'); return; }
  var ext = (file.name.split('.').pop() || '').toLowerCase();
  if (PROTOCOL_EXT.indexOf(ext) === -1) { uiAlert('Можна прикріпити лише DOCX, DOC або PDF. Файл «' + file.name + '» не підходить.'); return; }
  var MAX = 50 * 1024 * 1024;
  if (file.size > MAX) { uiAlert('Файл занадто великий: ' + formatFileSize(file.size) + '. Максимум ' + formatFileSize(MAX) + '.'); return; }
  if (st.protocolFile && !(await uiConfirm('Замінити файл «' + st.protocolFile.name + '» на «' + file.name + '»?', 'Замінити'))) return;
  try {
    if (!window.CTSync) throw new Error('модуль синхронізації не завантажено');
    var type = file.type || (ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    var blob = file.type ? file : new File([file], file.name, { type: type });
    var meta = await window.CTSync.storeFile(st.id, blob);
    var prev = st.protocolFile;
    st.protocolFile = meta;
    if (!saveStudies()) { st.protocolFile = prev; return; }
    renderDetail();
    renderStudiesTable();
    notify('Файл «' + file.name + '» прикріплено до ' + st.id + '. На Google Диск він потрапить після «Зберегти».');
  } catch (e) { uiAlert('Не вдалося прикріпити файл: ' + e.message); return; }
  if (ext === 'docx' && geminiReady() && geminiCfg().auto) analyzeFileForStudy(file, st.id);
}
async function openProtocolFile() {
  var st = currentStudy();
  if (!st || !st.protocolFile) return;
  var f = st.protocolFile;
  if (!f.docUrl || f.pendingUpload) {
    uiAlert('Файл ще не завантажено в Google. Натисніть «💾 Зберегти» угорі — після цього «Відкрити в браузері» відкриє його.');
    return;
  }
  window.open(f.docUrl, '_blank', 'noopener');
  notify('Відкрито в новій вкладці.');
}
async function downloadProtocolFile() {
  var st = currentStudy();
  if (!st || !st.protocolFile) { uiAlert('Файл не прикріплено.'); return; }
  try {
    if (!window.CTSync) throw new Error('модуль синхронізації не завантажено');
    var got = await window.CTSync.downloadBlob(st);
    var name = got.name || (st.id + '.docx');
    var blob = got.blob;
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 2000);
    notify('Збережено у «Завантаження»: ' + name);
  } catch (e) { uiAlert('Помилка завантаження: ' + e.message); }
}
async function removeProtocolFile() {
  var st = currentStudy();
  if (!st || !st.protocolFile) return;
  if (!(await uiConfirm('Видалити прикріплений файл «' + st.protocolFile.name + '»? Після «Зберегти» його буде перенесено в кошик Google Диска.', 'Видалити', true))) return;
  st.protocolFile = null;
  saveStudies();
  renderDetail();
  renderStudiesTable();
}
