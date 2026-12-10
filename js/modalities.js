/* 🧩 Реєстр типів досліджень (КТ, рентген, дисплазія…).
   Усе, що залежить від типу, описано в одному об'єкті типу; решта коду питає реєстр і не знає про конкретні типи.
   Новий тип (УЗД, МРТ…) = один файл із registerModality({...}) + його блок у формі (клас «<formClass>»-only у CSS).

   Поля опису типу (усі, крім key, необов'язкові):
     key          ключ типу: 'ct' | 'xray' | 'dysplasia' | …
     stored       значення поля study.modality у даних (КТ історично — '' або поле відсутнє)
     dataKey      поле з даними цього типу в дослідженні ('xray', 'dysplasia'); інші типи його обнуляють
     prefix       приставка ID у списку: 'CT-'
     name         у тексті з малої: 'рентген'      title  — з великої (статистика, аркуш Google): 'Рентген'
     switchLabel  кнопка у формі        tabLabel — вкладка над таблицею
     badge, badgeCls, badgeTitle        позначка в таблиці й історії
     formClass    клас форми, коли обрано цей тип (CSS показує блоки «.<…>-only»)
     contrast     true — є поле «Контраст» (колонка, фільтр, статистика контрасту)
     ownParts     true — ділянки тіла тип заповнює сам (поле «Ділянки тіла» у формі сховане)
     partsLabel   підпис «Ділянки тіла» в деталях
     Хуки (this — опис типу):
       validate(form, missing)    додати повідомлення про незаповнене
       formData()                 поля дослідження з форми
       reset() / fill(st)         очистити / заповнити свою частину форми (викликаються для ВСІХ типів)
       onSwitch()                 форму щойно перемкнуто (будь-який тип) — перемалювати свій блок
       onPartsChanged()           у формі змінено ділянки тіла
       draftGet() / draftSet(v)   своя частина чернетки форми
       searchText(s)              додатковий текст для пошуку
       summary(s)                 короткий підсумок (аркуш Google, оцінка в деталях)
       sheetText(s)               остання колонка аркуша «Дослідження»
       partsCell(s)               HTML клітинки «Ділянки тіла» (замість списку ділянок)
       detailKv(s, kv, contrast)  рядки блоку «Дослідження» в деталях
       detailHtml(s)              окремий блок у деталях
       historyDx(s)               HTML замість діагнозів в історії пацієнта
       normalize(s, note)         привести свої дані до поточного формату (js/model/schema.js); нічого не видаляти
       claimImport(lines, isDocx) true — файл, що імпортується, — бланк саме цього типу
       applyImport(file, lines)   заповнити форму з такого бланка (async)
       importNote                 текст сповіщення після імпорту протоколу */
'use strict';

var MODALITIES = {}, MODALITY_ORDER = [], MOD_DEFAULT = 'ct';
var filterModality = '';   // '' — усі типи; інакше ключ типу (перемикач над таблицею, запам'ятовується)
var formModality = MOD_DEFAULT;

function registerModality(def) {
  var d = Object.assign({
    stored: def.key, dataKey: '', prefix: '', name: def.key, title: def.key, switchLabel: def.key, tabLabel: def.key,
    badge: def.key, badgeCls: '', badgeTitle: '', formClass: '', contrast: false, ownParts: false, partsLabel: 'Ділянки тіла', importNote: ''
  }, def);
  if (!MODALITIES[d.key]) MODALITY_ORDER.push(d.key);
  MODALITIES[d.key] = d;
  renderModalityControls();
  return d;
}
function modalityOf(s) { var m = s && s.modality; return m && MODALITIES[m] ? m : MOD_DEFAULT; }
function modalityDef(x) { return MODALITIES[typeof x === 'string' ? x : modalityOf(x)] || MODALITIES[MOD_DEFAULT]; }
function modalityList() { return MODALITY_ORDER.map(function(k) { return MODALITIES[k]; }); }
/* Виклик хука типу: modalityCall(study або ключ, 'хук', аргументи…) — undefined, якщо хука немає. */
function modalityCall(x, hook) {
  var d = modalityDef(x), f = d[hook];
  return typeof f === 'function' ? f.apply(d, Array.prototype.slice.call(arguments, 2)) : undefined;
}
/* Виклик хука в усіх типах (reset, fill, onSwitch). */
function modalityEach(hook) {
  var args = Array.prototype.slice.call(arguments, 1);
  modalityList().forEach(function(d) { if (typeof d[hook] === 'function') d[hook].apply(d, args); });
}

/* ID у списку завжди з приставкою типу: CT- / RG- / DYS-. Збережений ID не змінюється (синхронізація, файли, Google),
   приставка лише додається при показі, якщо ID її ще не має (напр. «2393» → «CT-2393»; «RG-0002» лишається як є). */
function studyIdLabel(s) {
  var id = String((s && s.id) || '');
  if (!id || /^[A-Za-zА-ЯҐЄІЇа-яґєії]+\s*[-–]/.test(id)) return id;
  return modalityDef(s).prefix + id;
}
function modalityBadge(s) {
  var d = modalityDef(s);
  return '<span class="mod-badge ' + d.badgeCls + '" title="' + escapeHtml(d.badgeTitle || d.title) + '">' + escapeHtml(d.badge) + '</span>';
}

