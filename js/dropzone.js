/* 📄 Перетягування протоколу на сторінку.
   Файл, кинутий будь-куди, — новий протокол (як «📄 Додати протокол»). Кинутий на панель деталей обраного
   дослідження — прикріплюється до нього (як «Прикріпити файл»). Інші перетягування (текст, посилання) не чіпаємо. */
'use strict';

(function() {
  var depth = 0, ov = null;
  var hasFiles = function(e) { var t = e.dataTransfer && e.dataTransfer.types; return !!t && Array.prototype.indexOf.call(t, 'Files') !== -1; };
  var modalOpen = function() {
    return Array.prototype.some.call(document.querySelectorAll('.dx-overlay, .ui-dialog, .ms-overlay, [role=dialog]'), function(el) {
      return !el.classList.contains('hidden') && !el.hidden && el.getClientRects().length > 0 && !el.closest('#ctSetup[hidden]');
    });
  };
  var detailTarget = function() {
    var dp = document.getElementById('detail-panel'), st = typeof currentStudy === 'function' ? currentStudy() : null;
    if (!dp || !st || dp.classList.contains('hidden') || !dp.offsetParent) return null;
    return { el: dp, study: st };
  };
  function show() {
    if (ov) return;
    ov = document.createElement('div');
    ov.id = 'dropOverlay';
    setHtml(ov, html`<div class="drop-card"><div class="drop-ico">📄</div><b>Відпустіть, щоб додати протокол</b><span>DOCX або PDF · дані заповняться в «Новому дослідженні»</span></div>`);
    document.body.appendChild(ov);
    var t = detailTarget();
    if (t) {
      t.el.classList.add('drop-attach');
      t.el.setAttribute('data-drop-label', '📎 Відпустіть тут, щоб прикріпити до ' + t.study.id);
    }
  }
  function hide() {
    depth = 0;
    if (ov) { ov.remove(); ov = null; }
    var dp = document.getElementById('detail-panel');
    if (dp) { dp.classList.remove('drop-attach', 'drop-over'); dp.removeAttribute('data-drop-label'); }
  }
  window.addEventListener('dragenter', function(e) {
    if (!hasFiles(e) || modalOpen()) return;
    e.preventDefault();
    depth++;
    show();
  });
  window.addEventListener('dragover', function(e) {
    if (!hasFiles(e) || !ov) return;
    e.preventDefault();
    var t = detailTarget(), over = !!(t && t.el.contains(e.target));
    if (t) t.el.classList.toggle('drop-over', over);
    ov.classList.toggle('dim', over);
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', function(e) {
    if (!ov) return;
    depth = Math.max(0, depth - 1);
    if (!depth || !e.relatedTarget) hide();
  });
  window.addEventListener('drop', function(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();                       // не відкривати файл у вкладці
    var t = detailTarget(), onDetail = !!(t && t.el.contains(e.target));
    hide();
    if (modalOpen()) return;
    var files = Array.prototype.slice.call(e.dataTransfer.files || []);
    if (!files.length) return;
    if (files.length > 1) { uiAlert('Перетягніть, будь ласка, один протокол за раз (перетягнуто файлів: ' + files.length + ').'); return; }
    if (onDetail) attachProtocolFile(files[0]);
    else importProtocol(files[0]);
  });
})();
