/* 📊 Статистика: межі періоду й підрахунки (без сторінки). */
(function (root) {
  'use strict';
  var M = root.CTModel || (root.CTModel = {});

  M.STAT_PERIODS = ['month', '3m', 'year', 'all', 'custom'];
  function addMonths(d, n) { var r = new Date(d); var day = r.getDate(); r.setDate(1); r.setMonth(r.getMonth() + n); r.setDate(Math.min(day, new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate())); return r; }
  /* Межі періоду: { from, to } включно («РРРР-ММ-ДД») і попередній такий самий період prev (або null). */
  M.statsRange = function (s, now) {
    var day = M.env.localDay;
    now = now || new Date();
    var to = new Date(now.getFullYear(), now.getMonth(), now.getDate()), from, prevFrom, prevTo;
    if (s.p === 'all') return { from: '', to: '', prev: null };
    if (s.p === 'custom') {
      var f = s.from ? new Date(s.from) : null, t = s.to ? new Date(s.to) : null;
      if (!f || isNaN(f) || !t || isNaN(t) || f > t) return { from: s.from || '', to: s.to || '', prev: null };
      var days = Math.round((t - f) / 864e5) + 1;
      prevTo = new Date(f.getTime() - 864e5); prevFrom = new Date(prevTo.getTime() - (days - 1) * 864e5);
      return { from: day(f), to: day(t), prev: { from: day(prevFrom), to: day(prevTo) } };
    }
    if (s.p === 'year') {
      // поточний календарний рік: з 1 січня до сьогодні; порівняння — той самий відрізок минулого року
      var py = to.getFullYear() - 1, pd = Math.min(to.getDate(), new Date(py, to.getMonth() + 1, 0).getDate());
      return { from: day(new Date(to.getFullYear(), 0, 1)), to: day(to), prev: { from: day(new Date(py, 0, 1)), to: day(new Date(py, to.getMonth(), pd)) } };
    }
    var m = s.p === 'month' ? 1 : 3;
    from = new Date(addMonths(to, -m).getTime() + 864e5);
    prevTo = new Date(from.getTime() - 864e5);
    prevFrom = new Date(addMonths(prevTo, -m).getTime() + 864e5);
    return { from: day(from), to: day(to), prev: { from: day(prevFrom), to: day(prevTo) } };
  };
  M.inRange = function (st, r) {
    var d = String(st.date || '');
    if (!r.from && !r.to) return true;
    if (!d) return false;
    return (!r.from || d >= r.from) && (!r.to || d <= r.to);
  };
  M.STAT_CAT = /^(кіт|кішка|кот|кошка)$/i;
  /* Кількість: усього, за типами, з контрастом / без (лише типи з контрастом), собаки, коти. */
  M.statsCount = function (list) {
    var E = M.env, c = { all: list.length, contrast: 0, noContrast: 0, dogs: 0, cats: 0 };
    E.modalityKeys().forEach(function (k) { c[k] = 0; });
    list.forEach(function (s) {
      var d = E.modalityDef(s);
      c[d.key] = (c[d.key] || 0) + 1;
      if (d.contrast) { if (s.withContrast) c.contrast++; else c.noContrast++; }
      var sp = String(s.species || '').trim();
      if (/^собака$/i.test(sp)) c.dogs++;
      else if (M.STAT_CAT.test(sp)) c.cats++;
    });
    return c;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = M;
})(typeof globalThis !== 'undefined' ? globalThis : this);
