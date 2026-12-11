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

/* ── Протоколи одним ZIP (сайт з GitHub/Google) — для ручного перенесення на сервер («📁 З теки»).
   Структура: протоколи/КТ/2026/CT-0123.docx, …/_кошик/…; ім'я файлу = ID дослідження (за ним сервер знаходить дослідження). */
var CT_ZIP_TYPES = { '': 'КТ', ct: 'КТ', xray: 'Рентген', dysplasia: 'Дисплазія' };
function protoFileId(id) { return String(id).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim(); }
function protoZipPath(s, ext) {
  var type = CT_ZIP_TYPES[s.modality || ''] || protoFileId(s.modality);
  var year = /^\d{4}/.test(s.date || '') ? s.date.slice(0, 4) : 'без дати';
  return 'протоколи/' + (s.deletedAt ? '_кошик/' : '') + type + '/' + year + '/' + protoFileId(s.id) + ext;
}

var CT_CRC = null;
function crc32(u8) {
  if (!CT_CRC) { CT_CRC = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CT_CRC[n] = c >>> 0; } }
  var x = 0xFFFFFFFF;
  for (var i = 0; i < u8.length; i++) x = CT_CRC[(x ^ u8[i]) & 255] ^ (x >>> 8);
  return (x ^ 0xFFFFFFFF) >>> 0;
}
/* ZIP без стиснення (DOCX і PDF уже стиснуті). entries: [{ name, data: Uint8Array }] → Blob.
   shortcut: без ZIP64 — до 4 ГБ і 65535 файлів; більше — ділити на кілька архівів. */
function makeZip(entries) {
  var enc = new TextEncoder(), parts = [], central = [], off = 0;
  var d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  function hdr(size) { var b = new Uint8Array(size); return { b: b, v: new DataView(b.buffer) }; }
  entries.forEach(function(e) {
    var nm = enc.encode(e.name), crc = crc32(e.data), sz = e.data.length;
    var l = hdr(30);
    l.v.setUint32(0, 0x04034b50, true); l.v.setUint16(4, 20, true); l.v.setUint16(6, 0x0800, true);   // UTF-8 імена
    l.v.setUint16(10, time, true); l.v.setUint16(12, date, true);
    l.v.setUint32(14, crc, true); l.v.setUint32(18, sz, true); l.v.setUint32(22, sz, true); l.v.setUint16(26, nm.length, true);
    parts.push(l.b, nm, e.data);
    var c = hdr(46);
    c.v.setUint32(0, 0x02014b50, true); c.v.setUint16(4, 20, true); c.v.setUint16(6, 20, true); c.v.setUint16(8, 0x0800, true);
    c.v.setUint16(12, time, true); c.v.setUint16(14, date, true);
    c.v.setUint32(16, crc, true); c.v.setUint32(20, sz, true); c.v.setUint32(24, sz, true); c.v.setUint16(28, nm.length, true);
    c.v.setUint32(42, off, true);
    central.push(c.b, nm);
    off += 30 + nm.length + sz;
  });
  var cdSize = central.reduce(function(a, b) { return a + b.length; }, 0), end = hdr(22);
  end.v.setUint32(0, 0x06054b50, true); end.v.setUint16(8, entries.length, true); end.v.setUint16(10, entries.length, true);
  end.v.setUint32(12, cdSize, true); end.v.setUint32(16, off, true);
  return new Blob(parts.concat(central, [end.b]), { type: 'application/zip' });
}

