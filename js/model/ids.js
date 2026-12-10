/* 🔢 ID і порядкові номери (без сторінки).
   ID розбивається на префікс і число в кінці («33564732-2393» → «33564732-» + 2393). */
(function (root) {
  'use strict';
  var M = root.CTModel || (root.CTModel = {});

  M.idParts = function (id) { var m = /^(.*?)(\d+)$/.exec(String(id || '').trim()); return m ? { pre: m[1], n: parseInt(m[2], 10), w: m[2].length } : null; };

  /* Пропуски поруч із новим ID: серед 10 найближчих номерів з тим самим префіксом (у журналі й кошику).
     Понад 10 пропусків — нумерація не суцільна, нічого не кажемо; найближчий далі ніж за 50 — можлива помилка в ID (far). */
  M.checkIdGaps = function (id, all, ignored) {
    var p = M.idParts(id);
    if (!p) return null;
    ignored = ignored || [];
    var pad = /^0/.test(String(id).trim().slice(p.pre.length));
    var fmt = function (n) { var s = String(n); while (pad && s.length < p.w) s = '0' + s; return p.pre + s; };
    var others = all.map(function (s) { return s.id === id ? null : M.idParts(s.id); }).filter(function (q) { return q && q.pre === p.pre; });
    if (!others.length) return null;
    var present = {};
    others.forEach(function (q) { present[q.n] = 1; });
    var near = others.map(function (q) { return q.n; }).filter(function (n, i, a) { return a.indexOf(n) === i; })
      .sort(function (a, b) { return Math.abs(a - p.n) - Math.abs(b - p.n) || a - b; }).slice(0, 10);
    var res = { id: id, missing: [], far: null };
    if (Math.abs(near[0] - p.n) > 50) { res.far = fmt(near[0]); return res; }
    var lo = Math.min.apply(null, near.concat([p.n])), hi = Math.max.apply(null, near.concat([p.n])), miss = [];
    for (var k = lo + 1; k < hi && miss.length <= 10; k++) if (!present[k] && k !== p.n) miss.push(fmt(k));
    if (miss.length > 10) return res;
    res.missing = miss.filter(function (x) { return ignored.indexOf(x) === -1; });
    return res;
  };

  /* Усі прогалини в нумерації (журнал + кошик — зайняті), групи за префіксом. Розрив > jump — «стрибок» (нова серія?).
     Повертає { gaps:[{missing:[ID], a, b}], jumps:[{a, b, diff, key}], count, ranges:{префікс:[мін, макс]} }. */
  M.IDGAP_JUMP = 50;
  M.findIdGaps = function (all, ignored, jump) {
    var groups = {}, ign = ignored || [];
    jump = jump || M.IDGAP_JUMP;
    all.forEach(function (s) {
      var p = M.idParts(s.id); if (!p) return;
      var pad = /^0/.test(String(s.id).trim().slice(p.pre.length));
      var g = groups[p.pre] || (groups[p.pre] = { pre: p.pre, byN: {}, w: p.w, pad: false });
      if (!g.byN[p.n]) g.byN[p.n] = s;
      if (pad) { g.pad = true; g.w = Math.max(g.w, p.w); }
    });
    var res = { gaps: [], jumps: [], count: 0, ranges: {} };
    Object.keys(groups).forEach(function (gk) {
      var g = groups[gk], pre = g.pre, ns = Object.keys(g.byN).map(Number).sort(function (a, b) { return a - b; });
      if (ns.length < 2) return;
      var fmt = function (n) { var x = String(n); while (g.pad && x.length < g.w) x = '0' + x; return pre + x; };
      res.ranges[pre] = [fmt(ns[0]), fmt(ns[ns.length - 1])];
      for (var i = 1; i < ns.length; i++) {
        var a = ns[i - 1], b = ns[i], diff = b - a;
        if (diff <= 1) continue;
        if (diff > jump + 1) {
          var key = 'jump:' + fmt(a) + '>' + fmt(b);
          if (ign.indexOf(key) === -1) res.jumps.push({ a: g.byN[a], b: g.byN[b], diff: diff, key: key });
          continue;
        }
        var miss = [];
        for (var k = a + 1; k < b; k++) { var id = fmt(k); if (ign.indexOf(id) === -1) miss.push(id); }
        if (miss.length) { res.gaps.push({ missing: miss, a: g.byN[a], b: g.byN[b] }); res.count += miss.length; }
      }
    });
    var dt = function (x) { return String(x.b.date || ''); };
    var num = function (x) { var q = M.idParts(x.b.id); return q ? q.n : 0; };
    res.gaps.sort(function (x, y) { return dt(y).localeCompare(dt(x)) || num(y) - num(x); });   // свіжіші — зверху
    return res;
  };

  /* Однакові ID у різних досліджень (різні uid) — так буває, коли на двох комп'ютерах до «Зберегти» внесли різні
     дослідження з тим самим номером. Нічого не перезаписуємо: ID лишає запис із найменшим uid (старі записи
     'id:…' завжди раніше нових 'u-…'), інші отримують «<ID>-дубль» («-дубль2»…) і позначку idClash для лікаря.
     Правило однакове на всіх комп'ютерах — тож після обміну змінами всі приходять до того самого результату.
     Змінює записи; повертає перейменовані [{ study, was }]. */
  M.resolveIdClashes = function (list) {
    var byId = {}, taken = {}, out = [];
    list.forEach(function (s) { if (!s || s.id == null) return; taken[s.id] = 1; (byId[s.id] || (byId[s.id] = [])).push(s); });
    Object.keys(byId).forEach(function (id) {
      var g = byId[id];
      if (g.length < 2) return;
      g.sort(function (a, b) { return String(a.uid) < String(b.uid) ? -1 : String(a.uid) > String(b.uid) ? 1 : 0; });
      g.slice(1).forEach(function (s, i) {
        var n = i + 1, cand;
        do { cand = id + '-дубль' + (n > 1 ? n : ''); n++; } while (taken[cand]);
        taken[cand] = 1;
        s.idClash = { was: id, at: new Date().toISOString() };
        s.id = cand;
        out.push({ study: s, was: id });
      });
    });
    return out;
  };

  /* Порядковий № (замість ID для Gemini). Номер не змінюється й не повторюється. Без номера — за датою, потім за ID;
     якщо два комп'ютери дали той самий номер — старіше лишає, інше отримує наступний вільний.
     list — активні дослідження; max — найбільший уже виданий номер. Змінює записи; повертає { changed, max }. */
  M.seqOrder = function (a, b) {
    var da = a.date || '', db = b.date || '';
    if (da !== db) return da < db ? -1 : 1;
    return String(a.id).localeCompare(String(b.id), 'uk', { numeric: true });
  };
  M.maxSeq = function (list) { var m = 0; list.forEach(function (s) { var n = +s.seq; if (n > m) m = n; }); return m; };
  M.assignSeq = function (list, max) {
    var byNum = {}, need = [], next = max || 0;
    list.slice().sort(M.seqOrder).forEach(function (s) {
      var n = +s.seq;
      if (!(n > 0) || Math.floor(n) !== n || byNum[n]) { need.push(s); return; }
      byNum[n] = s;
    });
    need.forEach(function (s) { s.seq = ++next; });
    return { changed: need.length > 0, max: next };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = M;
})(typeof globalThis !== 'undefined' ? globalThis : this);
