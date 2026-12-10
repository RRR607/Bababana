/* 🩻 Рентген: тип дослідження «КТ / Рентген», проєкції, опис рентгенограми з шаблонами, заключення.
   Дані в дослідженні: modality: 'xray' (для КТ поля немає), xray: { projections: [...], images: N, description: '...' },
   conclusion — спільне поле з КТ (з нього Gemini пропонує діагнози). */
'use strict';

var filterModality = '';           // '' | 'ct' | 'xray' — перемикач над таблицею (запам'ятовується)
var formModality = 'ct';
var xrayProjBuf = [];
var XRAY_PROJ = ['Права бічна', 'Ліва бічна', 'Вентродорсальна', 'Дорсовентральна', 'Краніокаудальна', 'Медіолатеральна', 'Коса'];

/* Шаблони «норми» за ділянкою — лікар вставляє й правує. Пізніше: редагування в ☰ і спільний аркуш, як довідники. */
var XRAY_TEMPLATES = {
  chest: { title: 'Грудна клітка', text:
    'Трахея звичайного положення і діаметра.\nСерцевий силует не збільшений, контури чіткі.\nЛегеневі поля прозорі, легеневий малюнок не посилений, вогнищевих тіней не виявлено.\n' +
    'Плевральні щілини не розширені, ознак рідини чи газу в плевральній порожнині немає.\nДіафрагма з чіткими контурами.\nКісткові структури без вогнищевих змін.' },
  abdomen: { title: 'Черевна порожнина', text:
    'Серозна деталізація збережена.\nПечінка не виходить за край реберної дуги.\nШлунок звичайного положення.\nПетлі кишечника не розширені, газ розподілений рівномірно.\n' +
    'Нирки звичайного розміру й контурів.\nСечовий міхур помірно наповнений, рентгеноконтрастних конкрементів не виявлено.' },
  spine: { title: 'Хребет', text:
    'Тіла хребців звичайної форми й висоти.\nМіжхребцеві проміжки рівномірні.\nОзнак спондильозу, переломів чи остеолізу не виявлено.\nОцінка хребетного каналу обмежена без контрастування.' },
  limb: { title: 'Кінцівка', text:
    'Кісткова структура однорідна, кортикальний шар не стоншений.\nСуглобові поверхні конгруентні, суглобові щілини не звужені.\n' +
    'Ознак переломів, остеолізу чи періостальної реакції не виявлено.\nМ\'які тканини без особливостей.' },
  pelvis: { title: 'Таз', text:
    'Кульшові западини глибокі, головки стегнових кісток конгруентні.\nКонтури шийок стегнових кісток рівні.\nКрижово-клубові з\'єднання без особливостей.' },
  head: { title: 'Голова', text:
    'Кістки черепа без ознак переломів чи остеолізу.\nАерація носової порожнини симетрична.\nБарабанні пухирі без затемнення, стінки не потовщені.' }
};
function xrayTemplateKey(part) {
  var p = String(part || '').toLowerCase();
  if (/груд/.test(p)) return 'chest';
  if (/черев/.test(p)) return 'abdomen';
  if (/хребет/.test(p)) return 'spine';
  if (/кінців/.test(p)) return 'limb';
  if (/таз/.test(p)) return 'pelvis';
  if (/голов/.test(p)) return 'head';
  return '';
}
function modalityOf(s) { return s && (s.modality === 'xray' || s.modality === 'dysplasia') ? s.modality : 'ct'; }
/* ID у списку завжди з приставкою типу: CT- / RG- / DYS-. Збережений ID не змінюється (синхронізація, файли, Google),
   приставка лише додається при показі, якщо ID її ще не має (напр. «2393» → «CT-2393»; «RG-0002» лишається як є). */
var MOD_PREFIX = { ct: 'CT-', xray: 'RG-', dysplasia: 'DYS-' };
function studyIdLabel(s) {
  var id = String((s && s.id) || '');
  if (!id || /^[A-Za-zА-ЯҐЄІЇа-яґєії]+\s*[-–]/.test(id)) return id;
  return MOD_PREFIX[modalityOf(s)] + id;
}
var MOD_NAMES = { ct: 'КТ', xray: 'рентген', dysplasia: 'дисплазія' };
function modalityBadge(s) {
  var m = modalityOf(s);
  if (m === 'xray') return '<span class="mod-badge mod-xr" title="Рентген">Rg</span>';
  if (m === 'dysplasia') return '<span class="mod-badge mod-dys" title="Обстеження на дисплазію кульшових і ліктьових суглобів">Dys</span>';
  return '<span class="mod-badge mod-ct" title="Комп\'ютерна томографія">CT</span>';
}

