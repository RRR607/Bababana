/* 🔎 Пошук, фільтри й сортування списку досліджень (без сторінки). */
(function (root) {
  'use strict';
  var M = root.CTModel || (root.CTModel = {});

  /* Текст для пошуку: усі поля, ID з приставкою, дата по-українськи, № , ділянки (і за актуальною назвою), дані типу,
     діагнози окремими частинами (\u0001 — щоб запит не «склеював» кінець одного поля з початком іншого діагнозу). */
  M.searchText = function (s) {
    var E = M.env;
    return [s.id, E.idLabel(s), (s.prevIds || []).join(' '), s.idClash ? s.idClash.was : '', E.uaDate(s.date), s.seq ? '№' + s.seq + ' № ' + s.seq : '', s.date, s.patientName, s.species, s.breed, s.age, s.weight, s.sex, s.owner, s.doctor,
      (s.bodyParts || []).map(function (b) { var c = E.canonBodyPart(b); return c !== b ? b + ' ' + c : b; }).join(' '),
      s.contrastType || '', s.conclusion || '', E.typeSearch(s) || ''].filter(Boolean).join(' ').toLowerCase() +
      (Array.isArray(s.pathologies) ? s.pathologies.map(function (p) {
        var cd = p.diagnosis && E.canonDx(p.diagnosis);
        return '\u0001' + [p.shortId, p.diagnosis, cd !== p.diagnosis ? cd : '', p.location, p.notes, p.source === 'gemini' ? 'gemini ✨' : ''].filter(Boolean).join(' ').toLowerCase();
      }).join('') : '');
  };

  /* Фільтри: { patient, species, breed, age, owner, bodyPart, modality, contrast: ''|'with'|'without', query }.
     opt: { patientKey(s), text(s) } — з кешем у браузері; без них рахується напряму.
     Повертає список причин, чому дослідження НЕ показується (порожній — показується). */
  M.FILTER_REASONS = {
    patient: 'інший пацієнт', species: 'вид', breed: 'порода', age: 'вік', owner: 'власник',
    bodyPart: 'ділянка тіла', modality: 'тип дослідження', contrast: 'контраст', query: 'пошук'
  };
  M.hiddenBy = function (s, f, opt) {
    var E = M.env, out = [], lc = function (v) { return String(v || '').toLowerCase(); };
    f = f || {}; opt = opt || {};
    if (f.patient && (opt.patientKey ? opt.patientKey(s) : M.patientKey(s)) !== f.patient) out.push('patient');
    if (f.species && s.species !== f.species) out.push('species');
    if (f.breed && lc(s.breed) !== lc(f.breed)) out.push('breed');
    if (f.age && lc(s.age).indexOf(lc(f.age)) === -1) out.push('age');
    if (f.owner && lc(s.owner).indexOf(lc(f.owner)) === -1) out.push('owner');
    if (f.bodyPart && !(s.bodyParts || []).some(function (b) { return E.canonBodyPart(b) === f.bodyPart; })) out.push('bodyPart');
    if (f.modality && E.modalityOf(s) !== f.modality) out.push('modality');
    if (f.contrast === 'with' && !s.withContrast) out.push('contrast');
    if (f.contrast === 'without' && s.withContrast) out.push('contrast');
    if (f.query && (opt.text ? opt.text(s) : M.searchText(s)).indexOf(lc(f.query)) === -1) out.push('query');
    return out;
  };
  M.matches = function (s, f, opt) { return M.hiddenBy(s, f, opt).length === 0; };

  /* Сортування: sort = { key: ''|'id'|'date'|'modality'|<поле>, dir: 1|-1 }. Без ключа — порядок як є.
     Порожні значення — внизу; у межах типу (key 'modality') — свіжіші зверху; рівні — у початковому порядку. */
  M.sortStudies = function (list, sort) {
    var E = M.env;
    if (!sort || !sort.key) return list.slice();
    var k = sort.key, dir = sort.dir || 1;
    return list.map(function (s, i) { return [s, i]; }).sort(function (a, b) {
      var x = k === 'modality' ? E.modalityOf(a[0]) : String(a[0][k] || ''), y = k === 'modality' ? E.modalityOf(b[0]) : String(b[0][k] || '');
      if (k === 'modality' && x === y) {
        var dx = String(a[0].date || ''), dy = String(b[0].date || '');
        return dx < dy ? 1 : dx > dy ? -1 : a[1] - b[1];
      }
      if (!x !== !y) return x ? -1 : 1;
      var c = k === 'id' ? x.localeCompare(y, 'uk', { numeric: true, sensitivity: 'base' }) : (x < y ? -1 : x > y ? 1 : 0);
      return (c * dir) || (a[1] - b[1]);
    }).map(function (p) { return p[0]; });
  };
  /* Наступний стан сортування після кліку по заголовку: дата — спершу нові; інші — спершу А→Я; третій клік — без сортування. */
  M.nextSort = function (cur, key) {
    cur = cur || { key: '', dir: 1 };
    if (cur.key !== key) return { key: key, dir: key === 'date' ? -1 : 1 };
    if ((key === 'date' && cur.dir === -1) || (key !== 'date' && cur.dir === 1)) return { key: key, dir: -cur.dir };
    return { key: '', dir: 1 };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = M;
})(typeof globalThis !== 'undefined' ? globalThis : this);