/* Кнопки «тип» у формі й вкладки над таблицею будуються з реєстру. */
function renderModalityControls() {
  var sw = document.querySelector('#newStudyForm .mod-switch');
  if (sw) sw.innerHTML = modalityList().map(function(d) {
    var on = d.key === formModality;
    return '<button type="button" data-mod="' + d.key + '" class="' + (on ? 'on' : '') + '" aria-pressed="' + on + '">' + escapeHtml(d.switchLabel) + '</button>';
  }).join('');
  var tabs = document.getElementById('modTabs');
  if (tabs) tabs.innerHTML = modalityList().map(function(d) {
    return '<button type="button" role="tab" data-mt="' + d.key + '">' + escapeHtml(d.tabLabel) + ' <span class="mt-n"></span></button>';
  }).join('') + '<button type="button" role="tab" data-mt="">Усі <span class="mt-n"></span></button>';
  if (typeof studies !== 'undefined' && typeof renderModTabs === 'function') renderModTabs();
}

/* ── Форма ── */
function setFormModality(m) {
  formModality = MODALITIES[m] ? m : MOD_DEFAULT;
  var d = modalityDef(formModality), form = document.getElementById('newStudyForm');
  if (!form) return;
  modalityList().forEach(function(o) { if (o.formClass) form.classList.toggle(o.formClass, o === d); });
  form.classList.toggle('no-contrast', !d.contrast);
  form.classList.toggle('own-parts', !!d.ownParts);
  form.dataset.mod = d.key;
  form.querySelectorAll('.mod-switch button').forEach(function(b) {
    var on = b.dataset.mod === formModality;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  var idIn = document.getElementById('studyIdInput');
  if (idIn) idIn.placeholder = 'напр. ' + d.prefix + '0001';
  var t = document.getElementById('studyFormTitle');
  if (t && !editingId) t.textContent = formModality === MOD_DEFAULT ? 'Нове дослідження' : 'Нове дослідження · ' + d.name;
  modalityEach('onSwitch');
}
/* Поля дослідження, що залежать від типу: modality, дані свого типу, обнулені дані інших типів. */
function modalityFormData() {
  var d = modalityDef(formModality), out = { modality: d.stored };
  modalityList().forEach(function(o) { if (o.dataKey) out[o.dataKey] = null; });
  if (!d.contrast) { out.withContrast = false; out.contrastType = ''; }
  return Object.assign(out, modalityCall(d.key, 'formData') || {});
}
function modalityValidate(form, missing) { modalityCall(formModality, 'validate', form, missing); }
function modalityFormReset() {
  var ma = document.getElementById('modAuto'); if (ma) ma.hidden = true;
  modalityEach('reset');
  setFormModality(MOD_DEFAULT);
}
function modalityFormFill(st) {
  modalityEach('fill', st);
  setFormModality(modalityOf(st));
}
function modalityDraftGet() {
  var out = {};
  modalityList().forEach(function(d) { if (typeof d.draftGet === 'function') out[d.key] = d.draftGet(); });
  return out;
}
function modalityDraftSet(parts) {
  modalityList().forEach(function(d) { if (typeof d.draftSet === 'function' && parts && parts[d.key] !== undefined) d.draftSet(parts[d.key]); });
}
document.addEventListener('click', function(e) {
  var sw = e.target.closest && e.target.closest('#newStudyForm .mod-switch button');
  if (!sw) return;
  setFormModality(sw.dataset.mod);
  saveStudyDraft();
  var ma = document.getElementById('modAuto'); if (ma) ma.hidden = true;
});

/* ── Перемикач над таблицею (з кількістю) ── */
function renderModTabs() {
  var box = document.getElementById('modTabs');
  if (!box) return;
  var sec = document.getElementById('study-list-section');
  if (sec) {
    sec.dataset.mt = filterModality;   // у режимі одного типу колонка «Тип» схована (CSS)
    sec.classList.toggle('no-contrast', !!filterModality && !modalityDef(filterModality).contrast);
  }
  var n = { '': studies.length };
  modalityList().forEach(function(d) { n[d.key] = 0; });
  studies.forEach(function(s) { n[modalityOf(s)]++; });
  box.querySelectorAll('[data-mt]').forEach(function(b) {
    var on = b.dataset.mt === filterModality;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.querySelector('.mt-n').textContent = n[b.dataset.mt] || 0;
  });
}
function setFilterModality(m) {
  filterModality = m && MODALITIES[m] ? m : '';
  try { localStorage.setItem(CT_KEYS.tableModality, filterModality); } catch (x) {}
}
document.addEventListener('click', function(e) {
  var b = e.target.closest && e.target.closest('#modTabs [data-mt]');
  if (!b) return;
  setFilterModality(b.dataset.mt);
  renderStudiesTable();
});
/* Якщо щойно додане чи відкрите дослідження іншого типу, ніж показує перемикач, — перемикаємось на його тип, щоб воно не «зникло». */
function ensureModVisible(st) {
  if (!st || !filterModality || modalityOf(st) === filterModality) return;
  setFilterModality(modalityOf(st));
}
try { filterModality = localStorage.getItem(CT_KEYS.tableModality) || ''; } catch (x) {}
/* Коли всі типи вже зареєстровані: невідомий збережений тип (напр. з новішої версії) → «Усі». */
document.addEventListener('DOMContentLoaded', function() {
  if (filterModality && !MODALITIES[filterModality]) filterModality = '';
  setFormModality(formModality);
});

/* ── КТ — базовий тип ── */
registerModality({
  key: 'ct', stored: '', prefix: 'CT-', name: 'КТ', title: 'КТ', switchLabel: 'КТ', tabLabel: 'CT',
  badge: 'CT', badgeCls: 'mod-ct', badgeTitle: 'Комп\'ютерна томографія', contrast: true, importNote: 'Протокол КТ',
  validate: function(form, missing) {
    var c = document.getElementById('contrastInput');
    if (c && !c.value.trim()) { missing.push('Контраст'); c.classList.add('invalid'); }
  },
  searchText: function() { return 'кт'; },
  detailKv: function(s, kv, contrast) { return kv('Контраст', contrast); }
});