/* ── Форма ── */
function setFormModality(m) {
  formModality = m === 'xray' || m === 'dysplasia' ? m : 'ct';
  var form = document.getElementById('newStudyForm');
  if (!form) return;
  form.classList.toggle('is-xray', formModality === 'xray');
  form.classList.toggle('is-dys', formModality === 'dysplasia');
  form.querySelectorAll('.mod-switch button').forEach(function(b) {
    var on = b.dataset.mod === formModality;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  var idIn = document.getElementById('studyIdInput');
  if (idIn) idIn.placeholder = { ct: 'напр. CT-0001', xray: 'напр. RG-0001', dysplasia: 'напр. DYS-0001' }[formModality];
  var t = document.getElementById('studyFormTitle');
  if (t && !editingId) t.textContent = formModality === 'ct' ? 'Нове дослідження' : 'Нове дослідження · ' + MOD_NAMES[formModality];
  if (typeof renderDysForm === 'function') renderDysForm();
  renderXrayProj();
  renderXrayTemplates();
}
function renderXrayProj() {
  var box = document.getElementById('xrProj');
  if (!box) return;
  box.innerHTML = XRAY_PROJ.map(function(p) {
    var on = xrayProjBuf.indexOf(p) !== -1;
    return '<button type="button" class="xr-chip' + (on ? ' on' : '') + '" data-proj="' + escapeHtml(p) + '" aria-pressed="' + on + '">' + escapeHtml(p) + '</button>';
  }).join('');
}
function renderXrayTemplates() {
  var box = document.getElementById('xrTemplates');
  if (!box) return;
  var keys = [];
  (bodyPartsBuffer || []).forEach(function(b) { var k = xrayTemplateKey(b); if (k && keys.indexOf(k) === -1) keys.push(k); });
  var rest = Object.keys(XRAY_TEMPLATES).filter(function(k) { return keys.indexOf(k) === -1; });
  box.innerHTML = '<span class="xr-tpl-label">Вставити шаблон норми:</span>' +
    keys.map(function(k) { return '<button type="button" class="xr-tpl main" data-tpl="' + k + '">＋ ' + XRAY_TEMPLATES[k].title + '</button>'; }).join('') +
    (rest.length ? '<select class="xr-tpl-more" aria-label="Інші шаблони"><option value="">інші…</option>' +
      rest.map(function(k) { return '<option value="' + k + '">' + XRAY_TEMPLATES[k].title + '</option>'; }).join('') + '</select>' : '');
}
function insertXrayTemplate(k) {
  var tpl = XRAY_TEMPLATES[k], ta = document.getElementById('xrDescription');
  if (!tpl || !ta) return;
  var block = tpl.title + ':\n' + tpl.text;
  ta.value = ta.value.trim() ? ta.value.replace(/\s+$/, '') + '\n\n' + block : block;
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  updateXrayCounter();
  saveStudyDraft();
}
function updateXrayCounter() {
  var ta = document.getElementById('xrDescription'), c = document.getElementById('xrCounter');
  if (ta && c) c.textContent = ta.value.trim() ? ta.value.trim().split(/\s+/).length + ' слів' : '';
}
function modalityFormData() {
  if (formModality === 'dysplasia') return Object.assign({ modality: 'dysplasia', xray: null, withContrast: false, contrastType: '' }, dysFormData());
  if (formModality === 'xray') return Object.assign(xrayFormData(), { dysplasia: null });
  return { modality: '', xray: null, dysplasia: null };
}
function xrayFormData() {
  if (formModality !== 'xray') return { modality: '', xray: null };
  var n = parseInt((document.getElementById('xrImages') || {}).value, 10);
  return {
    modality: 'xray',
    withContrast: false, contrastType: '',
    xray: {
      projections: xrayProjBuf.slice(),
      images: n > 0 ? n : null,
      description: ((document.getElementById('xrDescription') || {}).value || '').trim()
    },
    conclusion: ((document.getElementById('xrConclusion') || {}).value || '').trim()
  };
}
function xrayReset() {
  xrayProjBuf = [];
  var ma = document.getElementById('modAuto'); if (ma) ma.hidden = true;
  ['xrImages', 'xrDescription', 'xrConclusion'].forEach(function(id) { var el = document.getElementById(id); if (el) el.value = ''; });
  if (typeof dysReset === 'function') dysReset();
  setFormModality('ct');
  updateXrayCounter();
}
function xrayFill(st) {
  var x = st.xray || {};
  xrayProjBuf = (x.projections || []).slice();
  var set = function(id, v) { var el = document.getElementById(id); if (el) el.value = v == null ? '' : v; };
  set('xrImages', x.images);
  set('xrDescription', x.description);
  set('xrConclusion', modalityOf(st) === 'xray' ? st.conclusion : '');
  if (typeof dysFill === 'function') dysFill(st);
  setFormModality(modalityOf(st));
  updateXrayCounter();
}

/* ── Деталі ── */
function xrayDetailKv(study, kv) {
  if (modalityOf(study) !== 'xray') return '';
  var x = study.xray || {};
  return kv('Проєкції', (x.projections || []).length ? x.projections.map(function(p) { return '<span class="tagc tag-proj">' + escapeHtml(p) + '</span>'; }).join('') : '—') +
    kv('Знімків', x.images ? String(x.images) : '—');
}
function xrayDetailHtml(study) {
  if (modalityOf(study) !== 'xray') return '';
  var x = study.xray || {};
  var para = function(t) { return t ? '<div class="xr-text">' + escapeHtml(t).replace(/\n/g, '<br>') + '</div>' : '<div class="xr-text xr-empty">Ще не заповнено</div>'; };
  return '<div class="grp grp-xray"><div class="grp-h">📝 Опис рентгенограми' +
      '<span class="xr-acts">' +
        '<button type="button" class="small" data-xr="edit">✏️ Редагувати опис</button>' +
        '<button type="button" class="small" data-xr="copy">📋 Копіювати</button>' +
      '</span></div>' +
      '<div class="xr-cols"><div><div class="xr-h">Опис</div>' + para(x.description) + '</div>' +
      '<div><div class="xr-h">Заключення</div>' + para(study.conclusion) +
        (study.conclusion ? '<button type="button" class="small xr-ai" data-xr="ai">✨ Діагнози із заключення (Gemini)</button>' : '') + '</div></div></div>';
}

/* ── Події ── */
document.addEventListener('click', function(e) {
  var t = e.target;
  var sw = t.closest && t.closest('.mod-switch button');
  if (sw) { setFormModality(sw.dataset.mod); saveStudyDraft(); var ma = document.getElementById('modAuto'); if (ma) ma.hidden = true; return; }
  var pr = t.closest && t.closest('#xrProj .xr-chip');
  if (pr) {
    var p = pr.dataset.proj, i = xrayProjBuf.indexOf(p);
    if (i === -1) xrayProjBuf.push(p); else xrayProjBuf.splice(i, 1);
    renderXrayProj();
    saveStudyDraft();
    return;
  }
  var tp = t.closest && t.closest('#xrTemplates .xr-tpl');
  if (tp) { insertXrayTemplate(tp.dataset.tpl); return; }
  var act = t.closest && t.closest('[data-xr]');
  if (act) {
    var st = typeof currentStudy === 'function' ? currentStudy() : null;
    if (!st) return;
    if (act.dataset.xr === 'edit') { startEditStudy(st.id); setTimeout(function() { var d = document.getElementById('xrDescription'); if (d) d.focus(); }, 300); }
    else if (act.dataset.xr === 'copy') {
      var txt = 'Опис:\n' + ((st.xray || {}).description || '') + '\n\nЗаключення:\n' + (st.conclusion || '');
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function() { notify('Опис скопійовано'); }, function() { notify('Не вдалося скопіювати'); });
    } else if (act.dataset.xr === 'ai') {
      if (typeof geminiReady === 'function' && !geminiReady()) { openGeminiSettings(); return; }
      act.disabled = true; act.textContent = '✨ Аналізую…';
      analyzeTextForStudy(st.conclusion, st.id, true).finally(function() { act.disabled = false; act.textContent = '✨ Діагнози із заключення (Gemini)'; });
    }
  }
});
document.addEventListener('change', function(e) {
  if (e.target.classList && e.target.classList.contains('xr-tpl-more') && e.target.value) {
    insertXrayTemplate(e.target.value);
    e.target.value = '';
  }
});
document.addEventListener('input', function(e) { if (e.target.id === 'xrDescription') updateXrayCounter(); });

/* шаблони підлаштовуються під обрані ділянки тіла */
(function() {
  var orig = window.renderBodyPartChips;
  if (typeof orig !== 'function') return;
  window.renderBodyPartChips = function() { var r = orig.apply(this, arguments); renderXrayTemplates(); return r; };
})();
document.addEventListener('DOMContentLoaded', function() { setFormModality('ct'); });

/* ── Розпізнавання типу протоколу при імпорті DOCX/PDF ──
   Рахуємо «голоси» за ключовими словами в тексті й у назві файлу. Перемагає тип із більшою сумою;
   якщо ознак рентгену мало — лишаємо КТ (журнал історично КТ). */
var XR_SIGNS = [
  [/рентгеногра[мф]/i, 3], [/рентген/i, 2], [/\bR[gG]\b|\bRG[-\s]?\d/, 2], [/прое[кц]ці|проєкці/i, 2],
  [/вентродорсальн|дорсовентральн|медіолатеральн|краніокаудальн/i, 1], [/знімк/i, 1]
];
var CT_SIGNS = [
  [/комп[’'ʼ`]?ютерн[Ѐ-ӿ]*\s+томограф/i, 4], [/(?:^|[^Ѐ-ӿA-Za-z])(?:М?СКТ|КТ|CT)(?=$|[^Ѐ-ӿA-Za-z])/, 3], [/томограм|аксіальн|сагітальн|корональн|реконструкц/i, 1],
  [/(?:^|[^A-Za-z])HU(?=$|[^A-Za-z])|хаунсфілд|товщин[Ѐ-ӿ]*\s+зріз/i, 1], [/контрастн[Ѐ-ӿ]*\s+посилен|iohexol|йогексол|омніпак/i, 1]
];
/* Заголовок протоколу (перші два рядки) важить більше: «Протокол КТ…» зі згадкою старих рентгенограм — усе одно КТ. */
var HEAD_XR = /рентген/i, HEAD_CT = /(?:^|[^Ѐ-ӿA-Za-z])(?:М?СКТ|КТ|CT)(?=$|[^Ѐ-ӿA-Za-z])|томограф/i;
function detectModality(lines, fileName) {
  if (typeof isDysplasiaText === 'function' && isDysplasiaText(lines)) return { modality: 'dysplasia', xr: 0, ct: 0, why: ['бланк дисплазії'] };
  var text = (lines || []).join('\n'), xr = 0, ct = 0, why = [];
  XR_SIGNS.forEach(function(s) { var m = s[0].exec(text); if (m) { xr += s[1]; why.push(m[0]); } });
  CT_SIGNS.forEach(function(s) { if (s[0].test(text)) ct += s[1]; });
  var head = (lines || []).slice(0, 2).join('\n');
  if (HEAD_CT.test(head)) ct += 5;
  if (HEAD_XR.test(head)) { xr += 5; why.unshift('заголовок протоколу'); }
  var fn = String(fileName || '');
  if (/^(?:RG|RTG)[-_\s]?\d|рентген/i.test(fn)) { xr += 3; why.push('назва файлу'); }
  if (/^(?:CT|КТ)[-_\s]?\d|томограф/i.test(fn)) ct += 3;
  var isXr = xr >= 3 && xr > ct;
  return { modality: isXr ? 'xray' : 'ct', xr: xr, ct: ct, why: isXr ? why.slice(0, 3) : [] };
}
function detectProjections(text) {
  var t = String(text || '').toLowerCase(), out = [];
  var map = [['Права бічна', /прав[Ѐ-ӿa-z]*\s+(?:бічн|латеральн)/], ['Ліва бічна', /лів[Ѐ-ӿa-z]*\s+(?:бічн|латеральн)/],
             ['Вентродорсальна', /вентродорсальн|\bvd\b/], ['Дорсовентральна', /дорсовентральн|\bdv\b/],
             ['Краніокаудальна', /краніокаудальн/], ['Медіолатеральна', /медіолатеральн/], ['Коса', /кос[Ѐ-ӿa-z]*\s+прое[кц]ці|кос[Ѐ-ӿa-z]*\s+проєкці/]];
  map.forEach(function(m) { if (m[1].test(t)) out.push(m[0]); });
  if (!out.length && /бічн[Ѐ-ӿa-z]*\s+прое[кц]ці|бічн[Ѐ-ӿa-z]*\s+проєкці|латеральн[Ѐ-ӿa-z]*\s+прое[кц]ці/.test(t)) out.push('Права бічна');
  return out;
}
/* Опис — текст між шапкою протоколу і «Висновком/Заключенням». */
function extractXrayDescription(lines) {
  var flat = [];
  (lines || []).forEach(function(l) { String(l).split('\n').forEach(function(x) { x = x.trim(); if (x) flat.push(x); }); });
  var start = -1, end = flat.length;
  for (var i = 0; i < flat.length; i++) {
    if (start < 0 && /^(опис|рентгенологічн[Ѐ-ӿa-z]*\s+картина|на\s+рентгенограм|провівши\s+аналіз)/i.test(flat[i])) start = i;
    if (typeof CONCL_HEAD !== 'undefined' && CONCL_HEAD.test(flat[i])) { end = i; break; }
  }
  if (start < 0) return '';
  var first = flat[start].replace(/^(опис|рентгенологічн[Ѐ-ӿa-z]*\s+картина)\s*[:.\-–]?\s*/i, '');
  return [first].concat(flat.slice(start + 1, end)).filter(Boolean).join('\n').trim();
}
/* Викликається з importProtocol після заповнення форми. */
function applyImportedModality(lines, fileName, conclusion) {
  var d = detectModality(lines, fileName);
  setFormModality(d.modality);
  var badge = document.getElementById('modAuto');
  if (badge) {
    badge.hidden = false;
    badge.textContent = d.modality === 'xray' ? '✓ визначено з протоколу: рентген' : '✓ визначено з протоколу: КТ';
    badge.title = d.why.length ? 'Ознаки: ' + d.why.join(', ') : '';
  }
  if (d.modality !== 'xray') return d;
  var text = (lines || []).join('\n');
  xrayProjBuf = detectProjections(text);
  renderXrayProj();
  var n = /(?:^|[^\d])(\d{1,2})[ \t]+(?:знімк|рентгенограм)/im.exec(text);
  var set = function(id, v) { var el = document.getElementById(id); if (el && v) el.value = v; };
  set('xrImages', n ? n[1] : '');
  set('xrDescription', extractXrayDescription(lines));
  set('xrConclusion', conclusion || '');
  var c = document.getElementById('contrastInput');
  if (c) c.value = NO_CONTRAST;
  updateXrayCounter();
  return d;
}

/* ── Перемикач над таблицею: КТ / Рентген / Усі (з кількістю) ── */
function renderModTabs() {
  var box = document.getElementById('modTabs');
  if (!box) return;
  var sec = document.getElementById('study-list-section');
  if (sec) sec.dataset.mt = filterModality;   // у режимі одного типу зайві колонки ховаються (CSS)
  var n = { ct: 0, xray: 0, dysplasia: 0, '': studies.length };
  studies.forEach(function(s) { n[modalityOf(s)]++; });
  box.querySelectorAll('[data-mt]').forEach(function(b) {
    var on = b.dataset.mt === filterModality;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.querySelector('.mt-n').textContent = n[b.dataset.mt];
  });
}
document.addEventListener('click', function(e) {
  var b = e.target.closest && e.target.closest('#modTabs [data-mt]');
  if (!b) return;
  filterModality = b.dataset.mt;
  try { localStorage.setItem(CT_KEYS.tableModality, filterModality); } catch (x) {}
  renderStudiesTable();
});
(function() {
  try { var v = localStorage.getItem(CT_KEYS.tableModality); if (v === 'ct' || v === 'xray' || v === 'dysplasia' || v === '') filterModality = v; } catch (x) {}
  var orig = window.renderStudiesTable;
  if (typeof orig !== 'function') return;
  window.renderStudiesTable = function() { var r = orig.apply(this, arguments); renderModTabs(); return r; };
})();
/* Якщо щойно додане чи відкрите дослідження іншого типу, ніж показує перемикач, — перемикаємось на його тип, щоб воно не «зникло». */
function ensureModVisible(st) {
  if (!st || !filterModality || modalityOf(st) === filterModality) return;
  filterModality = modalityOf(st);
  try { localStorage.setItem(CT_KEYS.tableModality, filterModality); } catch (x) {}
}
