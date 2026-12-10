/* Діагнози: вікно вибору (пошук, свій діагноз, ✎ перейменувати, ✕ прибрати), чернетка, список у .md. */
'use strict';

window.openDiagnosisPicker = function() {
  openDiagnosisModal();
};

function renderDiagnosisOptions(filter) {
  filter = filter || '';
  var box = document.getElementById('diagnosisOptions');
  if (!box) return;
  box.innerHTML = '';
  var q = filter.trim(), f = q.toLowerCase();
  var visible = 0;
  var list = allDiagnoses();
  var known = list.slice();
  selectedDiagnoses.forEach(function(d) { known.push(d); });
  if (q && !known.some(function(d) { return d.toLowerCase() === f; })) {
    var add = document.createElement('label');
    add.className = 'ms-option custom';
    var acb = document.createElement('input'); acb.type = 'checkbox'; acb.value = q; acb.dataset.custom = '1';
    var asp = document.createElement('span'); asp.textContent = '➕ Додати свій діагноз: «' + q + '»';
    add.appendChild(acb); add.appendChild(asp);
    box.appendChild(add);
  }
  list.filter(function(d) { return !f || d.toLowerCase().indexOf(f) !== -1; }).forEach(function(d) {
      var opt = document.createElement('label');
      opt.className = 'ms-option' + (selectedDiagnoses.has(d) ? ' selected' : '');
      opt.dataset.value = d;
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = d;
      cb.checked = selectedDiagnoses.has(d);
      var sp = document.createElement('span');
      sp.textContent = d;
      opt.appendChild(cb);
      opt.appendChild(sp);
      var ed = document.createElement('button');
      ed.type = 'button'; ed.className = 'dx-ren'; ed.dataset.dx = d;
      ed.title = 'Перейменувати'; ed.setAttribute('aria-label', 'Перейменувати «' + d + '»');
      ed.textContent = '✎';
      opt.appendChild(ed);
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'dx-del'; del.dataset.dx = d;
      del.title = 'Видалити зі списку'; del.setAttribute('aria-label', 'Видалити «' + d + '» зі списку');
      del.textContent = '✕';
      opt.appendChild(del);
      box.appendChild(opt);
      visible++;
  });
  if (!visible && !box.children.length) box.innerHTML = '<div class="ms-empty">Нічого не знайдено.</div>';
  var msCount = document.getElementById('msCount');
  if (msCount) msCount.textContent = 'Обрано: ' + selectedDiagnoses.size;
}
function hiddenDiagnoses() { return getCustomOptions().diagnosisHidden || []; }
function setHiddenDiagnosis(d, hide) {
  var all = getCustomOptions();
  var h = (all.diagnosisHidden || []).filter(function(x) { return x !== d; });
  if (hide) { h.push(d); all.diagnosis = (all.diagnosis || []).filter(function(x) { return x !== d; }); }
  all.diagnosisHidden = h;
  saveCustomOptions(all);
}
/* ✎ Перейменувати діагноз у списку (за бажанням — і в збережених дослідженнях). */
function renameDiagnosis(oldName, newName, inStudies) {
  var all = getCustomOptions(), ren = all.diagnosisRename || {};
  var fromBase = DIAGNOSIS_LIST.indexOf(oldName) !== -1 || Object.keys(ren).some(function(k) { return ren[k] === oldName && DIAGNOSIS_LIST.indexOf(k) !== -1; });
  renameInMap(ren, oldName, newName);
  all.diagnosisRename = ren;
  all.diagnosis = (all.diagnosis || []).map(function(x) { return x === oldName ? newName : x; });
  if (!fromBase && all.diagnosis.indexOf(newName) === -1) all.diagnosis.push(newName);
  all.diagnosisHidden = (all.diagnosisHidden || []).filter(function(x) { return x.toLowerCase() !== newName.toLowerCase(); });
  saveCustomOptions(all);
  var n = 0;
  if (inStudies) studies.forEach(function(st) {
    var hit = false;
    (st.pathologies || []).forEach(function(p) { if (p && p.diagnosis === oldName) { p.diagnosis = newName; hit = true; } });
    if (hit) n++;
  });
  if (n) { saveStudies(); renderStudiesTable(); if (typeof renderDetail === 'function') renderDetail(); }
  if (selectedDiagnoses.has(oldName)) { selectedDiagnoses.delete(oldName); selectedDiagnoses.add(newName); saveDiagnosisDraft(); renderDiagnosisChips(); }
  return n;
}
function diagnosisUsage(name) { return studies.filter(function(s) { return (s.pathologies || []).some(function(p) { return p && p.diagnosis === name; }); }).length; }
function renameDiagnosisDialog(oldName) {
  renameDialog({ title: '✎ Перейменувати діагноз', oldName: oldName, used: diagnosisUsage(oldName), existsMsg: 'Такий діагноз уже є в списку',
    exists: function(n) { return allDiagnoses().some(function(x) { return x.toLowerCase() === n.toLowerCase(); }); } }).then(function(r) {
    if (!r) return;
    var n = renameDiagnosis(oldName, r.name, r.inStudies);
    var q = document.getElementById('diagnosisModalSearch');
    renderDiagnosisOptions(q ? q.value : '');
    notify('«' + oldName + '» → «' + r.name + '»' + (n ? ' (змінено в ' + pluralN(n, 'дослідженні', 'дослідженнях', 'дослідженнях') + ')' : ''));
  });
}
function deleteDiagnosisFromList(d) {
  uiConfirm('Прибрати «' + d + '» зі списку діагнозів?\nУ вже збережених дослідженнях діагноз залишиться. Повернути його можна, ввівши назву в пошуку й натиснувши «Додати свій діагноз».', 'Видалити діагноз зі списку').then(function(ok) {
    if (!ok) return;
    setHiddenDiagnosis(d, true);
    selectedDiagnoses.delete(d);
    saveDiagnosisDraft();
    renderDiagnosisChips();
    var q = document.getElementById('diagnosisModalSearch');
    renderDiagnosisOptions(q ? q.value : '');
    notify('«' + d + '» прибрано зі списку');
  });
}
function baseDiagnoses() { return DIAGNOSIS_LIST.slice(); }
/* Увесь список для вибору: довідник + свої (додані в цьому браузері та ті, що вже є в дослідженнях —
   з усіх комп'ютерів), без прихованих ✕. Один список за абеткою, без категорій. */