var CT_ZIP_PART = 150 * 1024 * 1024;   // частина архіву: браузер тримає її в пам'яті, поки не збережено
async function exportProtocols() {
  if (typeof closeAppMenu === 'function') closeAppMenu();
  var list = studies.concat(trash).filter(function(s) { return s.protocolFile; });
  if (!list.length) { uiAlert('У журналі немає досліджень з протоколом.', 'Протоколи'); return; }
  if (!(await uiConfirm('Скачати ' + list.length + ' протоколів з Google Диска?\n\nВони збираються в ZIP-архіви частинами до 150 МБ; ' +
    'кожну готову частину збережете кнопкою «Зберегти». Файли названо за ID дослідження. Далі: розпакуйте всі частини в одну теку ' +
    'і на сайті з сервера натисніть «Збережено» → «📁 З теки».', 'Скачати', false, 'Протоколи (ZIP)'))) return;
  try { if (window.CTSync && CTSync.signIn) await CTSync.signIn(); }   // вхід у Google — у цьому ж кліку, щоб браузер не заблокував вікно
  catch (e) { uiAlert('Потрібен вхід у Google: ' + e.message, 'Протоколи (ZIP)'); return; }
  var entries = [], size = 0, used = {}, failed = [], stopped = '', saved = 0, parts = 0;
  var day = new Date().toISOString().slice(0, 10);
  async function flush(last) {
    if (!entries.length) return true;
    parts++;
    var zip = makeZip(entries), n = entries.length, mb = Math.round(zip.size / 1048576);
    entries = []; size = 0;
    var name = 'протоколи-' + day + '-частина-' + parts + '.zip';
    if (!(await uiConfirm('Частина ' + parts + (last ? ' (остання)' : '') + ' готова: ' + n + ' протоколів, ' + mb + ' МБ.' +
      (last ? '' : '\n\nПісля збереження скачування продовжиться.'), 'Зберегти', false, 'Протоколи (ZIP)'))) return false;
    var a = document.createElement('a'), url = URL.createObjectURL(zip);
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
    saved += n;
    return true;
  }
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    notify('Скачую протоколи: ' + (i + 1) + ' з ' + list.length + '…');
    try {
      var got = await CTServices.files.download(s);
      var ext = (/\.[^.]+$/.exec(got.name || '') || ['.docx'])[0].toLowerCase();
      var path = protoZipPath(s, ext), p = path, n = 2;
      while (used[p]) p = path.replace(/(\.[^.]+)$/, '(' + (n++) + ')$1');   // однаковий ID — «CT-0123(2).docx»
      used[p] = 1;
      var data = new Uint8Array(await got.blob.arrayBuffer());
      entries.push({ name: p, data: data }); size += data.length;
    } catch (e) {
      if (e.needLogin || e.status === 401) { stopped = e.message; break; }
      failed.push(s.id + ': ' + e.message);
    }
    if (size >= CT_ZIP_PART && !(await flush(false))) { stopped = 'збереження скасовано'; break; }
  }
  if (!stopped || entries.length) await flush(true);
  uiAlert('Збережено протоколів: ' + saved + ' з ' + list.length + (parts > 1 ? ' (частин: ' + parts + ')' : '') + '.' +
    (failed.length ? '\n\nНе вдалося (' + failed.length + '):\n' + failed.slice(0, 20).join('\n') + (failed.length > 20 ? '\n…' : '') : '') +
    (stopped ? '\n\nЗупинено: ' + stopped : '') +
    (saved ? '\n\nАрхіви — у «Завантаженнях». Протоколи містять дані власників: не пересилайте їх.' : ''),
    'Протоколи (ZIP)');
}

document.addEventListener('DOMContentLoaded', function() {
  var pz = document.getElementById('menuProtoZip');
  if (pz) {
    if (window.CT_BACKEND === 'server') pz.hidden = true;
    else pz.addEventListener('click', exportProtocols);
  }
});

document.addEventListener('DOMContentLoaded', function() {
  var server = window.CT_BACKEND === 'server';
  var b = document.getElementById('menuTransfer');
  if (!b) return;
  setHtml(b, server ? html`⬆️ Імпорт журналу` : html`⬇️ Експорт журналу`);
  b.title = server ? 'Додати дослідження з файлу експорту (зробленого на сайті з Google)' : 'Усі дослідження у файл — для перенесення на власний сервер';
  b.addEventListener('click', server ? importJournal : exportJournal);
});
if (typeof module !== 'undefined' && module.exports) module.exports = { planImport: planImport, makeZip: makeZip, protoZipPath: protoZipPath, protoFileId: protoFileId };
