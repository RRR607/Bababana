/* 🐾 Пацієнти: усі дослідження тієї самої тварини (без сторінки).
   Пацієнт = вид + кличка + власник (без регістру, пробілів, ініціалів; власник — за найдовшим словом,
   тож «Іваненко О.» = «Іваненко» = «Олена Іваненко»). Лікар може вручну приєднати дослідження
   («Так, той самий» → linkedTo) або відхилити підказку («Ні» → notSame). */
(function (root) {
  'use strict';
  var M = root.CTModel || (root.CTModel = {});

  M.normWords = function (s) {
    return String(s || '').toLowerCase().replace(/[ʼ’`]/g, "'").replace(/[^a-zа-яґєії0-9' -]+/gi, ' ').split(/[\s-]+/).filter(Boolean);
  };
  M.normPetName = function (s) { return M.normWords(s).join(' '); };
  M.normOwner = function (s) {
    var w = M.normWords(s).filter(function (x) { return x.replace(/'/g, '').length >= 3; });
    return w.sort(function (a, b) { return b.length - a.length || (a < b ? -1 : 1); })[0] || '';
  };
  M.basePatientKey = function (s) {
    var n = M.normPetName(s.patientName), o = M.normOwner(s.owner), sp = M.normWords(s.species).join(' ');
    return n && o ? sp + '|' + n + '|' + o : '';
  };
  M.patientKey = function (s) { return s ? s.linkedTo || M.basePatientKey(s) || '' : ''; };
  M.ownerKey = function (s) { return M.normWords(s.species).join(' ') + '|' + M.normOwner(s.owner); };

  /* Індекс: ключ пацієнта → дослідження (від нових), вид+власник → дослідження, кількість на пацієнта.
     keyOf/ownerOf — з кешем у браузері (за замовчуванням рахуються напряму). */
  M.buildPatientIndex = function (list, keyOf, ownerOf) {
    keyOf = keyOf || M.patientKey; ownerOf = ownerOf || M.ownerKey;
    var byKey = {}, byOwner = {}, counts = {};
    list.forEach(function (s) {
      var k = keyOf(s);
      if (k) { (byKey[k] || (byKey[k] = [])).push(s); counts[k] = (counts[k] || 0) + 1; }
      var o = ownerOf(s);
      if (o.slice(-1) !== '|') (byOwner[o] || (byOwner[o] = [])).push(s);
    });
    Object.keys(byKey).forEach(function (k) {
      byKey[k].sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')) || String(b.id).localeCompare(String(a.id), 'uk', { numeric: true }); });
    });
    return { byKey: byKey, byOwner: byOwner, counts: counts, keyOf: keyOf, ownerOf: ownerOf };
  };
  M.patientHistory = function (idx, study) {
    var k = idx.keyOf(study);
    if (!k) return [study];
    var list = idx.byKey[k] || [];
    return list.indexOf(study) === -1 ? [study].concat(list) : list.slice();
  };
  /* Клички, що відрізняються на 1 літеру або одна є початком іншої. */
  M.nearlySame = function (a, b) {
    if (a === b) return false;
    if (Math.abs(a.length - b.length) > 2) return false;
    if (a.length >= 3 && b.length >= 3 && (a.indexOf(b) === 0 || b.indexOf(a) === 0)) return true;
    if (a.length !== b.length && Math.abs(a.length - b.length) !== 1) return false;
    var i = 0, j = 0, diff = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++diff > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return diff + (a.length - i) + (b.length - j) <= 1;
  };
  /* «Можливо, та сама тварина»: той самий вид і власник, кличка майже та сама, лікар не казав «ні». Від кожного пацієнта — найсвіжіше. */
  M.patientMaybeSame = function (idx, study) {
    var k = idx.keyOf(study);
    if (!k) return [];
    var sp = M.normWords(study.species).join(' '), o = M.normOwner(study.owner), n = M.normPetName(study.patientName);
    var mine = M.patientHistory(idx, study), mineIds = mine.map(function (s) { return s.id; });
    var no = {};
    mine.forEach(function (s) { (s.notSame || []).forEach(function (x) { no[x] = 1; }); });
    var groups = {};
    (idx.byOwner[idx.ownerOf(study)] || []).forEach(function (s) {
      if (mineIds.indexOf(s.id) !== -1) return;
      var sk = idx.keyOf(s);
      if (!sk || sk === k) return;
      if (M.normWords(s.species).join(' ') !== sp || M.normOwner(s.owner) !== o) return;
      if (!M.nearlySame(n, M.normPetName(s.patientName))) return;
      if (no[sk] || (s.notSame || []).indexOf(k) !== -1) return;
      if (!groups[sk] || String(s.date || '') > String(groups[sk].date || '')) groups[sk] = s;
    });
    return Object.keys(groups).map(function (x) { return groups[x]; });
  };
  /* Різниця між датами «+1 р 2 міс 5 дн» (без «+»). */
  M.dateGap = function (from, to) {
    var a = new Date(from), b = new Date(to);
    if (isNaN(a) || isNaN(b) || b < a) return '';
    var m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
    var d = b.getDate() - a.getDate();
    if (d < 0) { m--; d += new Date(b.getFullYear(), b.getMonth(), 0).getDate(); }
    var y = Math.floor(m / 12); m = m % 12;
    var p = [];
    if (y) p.push(y + ' р');
    if (m) p.push(m + ' міс');
    if (d || !p.length) p.push(d + ' дн');
    return p.join(' ');
  };

  /* Підсумок історії (hist — від нових): скільки під наглядом, динаміка ваги, кількість за типами, контраст. */
  M.patientSummary = function (hist) {
    var E = M.env, old = hist[hist.length - 1], neu = hist[0], byType = {};
    hist.forEach(function (s) { var m = E.modalityOf(s); byType[m] = (byType[m] || 0) + 1; });
    var withC = hist.filter(function (s) { return E.modalityDef(s).contrast; });
    return {
      span: hist.length > 1 ? M.dateGap(old.date, neu.date) : '',
      weights: hist.slice().reverse().map(function (s) { return String(s.weight || '').trim().replace(',', '.'); }).filter(function (x) { return x && !isNaN(+x); }),
      byType: byType,
      contrast: withC.length ? { n: withC.filter(function (s) { return s.withContrast; }).length, of: withC.length, type: E.modalityOf(withC[0]) } : null
    };
  };
  /* Рядки історії: інтервал від попереднього дослідження, діагнози з позначкою «нове порівняно з попереднім». */
  M.historyItems = function (hist) {
    var key = function (x) { return String(x || '').trim().toLowerCase(); };
    return hist.map(function (s, i) {
      var prev = hist[i + 1], prevDx = prev ? (prev.pathologies || []).map(function (p) { return key(p && p.diagnosis); }) : null;
      return {
        study: s, first: !prev, gap: prev ? M.dateGap(prev.date, s.date) : '',
        dx: (s.pathologies || []).filter(function (p) { return p && p.diagnosis; }).map(function (p) {
          return { name: p.diagnosis, isNew: !!prevDx && prevDx.indexOf(key(p.diagnosis)) === -1 };
        })
      };
    });
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = M;
})(typeof globalThis !== 'undefined' ? globalThis : this);
