/* 🖥 Журнал, відкритий з власного сервера (Raspberry Pi): постачальник шару services/ (js/services/index.js).
   Працює лише коли js/backend.js каже 'server' (його віддає ct-server); на GitHub Pages нічого не робить.

   • Вхід — логін і пароль сервера (сесія в cookie HttpOnly; пароль сайт ніде не зберігає).
   • Кнопки «Зберегти» немає: кожне збереження дослідження за мить іде на сервер.
     Що саме відправити, визначається порівнянням кожного запису з останньою версією, яку бачив сервер
     (S.base). Тож окремої черги немає: без мережі зміни просто лежать у журналі браузера і відправляться,
     щойно сервер стане доступним, — навіть після закриття вкладки.
   • На сервер ідуть лише змінені поля; сервер зливає правки різних полів з різних комп'ютерів.
   • Зміни інших комп'ютерів приходять одразу (канал /api/events) і застосовуються до журналу.
     Якщо те саме поле змінено й тут, і ще не відправлено, — лишається тутешнє (і йде на сервер).
   • Протоколи: SHA-256 рахується в браузері, файл чекає в IndexedDB, поки не вивантажиться.
   Стан — у CTStore під ключем «serverState». */
(function () {
  'use strict';
  if (window.CT_BACKEND !== 'server') return;
  // Журнал видно лише після входу: до відповіді сервера (і після «Вийти») сторінка показує тільки екран входу (css: html.ct-locked)
  var LOCK_KEY = 'ct.server.locked';   // «на цьому комп'ютері вийшли» — без зв'язку з сервером журнал теж не показуємо
  document.documentElement.classList.add('ct-locked');

  var S = { rev: 0, base: {}, del: {}, brev: {}, purged: {}, files: {}, out: [], dsnap: {}, gm: {}, pc: {} };
  var user = null, loaded = false, running = false, again = false, pushTimer = null, upTimer = null;
  var lastOk = 0, lastError = '', online = navigator.onLine !== false, needLogin = false, uploading = false;
  var es = null, chip = null, toastEl = null, toastTimer = null, loginEl = null;
  var MAX_BATCH = 400;

  function loadState() {
    var v = window.CTStore.get('serverState');
    if (v && typeof v === 'object') S = Object.assign({ rev: 0, base: {}, del: {}, brev: {}, purged: {}, files: {} }, v);
    S.out = S.out || []; S.dsnap = S.dsnap || {}; S.csnap = S.csnap || ''; S.gm = S.gm || {}; S.pc = S.pc || {};
    // v2: синхронізуються й спільні дані. Раніше браузер пропускав їх, але номер змін просував — перечитуємо все один раз
    if (S.v !== 2) { S.rev = 0; S.v = 2; }
  }
  function saveState() { window.CTStore.set('serverState', S); }

  // ── запити до сервера ────────────────────────────────────────────────
  function ApiErr(status, msg) { var e = new Error(msg); e.status = status; return e; }
  function api(method, path, body, opt) {
    opt = opt || {};
    var h = { 'X-CT': '1' };
    if (body !== undefined && !(body instanceof Blob)) h['Content-Type'] = 'application/json';
    if (opt.accept) h.Accept = opt.accept;
    return fetch(path, {
      method: method, credentials: 'same-origin', headers: h, cache: 'no-store',
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body)
    }).then(function (r) {
      online = true;
      if (r.status === 401 && path !== '/api/login') { needLogin = true; render(); showLogin(); throw ApiErr(401, 'Потрібно увійти.'); }
      if (opt.raw) return r;
      return r.text().then(function (t) {
        var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
        if (!r.ok) throw ApiErr(r.status, (j && (j.error || j.message)) || ('Сервер відповів ' + r.status));
        return j;
      });
    }, function (e) { online = false; throw ApiErr(0, 'Немає зв\'язку з сервером.'); });
  }

  // ── записи ───────────────────────────────────────────────────────────
  function all() { return (window.studies || []).concat(window.trash || []); }
  function keyOf(s) { return s ? (s.uid || (typeof legacyStudyUid === 'function' ? legacyStudyUid(s.id) : 'id:' + s.id)) : ''; }
  function findLocal(k) { var a = all(); for (var i = 0; i < a.length; i++) if (keyOf(a[i]) === k) return a[i]; return null; }
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === 'object') { var o = {}; Object.keys(v).sort().forEach(function (k) { o[k] = sorted(v[k]); }); return o; }
    return v;
  }
  function same(a, b) { return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b)); }
  /* Копія для сервера: без суто місцевих позначок файлу. */
  function clean(s) {
    var c = JSON.parse(JSON.stringify(s));
    if (c.protocolFile) { delete c.protocolFile.pendingUpload; delete c.protocolFile.dataUrl; delete c.protocolFile.uploadError; }
    return c;
  }
  /* Які поля відрізняються: { поле: нове значення | null (поле прибрано) }. */
  function diff(base, cur) {
    var p = {}, keys = {};
    Object.keys(base || {}).forEach(function (k) { keys[k] = 1; });
    Object.keys(cur || {}).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      var a = base ? base[k] : undefined, b = cur[k];
      if (!same(a === undefined ? null : a, b === undefined ? null : b)) p[k] = b === undefined ? null : b;
    });
    return p;
  }

  /* Що треба відправити: групи змін по записах (один запис — одна група, щоб не розірвати між пачками). */
  function computeGroups() {
    var groups = [], seen = {};
    all().forEach(function (s) {
      if (!s || s.id == null) return;
      var k = keyOf(s); if (seen[k]) return; seen[k] = 1;
      var cur = clean(s), delLocal = !!cur.deletedAt, base = S.base[k], ops = [];
      if (!base) {
        ops.push({ kind: 'study', key: k, base_rev: 0, patch: cur });
        if (delLocal) ops.push({ kind: 'study', key: k, delete: true });
      } else {
        if (!delLocal && S.del[k]) ops.push({ kind: 'study', key: k, restore: true });
        var p = diff(base, cur);
        if (Object.keys(p).length) ops.push({ kind: 'study', key: k, base_rev: S.brev[k] || 0, patch: p });
        if (delLocal && !S.del[k]) ops.push({ kind: 'study', key: k, delete: true });
      }
      if (ops.length) groups.push({ key: k, cur: cur, del: delLocal, ops: ops });
    });
    // остаточно видалені з кошика тут (або давно) — на сервері лишаються видаленими
    Object.keys(S.base).forEach(function (k) {
      if (seen[k]) return;
      groups.push({ key: k, gone: true, ops: S.del[k] ? [] : [{ kind: 'study', key: k, delete: true }] });
    });
    return groups;
  }
  function unsavedCount() {
    if (!loaded) return 0;
    var n = computeGroups().length;
    return n + Object.keys(S.files).length;
  }

  // ── спільні дані: довідники, пароль на видалення, графік, Gemini ──────
  /* Ті самі дані, що на сайті з Google живуть в аркушах таблиці (js/sync/dicts.js, settings.js, schedule.js, sheets.js).
     На сервері — записи kind/key, по одному на ключ:
       dict          'n|diagnosis|назва' / 'r|bodyPart|стара назва' → { kind, name, old, v: add|hide|ren|none, at }
       shared        'schedulePins' → { list };  'colors' → { v: JSON кольорів (js/colors.js) } — спільні для клініки;  'gm|<id>' → подія лічильника Gemini
       gemini_cache  ключ висновку → { at, num, source, model, items }
       learning / prompt_test   id → подія / підсумок тесту
     Свої зміни йдуть через чергу S.out (разом зі змінами досліджень), чужі приходять у applyItems.
     Поки своя зміна ключа не відправлена — чужу для цього ключа не застосовуємо (лишається своя, як і для досліджень). */
  var DICT_KINDS = ['bodyPart', 'diagnosis'];
  var outN = 0;
  function enqueue(kind, key, patch) {
    if (!key || key.length > 200) return;   // сервер такий ключ відхилить разом з усією пачкою
    S.out = S.out.filter(function (o) { return !(o.kind === kind && o.key === key); });
    S.out.push({ kind: kind, key: key, patch: patch, n: Date.now() + '.' + (++outN) });
  }
  function pendingOut(kind, key) { return S.out.some(function (o) { return o.kind === kind && o.key === key; }); }

  // довідники: стан цього браузера → записи (як localEntries у js/sync/dicts.js)
  function dictsKey() { return (window.CT_KEYS || {}).dicts; }
  function customDicts() { try { return JSON.parse(localStorage.getItem(dictsKey()) || '{}') || {}; } catch (e) { return {}; } }
  function low(s) { return String(s || '').trim().toLowerCase(); }
  function dictEntries() {
    var c = customDicts(), out = {};
    DICT_KINDS.forEach(function (kind) {
      (c[kind] || []).forEach(function (n) { if (n) out['n|' + kind + '|' + low(n)] = { kind: kind, name: n, v: 'add' }; });
      (c[kind + 'Hidden'] || []).forEach(function (n) { if (n) out['n|' + kind + '|' + low(n)] = { kind: kind, name: n, v: 'hide' }; });
      var r = c[kind + 'Rename'] || {};
      Object.keys(r).forEach(function (o) { if (o && r[o] && r[o] !== o) out['r|' + kind + '|' + low(o)] = { kind: kind, old: o, name: r[o], v: 'ren' }; });
    });
    return out;
  }
  function dictSig(e) { return !e || e.v === 'none' ? 'none' : e.v === 'ren' ? 'ren:' + e.name : e.v; }
  /* Зміна одного запису довідника → довідники цього браузера (решта полів, напр. породи, не чіпаються). */
  function dictApply(k, e) {
    var c = customDicts(), before = JSON.stringify(c), kind = e.kind;
    if (DICT_KINDS.indexOf(kind) === -1 || dictSig(dictEntries()[k]) === dictSig(e)) return false;   // вже так (напр., своя ж зміна повернулась)
    var list = c[kind] || [], hid = c[kind + 'Hidden'] || [], ren = c[kind + 'Rename'] || {};
    if (k.charAt(0) === 'r') {
      Object.keys(ren).forEach(function (o) { if (low(o) === low(e.old)) delete ren[o]; });
      if (e.v === 'ren' && e.name) ren[e.old] = e.name;
    } else {
      var other = function (n) { return low(n) !== low(e.name); };
      list = list.filter(other); hid = hid.filter(other);
      if (e.v === 'add') list.push(e.name); else if (e.v === 'hide') hid.push(e.name);
    }
    c[kind] = list; c[kind + 'Hidden'] = hid; c[kind + 'Rename'] = ren;
    var after = JSON.stringify(c);
    if (after === before) return false;
    try { localStorage.setItem(dictsKey(), after); } catch (err) {}
    return true;
  }

  // графік: закріплені лікарі (як js/sync/schedule.js)
  function pinsState() { var s = window.CTStore.get('schedulePins'); return s && Array.isArray(s.list) ? s : { list: [], dirty: false }; }
  function pinStamp(iso) { return (window.uaDateTime && window.uaDateTime(iso || new Date())) || String(iso || new Date().toISOString()); }

  /* Перед відправленням: що змінилось тут з минулого разу (довідники, пароль, графік) — у чергу. */
  function queueShared() {
    var loc = dictEntries(), keys = {}, now = new Date().toISOString();
    Object.keys(loc).concat(Object.keys(S.dsnap)).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      var l = loc[k], sg = dictSig(l);
      if (sg === (S.dsnap[k] || 'none')) return;
      var p = l || { kind: k.split('|')[1], name: '', old: '', v: 'none' };
      if (!l && k.charAt(0) === 'n') p.name = k.split('|').slice(2).join('|');
      if (!l && k.charAt(0) === 'r') p.old = k.split('|').slice(2).join('|');
      enqueue('dict', k, { kind: p.kind, name: p.name || '', old: p.old || '', v: p.v, at: now });
      S.dsnap[k] = sg;
    });
    var ps = pinsState();
    if (ps.dirty) {
      enqueue('shared', 'schedulePins', { list: ps.list });
      ps.dirty = false; window.CTStore.set('schedulePins', ps);
    }
    // кольори груп і полів — один запис на клініку; новий браузер (без своїх кольорів) нічого не шле, а бере з сервера
    var col = colorsLocal();
    if (col && col !== S.csnap) { enqueue('shared', 'colors', { v: col }); S.csnap = col; }
  }
  function colorsKey() { return (window.CT_KEYS || {}).colors || 'ct.colors'; }
  function colorsLocal() { try { return localStorage.getItem(colorsKey()) || ''; } catch (e) { return ''; } }

  /* Чужа зміна спільних даних. true — змінились довідники чи пароль (треба перемалювати сторінку). */
  function applyShared(it) {
    var k = it.key, d = it.data || {};
    if (it.deleted || pendingOut(it.kind, k)) return false;
    if (it.kind === 'dict') {
      S.dsnap[k] = dictSig(d);
      return dictApply(k, d);
    }
    if (it.kind === 'shared' && k === 'schedulePins') {
      var ps = pinsState();
      if (!ps.dirty && Array.isArray(d.list)) window.CTStore.set('schedulePins', { list: d.list, dirty: false, pulledAt: new Date().toISOString() });
      return false;
    }
    if (it.kind === 'shared' && k === 'colors') {
      if (typeof d.v === 'string' && d.v !== colorsLocal()) {
        try { localStorage.setItem(colorsKey(), d.v); } catch (e) {}
        if (window.CTColors) window.CTColors.reload();
      }
      if (typeof d.v === 'string') S.csnap = d.v;
      return false;
    }
    if (it.kind === 'shared' && k.indexOf('gm|') === 0) { gmApply(d); return false; }
    if (it.kind === 'gemini_cache') { pcApply(Object.assign({}, d, { key: k })); return false; }
    if (it.kind === 'learning') { mirrorAdd('learning', [d], 20000); return false; }
    if (it.kind === 'prompt_test') { mirrorAdd('ptHistory', [d], 1000); return false; }
    return false;
  }

  // Gemini: лічильник запитів за Google-добу (як gmApply у js/sync/sheets.js)
  function gmState() { var g = S.gm; g.day = g.day || ''; g.models = g.models || {}; g.limits = g.limits || {}; g.ids = g.ids || {}; return g; }
  function gmApply(ev) {
    var g = gmState();
    if (!ev || !ev.model) return;
    if (ev.limits && typeof ev.limits === 'object') {
      var L = g.limits[ev.model] || (g.limits[ev.model] = {});
      Object.keys(ev.limits).forEach(function (x) { if (typeof ev.limits[x] === 'number' && ev.limits[x] > 0) L[x] = ev.limits[x]; });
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
  function geminiEvent(ev) {
    ev = Object.assign({ at: new Date().toISOString(), id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) }, ev);
    gmApply(ev);
    enqueue('shared', 'gm|' + ev.id, ev);
    saveState(); schedule(1500);
  }
  function geminiQuota(today) {
    var g = gmState();
    return { shared: true, day: today, models: g.day === today ? g.models : {}, limits: g.limits,
             pending: S.out.filter(function (o) { return o.key.indexOf('gm|') === 0; }).length, readAt: lastOk ? new Date(lastOk).toISOString() : null };
  }

  // Gemini: кеш протоколів (ключ — відбиток тексту висновку; як protoKey/pcApply у js/sync/sheets.js)
  function hashStr(str) {   // той самий 64-бітний FNV-1a, що в js/sync/core.js
    var h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193);
      h2 ^= c; h2 = Math.imul(h2, 0x5bd1e995); h2 ^= h2 >>> 15;
    }
    return '#' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }
  function protoKey(text) { return hashStr(String(text || '').toLowerCase().replace(/[ʼ’']/g, "'").replace(/\s+/g, ' ').trim()); }
  function pcApply(e) {
    if (!e || !e.key || !Array.isArray(e.items)) return;
    var old = S.pc[e.key];
    if (old && String(old.at) > String(e.at)) return;   // діє найновіший запис
    S.pc[e.key] = { at: e.at, num: e.num ? String(e.num) : '', source: e.source, model: e.model || '', items: e.items };
  }
  function protoPut(e) {
    e = Object.assign({ at: new Date().toISOString() }, e);
    e.items = (e.items || []).map(function (x) { return { diagnosis: x.diagnosis, location: x.location || '', notes: x.notes || '' }; });
    pcApply(e);
    if (e.key) enqueue('gemini_cache', e.key, S.pc[e.key]);
    saveState(); schedule(1500);
    return e;
  }
  /* Перед пошуком у кеші — дочитати нове з сервера, але не довше 6 с (без мережі — локальна копія). */
  function protoRefresh() {
    var job = sync().then(function () { return !lastError; }, function () { return false; });
    return Promise.race([job, new Promise(function (r) { setTimeout(function () { r(false); }, window.CT_PCACHE_TIMEOUT || 6000); })]);
  }

  // Gemini: навчання й тести промту — лише доповнюються (як lnAdd/ptAdd у js/sync/sheets.js)
  function mirror(name) { return window.CTStore.get(name) || []; }
  function mirrorAdd(name, list, max) {
    var m = mirror(name), have = {};
    m.forEach(function (e) { have[e.id] = 1; });
    var add = list.filter(function (e) { return e && e.id && !have[e.id]; });
    if (add.length) window.CTStore.set(name, m.concat(add).slice(-max));
    return add;
  }
  function learnEvents(evs) {
    var t = Date.now();
    evs = (evs || []).map(function (e, i) { return Object.assign({ at: new Date(t).toISOString(), id: 'l' + t.toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 6) }, e); });
    mirrorAdd('learning', evs, 20000).forEach(function (e) { enqueue('learning', e.id, e); });
    saveState(); schedule(1500);
  }
  function promptTestSave(r) {
    r = Object.assign({ at: new Date().toISOString(), id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, r);
    mirrorAdd('ptHistory', [r], 1000);
    enqueue('prompt_test', r.id, r);
    saveState(); schedule(1500);
    return r;
  }

  // ── відправлення ─────────────────────────────────────────────────────
  function push() {
    queueShared();
    // спільні дані: одна зміна — одна група; n — щоб не викинути з черги новішу зміну того самого ключа
    var groups = computeGroups().concat(S.out.map(function (o) { return { out: o, ops: [{ kind: o.kind, key: o.key, patch: o.patch }] }; }));
    if (!groups.length) return Promise.resolve(0);
    var batches = [], cur = [], n = 0;
    groups.forEach(function (g) {
      if (n + g.ops.length > MAX_BATCH && cur.length) { batches.push(cur); cur = []; n = 0; }
      cur.push(g); n += g.ops.length;
    });
    if (cur.length) batches.push(cur);
    var sent = 0, overlaps = [], renames = [], refused = [];
    return batches.reduce(function (p, batch) {
      return p.then(function () {
        var ops = [].concat.apply([], batch.map(function (g) { return g.ops; }));
        var done = function (resp) {
          var revOf = {}, denied = {};
          ((resp && resp.renamed) || []).forEach(function (r) { renames.push(r); });
          ((resp && resp.results) || []).forEach(function (r) {
            revOf[r.key] = r.rev;
            if (r.overlap && r.overlap.length) overlaps.push({ key: r.key, fields: r.overlap });
            if (r.denied && r.kind === 'study') denied[r.key] = r.denied;
          });
          batch.forEach(function (g) {
            if (g.out) { S.out = S.out.filter(function (o) { return !(o.kind === g.out.kind && o.key === g.out.key && o.n === g.out.n); }); return; }
            if (g.gone) { delete S.base[g.key]; delete S.del[g.key]; delete S.brev[g.key]; S.purged[g.key] = 1; return; }
            S.base[g.key] = g.cur; S.del[g.key] = g.del && !denied[g.key];
            if (denied[g.key]) refused.push(g.key);
            if (revOf[g.key]) S.brev[g.key] = revOf[g.key];
          });
          sent += batch.length;
          saveState();
        };
        return ops.length ? api('POST', '/api/changes', { ops: ops }).then(done) : Promise.resolve(done(null));
      });
    }, Promise.resolve()).then(function () {
      // сервер не прийняв видалення (немає перевіреного пароля на видалення) — дослідження повертається з кошика
      var back = refused.map(findLocal).filter(function (s) { return s && s.deletedAt && window.restoreFromTrash && window.restoreFromTrash(s.id); });
      if (back.length) {
        if (window.renderStudiesTable) window.renderStudiesTable();
        toast('Сервер не прийняв видалення без пароля на видалення — повернуто з кошика: ' + back.map(function (s) { return s.id; }).join(', ') + '.', 'warn');
      }
      if (renames.length) {
        toast('ID уже був в іншому дослідженні того ж типу — збережено як ' + renames.map(function (r) { return '«' + r.was + '» → «' + r.id + '»'; }).join(', ') +
          '. Виправте ID в позначених червоним дослідженнях.', 'warn');
      }
      if (overlaps.length) {
        var names = overlaps.map(function (o) { var s = findLocal(o.key); return (s ? s.id : o.key) + ' (' + o.fields.join(', ') + ')'; });
        toast('Ці поля щойно змінювали й на іншому комп\'ютері — збережено ваш варіант: ' + names.join('; '), 'warn');
      }
      return sent;
    });
  }

  // ── отримання змін ───────────────────────────────────────────────────
  function applyItems(items) {
    var changed = 0;
    items.forEach(function (it) {
      if (it.kind !== 'study') { if (applyShared(it)) sharedChanged = true; return; }
      var k = it.key, d = it.data || {}, del = !!it.deleted;
      if (S.purged[k]) { if (del) return; delete S.purged[k]; }
      var loc = findLocal(k), merged = JSON.parse(JSON.stringify(d));
      if (loc) {
        var lc = clean(loc), base = S.base[k];
        var mine = base ? diff(base, lc) : diff(d, lc);   // що змінено тут і ще не відправлено
        Object.keys(mine).forEach(function (f) { if (mine[f] === null) delete merged[f]; else merged[f] = mine[f]; });
        // місцеві позначки файлу (ще вивантажується) — лишаються
        var lf = loc.protocolFile, mf = merged.protocolFile;
        if (lf && mf && lf.sha256 && lf.sha256 === mf.sha256) {
          if (lf.pendingUpload) mf.pendingUpload = true;
          if (lf.uploadError) mf.uploadError = lf.uploadError;
        }
      }
      // кошик: якщо тут видалили чи відновили й ще не відправили — лишається тутешнє (поле deletedAt уже в «mine»);
      // інакше — як на сервері
      var localDel = loc && S.base[k] && ('deletedAt' in diff(S.base[k], clean(loc)));
      if (!localDel) {
        if (del) { if (!merged.deletedAt) merged.deletedAt = it.updated_at || new Date().toISOString(); }
        else delete merged.deletedAt;
      }
      if (merged.id == null) return;
      if (!merged.uid && k.indexOf('u-') === 0) merged.uid = k;
      if (typeof normalizeStudy === 'function') normalizeStudy(merged);
      S.base[k] = d; S.del[k] = del; S.brev[k] = it.rev;
      if (loc && same(clean(loc), clean(merged)) && !!loc.deletedAt === !!merged.deletedAt) return;
      // замінюємо запис у списку (або в кошику)
      window.studies = (window.studies || []).filter(function (s) { return s !== loc; });
      window.trash = (window.trash || []).filter(function (s) { return s !== loc; });
      (merged.deletedAt ? window.trash : window.studies).push(merged);
      changed++;
    });
    return changed;
  }
  function persistPage() {
    if (window.ctDataChanged) window.ctDataChanged();
    try { if (window.ensureStudySeq) window.ensureStudySeq(); } catch (e) { console.error(e); }
    try { if (window.resolveStudyIdClashes) window.resolveStudyIdClashes(); } catch (e) { console.error(e); }
    window.CTStore.set('studies', all());
    try {
      if (window.populateBreedFilter) window.populateBreedFilter();
      if (window.renderStudiesTable) window.renderStudiesTable();
      if (window.renderDetail) window.renderDetail();
    } catch (e) { console.error(e); }
  }
  var sharedChanged = false;   // з іншого ПК прийшли довідники чи пароль — оновити фільтри, пошук, статистику
  function pull() {
    var changed = 0;
    sharedChanged = false;
    function page() {
      return api('GET', '/api/changes?since=' + (S.rev || 0)).then(function (r) {
        changed += applyItems(r.items || []);
        S.rev = r.rev;
        if (r.more) return page();
      });
    }
    return page().then(function () {
      saveState();
      if (changed) persistPage();
      else if (sharedChanged && window.ctDataChanged) window.ctDataChanged();
      if (sharedChanged) try {
        if (window.refreshBodyPartFilter) window.refreshBodyPartFilter();
        if (window.renderStats) window.renderStats();
        if (!changed && window.renderStudiesTable) window.renderStudiesTable();
      } catch (e) { console.error(e); }
      return changed;
    });
  }

  // ── цикл: відправити → отримати ──────────────────────────────────────
  function sync() {
    if (!loaded || needLogin) return Promise.resolve();
    if (running) { again = true; return Promise.resolve(); }
    running = true; again = false; render();
    var pulled = 0;
    return push().then(function () { return pull(); }).then(function (n) {
      pulled = n;
      return push();   // те, що лишилось тутешнім після злиття, і виправлені номери
    }).then(function () {
      lastOk = Date.now(); lastError = '';
      if (pulled) console.info('[server] отримано змін: ' + pulled);
    }, function (e) {
      if (e.status !== 401 && e.status !== 0) { lastError = e.message; console.warn('[server]', e); }
      if (e.status === 0) setTimeout(schedule, 15000);              // немає зв'язку — спробуємо ще
      else if (e.status && e.status !== 401) setTimeout(schedule, 60000);
    }).then(function () {
      running = false; render();
      if (again) schedule(0);
      uploadSoon();
    });
  }
  function schedule(ms) {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(sync, ms == null ? 400 : ms);
  }

  // ── миттєві зміни з інших комп'ютерів ────────────────────────────────
  function listen() {
    if (es || !window.EventSource) return;
    es = new EventSource('/api/events');
    es.addEventListener('rev', function (ev) { var r = +ev.data; online = true; if (r > (S.rev || 0)) schedule(0); else render(); });
    es.onopen = function () { online = true; render(); schedule(0); };   // після обриву — наздогнати пропущене
    es.onerror = function () {
      online = false;
      if (es && es.readyState === 2) {   // браузер більше не перепідключатиметься (напр., сесія скінчилась)
        es = null;
        setTimeout(function () { checkMe().then(function (ok) { if (ok) listen(); else if (ok === false) showLogin(); }); }, 5000);
      }
      render();
    };
  }

  // ── протоколи ────────────────────────────────────────────────────────
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return (b + 256).toString(16).slice(1); }).join(''); }
  function storeFile(uid, blob) {
    if (!(window.crypto && crypto.subtle)) return Promise.reject(new Error('Браузер не дозволяє рахувати контрольну суму файлу на цій адресі. Відкрийте журнал через https-адресу Tailscale.'));
    return blob.arrayBuffer().then(function (buf) { return crypto.subtle.digest('SHA-256', buf); }).then(function (h) {
      var sha = hex(h), name = blob.name || 'протокол';
      return window.CTStore.blobPut('srv:' + sha, blob).then(function () {
        S.files[sha] = { name: name, at: new Date().toISOString() };
        saveState();
        uploadSoon(0);
        return { name: name, size: blob.size, type: blob.type || '', sha256: sha, attachedAt: new Date().toISOString(), pendingUpload: true };
      });
    });
  }
  function markFile(sha, fn) {
    var hit = 0;
    all().forEach(function (s) { var f = s.protocolFile; if (f && f.sha256 === sha) { fn(f); hit++; } });
    if (hit) persistPage();
  }
  function uploadSoon(ms) { clearTimeout(upTimer); upTimer = setTimeout(uploadAll, ms == null ? 300 : ms); }
  function uploadAll() {
    if (uploading || needLogin || !loaded) return Promise.resolve();
    var list = Object.keys(S.files);
    if (!list.length) return Promise.resolve();
    uploading = true; render();
    return list.reduce(function (p, sha) {
      return p.then(function () {
        var meta = S.files[sha];
        if (!meta) return;
        return window.CTStore.blobGet('srv:' + sha).then(function (blob) {
          if (!blob) { delete S.files[sha]; saveState(); return; }
          return api('PUT', '/api/files/' + sha + '?name=' + encodeURIComponent(meta.name), blob).then(function () {
            delete S.files[sha]; saveState();
            window.CTStore.blobDel('srv:' + sha);
            markFile(sha, function (f) { delete f.pendingUpload; delete f.uploadError; });
          }, function (e) {
            if (e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) {
              // файл сервер не прийме ніколи (не DOCX/PDF, завеликий) — не повторюємо
              delete S.files[sha]; saveState();
              window.CTStore.blobDel('srv:' + sha);
              markFile(sha, function (f) { f.uploadError = e.message; });
              toast('Протокол «' + meta.name + '» не вивантажено: ' + e.message, 'err');
              return;
            }
            throw e;
          });
        });
      });
    }, Promise.resolve()).then(function () { uploading = false; render(); }, function (e) {
      uploading = false; render();
      if (e.status !== 401) uploadSoon(15000);
    });
  }
  function fileOf(study) {
    var f = study && study.protocolFile;
    if (!f) throw new Error('Файл не прикріплено.');
    if (!f.sha256) throw new Error('Цей протокол ще на Google Диску. Його перенесення на сервер — окремим кроком.');
    return f;
  }
  function isPdfMeta(f) { return /\.pdf$/i.test(f.name || '') || f.type === 'application/pdf'; }
  function download(study) {
    var f;
    try { f = fileOf(study); } catch (e) { return Promise.reject(e); }
    return window.CTStore.blobGet('srv:' + f.sha256).then(function (local) {
      if (local) return { blob: local, name: f.name };
      return api('GET', '/api/files/' + f.sha256 + '?download=1', undefined, { raw: true }).then(function (r) {
        if (r.status === 404) throw new Error('Файлу ще немає на сервері — можливо, він ще вивантажується з іншого комп\'ютера.');
        if (!r.ok) throw new Error('Сервер відповів ' + r.status);
        return r.blob().then(function (b) { return { blob: b, name: f.name }; });
      });
    });
  }
  function toPdf(study) {
    var f;
    try { f = fileOf(study); } catch (e) { return Promise.reject(e); }
    if (isPdfMeta(f)) return download(study).then(function (g) { return g.blob; });
    var waitUp = S.files[f.sha256] ? uploadAll() : Promise.resolve();
    var started = Date.now();
    function poll() {
      return api('GET', '/api/files/' + f.sha256 + '/pdf', undefined, { raw: true, accept: 'application/json' }).then(function (r) {
        if (r.status === 200) return r.blob();
        if (r.status === 202 && Date.now() - started < 120000) return new Promise(function (ok) { setTimeout(ok, 1500); }).then(poll);
        return r.text().then(function (t) {
          var j = null; try { j = JSON.parse(t); } catch (e) {}
          if (r.status === 404) throw new Error('Файлу ще немає на сервері — можливо, він ще вивантажується.');
          if (r.status === 202) throw new Error('PDF ще готується — спробуйте за хвилину.');
          throw new Error((j && j.error) || ('Сервер відповів ' + r.status));
        });
      });
    }
    return waitUp.then(poll);
  }
  /* «Відкрити в браузері» — PDF у новій вкладці (сервер покаже «Готую PDF…», поки він не готовий). */
  function openFile(study) {
    var f = fileOf(study);
    if (S.files[f.sha256]) throw new Error('Файл ще вивантажується на сервер — спробуйте за кілька секунд.');
    window.open('/api/files/' + f.sha256 + '/pdf', '_blank', 'noopener');
  }
  function fileState(f) {
    if (!f) return '';
    if (f.uploadError) return 'error';
    if (!f.sha256) return 'google';
    if (f.pendingUpload || S.files[f.sha256]) return 'pending';
    return 'ready';
  }

  // ── протоколи з Google Диска (разово, після «Імпорт журналу») ──────────
  /* Після імпорту протоколи ще на Google Диску (protocolFile.docId). Браузер бере їх з Google по одному й вивантажує
     на сервер; дослідження отримує sha256 і далі працює як звичайне. Можна перервати: наступний запуск продовжить
     з тих, що ще без sha256 (повторне вивантаження того самого файлу сервер просто підтвердить). */
  var GDRIVE = 'https://www.googleapis.com/drive/v3/files/';
  var DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  var GKEY = (window.CT_KEYS || {}).googleClient || 'ctGoogleClient';
  var migrating = false;
  function onGoogle() { return all().filter(function (s) { var f = s.protocolFile; return f && !f.sha256 && f.docId; }); }
  function savedClientId() { try { return (JSON.parse(localStorage.getItem(GKEY) || 'null') || {}).client_id || ''; } catch (e) { return ''; } }
  /* Той самий файл ключа (client_secret_….json), що й на сайті з GitHub; з нього потрібен лише client_id. */
  function pickClientId() {
    return new Promise(function (ok, fail) {
      var inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json,application/json';
      inp.addEventListener('cancel', function () { fail(new Error('Файл ключа Google не вибрано.')); });
      inp.addEventListener('change', function () {
        var f = inp.files[0];
        if (!f) { fail(new Error('Файл ключа Google не вибрано.')); return; }
        f.text().then(function (t) {
          var j = JSON.parse(t), w = j.web || j;
          if (!w.client_id) throw new Error('у файлі «' + f.name + '» немає client_id');
          localStorage.setItem(GKEY, JSON.stringify({ client_id: w.client_id }));
          ok(w.client_id);
        }).catch(function (e) { fail(new Error('Не вдалося прочитати ключ Google: ' + e.message)); });
      });
      inp.click();
    });
  }
  function googleToken(clientId) {
    return new Promise(function (ok, fail) {
      if (!(window.google && google.accounts && google.accounts.oauth2)) { fail(new Error('Не завантажилась бібліотека входу Google — перевірте інтернет і оновіть сторінку.')); return; }
      google.accounts.oauth2.initTokenClient({
        client_id: clientId, scope: 'https://www.googleapis.com/auth/drive.file',
        callback: function (r) {
          if (r && r.access_token) ok(r.access_token);
          else fail(new Error('Google не дав доступу: ' + ((r && (r.error_description || r.error)) || 'невідома причина')));
        },
        error_callback: function (e) {
          fail(new Error(e && e.type === 'popup_failed_to_open' ? 'Браузер заблокував вікно Google — дозвольте спливні вікна для цього сайту.' : 'Вікно входу Google закрито.'));
        }
      }).requestAccessToken();
    });
  }
  function stopErr(msg) { var e = new Error(msg); e.stop = true; return e; }
  /* Один протокол: Google → сервер → нове protocolFile у дослідженні. */
  async function moveOne(tok, s) {
    var k = keyOf(s), pf = s.protocolFile, isDoc = pf.docKind !== 'file';   // так само, як js/sync/ui.js → downloadBlob
    var r = await fetch(GDRIVE + encodeURIComponent(pf.docId) + (isDoc ? '/export?mimeType=' + encodeURIComponent(DOCX) : '?alt=media'),
      { headers: { Authorization: 'Bearer ' + tok } });
    if (r.status === 401) throw stopErr('Доступ до Google закінчився.');
    if (r.status === 404) throw new Error('файлу немає на Google Диску');
    if (!r.ok) throw stopErr('Google відповів ' + r.status + '.');
    var blob = await r.blob();
    var name = isDoc ? String(pf.name || s.id).replace(/\.[^.]*$/, '') + '.docx' : String(pf.name || '');
    await putGoogleFile(k, pf, blob, name);
  }
  /* Файл протоколу (з Google або скачаний вручну) → сервер → protocolFile дослідження з ключем k. */
  async function putGoogleFile(k, pf, blob, name) {
    if (!/\.(docx|pdf)$/i.test(name)) throw new Error('сервер приймає лише DOCX і PDF, а це «' + name + '»');
    if (!(window.crypto && crypto.subtle)) throw stopErr('Браузер не рахує контрольні суми на цій адресі — відкрийте журнал через https-адресу Tailscale.');
    var sha = hex(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    await api('PUT', '/api/files/' + sha + '?name=' + encodeURIComponent(name), blob);
    // за час завантаження запис міг замінитися змінами з іншого ПК — оновлюємо той, що зараз у журналі
    var cur = findLocal(k);
    if (cur && cur.protocolFile && cur.protocolFile.docId === pf.docId && !cur.protocolFile.sha256) {
      cur.protocolFile = { name: name, size: blob.size, type: /\.pdf$/i.test(name) ? 'application/pdf' : DOCX, sha256: sha, attachedAt: pf.attachedAt || new Date().toISOString() };
    }
  }
  /* Ручне перенесення: на Google Диску протокол названо за ID дослідження («CT-0123.docx», «CT-0123.pdf»,
     після архіву Диска буває «CT-0123(1).docx»). Зіставляє імена файлів з дослідженнями, чий протокол ще на Google.
     → { pairs: [{ file, key }], unknown: [імена], twice: [імена], ambiguous: [ID] } */
  function matchGoogleFiles(files, list) {
    var byId = {}, ambiguous = {};
    list.forEach(function (s) {
      var id = String(s.id).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().toLowerCase();   // як protoFileId у js/transfer.js
      if (byId[id]) ambiguous[id] = 1; else byId[id] = keyOf(s);
    });
    var pairs = [], unknown = [], twice = [], used = {};
    files.forEach(function (f) {
      var base = String(f.name).replace(/\.[^.]*$/, '').replace(/\s*\(\d+\)$/, '').trim().toLowerCase();
      var k = byId[base];
      if (!k || ambiguous[base]) { (ambiguous[base] ? twice : unknown).push(f.name); return; }
      if (used[k]) { twice.push(f.name); return; }
      used[k] = 1;
      pairs.push({ file: f, key: k });
    });
    return { pairs: pairs, unknown: unknown, twice: twice, ambiguous: Object.keys(ambiguous) };
  }
  function migrateFromFolder() {
    if (migrating) return;
    var inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.webkitdirectory = true;
    inp.addEventListener('change', async function () {
      var files = Array.prototype.filter.call(inp.files, function (f) { return !/^\./.test(f.name); });
      if (!files.length) return;
      var m = matchGoogleFiles(files, onGoogle()), done = 0, failed = [], stopped = '';
      if (!m.pairs.length) { uiAlert('Серед ' + files.length + ' файлів немає жодного з назвою як ID дослідження, чий протокол ще на Google.', 'Протоколи з файлів'); return; }
      if (!(await uiConfirm('Знайдено протоколів: ' + m.pairs.length + ' (файлів у теці: ' + files.length + '). Відправити на сервер?', 'Відправити', false, 'Протоколи з файлів'))) return;
      migrating = true;
      try {
        for (var i = 0; i < m.pairs.length; i++) {
          var p = m.pairs[i], s = findLocal(p.key);
          if (!s || !s.protocolFile || s.protocolFile.sha256 || !s.protocolFile.docId) continue;
          toast('Відправляю протоколи: ' + (i + 1) + ' з ' + m.pairs.length + '…', 'busy');
          var ext = (/\.[^.]+$/.exec(p.file.name) || [''])[0].toLowerCase();
          try {
            await putGoogleFile(p.key, s.protocolFile, p.file, String(s.protocolFile.name || s.id).replace(/\.[^.]*$/, '') + ext);
            done++;
            if (done % 20 === 0) window.saveStudies();
          } catch (e) {
            if (e.stop || e.status === 0 || e.status === 401 || e.status >= 500) { stopped = e.message; break; }
            failed.push(p.file.name + ': ' + e.message);
          }
        }
      } finally {
        migrating = false;
        if (done) window.saveStudies();
      }
      var left = onGoogle().length;
      function few(a) { return a.slice(0, 15).join(', ') + (a.length > 15 ? '…' : ''); }
      toast(done ? 'Відправлено протоколів: ' + done + '.' : 'Протоколи не відправлено.', left ? 'warn' : 'ok');
      uiAlert('Відправлено на сервер: ' + done + '.' +
        (failed.length ? '\n\nНе вдалося (' + failed.length + '): ' + few(failed) : '') +
        (m.twice.length ? '\n\nПовтори, пропущено (' + m.twice.length + '): ' + few(m.twice) : '') +
        (m.ambiguous.length ? '\n\nКілька досліджень з однаковим ID — додайте протокол вручну в самому дослідженні: ' + few(m.ambiguous) : '') +
        (m.unknown.length ? '\n\nНе схожі на протоколи з Google (' + m.unknown.length + '): ' + few(m.unknown) : '') +
        (stopped ? '\n\nЗупинено: ' + stopped : '') +
        (left ? '\n\nЩе на Google Диску: ' + left + '.' : '\n\nУсі протоколи тепер на сервері.'), 'Протоколи з файлів');
    });
    inp.click();
  }
  async function migrateFromGoogle() {
    if (migrating) return;
    var list = onGoogle();
    if (!list.length) { uiAlert('Усі протоколи вже на сервері.', 'Протоколи з Google'); return; }
    var done = 0, failed = [], stopped = '';
    migrating = true;
    try {
      var id = savedClientId();
      if (!id) {
        id = await pickClientId();
        // окремий клік, щоб браузер не заблокував вікно Google після вибору файлу
        if (!(await uiConfirm('Ключ прочитано. Далі відкриється вікно Google — оберіть той самий акаунт, що й на сайті з GitHub.', 'Увійти в Google', false, 'Протоколи з Google'))) return;
      }
      var tok = await googleToken(id);
      for (var i = 0; i < list.length; i++) {
        var s = findLocal(keyOf(list[i]));
        if (!s || !s.protocolFile || s.protocolFile.sha256 || !s.protocolFile.docId) continue;
        toast('Переношу протоколи з Google: ' + (i + 1) + ' з ' + list.length + '…', 'busy');
        try {
          await moveOne(tok, s);
          done++;
          if (done % 20 === 0) window.saveStudies();
        } catch (e) {
          if (e.stop || e.status === 0 || e.status === 401 || e.status >= 500) { stopped = e.message; break; }
          failed.push((s.id || keyOf(s)) + ': ' + e.message);
        }
      }
    } catch (e) {
      stopped = e.message;
    } finally {
      migrating = false;
      if (done) window.saveStudies();
    }
    var left = onGoogle().length;
    toast(done ? 'Перенесено протоколів: ' + done + '.' : 'Протоколи не перенесено.', left ? 'warn' : 'ok');
    uiAlert(
      'Перенесено на сервер: ' + done + '.' +
      (failed.length ? '\n\nНе вдалося (' + failed.length + '):\n' + failed.slice(0, 20).join('\n') + (failed.length > 20 ? '\n…' : '') : '') +
      (stopped ? '\n\nЗупинено: ' + stopped : '') +
      (left ? '\n\nЩе на Google Диску: ' + left + '. Натисніть «Перенести з Google» ще раз — продовжиться з місця зупинки.' : '\n\nУсі протоколи тепер на сервері.'),
      'Протоколи з Google');
  }

  // ── вхід ─────────────────────────────────────────────────────────────
  function checkMe() {
    return fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      online = true;
      if (r.status === 401) { needLogin = true; return false; }
      if (!r.ok) throw ApiErr(r.status, 'Сервер відповів ' + r.status);
      return r.json().then(function (u) { user = u; needLogin = false; adminMenu(); return true; });
    }, function () { online = false; return null; });   // null — сервер недоступний (працюємо з тим, що є)
  }
  /* «⚙️ Сервер» у меню — лише адміністраторові (js/server/admin.js); після входу — нагадування про копії. */
  var reminded = false;
  function adminMenu() {
    var b = document.getElementById('ctAdminBtn'), isAdmin = !!(user && user.role === 'admin' && window.CTServerAdmin);
    if (isAdmin && !b) {
      var after = document.getElementById('ctServerBtn');
      b = document.createElement('button');
      b.type = 'button'; b.id = 'ctAdminBtn'; b.className = 'am-item'; b.setAttribute('role', 'menuitem');
      b.textContent = '⚙️ Сервер — копії й диски';
      b.addEventListener('click', function () { window.CTServerAdmin.open(); });
      if (after && after.parentNode) after.parentNode.insertBefore(b, after.nextSibling);
    } else if (!isAdmin && b) b.parentNode.removeChild(b);
    if (isAdmin && !reminded) { reminded = true; window.CTServerAdmin.remind(); }
  }
  /* Екран входу на всю сторінку (журнал під ним прихований). */
  function unlock() {
    try { localStorage.removeItem(LOCK_KEY); } catch (e) {}
    document.documentElement.classList.remove('ct-locked');
    if (loginEl) loginEl.hidden = true;
  }
  function showLogin() {
    document.documentElement.classList.add('ct-locked');
    if (!loginEl) {
      loginEl = document.createElement('div');
      loginEl.id = 'ctLogin';
      setHtml(loginEl, html`<form class="lg-card" autocomplete="on" aria-labelledby="lgTitle" novalidate>
        <div class="lg-brand"><div class="lg-logo" aria-hidden="true">КТ</div>
          <h1 id="lgTitle">Журнал КТ-досліджень</h1></div>
        <p class="lg-err" role="alert" hidden></p>
        <label class="lg-f"><span>Логін</span><input name="username" autocomplete="username" autocapitalize="off" spellcheck="false" required></label>
        <label class="lg-f"><span>Пароль</span><span class="lg-pw"><input name="password" type="password" autocomplete="current-password" required>
          <button type="button" class="lg-eye" aria-label="Показати пароль" aria-pressed="false" title="Показати пароль">👁</button></span>
          <span class="lg-caps" hidden>⇪ Увімкнено Caps Lock</span></label>
        <button type="submit" class="lg-btn">Увійти</button>
        <p class="lg-foot"><span class="lg-net"></span></p>
      </form>`);
      document.body.appendChild(loginEl);
      var f = loginEl.querySelector('form'), pw = f.password, eye = f.querySelector('.lg-eye'), caps = f.querySelector('.lg-caps');
      eye.addEventListener('click', function () {
        var show = pw.type === 'password';
        pw.type = show ? 'text' : 'password';
        eye.setAttribute('aria-pressed', String(show)); eye.setAttribute('aria-label', show ? 'Сховати пароль' : 'Показати пароль');
        pw.focus();
      });
      var capsCheck = function (e) { if (e.getModifierState) caps.hidden = !e.getModifierState('CapsLock'); };
      pw.addEventListener('keydown', capsCheck); pw.addEventListener('keyup', capsCheck);
      pw.addEventListener('blur', function () { caps.hidden = true; });
      f.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    }
    loginEl.hidden = false;
    renderNet();
    var u = loginEl.querySelector('[name=username]');
    (u.value ? loginEl.querySelector('[name=password]') : u).focus();
    function submit() {
      var f = loginEl.querySelector('form'), login = f.username.value.trim(), pw = f.password.value, err = f.querySelector('.lg-err'), btn = f.querySelector('.lg-btn');
      if (!login || !pw) { err.textContent = 'Введіть логін і пароль.'; err.hidden = false; return; }
      btn.disabled = true; btn.textContent = 'Вхід…'; err.hidden = true;
      api('POST', '/api/login', { login: login, password: pw }).then(function () {
        f.password.value = ''; btn.disabled = false; btn.textContent = 'Увійти';
        needLogin = false; unlock();
        return checkMe().then(function () { listen(); schedule(0); uploadSoon(0); render(); });
      }, function (e) {
        btn.disabled = false; btn.textContent = 'Увійти';
        err.textContent = e.status === 401 ? 'Неправильний логін або пароль.' : e.message; err.hidden = false;
        renderNet();
        f.password.select();
      });
    }
  }
  function renderNet() {
    var n = loginEl && loginEl.querySelector('.lg-net');
    if (!n) return;
    n.className = 'lg-net ' + (online ? 'on' : 'off');
    n.textContent = online ? 'Сервер журналу на зв\'язку' : 'Немає зв\'язку з сервером журналу';
  }
  /* Вихід: дані журналу лишаються лише на сервері — з браузера стираються (крім випадку, коли є невідправлене). */
  async function logout(everywhere) {
    var n = unsavedCount() + S.out.length;
    if (n && !(await uiConfirm('Ще не відправлено на сервер: ' + n + '. Вийти все одно?\nЦі зміни лишаться в цьому браузері (прихованими) і відправляться після наступного входу на цьому комп\'ютері.', 'Вийти', true, 'Є незбережені зміни'))) return;
    await api('POST', everywhere ? '/api/logout-all' : '/api/logout', {}).catch(function () {});
    try { localStorage.setItem(LOCK_KEY, '1'); } catch (e) {}
    if (es) { es.close(); es = null; }
    n = unsavedCount() + S.out.length;   // поки питали, зміни могли вже відправитися
    if (!n) {
      try { localStorage.removeItem((window.CT_KEYS || {}).draftStudy); localStorage.removeItem((window.CT_KEYS || {}).draftDx); } catch (e) {}
      await window.CTStore.wipe().catch(function (e) { console.error(e); });
      location.reload();
      return;
    }
    user = null; needLogin = true; reminded = false; adminMenu();
    render(); showLogin();
  }
  /* Пароль на видалення зберігає й перевіряє сервер (його знає адміністратор). Для studies сервер видає дозвіл на видалення. */
  function checkDeletePassword(p, studies) {
    if (!p) return Promise.resolve('Введіть пароль.');
    return api('POST', '/api/delete-password/check', { password: p, keys: (studies || []).map(keyOf) }).then(function () { return ''; }, function (e) {
      return e.status === 0 ? 'Немає зв\'язку з сервером — пароль на видалення перевіряє сервер. Спробуйте, коли зв\'язок з\'явиться.' : e.message;
    });
  }
  function setDeletePassword() {
    if (!user || user.role !== 'admin') { uiAlert('Пароль на видалення задає й змінює адміністратор сервера.'); return; }
    uiDialog({ title: '🔑 Пароль на видалення', okText: 'Зберегти',
      message: 'Потрібен, щоб видаляти дослідження й діагнози. Зберігається на сервері й діє на всіх комп\'ютерах.',
      fields: [{ label: 'Новий пароль (щонайменше 8 символів)', type: 'password' }, { label: 'Новий пароль ще раз', type: 'password' }],
      validate: function (v) {
        if (v[0] !== v[1]) return 'Паролі не збігаються.';
        return api('PUT', '/api/admin/delete-password', { password: v[0] }).then(function () { return ''; }, function (e) { return e.message; });
      }
    }).then(function (r) { if (r && r.ok) toast('Пароль на видалення збережено на сервері.', 'ok'); });
  }
  /* Зміна власного пароля (інші пристрої цього лікаря виходять, цей — ні). */
  function changePassword() {
    uiDialog({ title: '🔑 Змінити пароль', okText: 'Змінити',
      fields: [{ label: 'Поточний пароль', type: 'password' },
               { label: 'Новий пароль (щонайменше 8 символів)', type: 'password' },
               { label: 'Новий пароль ще раз', type: 'password' }],
      validate: function (v) { return !v[0] || !v[1] ? 'Заповніть усі поля.' : v[1] !== v[2] ? 'Нові паролі не збігаються.' : ''; }
    }).then(function (r) {
      if (!r || !r.ok) return;
      api('POST', '/api/me/password', { old: r.values[0], new: r.values[1] }).then(function () {
        toast('Пароль змінено. На інших комп\'ютерах потрібно увійти знову.', 'ok');
      }, function (e) { uiAlert('Пароль не змінено: ' + e.message); });
    });
  }

  // ── позначка стану і вікно облікового запису ─────────────────────────
  function ago(t) {
    if (!t) return '';
    var s = Math.round((Date.now() - t) / 1000);
    return s < 60 ? 'щойно' : s < 3600 ? Math.round(s / 60) + ' хв тому' : new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  }
  function status() {
    var n = unsavedCount();
    if (needLogin) return { k: 'off', t: 'Увійдіть у журнал' };
    if (running || uploading) return { k: '', t: 'Зберігаю…' };
    if (!online) return { k: 'warn', t: n ? 'Немає зв\'язку — змін чекає: ' + n : 'Немає зв\'язку з сервером' };
    if (lastError) return { k: 'err', t: 'Не збережено — докладніше' };
    if (n) return { k: 'warn', t: 'Змін чекає: ' + n };
    return { k: 'ok', t: 'Збережено' };
  }
  function render() {
    if (!chip) return;
    var s = status();
    chip.className = 'ct-chip' + (s.k ? ' ' + s.k : '');
    chip.querySelector('.t').textContent = s.t;
    chip.title = (user ? (user.name || user.login) + ' · ' : '') + (lastOk ? 'Останнє збереження: ' + ago(lastOk) : 'Сервер журналу');
    var mi = document.getElementById('ctServerBtn');
    if (mi) { var sp = mi.querySelector('.am-s'); sp.textContent = user ? (user.name || user.login) : 'вхід'; sp.classList.toggle('ok', !!user); }
    renderNet();
  }
  function openPanel() {
    if (typeof closeAppMenu === 'function') closeAppMenu();
    if (needLogin) { showLogin(); return; }
    var n = unsavedCount(), files = Object.keys(S.files).length, onG = onGoogle().length;
    var m = uiModal({
      title: 'Сервер журналу', closeBtn: true, width: '420px',
      body: html`<p>Ви увійшли як <strong>${user ? (user.name || user.login) : '—'}</strong>${user && user.role === 'admin' ? ' (адміністратор)' : ''}.</p>
        <p>${online ? 'Зв\'язок із сервером є.' : 'Немає зв\'язку з сервером — зміни збережено в цьому браузері й відправляться самі.'}
        ${lastOk ? ' Останнє збереження: ' + ago(lastOk) + '.' : ''}</p>
        ${n ? html`<p>Ще не на сервері: ${n}${files ? html` (з них протоколів: ${files})` : ''}.</p>` : html`<p>Усе збережено на сервері.</p>`}
        ${lastError ? html`<p class="ui-err">${lastError}</p>` : ''}
        <p class="srv-acc"><button type="button" class="srv-pw">🔑 Змінити пароль</button><button type="button" class="srv-out-all">Вийти на всіх пристроях</button></p>
        ${onG ? html`<p>Протоколів ще на Google Диску: <strong>${onG}</strong>. <button type="button" class="srv-gmove">${migrating ? 'Переношу…' : 'Перенести з Google'}</button>
          <button type="button" class="srv-fmove">📁 З теки</button></p>
          <p style="opacity:.75;font-size:.9em">«З теки» — якщо скачали теку протоколів з Google Диска вручну (файли названо за ID дослідження).</p>
          <p style="opacity:.75;font-size:.9em">Потрібен той самий файл ключа Google, що й на сайті з GitHub. У Google Cloud → Clients → цей ключ →
          «Authorized JavaScript origins» додайте адресу ${location.origin}.</p>` : ''}`,
      footer: html`<span><button type="button" class="srv-logout">Вийти</button></span><span><button type="button" class="srv-now primary-ct">Зберегти зараз</button></span>`
    });
    m.$('.srv-now').addEventListener('click', function () { m.close(); save(); });
    m.$('.srv-logout').addEventListener('click', function () { m.close(); logout(); });
    m.$('.srv-pw').addEventListener('click', function () { m.close(); changePassword(); });
    m.$('.srv-out-all').addEventListener('click', function () {
      m.close();
      uiConfirm('Вийти з журналу на всіх комп\'ютерах, де ви входили (і на цьому)?', 'Вийти скрізь', true, 'Вийти на всіх пристроях').then(function (ok) { if (ok) logout(true); });
    });
    var gm = m.$('.srv-gmove');
    if (gm) gm.addEventListener('click', function () { m.close(); migrateFromGoogle(); });
    var fm = m.$('.srv-fmove');
    if (fm) fm.addEventListener('click', function () { m.close(); migrateFromFolder(); });
  }
  function save() {
    try { if (window.beforeCTSave && window.beforeCTSave() === false) return Promise.resolve(); } catch (e) { console.error(e); }
    clearTimeout(pushTimer);
    return sync().then(function () { return uploadAll(); }).then(function () {
      if (lastError) toast(lastError, 'err');
      else if (!online) toast('Немає зв\'язку з сервером — зміни відправляться самі, щойно він стане доступним.', 'warn');
      else toast('Усе збережено на сервері.', 'ok');
    });
  }
  function toast(text, kind) {
    if (!toastEl) return;
    toastEl.textContent = text;
    ['ok', 'busy', 'warn', 'err'].forEach(function (k) { toastEl.classList.toggle('ct-k-' + k, k === (kind || 'ok')); });
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.style.display = 'none'; }, kind === 'ok' ? 4000 : 10000);
  }
  window.ctToast = toast;

  CTServices.provide('server', {
    journal: { changed: function () { if (loaded) { render(); schedule(); } }, save: save, unsaved: unsavedCount,
               account: function () { return user ? { email: user.name || user.login } : null; } },
    files: { store: storeFile, download: download, toPdf: toPdf, open: openFile, state: fileState },
    auth: { signIn: function () { if (needLogin) showLogin(); return Promise.resolve(!needLogin); }, setup: openPanel },
    dicts: { changed: function () { schedule(); } },
    settings: { changed: function () { schedule(); } },
    pins: {
      list: function () { return pinsState().list.slice(); },
      set: function (list) {
        window.CTStore.set('schedulePins', { list: list.map(function (p) { return { name: p.name, at: p.at || pinStamp() }; }), dirty: true });
        schedule();
      },
      dirty: function () { return !!pinsState().dirty || pendingOut('shared', 'schedulePins'); },
      configured: function () { return true; },
      sync: function (interactive) {
        if (needLogin) { if (interactive) showLogin(); var e = new Error('потрібен вхід на сервер'); e.needLogin = true; return Promise.reject(e); }
        return sync().then(function () {
          if (lastError || !online) throw new Error(lastError || 'немає зв\'язку з сервером');   // панель покаже «не вдалося» з повтором
          return pinsState().list.slice();
        });
      }
    },
    shared: {
      geminiEvent: geminiEvent, geminiQuota: geminiQuota,
      protoKey: protoKey, protoGet: function (key) { return S.pc[key] || null; }, protoPut: protoPut, protoRefresh: protoRefresh,
      learnEvents: learnEvents, learnLog: function () { return mirror('learning'); },
      promptTestSave: promptTestSave, promptTestHistory: function () { return mirror('ptHistory'); }
    }
  });
  window.CTServer = { sync: sync, pull: pull, push: push, state: function () { return S; }, unsaved: unsavedCount, uploadAll: uploadAll,
                      api: api, keyOf: keyOf, user: function () { return user; }, schedule: function () { schedule(); },
                      checkDeletePassword: checkDeletePassword, setDeletePassword: setDeletePassword };

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyS' || e.key === 's' || e.key === 'S' || e.key === 'і' || e.key === 'ы')) { e.preventDefault(); save(); }
  });
  document.addEventListener('DOMContentLoaded', function () {
    document.body.classList.add('backend-server');
    var toolbar = document.querySelector('.toolbar');
    chip = document.createElement('button');
    chip.type = 'button'; chip.id = 'srvChip'; chip.className = 'ct-chip'; chip.setAttribute('aria-live', 'polite');
    setHtml(chip, html`<span class="d" aria-hidden="true"></span><span class="t">Сервер…</span>`);
    chip.addEventListener('click', openPanel);
    if (toolbar) toolbar.insertBefore(chip, toolbar.firstChild);
    var slot = document.getElementById('amGoogleSlot');
    if (slot) {
      var b = document.createElement('button');
      b.type = 'button'; b.id = 'ctServerBtn'; b.className = 'am-item'; b.setAttribute('role', 'menuitem');
      setHtml(b, html`🖥 Сервер <span class="am-s"></span>`);
      b.addEventListener('click', openPanel);
      slot.parentNode.replaceChild(b, slot);
    }
    toastEl = document.createElement('div'); toastEl.id = 'ctToast'; toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);

    function start() {
      window.CTStore.ready.then(function () {
        loadState(); loaded = true;
        window.CTStore.onChange(function (keys) { if (keys.indexOf('serverState') !== -1) loadState(); render(); });
        return checkMe();
      }).then(function (ok) {
        render();
        var out = false; try { out = localStorage.getItem(LOCK_KEY) === '1'; } catch (e) {}
        // немає сесії або тут натиснули «Вийти» (навіть якщо сервер тоді був недоступний і сесію не закрив) — лише через вхід;
        // немає зв'язку, а тут не виходили — працюємо з копією в браузері
        if (ok === false || out) { user = null; needLogin = true; adminMenu(); render(); showLogin(); return; }   // needLogin — і синхронізація не йде
        unlock();
        listen(); schedule(0); uploadSoon(0);
      });
      setInterval(function () { if (!document.hidden) schedule(0); }, 120000);   // про всяк випадок, якщо канал змін мовчить
      setInterval(render, 30000);
      window.addEventListener('online', function () { online = true; schedule(0); uploadSoon(0); });
      window.addEventListener('offline', function () { online = false; render(); });
      document.addEventListener('visibilitychange', function () { if (!document.hidden) schedule(0); });
    }
    if (window.ctStudiesLoaded) start(); else window.addEventListener('ct:studies-loaded', start, { once: true });
  });
})();
