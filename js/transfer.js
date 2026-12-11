/* 📦 Перенесення журналу на власний сервер.
   На сайті з GitHub (Google): «Експорт журналу» — файл .ctjournal.json з усіма дослідженнями (і кошиком) та довідниками.
   На сайті з сервера: «Імпорт журналу» — додає з файлу дослідження, яких тут ще немає (за постійним uid),
   і відправляє їх на сервер. Повторний імпорт того самого файлу нічого не дублює.
   Файл містить клички й власників — його не можна пересилати чи викладати; після імпорту видаліть його. */
'use strict';

var CT_EXPORT_FORMAT = 'ct-journal-export';

function exportJournal() {
  if (typeof closeAppMenu === 'function') closeAppMenu();
  var all = studies.concat(trash);
  var data = {
    format: CT_EXPORT_FORMAT, v: 1, at: new Date().toISOString(),
    site: (document.querySelector('meta[name=ct-version]') || {}).content || '',
    studies: all,
    dicts: typeof getCustomOptions === 'function' ? getCustomOptions() : null
  };
  var blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  var a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = 'журнал-' + new Date().toISOString().slice(0, 10) + '.ctjournal.json';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(url); }, 2000);
  uiAlert('Збережено ' + all.length + ' досліджень у «Завантаження».\n\nУ файлі є клички й власники: не пересилайте його. ' +
    'Відкрийте журнал з сервера, у меню «Імпорт журналу» виберіть цей файл, а після імпорту видаліть його.', 'Експорт журналу');
}

/* Розбір файлу експорту → { add: [нові записи], skip: кількість наявних, dicts } (чиста логіка — тестується окремо). */
function planImport(data, existing) {
  if (!data || data.format !== CT_EXPORT_FORMAT || !Array.isArray(data.studies)) throw new Error('це не файл експорту журналу');
  var have = {};
  existing.forEach(function(s) { have[s.uid || ('id:' + s.id)] = 1; });
  var add = [], skip = 0;
  data.studies.forEach(function(s) {
    if (!s || typeof s !== 'object' || s.id == null) return;
    var c = JSON.parse(JSON.stringify(s));
    if (!c.uid) c.uid = legacyStudyUid(c.id);
    if (have[c.uid]) { skip++; return; }
    if (c.protocolFile) { delete c.protocolFile.pendingUpload; delete c.protocolFile.dataUrl; }
    have[c.uid] = 1;
    add.push(c);
  });
  return { add: add, skip: skip, dicts: data.dicts || null };
}

function importJournal() {
  if (typeof closeAppMenu === 'function') closeAppMenu();
  var inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.addEventListener('change', async function() {
    var f = inp.files[0]; if (!f) return;
    var plan;
    try { plan = planImport(JSON.parse(await f.text()), studies.concat(trash)); }
    catch (e) { uiAlert('Не вдалося прочитати «' + f.name + '»: ' + e.message); return; }
    if (!plan.add.length) { uiAlert('Нових досліджень у файлі немає' + (plan.skip ? ' (усі ' + plan.skip + ' вже є в журналі).' : '.'), 'Імпорт журналу'); return; }
    var trashed = plan.add.filter(function(s) { return s.deletedAt; }).length;
    if (!(await uiConfirm('Додати до журналу ' + plan.add.length + ' досліджень' + (trashed ? ' (з них у кошику: ' + trashed + ')' : '') +
      (plan.skip ? '? Ще ' + plan.skip + ' вже є — їх не чіпаю.' : '?') + '\n\nПротоколи з Google Диска цим кроком не переносяться: у дослідженнях буде позначка, що файл ще на Google.', 'Додати', false, 'Імпорт журналу'))) return;
    normalizeStudies(plan.add);
    plan.add.forEach(function(s) { (s.deletedAt ? trash : studies).push(s); });
    if (plan.dicts && typeof getCustomOptions === 'function') {
      var cur = getCustomOptions() || {}, merged = Object.assign({}, plan.dicts, cur);
      Object.keys(plan.dicts).forEach(function(k) {
        if (Array.isArray(plan.dicts[k]) && Array.isArray(cur[k])) merged[k] = cur[k].concat(plan.dicts[k].filter(function(x) { return cur[k].indexOf(x) === -1; }));
      });
      try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(merged)); } catch (e) {}
    }
    saveStudies();
    if (typeof populateBreedFilter === 'function') populateBreedFilter();
    renderStudiesTable(); renderDetail();
    notify('Додано ' + plan.add.length + ' досліджень — відправляю на сервер.');
  });
  inp.click();
}

document.addEventListener('DOMContentLoaded', function() {
  var server = window.CT_BACKEND === 'server';
  var b = document.getElementById('menuTransfer');
  if (!b) return;
  setHtml(b, server ? html`⬆️ Імпорт журналу` : html`⬇️ Експорт журналу`);
  b.title = server ? 'Додати дослідження з файлу експорту (зробленого на сайті з Google)' : 'Усі дослідження у файл — для перенесення на власний сервер';
  b.addEventListener('click', server ? importJournal : exportJournal);
});
if (typeof module !== 'undefined' && module.exports) module.exports = { planImport: planImport };
