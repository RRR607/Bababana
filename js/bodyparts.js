/* Ділянки тіла: список для вибору, ✎ перейменувати, ✕ прибрати, фільтр у списку досліджень, чипи у формі. */
'use strict';

/* ── Ділянки тіла: список можна редагувати (✎ перейменувати, ✕ прибрати); спільний для ПК через аркуш «Довідники» ──
   Довідник — у index.html (#bodyPartList); зміни лікаря — у getCustomOptions():
   bodyPart (свої), bodyPartRename {стара: нова} (для довідника), bodyPartHidden (прибрані). */
function bodyPartOptions() {
  var c = getCustomOptions(), ren = c.bodyPartRename || {}, hid = (c.bodyPartHidden || []).map(function(x) { return x.toLowerCase(); });
  var seen = {}, out = [];
  listFromDatalist('bodyPartList').map(canonBodyPart).concat((c.bodyPart || []).map(canonBodyPart)).forEach(function(x) {
    x = String(x || '').trim(); var k = x.toLowerCase();
    if (!x || seen[k] || hid.indexOf(k) !== -1) return;
    seen[k] = 1; out.push(x);
  });
  return out;
}
function bodyPartUsage(name) { return studies.filter(function(s) { return (s.bodyParts || []).indexOf(name) !== -1; }).length; }
function renameBodyPart(oldName, newName, inStudies) {
  var all = getCustomOptions(), base = listFromDatalist('bodyPartList'), ren = all.bodyPartRename || {};
  var fromBase = base.indexOf(oldName) !== -1 || Object.keys(ren).some(function(k) { return ren[k] === oldName && base.indexOf(k) !== -1; });
  renameInMap(ren, oldName, newName);
  all.bodyPart = (all.bodyPart || []).map(function(x) { return x === oldName ? newName : x; });
  if (!fromBase && all.bodyPart.indexOf(newName) === -1) all.bodyPart.push(newName);
  all.bodyPartHidden = (all.bodyPartHidden || []).filter(function(x) { return x.toLowerCase() !== newName.toLowerCase(); });
  all.bodyPartRename = ren;
  saveCustomOptions(all);
  var n = 0;
  if (inStudies) studies.forEach(function(st) {
    var i = (st.bodyParts || []).indexOf(oldName);
    if (i === -1) return;
    st.bodyParts.splice(i, 1);
    if (st.bodyParts.indexOf(newName) === -1) st.bodyParts.splice(i, 0, newName);
    n++;
  });
  if (n) { saveStudies(); renderStudiesTable(); if (typeof renderDetail === 'function') renderDetail(); }
  var bi = bodyPartsBuffer.indexOf(oldName);
  if (bi !== -1) { bodyPartsBuffer[bi] = newName; renderBodyPartChips(); saveStudyDraft(); }
  refreshBodyPartFilter();
  return n;
}
function removeBodyPart(name) {
  var all = getCustomOptions();
  all.bodyPart = (all.bodyPart || []).filter(function(x) { return x !== name; });
  var h = all.bodyPartHidden || [];
  if (h.indexOf(name) === -1) h.push(name);
  all.bodyPartHidden = h;
  saveCustomOptions(all);
  refreshBodyPartFilter();
}
function restoreBodyParts() {
  var all = getCustomOptions(); all.bodyPartHidden = []; saveCustomOptions(all); refreshBodyPartFilter();
}
/* Фільтр «Усі ділянки тіла» у списку — з актуального списку + те, що вже є в дослідженнях. */
function refreshBodyPartFilter() {
  var sel = document.getElementById('bodyPartFilter'); if (!sel) return;
  var names = bodyPartOptions(), seen = {};
  names.forEach(function(x) { seen[x] = 1; });
  studies.forEach(function(s) { (s.bodyParts || []).forEach(function(x) { if (x && !seen[x]) { seen[x] = 1; names.push(x); } }); });
  var cur = sel.value;
  sel.innerHTML = '<option value="">Усі ділянки тіла</option>' + names.map(function(x) { return '<option>' + escapeHtml(x) + '</option>'; }).join('');
  sel.value = names.indexOf(cur) !== -1 ? cur : '';
  if (sel.value !== cur && typeof filterBodyPart !== 'undefined') { filterBodyPart = ''; }
}
window.openBodyPartPicker = function() {
  var base = listFromDatalist('bodyPartList');
  pickerOpenConfig({
    title: 'Оберіть ділянки тіла',
    options: bodyPartOptions(),
    multi: true,
    allowCustom: true,
    editable: {
      rename: function(oldName) {
        return renameDialog({ title: '✎ Перейменувати ділянку тіла', oldName: oldName, used: bodyPartUsage(oldName), existsMsg: 'Така ділянка вже є в списку',
          exists: function(n) { return bodyPartOptions().some(function(x) { return x.toLowerCase() === n.toLowerCase(); }); } }).then(function(r) {
          if (!r) return;
          var n = renameBodyPart(oldName, r.name, r.inStudies);
          if (picker.selected.has(oldName)) { picker.selected.delete(oldName); picker.selected.add(r.name); }
          picker.cfg.options = bodyPartOptions();
          pickerRender();
          notify('«' + oldName + '» → «' + r.name + '»' + (n ? ' (змінено в ' + pluralN(n, 'дослідженні', 'дослідженнях', 'дослідженнях') + ')' : ''));
        });
      },
      remove: function(name) {
        var used = bodyPartUsage(name);
        return uiConfirm('Прибрати «' + name + '» зі списку ділянок тіла?' + (used ? '\nУ ' + used + ' ' + plural(used, 'збереженому дослідженні', 'збережених дослідженнях', 'збережених дослідженнях') + ' ділянка залишиться.' : '') +
          '\nПовернути можна, ввівши назву в пошуку й натиснувши «Додати свій варіант».', 'Прибрати зі списку').then(function(ok) {
          if (!ok) return;
          removeBodyPart(name);
          picker.selected.delete(name);
          picker.cfg.options = bodyPartOptions();
          pickerRender();
          notify('«' + name + '» прибрано зі списку');
        });
      }
    },
    selected: bodyPartsBuffer.slice(),
    onDone: function(arr) {
      bodyPartsBuffer = arr;
      renderBodyPartChips();
      var all = getCustomOptions();
      all.bodyPartHidden = (all.bodyPartHidden || []).filter(function(x) { return arr.indexOf(x) === -1; });   // знову додану — повертаємо
      saveCustomOptions(all);
      rememberCustom('bodyPart', arr.filter(function(x) { return bodyPartOptions().indexOf(x) === -1; }), base);
      refreshBodyPartFilter();
      saveStudyDraft();
    }
  });
};
function renderBodyPartChips() {
  var c = document.getElementById('bodyPartChips');
  if (!c) return;
  c.innerHTML = '';
  bodyPartsBuffer.forEach(function(part, i) {
    var chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = escapeHtml(part) + ' <button type="button" data-idx="' + i + '">×</button>';
    c.appendChild(chip);
  });
  if (typeof modalityEach === 'function') modalityEach('onPartsChanged');
}

