/*
 * Сховище журналу в IndexedDB.
 *
 * Чому не localStorage: там ~5 МБ на сайт, і кожне дослідження лежало двічі (журнал + знімок
 * синхронізації) плюс резервні копії — на кількох тисячах досліджень збереження почало б падати.
 * IndexedDB дає сотні мегабайтів і не блокує сторінку.
 *
 * Модель роботи:
 *  • CTStore.ready — проміс: відкриває базу, читає всі ключі в кеш у пам'яті, один раз переносить
 *    старі дані з localStorage. До нього застосунок не стартує.
 *  • CTStore.get(key) — синхронно з кешу.
 *  • CTStore.set(key, value) — кеш оновлюється одразу, запис у базу — пакетом у наступному «тику»
 *    (кілька set поспіль = одна транзакція). Порядок записів гарантований.
 *  • Інші вкладки дізнаються про зміни через BroadcastChannel і перечитують ключ.
 *  • Якщо IndexedDB недоступна (дуже старий браузер) — працює через localStorage, як раніше.
 *
 * Стиснення: великі записи, які рідко читаються (резервні копії, «Навчання», історія тестів промту,
 * кеш графіка), у базі лежать стиснутими gzip ({__ctgz:1, u:байти}). У пам'яті — звичайні об'єкти,
 * тож решта застосунку нічого не помічає. Браузер без CompressionStream (Safari < 16.4) пише як є;
 * читаються обидва варіанти.
 *
 * Ця ж база (store «blobs») тримає файли протоколів, які ще не вивантажені на Google Диск.
 */
