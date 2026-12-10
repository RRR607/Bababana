/* Вікно вибору зі списку (порода, контраст, ділянки тіла): один або кілька варіантів, пошук, свій варіант,
   для довідників — ✎ перейменувати / ✕ прибрати. */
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
  setHtml(box, '');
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
      setHtml(act, html`<button type="button" class="ms-act" data-act="rename" title="Перейменувати">✎</button><button type="button" class="ms-act del" data-act="remove" title="Прибрати зі списку">✕</button>`);
      lab.appendChild(act);
    }
    box.appendChild(lab);
  });
  if (!box.children.length) setHtml(box, html`<div class="ms-empty">Нічого не знайдено.</div>`);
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

/* Поля-вибирачі (порода, ділянка, контраст, діагнози): клік, Enter або пробіл відкривають список.
   Обробник тут, а не в атрибутах onclick у розмітці — щоб сторінка працювала із суворою CSP (без вбудованих скриптів). */
document.addEventListener('click', function(e) {
  var el = e.target.closest && e.target.closest('[data-pick]');
  if (el && typeof window[el.dataset.pick] === 'function') window[el.dataset.pick]();
});
document.addEventListener('keydown', function(e) {
  var el = e.target.closest && e.target.closest('[data-pick]');
  if (!el || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  if (typeof window[el.dataset.pick] === 'function') window[el.dataset.pick]();
});
