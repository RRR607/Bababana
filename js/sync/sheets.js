(function () {
  if (window.CT_BACKEND === 'server') return;   // з власного сервера — Google-синхронізація не працює (js/server/client.js)
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});

  // ── синхронізація ─────────────────────────────────────────────────────
  var TABS = [[CT_.TAB_STUDIES, false], [CT_.TAB_DX, false], [CT_.TAB_LOG, true], [CT_.TAB_GEMINI, false], [CT_.TAB_PCACHE, false], [CT_.TAB_LEARN, false], [CT_.TAB_PTEST, false]];

  async function ensureWorkspace(tok) {
    var m = CT_.S.meta;
    if (!(await CT_.G.alive(tok, m.root))) m.root = (await CT_.G.findByRole(tok, 'root')) || (await CT_.G.createFolder(tok, CT_.ROOT_NAME, null, 'root'));
    var prevSs = m.ss;
    if (!(await CT_.G.alive(tok, m.ss))) {
      var ss = await CT_.G.findByRole(tok, 'db');
      if (!ss) {
        ss = await CT_.G.createSheet(tok, TABS);
        await CT_.G.move(tok, ss, m.root).catch(function () {});
        await CT_.G.setRole(tok, ss, 'db');
        await CT_.G.write(tok, ss, "'" + CT_.TAB_LOG + "'!A1:E1", [CT_.LOG_HEADERS]);
        await CT_.G.write(tok, ss, "'" + CT_.TAB_GEMINI + "'!A1:G1", [CT_.GEMINI_HEADERS]);
        await CT_.G.write(tok, ss, "'" + CT_.TAB_PCACHE + "'!A1:G1", [CT_.PCACHE_HEADERS]);
        await CT_.G.write(tok, ss, "'" + CT_.TAB_LEARN + "'!A1:K1", [CT_.LEARN_HEADERS]);
        await CT_.G.write(tok, ss, "'" + CT_.TAB_PTEST + "'!A1:J1", [CT_.PTEST_HEADERS]);
      }
      m.ss = ss;
      if (prevSs && prevSs !== ss) resetRemote();
    }
    var added = await CT_.G.ensureTabs(tok, m.ss, TABS);
    if (added.indexOf(CT_.TAB_LOG) !== -1) await CT_.G.write(tok, m.ss, "'" + CT_.TAB_LOG + "'!A1:E1", [CT_.LOG_HEADERS]);
    if (added.indexOf(CT_.TAB_GEMINI) !== -1) await CT_.G.write(tok, m.ss, "'" + CT_.TAB_GEMINI + "'!A1:G1", [CT_.GEMINI_HEADERS]);
    if (added.indexOf(CT_.TAB_PCACHE) !== -1) await CT_.G.write(tok, m.ss, "'" + CT_.TAB_PCACHE + "'!A1:G1", [CT_.PCACHE_HEADERS]);
    if (added.indexOf(CT_.TAB_LEARN) !== -1) await CT_.G.write(tok, m.ss, "'" + CT_.TAB_LEARN + "'!A1:K1", [CT_.LEARN_HEADERS]);
    if (added.indexOf(CT_.TAB_PTEST) !== -1) await CT_.G.write(tok, m.ss, "'" + CT_.TAB_PTEST + "'!A1:J1", [CT_.PTEST_HEADERS]);
    if (!(await CT_.G.alive(tok, m.protocols))) {
      m.protocols = (await CT_.G.findByRole(tok, 'protocols')) || (await CT_.G.createFolder(tok, CT_.PROTOCOLS, m.root, 'protocols'));
      m.folders = {};
    }
    if (!m.email) m.email = await CT_.G.about(tok);
    CT_.saveState();
  }
  function resetRemote() {
    Object.keys(CT_.S.rec).forEach(function (id) { CT_.S.rec[id] = { dirty: true, ver: CT_.S.rec[id].ver + 1, row: 0 }; });
    Object.keys(CT_.S.tomb).forEach(function (id) { if (!CT_.S.tomb[id].dirty) delete CT_.S.tomb[id]; else CT_.S.tomb[id].row = 0; });
    Object.keys(CT_.S.files).forEach(function (id) { var f = CT_.S.files[id]; if (f.deleted) delete CT_.S.files[id]; else if (!f.pending) delete CT_.S.files[id]; });
    CT_.S.meta.pulled = 1; CT_.S.meta.folders = {};
    CT_.S.meta.snapTried = false; CT_.S.meta.snapUpTo = 0;
    if (CT_.S.meta.gm) { CT_.S.meta.gm.pulled = 1; CT_.S.meta.gm.layout = ''; }   // нова таблиця — лічильник Gemini перечитуємо з неї
    if (CT_.S.meta.pc) { CT_.S.meta.pc.pulled = 1; CT_.S.meta.pc.layout = ''; }   // і кеш протоколів теж
  }

  // ── спільний лічильник Gemini (аркуш «Gemini») ─────────────────────────
  // Кожен запит до Gemini з будь-якого комп'ютера — рядок в аркуші. Кожен комп'ютер дочитує нові
  // рядки (як чергу змін) і рахує запити й токени за поточну Google-добу для всіх моделей.
  // Свої події враховуються одразу (до запису в таблицю), а повтор при читанні відсікається за ID.
  function gmState() {
    var g = CT_.S.meta.gm || (CT_.S.meta.gm = {});
    g.pulled = g.pulled || 1; g.day = g.day || ''; g.models = g.models || {}; g.limits = g.limits || {}; g.ids = g.ids || {};
    CT_.S.gmPending = CT_.S.gmPending || [];
    return g;
  }
  function gmApply(ev) {
    var g = gmState();
    if (!ev || !ev.model) return;
    if (ev.limits && typeof ev.limits === 'object') {
      var L = g.limits[ev.model] || (g.limits[ev.model] = {});
      Object.keys(ev.limits).forEach(function (k) { if (typeof ev.limits[k] === 'number' && ev.limits[k] > 0) L[k] = ev.limits[k]; });
    }
    if (!ev.day) return;
    if (ev.day > g.day) { g.day = ev.day; g.models = {}; g.ids = {}; }   // нова Google-доба
    if (ev.day !== g.day || (ev.id && g.ids[ev.id])) return;
    if (ev.id) g.ids[ev.id] = 1;
    var m = g.models[ev.model] || (g.models[ev.model] = { req: 0, tok: 0, minute: [] });
    var t = new Date(ev.at).getTime() || Date.now();
    if (ev.kind === 'ok') {
      m.req++; m.tok += +ev.tokens || 0;
      m.minute = (m.minute || []).filter(function (x) { return Date.now() - x < 60000; });
      if (Date.now() - t < 60000) m.minute.push(t);
    } else if (ev.kind === 'quota' && ev.exhausted) m.exhausted = true;
  }
  function gmRow(ev) {
    var lim = ev.limits || ev.exhausted ? Object.assign({}, ev.limits || {}, ev.exhausted ? { exhausted: true } : {}) : null;
    return [ev.at, ev.day, ev.model, ev.kind, ev.tokens || 0, lim ? JSON.stringify(lim) : '', ev.id];
  }
  function geminiEvent(ev) {
    ev = Object.assign({ at: new Date().toISOString(), id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) }, ev);
    gmApply(ev);
    if (CT_.client()) {                         // без Google рахуємо лише локально
      CT_.S.gmPending.push(ev);
      if (CT_.S.gmPending.length > 1000) CT_.S.gmPending.splice(0, CT_.S.gmPending.length - 1000);
      scheduleGmFlush();
    }
    CT_.saveState();
  }
  CT_.gmTimer = null;
  function scheduleGmFlush() {
    clearTimeout(CT_.gmTimer);
    CT_.gmTimer = setTimeout(function () {
      if (!CT_.S.meta.ss || !(CT_.cachedToken() || (CT_.remembering() && CT_.refreshToken()))) return;   // підуть із наступним «Зберегти»
      if (!(CT_.S.gmPending || []).length && !(CT_.S.pcPending || []).length && !(CT_.S.lnPending || []).length && !(CT_.S.ptPending || []).length) return;
      CT_.enqueue(function () { return CT_.getToken(false).then(function (tok) { return gmFlush(tok).then(function () { return pcFlush(tok); }).then(function () { return lnFlush(tok); }).then(function () { return ptFlush(tok); }); }); })
        .catch(function (e) { if (!(e instanceof CT_.NeedLogin)) console.warn('Лічильник Gemini не записано:', e); });
    }, window.CT_GM_FLUSH_DELAY !== undefined ? window.CT_GM_FLUSH_DELAY : 1500);
  }
  async function gmFlush(tok) {
    gmState();
    if (!CT_.S.meta.ss || !CT_.S.gmPending.length) return 0;
    var batch = CT_.S.gmPending.slice(0, 500);
    await gmMigrate(tok);
    await CT_.G.append(tok, CT_.S.meta.ss, CT_.TAB_GEMINI, batch.map(gmRow), 'G');
    CT_.S.gmPending.splice(0, batch.length);
    CT_.saveState();
    return batch.length;
  }
  // стара розкладка мала другим стовпцем «Комп'ютер»; у новій другий — Google-доба (рррр-мм-дд)
  function gmIsOldRow(r) { return !/^\d{4}-\d{2}-\d{2}$/.test(String(r[1] || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(r[2] || '')); }
  async function gmMigrate(tok) {
    var g = gmState();
    if (g.layout === 2 + ':' + CT_.S.meta.ss) return;
    await dropComputerColumn(tok, CT_.TAB_GEMINI, CT_.GEMINI_HEADERS, gmIsOldRow);
    g.layout = 2 + ':' + CT_.S.meta.ss;
    CT_.saveState();
  }
  async function gmPull(tok) {
    var g = gmState(), n = 0;
    await gmMigrate(tok);
    for (;;) {
      var from = g.pulled + 1;
      var rows = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_GEMINI, from, 2000, 'H');
      if (!rows.length) break;
      rows.forEach(function (r) {
        if (gmIsOldRow(r)) r = [r[0]].concat(r.slice(2));   // рядок від комп'ютера зі старою версією сайту
        var lim = null;
        try { lim = r[5] ? JSON.parse(r[5]) : null; } catch (e) {}
        gmApply({ at: r[0], day: String(r[1] || ''), model: r[2], kind: r[3], tokens: +r[4] || 0, limits: lim, id: r[6],
                  exhausted: r[3] === 'quota' && !!(lim && lim.exhausted) });
      });
      g.pulled = from + rows.length - 1;
      n += rows.length;
      if (rows.length < 2000) break;
    }
    if (n) CT_.saveState();
    return n;
  }
  // ── аркуш «Тести промту»: підсумки кожного 🧪 тесту (спільні для комп'ютерів) ──
  function ptState() {
    var t = CT_.S.meta.pt || (CT_.S.meta.pt = {});
    if (t.ss !== CT_.S.meta.ss) { t.ss = CT_.S.meta.ss; t.pulled = 1; }
    t.pulled = t.pulled || 1;
    if (t.pulled > 1 && window.CTStore.get('ptHistory') === undefined) t.pulled = 1;   // локальна копія загубилась — перечитати з таблиці
    CT_.S.ptPending = CT_.S.ptPending || [];
    return t;
  }
  function ptMirror() { return window.CTStore.get('ptHistory') || []; }
  function ptAdd(list) {
    var m = ptMirror(), have = {};
    m.forEach(function (e) { have[e.id] = 1; });
    var add = list.filter(function (e) { return e && e.id && !have[e.id]; });
    if (add.length) window.CTStore.set('ptHistory', m.concat(add).slice(-1000));
    return add.length;
  }
  function promptTestSave(r) {
    r = Object.assign({ at: new Date().toISOString(), id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, r);
    ptAdd([r]);
    ptState();
    if (CT_.client()) { CT_.S.ptPending.push(r); scheduleGmFlush(); }
    CT_.saveState();
    return r;
  }
  async function ptFlush(tok) {
    ptState();
    if (!CT_.S.meta.ss || !CT_.S.ptPending.length) return 0;
    var batch = CT_.S.ptPending.slice(0, 200);
    await CT_.G.append(tok, CT_.S.meta.ss, CT_.TAB_PTEST, batch.map(function (e) {
      return [e.at, e.version || '', e.prompt || '', e.models || '', e.n || 0, e.exact || 0, e.recall || 0, e.extra || 0, e.errors || 0, e.id];
    }), 'J');
    CT_.S.ptPending.splice(0, batch.length);
    CT_.saveState();
    return batch.length;
  }
  async function ptPull(tok) {
    var t = ptState(), n = 0;
    for (;;) {
      var from = t.pulled + 1;
      var rows = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_PTEST, from, 2000, 'J');
      if (!rows.length) break;
      n += ptAdd(rows.filter(function (r) { return r[9]; }).map(function (r) {
        return { at: r[0], version: r[1] || '', prompt: r[2] || '', models: r[3] || '', n: +r[4] || 0, exact: +r[5] || 0,
                 recall: +r[6] || 0, extra: +r[7] || 0, errors: +r[8] || 0, id: r[9] };
      }));
      t.pulled = from + rows.length - 1;
      if (rows.length < 2000) break;
    }
    CT_.saveState();
    return n;
  }

  // ── аркуш «Навчання»: рішення лікаря щодо пропозицій Gemini ─────────────
  // Кожна подія — рядок (прийнято / відхилено / додано лікарем / видалено лікарем) з № і знеособленим висновком.
  // Локальне дзеркало (CTStore «learning») — з усіх комп'ютерів; з нього будується звіт для аналізу.
  function lnState() {
    var l = CT_.S.meta.ln || (CT_.S.meta.ln = {});
    if (l.ss !== CT_.S.meta.ss) { l.ss = CT_.S.meta.ss; l.pulled = 1; }
    l.pulled = l.pulled || 1;
    if (l.pulled > 1 && window.CTStore.get('learning') === undefined) l.pulled = 1;   // локальна копія загубилась — перечитати з таблиці
    CT_.S.lnPending = CT_.S.lnPending || [];
    return l;
  }
  function lnMirror() { return window.CTStore.get('learning') || []; }
  function lnAdd(evs) {
    var m = lnMirror(), have = {};
    m.forEach(function (e) { have[e.id] = 1; });
    var add = evs.filter(function (e) { return e && e.id && !have[e.id]; });
    if (!add.length) return 0;
    m = m.concat(add);
    if (m.length > 20000) m = m.slice(m.length - 20000);
    window.CTStore.set('learning', m);
    return add.length;
  }
  function lnRow(e) {
    return [e.at, e.num ? String(e.num) : '', e.species || '', e.age || '', e.event, e.diagnosis || '', e.location || '',
            e.model || '', e.key || '', e.text || '', e.id];
  }
  function learnEvents(evs) {
    var t = Date.now();
    evs = (evs || []).map(function (e, i) {
      return Object.assign({ at: new Date(t).toISOString(), id: 'l' + t.toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 6) }, e);
    });
    if (!evs.length) return;
    lnAdd(evs);
    lnState();
    if (CT_.client()) {
      CT_.S.lnPending = CT_.S.lnPending.concat(evs);
      if (CT_.S.lnPending.length > 5000) CT_.S.lnPending.splice(0, CT_.S.lnPending.length - 5000);
      scheduleGmFlush();
    }
    CT_.saveState();
  }
  async function lnFlush(tok) {
    lnState();
    if (!CT_.S.meta.ss || !CT_.S.lnPending.length) return 0;
    var batch = CT_.S.lnPending.slice(0, 500);
    await CT_.G.append(tok, CT_.S.meta.ss, CT_.TAB_LEARN, batch.map(lnRow), 'K');
    CT_.S.lnPending.splice(0, batch.length);
    CT_.saveState();
    return batch.length;
  }
  async function lnPull(tok) {
    var l = lnState(), n = 0;
    for (;;) {
      var from = l.pulled + 1;
      var rows = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_LEARN, from, 2000, 'K');
      if (!rows.length) break;
      n += lnAdd(rows.filter(function (r) { return r[10]; }).map(function (r) {
        return { at: r[0], num: String(r[1] || ''), species: r[2] || '', age: r[3] || '', event: r[4] || '', diagnosis: r[5] || '',
                 location: r[6] || '', model: r[7] || '', key: r[8] || '', text: r[9] || '', id: r[10] };
      }));
      l.pulled = from + rows.length - 1;
      if (rows.length < 2000) break;
    }
    CT_.saveState();
    return n;
  }

  // ── кеш протоколів (аркуш «Кеш протоколів») ────────────────────────────
  // Ключ — відбиток тексту висновку (без різниці в пробілах і регістрі). Рядок у таблиці: номер
  // протоколу, ким зроблено (Gemini · модель / Лікар), діагнози. Повторний протокол бере діагнози
  // звідси без запиту до Gemini. Таблиця лише доповнюється; діє останній рядок для ключа.
  // Локально тримається дзеркало (S.meta.pc.map), щоб пошук був миттєвим і працював без мережі.
  function pcState() {
    var c = CT_.S.meta.pc || (CT_.S.meta.pc = {});
    c.pulled = c.pulled || 1; c.map = c.map || {};
    CT_.S.pcPending = CT_.S.pcPending || [];
    return c;
  }
  function protoKey(text) {
    return CT_.hashStr(String(text || '').toLowerCase().replace(/[ʼ’']/g, "'").replace(/\s+/g, ' ').trim());
  }
  function pcApply(e) {
    if (!e || !e.key || !Array.isArray(e.items)) return;
    var c = pcState(), old = c.map[e.key];
    if (old && String(old.at) > String(e.at)) return;      // діє найновіший запис
    c.map[e.key] = { at: e.at, num: e.num ? String(e.num) : '', source: e.source, model: e.model || '', items: e.items };
  }
  function pcRow(e) {
    var readable = e.items.map(function (x) { return x.diagnosis + (x.location ? ' (' + x.location + ')' : ''); }).join('; ') || '— патологій не знайдено';
    return [e.at, e.num ? String(e.num) : '', e.key, e.source, e.model || '', readable, JSON.stringify({ v: 1, items: e.items })];
  }
  function protoCachePut(e) {
    e = Object.assign({ at: new Date().toISOString() }, e);
    e.items = (e.items || []).map(function (x) {
      return { diagnosis: x.diagnosis, location: x.location || '', notes: x.notes || '' };
    });
    pcApply(e);
    if (CT_.client()) {
      CT_.S.pcPending.push(e);
      if (CT_.S.pcPending.length > 500) CT_.S.pcPending.splice(0, CT_.S.pcPending.length - 500);
      scheduleGmFlush();              // той самий фоновий запис, що й для лічильника Gemini
    }
    CT_.saveState();
    return e;
  }
  function protoCacheGet(key) { var c = pcState(); return c.map[key] || null; }
  async function pcFlush(tok) {
    pcState();
    if (!CT_.S.meta.ss || !CT_.S.pcPending.length) return 0;
    var batch = CT_.S.pcPending.slice(0, 200);
    await pcMigrate(tok);
    await CT_.G.append(tok, CT_.S.meta.ss, CT_.TAB_PCACHE, batch.map(pcRow), 'G');
    CT_.S.pcPending.splice(0, batch.length);
    CT_.saveState();
    return batch.length;
  }
  /* Один раз на таблицю: прибираємо зі старих рядків стовпець «Комп'ютер» (B), щоб аркуш мав одну розкладку
     (7 стовпців замість 8). Рядки, вже записані по-новому, лишаються як є. */
  async function dropComputerColumn(tok, tab, headers, isOldRow) {
    var head = await CT_.G.rows(tok, CT_.S.meta.ss, tab, 1, 1, 'H');
    if (!head[0] || head[0][1] !== CT_.PCACHE_OLD_HEADER) return false;
    var all = [], from = 1;
    for (;;) {
      var part = await CT_.G.rows(tok, CT_.S.meta.ss, tab, from, 2000, 'H');
      all = all.concat(part);
      if (part.length < 2000) break;
      from += part.length;
    }
    var fixed = all.map(function (r, i) {
      var row = i === 0 ? headers.slice() : isOldRow(r) ? [r[0]].concat(r.slice(2, 8)) : r.slice(0, 7);
      while (row.length < 7) row.push('');
      return row.concat(['']);   // очищаємо колишній 8-й стовпець
    });
    await CT_.G.write(tok, CT_.S.meta.ss, "'" + tab + "'!A1:H" + fixed.length, fixed);
    return true;
  }
  function pcIsOldRow(r) { return r.length >= 8 || (r[7] && String(r[7]).charAt(0) === '{'); }
  async function pcMigrate(tok) {
    var c = pcState();
    if (c.layout === 3 + ':' + CT_.S.meta.ss) return;
    var dropped = await dropComputerColumn(tok, CT_.TAB_PCACHE, CT_.PCACHE_HEADERS, pcIsOldRow);
    await pcIdsToSeq(tok, dropped);
    c.layout = 3 + ':' + CT_.S.meta.ss;
    CT_.saveState();
  }
  /* Один раз на таблицю: у стовпці B замість ID дослідження («Номер протоколу») — порядковий №.
     ID, для яких дослідження вже немає, стираються. Локальне дзеркало кешу — так само. */
  function idToSeq(v) {
    v = String(v || '').trim();
    if (!v) return '';
    var st = CT_.findByHumanId(v);
    return st && st.seq ? String(st.seq) : '';
  }
  async function pcIdsToSeq(tok, force) {
    var head = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_PCACHE, 1, 1, 'H');
    if (!head[0] || (head[0][1] === '№' && !force)) return false;
    var col = [], from = 1;
    for (;;) {
      var part = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_PCACHE, from, 2000, 'H');
      part.forEach(function (r) { col.push(r[1] || ''); });
      if (part.length < 2000) break;
      from += part.length;
    }
    var fixed = col.map(function (v, i) { return [i === 0 ? '№' : idToSeq(v)]; });
    await CT_.G.write(tok, CT_.S.meta.ss, "'" + CT_.TAB_PCACHE + "'!B1:B" + fixed.length, fixed);
    var m = pcState().map;
    Object.keys(m).forEach(function (k) { if (m[k].num && CT_.findByHumanId(m[k].num)) m[k].num = idToSeq(m[k].num); });
    return true;
  }
  async function pcPull(tok) {
    var c = pcState(), n = 0;
    await pcMigrate(tok);
    for (;;) {
      var from = c.pulled + 1;
      var rows = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_PCACHE, from, 1000, 'H');
      if (!rows.length) break;
      rows.forEach(function (r) {
        // нова розкладка — 7 стовпців; стара (з «Комп'ютер») — 8: її ще може дописати комп'ютер зі старою версією сайту
        var old = r.length >= 8 && r[7] && String(r[7]).charAt(0) === '{';
        var o = old ? 1 : 0, d = null;
        try { d = r[6 + o] ? JSON.parse(r[6 + o]) : null; } catch (e) {}
        if (d && Array.isArray(d.items)) pcApply({ at: String(r[0] || ''), num: r[1 + o], key: r[2 + o], source: r[3 + o], model: r[4 + o], items: d.items });
      });
      c.pulled = from + rows.length - 1;
      n += rows.length;
      if (rows.length < 1000) break;
    }
    if (n) CT_.saveState();
    return n;
  }
  /* «Спочатку таблиця»: перед пошуком у кеші дочитуємо нові рядки з Google (інші комп'ютери).
     Не довше ніж за кілька секунд; без мережі чи входу — шукаємо в локальному дзеркалі. */
  function protoCacheRefresh() {
    if (!CT_.client() || !CT_.S.meta.ss || !(CT_.cachedToken() || (CT_.remembering() && CT_.refreshToken()))) return Promise.resolve(false);
    var job = CT_.enqueue(function () { return CT_.getToken(false).then(function (tok) { return pcFlush(tok).then(function () { return pcPull(tok); }); }); })
      .then(function () { return true; }, function () { return false; });
    var limit = window.CT_PCACHE_TIMEOUT || 6000;
    return Promise.race([job, new Promise(function (r) { setTimeout(function () { r(false); }, limit); })]);
  }

  /* Для js/gemini.js: використання за поточну Google-добу (спільне, якщо підключено Google). */
  function geminiShared(today) {
    var g = gmState();
    return { shared: !!(CT_.client() && CT_.S.meta.ss), day: g.day === today ? g.day : today,
             models: g.day === today ? g.models : {}, limits: g.limits, pending: CT_.S.gmPending.length,
             readAt: CT_.S.meta.gmReadAt || null };
  }

  // спільне для інших частин синхронізації
  CT_.ensureWorkspace = ensureWorkspace;
  CT_.geminiEvent = geminiEvent;
  CT_.geminiShared = geminiShared;
  CT_.gmFlush = gmFlush;
  CT_.gmPull = gmPull;
  CT_.learnEvents = learnEvents;
  CT_.lnFlush = lnFlush;
  CT_.lnMirror = lnMirror;
  CT_.lnPull = lnPull;
  CT_.pcFlush = pcFlush;
  CT_.pcPull = pcPull;
  CT_.promptTestSave = promptTestSave;
  CT_.protoCacheGet = protoCacheGet;
  CT_.protoCachePut = protoCachePut;
  CT_.protoCacheRefresh = protoCacheRefresh;
  CT_.protoKey = protoKey;
  CT_.ptFlush = ptFlush;
  CT_.ptMirror = ptMirror;
  CT_.ptPull = ptPull;
})();
