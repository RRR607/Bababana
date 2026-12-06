/* 📅 Закріплені лікарі графіка — аркуш «Кеш графіка» в Google Таблиці журналу (спільний для комп'ютерів).
   Аркуш тримає повний список: Порядок | Лікар | Закріплено. Будь-яка зміна переписує список цілком;
   локальна копія — CTStore «schedulePins» {list:[{name, at}], dirty}. Поки зміну не записано (dirty),
   локальний список головніший; інакше береться той, що в таблиці. */
(function () {
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});
  var TAB = 'Кеш графіка', HEADERS = ['Порядок', 'Лікар', 'Закріплено'];
  var tabReady = '';

  function state() {
    var s = window.CTStore.get('schedulePins');
    if (!s || !Array.isArray(s.list)) s = { list: [], dirty: false };
    return s;
  }
  function setState(s) { window.CTStore.set('schedulePins', s); }
  async function ensureTab(tok, ss) {
    if (tabReady === ss) return;
    var added = await CT_.G.ensureTabs(tok, ss, [[TAB, false]]);
    if (added.length) await CT_.G.write(tok, ss, "'" + TAB + "'!A1:C1", [HEADERS]);
    tabReady = ss;
  }
  function stamp(iso) {
    var d = new Date(iso || Date.now()); if (isNaN(d)) return String(iso || '');
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  async function readRemote(tok, ss) {
    var rows = await CT_.G.rows(tok, ss, TAB, 2, 1000, 'C');
    return rows.filter(function (r) { return r[1] && String(r[1]).trim(); })
      .map(function (r, i) { return { o: +r[0] || (i + 1), name: String(r[1]).trim(), at: r[2] ? String(r[2]) : '' }; })
      .sort(function (a, b) { return a.o - b.o; })
      .map(function (r) { return { name: r.name, at: r.at }; });
  }
  /* Синхронізувати: dirty → записати свій список; інакше — прочитати з таблиці. Повертає актуальний список. */
  async function sync(tok) {
    var ss = CT_.S.meta && CT_.S.meta.ss;
    if (!ss) return null;                       // таблиці ще немає — з'явиться після першого «Зберегти»
    await ensureTab(tok, ss);
    var s = state(), remote = await readRemote(tok, ss);
    if (s.dirty) {
      var rows = s.list.map(function (p, i) { return [i + 1, p.name, p.at || stamp()]; });
      var n = Math.max(rows.length, remote.length);
      while (rows.length < n) rows.push(['', '', '']);
      if (n) await CT_.G.write(tok, ss, "'" + TAB + "'!A2:C" + (n + 1), rows);
      var cur = state();
      if (JSON.stringify(cur.list) === JSON.stringify(s.list)) { cur.dirty = false; setState(cur); }
      return cur.list;
    }
    s.list = remote; s.pulledAt = new Date().toISOString(); setState(s);
    return remote;
  }
  CT_.schedSync = sync;
  CT_.TAB_SCHED = TAB;

  window.CTSchedPins = {
    list: function () { return state().list.slice(); },
    dirty: function () { return !!state().dirty; },
    set: function (list) { setState({ list: list.map(function (p) { return { name: p.name, at: p.at || stamp() }; }), dirty: true }); },
    stamp: stamp,
    configured: function () { return !!(CT_.client && CT_.client()); },
    /* interactive=false: без вікна входу (якщо токена немає — кидає {needLogin}). */
    sync: function (interactive) {
      if (!CT_.client || !CT_.client()) return Promise.resolve(null);
      return CT_.getToken(!!interactive).then(function (tok) { return sync(tok); }, function (e) {
        if (e instanceof CT_.NeedLogin) e.needLogin = true;
        throw e;
      });
    }
  };
})();
