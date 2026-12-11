/* 📄 Файл протоколу в деталях: показ, прикріплення, відкриття, завантаження (шар view/).
   Зберігання й конвертація файлу — через CTServices.files (js/services/index.js). */
'use strict';

function onServer() { return CTServices.backend() === 'server'; }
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
    blockEl.classList.toggle('ok', hasF && (onServer() ? CTServices.files.state(st.protocolFile) === 'ready' : !!st.protocolFile.docUrl && !st.protocolFile.pendingUpload));
  }
  if (st && st.protocolFile) {
    var f = st.protocolFile;
    var attachedDate = f.attachedAt ? new Date(f.attachedAt).toLocaleString('uk-UA') : '-';
    var fs = onServer() ? CTServices.files.state(f) : '';
    var status = onServer()
      ? (fs === 'ready' ? html`<div class="protocol-file-status ok">✓ На сервері — «Відкрити в браузері» покаже PDF.</div>`
        : fs === 'pending' ? html`<div class="protocol-file-status wait">● Вивантажується на сервер…</div>`
        : fs === 'error' ? html`<div class="protocol-file-status wait">⚠ Не вивантажено: ${f.uploadError}. Прикріпіть файл ще раз.</div>`
        : html`<div class="protocol-file-status wait">● Протокол ще на Google Диску — його перенесення на сервер буде окремим кроком.</div>`)
      : f.docUrl && !f.pendingUpload
      ? html`<div class="protocol-file-status ok">✓ На Google Диску — «Відкрити в браузері»${isPdf(f) ? '' : ', там його можна редагувати'}.</div>`
      : html`<div class="protocol-file-status wait">● Ще не на Google Диску — натисніть «💾 Зберегти» угорі.</div>`;
    setHtml(infoEl, html`<div class="protocol-file-attached"><div><strong>${isPdf(f) ? '📕 ' : '📄 '}${f.name}</strong></div><div class="protocol-file-meta">${f.size ? 'Розмір: ' + formatFileSize(f.size) + ' · ' : ''}Прикріплено: ${attachedDate}</div>${status}</div>`);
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
    setHtml(infoEl, html`<div class="protocol-file-empty">Заключення ще не прикріплено. Натисніть «Прикріпити файл» і виберіть DOCX або PDF.</div>`);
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
    var type = file.type || (ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    var blob = file.type ? file : new File([file], file.name, { type: type });
    var meta = await CTServices.files.store(st.uid, blob);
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
    notify('Файл «' + file.name + '» прикріплено до ' + st.id + (onServer() ? '.' : '. На Google Диск він потрапить після «Зберегти».'));
  } catch (e) { uiAlert('Не вдалося прикріпити файл: ' + e.message); return; }
  if ((ext === 'docx' || ext === 'pdf') && geminiReady() && geminiCfg().auto) analyzeFileForStudy(file, st.id);
}
async function openProtocolFile() {
  var st = currentStudy();
  if (!st || !st.protocolFile) return;
  var f = st.protocolFile;
  if (onServer()) {
    try { CTServices.files.open(st); } catch (e) { uiAlert(e.message); }
    return;
  }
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
    var name, blob;
    var base = String(st.protocolFile.name || st.id).replace(/\.(docx?|pdf|rtf|odt)$/i, '');
    if (asPdf === true && !isPdf(st.protocolFile)) {
      notify('Готую PDF…');
      blob = await CTServices.files.toPdf(st);          // DOCX → PDF (Google Диск або сервер)
      name = base + '.pdf';
    } else {
      var got = await CTServices.files.download(st);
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
  var where = onServer() ? 'На сервері він лишиться в папці дослідження (у «_попередні»).' : 'Після «Зберегти» його буде перенесено в кошик Google Диска.';
  if (!(await uiConfirm('Видалити прикріплений файл «' + st.protocolFile.name + '»? ' + where, 'Видалити', true))) return;
  st.protocolFile = null;
  saveStudies();
  renderDetail();
  renderStudiesTable();
}

