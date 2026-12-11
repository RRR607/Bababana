/* Вікна сайту — один компонент для всіх (кошик, пропущені номери, Telegram, Gemini, Google, підтвердження…).
   Однакова поведінка: Esc і клік поза вікном закривають, фокус усередині вікна (Tab по колу),
   після закриття фокус повертається туди, де був. Вкладені вікна: Esc закриває лише верхнє. */
'use strict';

var uiModalStack = [];
document.addEventListener('keydown', function(e) {
  var top = uiModalStack[uiModalStack.length - 1];
  if (!top) return;
  if (e.key === 'Escape' && top.o.esc !== false) { e.preventDefault(); e.stopPropagation(); top.close(top.o.escValue); return; }
  if (e.key === 'Enter' && top.o.onEnter && !(e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'BUTTON' || e.target.tagName === 'SELECT'))) {
    e.preventDefault(); e.stopPropagation(); top.o.onEnter(); return;
  }
  if (e.key === 'Tab') {   // фокус не виходить за межі вікна
    var f = top.focusables(); if (!f.length) return;
    var i = f.indexOf(document.activeElement);
    if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
  }
}, true);

/* o: { title, body (html`…`), footer (html`…`; кнопка .ui-cancel закриває), cls (клас для оверлею), id, width,
        backdrop (true — клік поза вікном закриває), esc (true), escValue, onEnter, onClose(value), focus (селектор) }
   → { ov, root, body, $(sel), setBody(html), setFooter(html), setTitle(t), close(value) } */
function uiModal(o) {
  o = o || {};
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog' + (o.cls ? ' ' + o.cls : '');
  if (o.id) ov.id = o.id;
  setHtml(ov, html`<div class="dx-modal" role="dialog" aria-modal="true"${o.width ? html` style="width:${o.width}"` : ''}>
    <div class="dx-head"><h3></h3>${o.closeBtn ? html`<button type="button" class="dx-close" aria-label="Закрити">✕</button>` : ''}</div>
    <div class="ui-body"></div><div class="ms-footer"></div></div>`);
  var root = ov.firstChild, body = root.querySelector('.ui-body'), foot = root.querySelector('.ms-footer');
  var prevFocus = document.activeElement, closed = false;
  var m = {
    o: o, ov: ov, root: root, body: body,
    $: function(sel) { return root.querySelector(sel.charAt(0) === '#' || sel.charAt(0) === '.' || sel.charAt(0) === '[' ? sel : '#' + sel); },
    setTitle: function(t) { root.querySelector('h3').textContent = t || 'Журнал КТ'; },
    setBody: function(h) { setHtml(body, h); },
    setFooter: function(h) { setHtml(foot, h || ''); foot.hidden = !h; },
    focusables: function() {
      return Array.prototype.filter.call(root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        function(x) { return !x.disabled && x.offsetParent !== null; });
    },
    close: function(v) {
      if (closed) return; closed = true;
      var i = uiModalStack.indexOf(m); if (i !== -1) uiModalStack.splice(i, 1);
      if (ov.parentNode) ov.parentNode.removeChild(ov);
      if (prevFocus && prevFocus.focus && document.contains(prevFocus)) try { prevFocus.focus({ preventScroll: true }); } catch (e) {}
      if (o.onClose) o.onClose(v);
    },
    isOpen: function() { return !closed; }
  };
  m.setTitle(o.title);
  m.setBody(o.body || '');
  m.setFooter(o.footer || '');
  ov.addEventListener('mousedown', function(e) { if (e.target === ov && o.backdrop !== false) m.close(o.escValue); });
  root.addEventListener('click', function(e) {
    if (e.target.closest('.ui-cancel, .dx-close') && !e.target.closest('[data-keep]')) m.close(o.escValue);
  });
  document.body.appendChild(ov);
  uiModalStack.push(m);
  var first = (o.focus && root.querySelector(o.focus)) || root.querySelector('.ui-body input:not([type=hidden]):not([type=file]), .ui-body select, .ui-body textarea') || root.querySelector('.ui-ok');
  if (!first) { root.setAttribute('tabindex', '-1'); first = root; }   // фокус у вікні, без рамки на кнопці «✕»
  try { first.focus({ preventScroll: true }); } catch (e) {}
  return m;
}

/* Вікно з повідомленням / полями / підтвердженням (повертає Promise<{ok, values}>). */
function uiDialog(o) {
  return new Promise(function(resolve) {
    var fields = (o.fields || []).map(function(f, i) {
      if (f.type === 'checkbox') return html`<label class="field field-check"><input type="checkbox" data-i="${i}"${f.checked ? raw(' checked') : ''}> <span>${f.label}</span></label>`;
      return html`<label class="field"><span>${f.label}</span><input type="${f.type || 'text'}" data-i="${i}" autocomplete="off"></label>`;
    });
    var m, inputs;
    var values = function() { return Array.prototype.map.call(inputs, function(x) { return x.type === 'checkbox' ? x.checked : x.value; }); };
    var finish = function(ok) {
      if (ok && o.validate) {
        var err = o.validate(values());
        if (err && typeof err.then === 'function') {   // перевірка на сервері: чекаємо, кнопку блокуємо
          var btn = m.$('.ui-ok'); btn.disabled = true;
          err.then(function(e2) { btn.disabled = false; if (e2) show(e2); else done(); }, function(e2) { btn.disabled = false; show(e2 && e2.message || 'Помилка перевірки.'); });
          return;
        }
        if (err) { show(err); return; }
      }
      done();
      function done() { result = { ok: ok, values: values() }; m.close(); }
      function show(t) { var e = m.$('.ui-err'); e.textContent = t; e.hidden = false; }
    };
    var result = null;
    m = uiModal({ title: o.title || 'Журнал КТ', cls: o.cls,
      body: html`<p class="ui-msg"></p>${fields}${o.hint ? html`<p class="ui-hint"></p>` : ''}<p class="ui-err" hidden></p>`,
      footer: html`<span></span><span>${o.cancelText === null ? '' : html`<button type="button" class="ui-cancel">${o.cancelText || 'Скасувати'}</button>`}<button type="button" class="ui-ok${o.danger ? ' danger' : ''}">${o.okText || 'OK'}</button></span>`,
      escValue: undefined, backdrop: false,
      onEnter: function() { finish(true); },
      onClose: function() { resolve(result || { ok: o.cancelText === null, values: values() }); } });
    m.$('.ui-msg').textContent = o.message || '';
    if (o.hint) m.$('.ui-hint').textContent = o.hint;
    inputs = m.root.querySelectorAll('.ui-body input');
    (o.fields || []).forEach(function(f, i) {
      if (f.value != null && inputs[i] && f.type !== 'checkbox') { inputs[i].value = f.value; if (f.select) inputs[i].select(); }
    });
    m.$('.ui-ok').addEventListener('click', function() { finish(true); });
  });
}
function uiAlert(message, title) { return uiDialog({ title: title || 'Журнал КТ', message: String(message), cancelText: null }); }
function uiConfirm(message, okText, danger, title) {
  return uiDialog({ title: title || 'Підтвердження', message: message, okText: okText || 'OK', danger: !!danger }).then(function(r) { return r.ok; });
}
/* Коротке повідомлення про успіх (не блокує роботу). */
function notify(message) {
  if (typeof window.ctToast === 'function') window.ctToast(message, 'ok'); else uiAlert(message);
}