function allDiagnoses() {
  var seen = {}, out = [], hid = hiddenDiagnoses();
  var push = function(d) {
    d = String(d || '').trim();
    var k = d.toLowerCase();
    if (!d || seen[k] || hid.indexOf(d) !== -1) return;
    seen[k] = 1; out.push(d);
  };
  var cpush = function(d) { push(canonDx(d)); };
  DIAGNOSIS_LIST.forEach(cpush);
  (getCustomOptions().diagnosis || []).forEach(cpush);
  studies.forEach(function(s) { (s.pathologies || []).forEach(function(p) { cpush(p.diagnosis); }); });
  return out.sort(function(a, b) { return a.localeCompare(b, 'uk'); });
}
function addCustomDiagnosis(v) {
  v = String(v || '').trim();
  if (!v) return;
  setHiddenDiagnosis(v, false);
  rememberCustom('diagnosis', [v], baseDiagnoses());
  selectedDiagnoses.add(v);
  var s = document.getElementById('diagnosisModalSearch');
  if (s) s.value = '';
  renderDiagnosisOptions('');
  renderDiagnosisChips();
  saveDiagnosisDraft();
}
function saveDiagnosisDraft() {
  try { localStorage.setItem(DX_DRAFT_KEY, JSON.stringify(Array.from(selectedDiagnoses))); } catch (e) {}
}
function loadDiagnosisDraft() {
  try {
    var arr = JSON.parse(localStorage.getItem(DX_DRAFT_KEY) || '[]');
    if (Array.isArray(arr)) arr.forEach(function(d) { selectedDiagnoses.add(d); });
  } catch (e) {}
}
function updateDiagnosisTrigger() {
  var inp = document.getElementById('diagnosisSearch');
  if (!inp) return;
  var n = selectedDiagnoses.size;
  if (n === 0) inp.value = '';
  else if (n === 1) inp.value = Array.from(selectedDiagnoses)[0];
  else inp.value = 'Обрано ' + n + ': ' + Array.from(selectedDiagnoses).join('; ');
  inp.title = Array.from(selectedDiagnoses).join('\n');
}
function renderDiagnosisChips() {
  var box = document.getElementById('dxChips');
  if (!box) return;
  box.innerHTML = '';
  selectedDiagnoses.forEach(function(d) {
    var c = document.createElement('span');
    c.className = 'dx-chip';
    c.textContent = d;
    box.appendChild(c);
  });
}
function openDiagnosisModal() {
  var modal = document.getElementById('diagnosisModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  var s = document.getElementById('diagnosisModalSearch');
  if (s) s.value = '';
  renderDiagnosisOptions('');
  renderDiagnosisChips();
  setTimeout(function() { if (s) s.focus(); }, 0);
}
function closeDiagnosisModal() {
  var modal = document.getElementById('diagnosisModal');
  if (modal) modal.classList.add('hidden');
  updateDiagnosisTrigger();
  saveDiagnosisDraft();
}

/* ── 📄 Список діагнозів у .md для аналізу ─────────────────────────────────
   Довідник, свої, приховані й ті, що трапляються лише в дослідженнях — зі статистикою використання.
   Без кличок, власників, ID та приміток: лише назви діагнозів, вид тварини, локалізація. */
function diagnosesReport() {
  var k = function(x) { return String(x || '').trim().toLowerCase(); };
  var stat = {};
  studies.forEach(function(s) {
    (s.pathologies || []).forEach(function(p) {
      if (!p || !p.diagnosis) return;
      var e = stat[k(p.diagnosis)] || (stat[k(p.diagnosis)] = { name: p.diagnosis, n: 0, ai: 0, sp: {}, loc: {} });
      e.n++;
      if (p.source === 'gemini') e.ai++;
      var sp = s.species || 'вид не вказано';
      e.sp[sp] = (e.sp[sp] || 0) + 1;
      var l = String(p.location || '').trim().toLowerCase();
      if (l) e.loc[l] = (e.loc[l] || 0) + 1;
    });
  });
  var top = function(o, n) {
    return Object.keys(o).sort(function(a, b) { return o[b] - o[a] || a.localeCompare(b, 'uk'); }).slice(0, n)
      .map(function(x) { return x + ' (' + o[x] + ')'; }).join(', ');
  };
  var row = function(name) {
    var e = stat[k(name)];
    if (!e) return '| ' + name + ' | 0 | 0 | | |';
    return '| ' + name + ' | ' + e.n + ' | ' + e.ai + ' | ' + top(e.sp, 4) + ' | ' + top(e.loc, 3) + ' |';
  };
  var head = '| Діагноз | Разів | з них ✨ Gemini | Вид | Часті локалізації |\n|---|---|---|---|---|';
  var hidden = hiddenDiagnoses(), hidK = hidden.map(k);
  var std = DIAGNOSIS_LIST.filter(function(d) { return hidK.indexOf(k(d)) === -1; });
  var stdK = DIAGNOSIS_LIST.map(k);
  var custom = (getCustomOptions().diagnosis || []).filter(function(d) { return stdK.indexOf(k(d)) === -1 && hidK.indexOf(k(d)) === -1; });
  var known = stdK.concat(custom.map(k), hidK);
  var onlyStudies = Object.keys(stat).filter(function(x) { return known.indexOf(x) === -1; }).map(function(x) { return stat[x].name; });
  var byUse = function(a, b) { return ((stat[k(b)] || {}).n || 0) - ((stat[k(a)] || {}).n || 0) || a.localeCompare(b, 'uk'); };
  var used = std.filter(function(d) { return stat[k(d)]; }).sort(byUse);
  var unused = std.filter(function(d) { return !stat[k(d)]; }).sort(function(a, b) { return a.localeCompare(b, 'uk'); });
  var totalDx = 0, totalAi = 0, withDx = 0;
  studies.forEach(function(s) {
    var p = (s.pathologies || []).filter(function(x) { return x && x.diagnosis; });
    if (p.length) withDx++;
    totalDx += p.length;
    totalAi += p.filter(function(x) { return x.source === 'gemini'; }).length;
  });
  var now = new Date(), pad = function(n) { return (n < 10 ? '0' : '') + n; };
  var ver = (document.querySelector('script[src*="js/app.js"]') || { getAttribute: function() { return ''; } }).getAttribute('src').split('v=')[1] || '—';
  var out = ['# Список діагнозів — Журнал КТ', '',
    'Дата: ' + now.toLocaleString('uk-UA') + ' · версія сайту: ' + ver,
    'Досліджень: ' + studies.length + ' (з діагнозами: ' + withDx + ') · записів діагнозів: ' + totalDx + ' (✨ Gemini: ' + totalAi + ')',
    'Клички, власники, ID досліджень і примітки у файл не потрапляють.', '',
    '## Довідник — використовувані (' + used.length + ')', head].concat(used.map(row));
  out.push('', '## Свої діагнози, додані лікарем (' + custom.length + ')', head);
  out = out.concat(custom.slice().sort(byUse).map(row));
  out.push('', '## Трапляються в дослідженнях, але немає в довіднику (' + onlyStudies.length + ')',
    '_Назви, які прийшли від Gemini або з імпорту й не збігаються з довідником — кандидати в синоніми чи нові назви._', head);
  out = out.concat(onlyStudies.sort(byUse).map(row));
  out.push('', '## Довідник — жодного разу не використані (' + unused.length + ')', unused.join('; ') || '—');
  out.push('', '## Приховані лікарем (✕) (' + hidden.length + ')', head);
  out = out.concat(hidden.slice().sort(byUse).map(row));
  out.push('');
  return { name: 'diagnozy-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + '.md',
           text: out.join('\n') };
}
function exportDiagnosesMd() {
  var f = diagnosesReport();
  downloadTextFile(f.name, f.text);
  notify('Список діагнозів збережено: ' + f.name);
}

