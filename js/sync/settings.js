/* ⚙ Спільні налаштування журналу — аркуш «Налаштування» Google Таблиці: Ключ | Значення | Змінено.
   Зараз там пароль на видалення (лише хеш, не сам пароль). Під час «Зберегти»: якщо на цьому комп'ютері
   значення змінили пізніше, ніж у таблиці, — пишемо в таблицю, інакше — беремо з таблиці. */
(function () {
  if (window.CT_BACKEND === 'server') return;   // з власного сервера — Google-синхронізація не працює (js/server/client.js)
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});
  var TAB = 'Налаштування', HEADERS = ['Ключ', 'Значення', 'Змінено'];
  var SHARED = {   // ключ у таблиці → як прочитати / записати локально
    password: {
      get: function () { var r = window.passwordRecord && window.passwordRecord(); return r ? { v: JSON.stringify({ h: r.h, s: r.s }), at: r.at || '' } : null; },
      set: function (v, at) { try { var o = JSON.parse(v); if (o && o.h && o.s) window.CTSettings.setJson('password', { h: o.h, s: o.s, at: at }); } catch (e) {} }
    }
  };
  var tabReady = '';
  async function ensureTab(tok, ss) {
    if (tabReady === ss) return;
    var added = await CT_.G.ensureTabs(tok, ss, [[TAB, false]]);
    if (added.length) await CT_.G.write(tok, ss, "'" + TAB + "'!A1:C1", [HEADERS]);
    tabReady = ss;
  }
  async function sync(tok) {
    var ss = CT_.S.meta && CT_.S.meta.ss;
    if (!ss) return;
    await ensureTab(tok, ss);
    var rows = await CT_.G.rows(tok, ss, TAB, 2, 200, 'C'), remote = {}, rowOf = {};
    rows.forEach(function (r, i) { var k = String(r[0] || '').trim(); if (k) { remote[k] = { v: String(r[1] || ''), at: String(r[2] || '') }; rowOf[k] = i + 2; } });
    var next = rows.length + 2;
    for (var k in SHARED) {
      var loc = SHARED[k].get(), rem = remote[k];
      if (rem && (!loc || rem.at > loc.at)) { if (!loc || rem.v !== loc.v) SHARED[k].set(rem.v, rem.at); }
      else if (loc && (!rem || loc.at > rem.at || rem.v !== loc.v)) {
        var row = rowOf[k] || next++;
        await CT_.G.write(tok, ss, "'" + TAB + "'!A" + row + ':C' + row, [[k, loc.v, loc.at]]);
      }
    }
  }
  CT_.settingsSync = sync;
  window.CTSyncSettings = { touch: function () {} };
  CTServices.provide('google', { settings: { changed: window.CTSyncSettings.touch } });   // зміна вже має свіжу дату «at» — запишеться під час «Зберегти»
})();