(function () {
  'use strict';

  var DB_NAME = 'ctjournal';
  var DB_VERSION = 2;            // v1: лише «blobs»; v2: + «kv»
  var KV = 'kv', BLOBS = 'blobs';
  // ключ у сховищі → ключ у старому localStorage (для одноразового перенесення)
  var LEGACY = { studies: 'vetCTJournal', syncState: 'ctSyncState', backups: 'ctBackups' };
  var KEYS = Object.keys(LEGACY);

  // що стискати (у пам'яті — звичайні об'єкти; у базі — gzip)
  var COMPRESS = { serverState: 1, backups: 1, learning: 1, ptHistory: 1, scheduleData: 1 };
  var GZ_MIN = 4096;             // дрібне не стискаємо
  var canGz = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function' && typeof Response === 'function';

  function gzip(obj) {
    var json = JSON.stringify(obj);
    if (!canGz || json === undefined || json.length < GZ_MIN) return Promise.resolve(obj);
    var stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function (buf) { return { __ctgz: 1, u: new Uint8Array(buf) }; }, function () { return obj; });
  }
  function isGz(v) { return !!(v && typeof v === 'object' && v.__ctgz === 1 && v.u); }
  function gunzip(v) {
    if (!isGz(v)) return Promise.resolve(v);
    if (!canGz) return Promise.reject(new Error('Браузер не вміє розпаковувати збережені дані (потрібен новіший браузер)'));
    var stream = new Blob([v.u]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text().then(JSON.parse);
  }
  function encodeFor(k, v) { return COMPRESS[k] && v !== undefined ? gzip(v) : Promise.resolve(v); }

  var cache = {};
  var dirty = {};                // key → true, ще не записано
  var flushTimer = null;
  var writing = Promise.resolve();
  var errorHandlers = [];
  var changeHandlers = [];
  var mode = 'idb';              // 'idb' | 'local'
  var dbPromise = null;
  var channel = null;
  var tabId = Math.random().toString(36).slice(2);

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB недоступна')); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
        if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
      };
      req.onsuccess = function () {
        var db = req.result;
        // інша вкладка зі старою версією сайту оновила схему — закриваємось, щоб не блокувати
        db.onversionchange = function () { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error('Не вдалося відкрити базу')); };
      req.onblocked = function () { console.warn('[CTStore] оновлення бази чекає, поки закриються старі вкладки'); };
    });
    return dbPromise;
  }

  function tx(store, txMode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(store, txMode), os = t.objectStore(store), out = fn(os);
        t.oncomplete = function () { resolve(out && 'result' in out ? out.result : undefined); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error('Транзакцію перервано')); };
      });
    });
  }

  function readLegacy(key) {
    try { var raw = localStorage.getItem(LEGACY[key]); return raw ? JSON.parse(raw) : undefined; } catch (e) { return undefined; }
  }

  function loadAll() {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        // усі ключі сховища (раніше читались лише studies/syncState/backups — решта губилась після перезавантаження)
        var t = db.transaction(KV, 'readonly'), os = t.objectStore(KV), got = {}, req = os.openCursor();
        req.onsuccess = function () { var c = req.result; if (c) { got[c.key] = c.value; c.continue(); } };
        t.oncomplete = function () { resolve(got); };
        t.onerror = function () { reject(t.error); };
      });
    }).then(function (got) {
      var keys = Object.keys(got);
      return Promise.all(keys.map(function (k) {
        return gunzip(got[k]).then(function (v) {
          cache[k] = v;
          // записано без стиснення (напр. під час закриття вкладки) — стиснемо при нагоді
          if (COMPRESS[k] && canGz && !isGz(got[k]) && v !== undefined) recompress[k] = true;
        }, function (e) { console.error('[CTStore] не вдалося прочитати «' + k + '»:', e); });
      })).then(function () { return got; });
    }).then(function (got) {
      var migrate = [];
      KEYS.forEach(function (k) {
        if (got[k] !== undefined) return;
        var old = readLegacy(k);
        if (old !== undefined) { cache[k] = old; migrate.push(k); }
      });
      if (!migrate.length) return;
      // переносимо й лише після успішного запису прибираємо з localStorage
      return tx(KV, 'readwrite', function (os) { migrate.forEach(function (k) { os.put(cache[k], k); }); })
        .then(function () { migrate.forEach(function (k) { try { localStorage.removeItem(LEGACY[k]); } catch (e) {} }); });
    });
  }
  var recompress = {};

  function fallbackToLocal(err) {
    console.warn('[CTStore] IndexedDB недоступна, працюю через localStorage:', err);
    mode = 'local';
    KEYS.forEach(function (k) { var v = readLegacy(k); if (v !== undefined) cache[k] = v; });
  }

  var ready = loadAll().catch(fallbackToLocal).then(function () {
    if (window.BroadcastChannel) {
      try {
        channel = new BroadcastChannel('ctjournal-store');
        channel.onmessage = function (ev) {
          var m = ev.data || {};
          if (m.tab === tabId || !m.keys) return;
          reloadKeys(m.keys);
        };
      } catch (e) { channel = null; }
    }
    // не втрачаємо останній запис, якщо вкладку закривають
    // попросити браузер не стирати базу журналу при нестачі місця на диску (без запитань, якщо можна)
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persisted().then(function (ok) { return ok || navigator.storage.persist(); })
          .then(function (ok) { window.CTStore.persistent = !!ok; }, function () {});
      }
    } catch (e) {}
    window.addEventListener('pagehide', function () { flushNow(true); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) flushNow(true); });
    // доущільнити записи, збережені без стиснення
    var rk = Object.keys(recompress);
    if (rk.length) setTimeout(function () { rk.forEach(function (k) { if (!(k in dirty)) dirty[k] = true; }); scheduleFlush(); }, 3000);
  });

  function reloadKeys(keys) {
    if (mode !== 'idb') return;
    openDb().then(function (db) {
      return new Promise(function (resolve) {
        var t = db.transaction(KV, 'readonly'), os = t.objectStore(KV), got = {};
        keys.forEach(function (k) { if (!dirty[k]) { var r = os.get(k); r.onsuccess = function () { got[k] = r.result; }; } });
        t.oncomplete = function () { resolve(got); };
        t.onerror = function () { resolve({}); };
      });
    }).then(function (got) {
      var changed = Object.keys(got);
      return Promise.all(changed.map(function (k) { return gunzip(got[k]).then(function (v) { cache[k] = v; }, function () {}); })).then(function () { return changed; });
    }).then(function (changed) {
      if (changed.length) changeHandlers.forEach(function (fn) { try { fn(changed); } catch (e) { console.error(e); } });
    });
  }

  function reportError(e) {
    console.error('[CTStore] запис не вдався:', e);
    errorHandlers.forEach(function (fn) { try { fn(e); } catch (x) {} });
  }

  /* urgent=true (закриття вкладки): без стиснення — запис має встигнути до вивантаження сторінки. */
  function flushNow(urgent) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    var keys = Object.keys(dirty);
    if (!keys.length) return writing;
    dirty = {};
    var snapshot = {};
    keys.forEach(function (k) { snapshot[k] = cache[k]; });
    writing = writing.then(function () {
      if (mode === 'local') {
        keys.forEach(function (k) {
          try { localStorage.setItem(LEGACY[k] || k, JSON.stringify(snapshot[k])); } catch (e) { reportError(e); }
        });
        return;
      }
      var enc = urgent ? Promise.resolve(keys.map(function (k) { return snapshot[k]; }))
        : Promise.all(keys.map(function (k) { return encodeFor(k, snapshot[k]); }));
      return enc.then(function (vals) {
        return tx(KV, 'readwrite', function (os) {
          keys.forEach(function (k, i) { if (vals[i] === undefined) os.delete(k); else os.put(vals[i], k); });
        });
      }).then(function () {
        keys.forEach(function (k) { if (!urgent) delete recompress[k]; else if (COMPRESS[k] && canGz) recompress[k] = true; });
        if (channel) try { channel.postMessage({ tab: tabId, keys: keys }); } catch (e) {}
      }, function (e) {
        // повертаємо ключі в чергу, щоб наступна спроба їх записала
        keys.forEach(function (k) { if (!(k in dirty)) dirty[k] = true; });
        reportError(e);
      });
    });
    return writing;
  }

  function scheduleFlush() {
    if (!flushTimer) flushTimer = setTimeout(flushNow, 0);
  }

  window.CTStore = {
    ready: ready,
    get: function (key) { return cache[key]; },
    set: function (key, value) { cache[key] = value; dirty[key] = true; scheduleFlush(); },
    remove: function (key) { cache[key] = undefined; dirty[key] = true; scheduleFlush(); },
    flush: function () { return flushNow(); },
    compressed: function () { return canGz; },
    onError: function (fn) { errorHandlers.push(fn); },
    onChange: function (fn) { changeHandlers.push(fn); },
    mode: function () { return mode; },
    // вихід із журналу на сервері: дані лишаються лише на сервері (після цього сторінку перезавантажують)
    wipe: function () {
      clearTimeout(flushTimer); flushTimer = null; dirty = {};
      Object.keys(cache).forEach(function (k) { cache[k] = undefined; });
      if (mode !== 'idb') { Object.keys(LEGACY).forEach(function (k) { try { localStorage.removeItem(LEGACY[k]); } catch (e) {} }); return Promise.resolve(); }
      return Promise.all([tx(KV, 'readwrite', function (os) { return os.clear(); }), tx(BLOBS, 'readwrite', function (os) { return os.clear(); })]);
    },
    // файли протоколів до вивантаження
    blobPut: function (k, v) { return tx(BLOBS, 'readwrite', function (os) { return os.put(v, k); }); },
    blobGet: function (k) { return tx(BLOBS, 'readonly', function (os) { return os.get(k); }); },
    blobDel: function (k) { return tx(BLOBS, 'readwrite', function (os) { return os.delete(k); }); },
    // оцінка зайнятого місця (для діагностики)
    estimate: function () {
      return navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : Promise.resolve(null);
    }
  };
})();
