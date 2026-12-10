/* Таблиця досліджень, панель деталей, файл заключення. */
'use strict';

/* Таблиця показується частинами: спершу TABLE_PAGE рядків, далі — «Показати ще». Ліміт скидається,
   коли змінюються пошук, фільтри чи сортування; обране дослідження завжди видно. */
var TABLE_PAGE = 200, tableLimit = TABLE_PAGE, tableSig = '';
function renderStudiesTable() {
  var tbody = document.querySelector('#studiesTable tbody');
  if (!tbody) return;
  var filtered = studies.filter(studyMatchesFilters);
  var sig = [searchQuery, filterPatient, filterSpecies, filterBreed, filterAge, filterOwner, filterBodyPart, filterContrast, filterModality, studySort.key, studySort.dir].join('\u0001');
  if (sig !== tableSig) { tableSig = sig; tableLimit = TABLE_PAGE; }
  if (studySort.key) {
    var k = studySort.key, dir = studySort.dir;
    filtered = filtered.map(function(s, i) { return [s, i]; }).sort(function(a, b) {
      var x = k === 'modality' ? modalityOf(a[0]) : String(a[0][k] || ''), y = k === 'modality' ? modalityOf(b[0]) : String(b[0][k] || '');
      if (k === 'modality' && x === y) {   // у межах типу — свіжіші зверху
        var dx = String(a[0].date || ''), dy = String(b[0].date || '');
        return dx < dy ? 1 : dx > dy ? -1 : a[1] - b[1];
      }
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
  if (rc) {
    rc.textContent = 'Знайдено: ' + filtered.length + ' з ' + studies.length;
    if (filterPatient) {
      var who = studies.filter(function(s) { return patientKeyOf(s) === filterPatient; })[0];
      rc.insertAdjacentHTML('beforeend', ' <span class="patient-filter">🕘 Пацієнт: ' + escapeHtml(who ? [who.patientName, who.species, who.owner].filter(Boolean).join(' · ') : '—') +
        ' <button type="button" class="patient-filter-x" title="Показати всі дослідження">✕</button></span>');
    }
  }
  var tb = document.getElementById('trashBtn');
  if (tb) { tb.textContent = '🗑 Кошик' + (trash.length ? ' · ' + trash.length : ''); tb.classList.toggle('has-trash', trash.length > 0); }
  if (typeof renderStats === 'function') renderStats();
  renderIdGapBanner();
  var dl = document.getElementById('doctorList');
  if (dl) {
    var docs = {};
    studies.forEach(function(s) { if (s.doctor) docs[s.doctor] = 1; });
    var html = Object.keys(docs).sort(function(a, b) { return a.localeCompare(b, 'uk'); }).map(function(d) { return '<option value="' + escapeHtml(d) + '"></option>'; }).join('');
    if (dl.innerHTML !== html) dl.innerHTML = html;
  }
  var pcount = patientCounts();
  var shown = filtered.slice(0, tableLimit), html = [], extra = null;
  // обране дослідження за межами показаних — додаємо його окремим рядком унизу (без перемальовування тисяч рядків)
  if (selectedStudyId && filtered.length > shown.length) {
    for (var si = shown.length; si < filtered.length; si++) if (filtered[si].id === selectedStudyId) { extra = filtered[si]; break; }
  }
  if (extra) shown = shown.concat([extra]);
  shown.forEach(function(study) {
    var pc = (study.pathologies && study.pathologies.length) || 0;
    var bClass = pc === 0 ? 'badge zero' : 'badge';
    var dx;
    if (pc > 0) {
      var lines = study.pathologies.map(function(p) {
        return '<span class="dx-line">' + (p.source === 'gemini' ? '<span class="ai-mini" title="' + escapeHtml(aiTitle(p)) + '">✨</span>' : '') + highlight(p.diagnosis, searchQuery) + '</span>';
      }).join('');
      dx = '<div class="dx-badge-row"><span class="' + bClass + '">' + pc + '</span></div><div class="dx-list">' + lines + '</div>';
    } else dx = '<span class="' + bClass + '">0</span> —';
    var contrast = modalityOf(study) !== 'ct' ? '<span class="dx-meta">—</span>' : study.withContrast
      ? '<span class="badge contrast">+</span> ' + highlight(study.contrastType || 'так', searchQuery)
      : '<span class="badge nocontrast">—</span>';
    var fileIcon = (study.protocolFile ? ' 📎' : '') + (study.xray && study.xray.description ? ' <span title="Є опис рентгенограми">📝</span>' : '');
    html.push('<tr data-id="' + escapeHtml(study.id) + '"' + (study.id === selectedStudyId ? ' class="selected"' : '') + '>' +
      '<td class="id-cell c-id">' + highlight(studyIdLabel(study), searchQuery) + fileIcon + '</td>' +
      '<td class="c-mod">' + modalityBadge(study) + '</td>' +
      '<td class="c-date">' + highlight(uaDate(study.date), searchQuery) + '</td>' +
      '<td class="c-name">' + highlight(study.patientName || '', searchQuery) +
        (pcount[patientKeyOf(study)] > 1 ? ' <span class="name-hist" title="Досліджень цього пацієнта: ' + pcount[patientKeyOf(study)] + '">🕘 ' + pcount[patientKeyOf(study)] + '</span>' : '') +
        (study.tgSent ? ' <span class="name-tg" title="Протокол надіслано в Telegram: ' + (+study.tgSent.n || 1) + ' (останній раз ' + escapeHtml(uaDate(study.tgSent.at)) + ')">📨 ' + (+study.tgSent.n || 1) + '</span>' : '') + '</td>' +
      '<td class="c-species">' + highlight(study.species || '', searchQuery) + '</td>' +
      '<td class="c-breed">' + highlight(study.breed || '', searchQuery) + '</td>' +
      '<td class="c-age">' + highlight(study.age || '', searchQuery) + '</td>' +
      '<td class="c-weight">' + highlight(study.weight || '', searchQuery) + '</td>' +
      '<td class="c-sex">' + highlight(study.sex || '', searchQuery) + '</td>' +
      '<td class="c-owner">' + highlight(study.owner || '', searchQuery) + '</td>' +
      '<td class="c-doctor">' + highlight(study.doctor || '', searchQuery) + '</td>' +
      '<td class="c-parts">' + (modalityOf(study) === 'dysplasia' ? dysCellHtml(study) : '') + ((study.bodyParts || []).length && modalityOf(study) !== 'dysplasia' ? '<div class="cell-lines">' + study.bodyParts.map(function(b) { return '<div>' + highlight(b, searchQuery) + '</div>'; }).join('') + '</div>' : '') + '</td>' +
      '<td class="c-contrast">' + contrast + '</td>' +
      '<td class="dx-cell c-dx">' + dx + '</td>' +
      '<td class="row-btns c-actions"><button class="edit-study" data-id="' + escapeHtml(study.id) + '">Редагувати</button>' +
      '<button class="danger delete-study" data-id="' + escapeHtml(study.id) + '">Видалити</button></td></tr>');
  });
  if (extra) html.splice(html.length - 1, 0, '<tr class="gap-row"><td colspan="15">⋯ обране дослідження (у списку нижче)</td></tr>');
  tbody.innerHTML = html.join('');
  var more = document.getElementById('tableMore');
  if (more) {
    var rest = filtered.length - shown.length + (extra ? 1 : 0);
    more.hidden = rest <= 0;
    more.innerHTML = rest > 0 ? 'Показано ' + (shown.length - (extra ? 1 : 0)) + ' з ' + filtered.length +
      ' <button type="button" class="small" data-more="page">Показати ще ' + Math.min(TABLE_PAGE, rest) + '</button>' +
      (rest > TABLE_PAGE ? ' <button type="button" class="small" data-more="all">Показати всі</button>' : '') : '';
  }
}
document.addEventListener('click', function(e) {
  var b = e.target.closest && e.target.closest('#tableMore [data-more]');
  if (!b) return;
  tableLimit = b.dataset.more === 'all' ? Infinity : tableLimit + TABLE_PAGE;
  renderStudiesTable();
});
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
    '<div class="grp grp-study"><div class="grp-h">🩻 Дослідження · ' + MOD_NAMES[modalityOf(study)] + '</div><div class="grp-kv">' +
      kv(modalityOf(study) === 'dysplasia' ? 'Суглоби' : 'Ділянки тіла', parts) +
      (modalityOf(study) === 'xray' ? xrayDetailKv(study, kv) : modalityOf(study) === 'dysplasia' ? kv('Оцінка', escapeHtml(dysSummary(study) || '—')) : kv('Контраст', contrast)) + '</div></div>' +
    xrayDetailHtml(study) + dysDetailHtml(study) + patientHistoryHtml(study);
  var n = (study.pathologies || []).length;
  var dxTitle = document.getElementById('dxGroupTitle');
  if (dxTitle) dxTitle.textContent = '🩺 Діагнози / знахідки · ' + n;
  var ul = document.getElementById('pathologyList');
  ul.innerHTML = '';
  if (n > 0) {
    study.pathologies.forEach(function(p, idx) {
      var li = document.createElement('li');
      li.innerHTML = '<span><span class="dx-code">' + escapeHtml(p.shortId || ('D-' + (idx + 1))) + '</span> <strong>' + highlight(escapeHtml(p.diagnosis || ''), searchQuery) + '</strong> ' +
        aiTag(p) +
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
    dlBtn.classList.toggle('hidden', isPdf(f));
    var pdfBtn = document.getElementById('downloadPdfBtn');
    if (pdfBtn) pdfBtn.classList.remove('hidden');
    rmBtn.classList.remove('hidden');
    atBtn.textContent = '🔄 Замінити файл';
    var raBtn = document.getElementById('reanalyzeProtocolBtn');
    if (raBtn) raBtn.classList.toggle('hidden', !(window.geminiReady && geminiReady()));
    if (typeof updateTgUI === 'function') updateTgUI();
  } else {
    infoEl.innerHTML = '<div class="protocol-file-empty">Заключення ще не прикріплено. Натисніть «Прикріпити файл» і виберіть DOCX або PDF.</div>';
    opBtn.classList.add('hidden');
    dlBtn.classList.add('hidden');
    var pdfBtn0 = document.getElementById('downloadPdfBtn');
    if (pdfBtn0) pdfBtn0.classList.add('hidden');
    rmBtn.classList.add('hidden');
    atBtn.textContent = '📎 Прикріпити файл';
    var raBtn0 = document.getElementById('reanalyzeProtocolBtn');
    if (raBtn0) raBtn0.classList.add('hidden');
    if (typeof updateTgUI === 'function') updateTgUI();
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
    if ((ext === 'docx' || ext === 'pdf') && (!st.doctor || !st.protocolCreated)) {
      try {
        var pl = await protocolLines(file), sig = parseSignature(pl.lines);
        var doc = sig.doctor || cleanDoctorName(pl.meta.doctor) || pl.meta.doctor, dt = sig.date || pl.meta.created;
        if (!st.doctor && doc) st.doctor = doc;
        if (!st.protocolCreated && dt) st.protocolCreated = dt;
      } catch (e) {}
    }
    if (!saveStudies()) { st.protocolFile = prev; return; }
    renderDetail();
    renderStudiesTable();
    notify('Файл «' + file.name + '» прикріплено до ' + st.id + '. На Google Диск він потрапить після «Зберегти».');
  } catch (e) { uiAlert('Не вдалося прикріпити файл: ' + e.message); return; }
  if ((ext === 'docx' || ext === 'pdf') && geminiReady() && geminiCfg().auto) analyzeFileForStudy(file, st.id);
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
async function downloadProtocolFile(asPdf) {
  var st = currentStudy();
  if (!st || !st.protocolFile) { uiAlert('Файл не прикріплено.'); return; }
  var btn = document.getElementById(asPdf === true ? 'downloadPdfBtn' : 'downloadProtocolBtn');
  if (btn) btn.disabled = true;
  try {
    if (!window.CTSync) throw new Error('модуль синхронізації не завантажено');
    var name, blob;
    var base = String(st.protocolFile.name || st.id).replace(/\.(docx?|pdf|rtf|odt)$/i, '');
    if (asPdf === true && !isPdf(st.protocolFile)) {
      notify('Готую PDF…');
      blob = await window.CTSync.toPdf(st);          // DOCX → PDF через Google Диск
      name = base + '.pdf';
    } else {
      var got = await window.CTSync.downloadBlob(st);
      blob = got.blob;
      name = isPdf(st.protocolFile) ? base + '.pdf' : base + '.docx';
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 2000);
    notify('Збережено у «Завантаження»: ' + name);
  } catch (e) {
    if (e.needLogin && typeof pdfLoginPrompt === 'function') {
      if (btn) btn.disabled = false;
      if (await pdfLoginPrompt('завантажити протокол у PDF', e.noGoogle)) return downloadProtocolFile(asPdf);
    } else uiAlert('Помилка завантаження: ' + e.message);
  }
  finally { if (btn) btn.disabled = false; }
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

/* ── 🕘 Історія пацієнта (у деталях) ─────────────────────────────────────── */
function fmtDateUa(d) { return escapeHtml(uaDate(d) || '—'); }
function patientHistoryHtml(study) {
  var hist = patientHistory(study), maybe = patientMaybeSame(study);
  if (hist.length < 2 && !maybe.length) return '';
  var dkey = function(x) { return String(x || '').trim().toLowerCase(); };
  var h = '<div class="grp grp-history" id="patientHistory"><div class="grp-h">🕘 Історія пацієнта · ' + hist.length + ' ' + plural(hist.length, 'дослідження', 'дослідження', 'досліджень') +
    '<span class="hist-sub">' + escapeHtml([study.patientName, study.species, study.owner].filter(Boolean).join(' · ')) + '</span></div>';
  if (hist.length > 1) {
    var old = hist[hist.length - 1], neu = hist[0], trend = [];
    var span = dateGap(old.date, neu.date);
    if (span) trend.push('Під наглядом <b>' + span + '</b>');
    var w = hist.slice().reverse().map(function(s) { return String(s.weight || '').trim().replace(',', '.'); }).filter(function(x) { return x && !isNaN(+x); });
    if (w.length > 1) trend.push('вага ' + w.slice(0, -1).map(escapeHtml).join(' → ') + ' → <b>' + escapeHtml(w[w.length - 1]) + ' кг</b>');
    var byType = { ct: 0, xray: 0, dysplasia: 0 };
    hist.forEach(function(s) { byType[modalityOf(s)]++; });
    if (byType.xray || byType.dysplasia) trend.push(['ct', 'xray', 'dysplasia'].filter(function(k) { return byType[k]; }).map(function(k) { return MOD_NAMES[k] + ': <b>' + byType[k] + '</b>'; }).join(' · '));
    var nc = hist.filter(function(s) { return s.withContrast; }).length;
    if (byType.ct) trend.push('з контрастом: ' + nc + ' з ' + byType.ct + ' КТ');
    h += '<div class="hist-trend">' + trend.join(' · ') +
      ' <button type="button" class="small hist-filter" data-key="' + escapeHtml(patientKeyOf(study)) + '">🔎 Показати всі в списку</button></div><ul class="hist">';
    hist.forEach(function(s, i) {
      var prev = hist[i + 1];
      var prevDx = prev ? (prev.pathologies || []).map(function(p) { return dkey(p.diagnosis); }) : null;
      var gap = prev ? dateGap(prev.date, s.date) : '';
      var dx = (s.pathologies || []).filter(function(p) { return p && p.diagnosis; }).map(function(p) {
        var isNew = prevDx && prevDx.indexOf(dkey(p.diagnosis)) === -1;
        return '<span' + (isNew ? ' class="new" title="Нове порівняно з попереднім дослідженням">● ' : '>') + escapeHtml(p.diagnosis) + '</span>';
      }).join('');
      h += '<li' + (s === study ? ' class="cur"' : '') + '><div class="h-top">' + modalityBadge(s) + '<span class="h-date">' + fmtDateUa(s.date) + '</span>' +
        (s === study ? '<span class="h-id-cur">' + escapeHtml(studyIdLabel(s)) + '</span><span class="h-cur">поточне</span>'
                     : '<a href="#" class="h-id" data-goto="' + escapeHtml(s.id) + '" title="Відкрити це дослідження">' + escapeHtml(studyIdLabel(s)) + '</a>') +
        '<span class="h-gap">' + (prev ? (gap ? '+' + gap : '') : 'перше') + '</span>' +
        (s.withContrast ? '<span class="h-c">контраст</span>' : '') + '</div>' +
        ((s.bodyParts || []).length ? '<div class="h-parts">' + s.bodyParts.map(escapeHtml).join(' · ') + '</div>' : '') +
        (modalityOf(s) === 'dysplasia' ? '<div class="h-dx">' + dysCellHtml(s) + '</div>' : '<div class="h-dx">' + (dx || '<em>без діагнозів</em>') + '</div>') +
        (s.conclusion ? '<div class="h-concl" title="' + escapeHtml(s.conclusion) + '">' + escapeHtml(s.conclusion.length > 140 ? s.conclusion.slice(0, 140) + '…' : s.conclusion) + '</div>' : '') + '</li>';
    });
    h += '</ul>';
  }
  maybe.forEach(function(s) {
    h += '<div class="hist-maybe">❓ Можливо, та сама тварина: <b>' + escapeHtml(s.patientName || '') + '</b> · ' + escapeHtml(s.owner || '') +
      ' · ' + fmtDateUa(s.date) + ' · <a href="#" class="h-id" data-goto="' + escapeHtml(s.id) + '">' + escapeHtml(studyIdLabel(s)) + '</a>' +
      '<button type="button" class="small hist-yes" data-other="' + escapeHtml(s.id) + '">✓ Так, той самий</button>' +
      '<button type="button" class="small hist-no" data-other="' + escapeHtml(s.id) + '">✗ Ні</button></div>';
  });
  return h + '</div>';
}

/* ── ⚠ Пропущені ID після додавання дослідження ── */
function renderIdGapBanner() {
  var b = document.getElementById('idGapBanner');
  if (!b) return;
  var g = lastIdGap;
  if (g) {
    var ids = {};
    studies.concat(trash).forEach(function(s) { ids[s.id] = 1; });
    var ign = idGapIgnored();
    g.missing = g.missing.filter(function(x) { return !ids[x] && ign.indexOf(x) === -1; });
    if (g.far && ign.indexOf('far:' + g.id) !== -1) g.far = null;
    if (!ids[g.id]) g = lastIdGap = null;
  }
  if (!g || (!g.missing.length && !g.far)) { b.hidden = true; b.innerHTML = ''; return; }
  var msg = g.missing.length
    ? '⚠ Після додавання <b>' + escapeHtml(g.id) + '</b>: серед 10 найближчих досліджень немає ' + plural(g.missing.length, 'номера', 'номерів', 'номерів') + ' <b>' +
      g.missing.map(escapeHtml).join(', ') + '</b>. Можливо, ' + (g.missing.length > 1 ? 'їх' : 'його') + ' пропустили під час внесення.'
    : '⚠ ID <b>' + escapeHtml(g.id) + '</b> далеко від інших (найближчий — <b>' + escapeHtml(g.far) + '</b>). Перевірте, чи немає помилки в номері.';
  b.innerHTML = '<span>' + msg + '</span><span class="idgap-btns">' +
    '<button type="button" class="small idgap-ignore">Не нагадувати про ' + (g.missing.length ? (g.missing.length > 1 ? 'ці номери' : 'цей номер') : 'цей ID') + '</button>' +
    '<button type="button" class="small idgap-close" title="Закрити">✕</button></span>';
  b.hidden = false;
}
document.addEventListener('click', function(e) {
  if (!e.target.closest || !e.target.closest('#idGapBanner')) return;
  if (e.target.closest('.idgap-ignore') && lastIdGap) {
    ignoreIdGaps(lastIdGap.missing.length ? lastIdGap.missing : ['far:' + lastIdGap.id]);
    lastIdGap = null; renderIdGapBanner();
  } else if (e.target.closest('.idgap-close')) { lastIdGap = null; renderIdGapBanner(); }
});
