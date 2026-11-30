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
        var t = db.transaction(KV, 'readonly'), os = t.objectStore(KV), got = {};
        KEYS.forEach(function (k) { var r = os.get(k); r.onsuccess = function () { got[k] = r.result; }; });
        t.oncomplete = function () { resolve(got); };
        t.onerror = function () { reject(t.error); };
      });
    }).then(function (got) {
      var migrate = [];
      KEYS.forEach(function (k) {
        if (got[k] !== undefined) { cache[k] = got[k]; return; }
        var old = readLegacy(k);
        if (old !== undefined) { cache[k] = old; migrate.push(k); }
      });
      if (!migrate.length) return;
      // переносимо й лише після успішного запису прибираємо з localStorage
      return tx(KV, 'readwrite', function (os) { migrate.forEach(function (k) { os.put(cache[k], k); }); })
        .then(function () { migrate.forEach(function (k) { try { localStorage.removeItem(LEGACY[k]); } catch (e) {} }); });
    });
  }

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
    window.addEventListener('pagehide', function () { flushNow(); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) flushNow(); });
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
      changed.forEach(function (k) { cache[k] = got[k]; });
      if (changed.length) changeHandlers.forEach(function (fn) { try { fn(changed); } catch (e) { console.error(e); } });
    });
  }

  function reportError(e) {
    console.error('[CTStore] запис не вдався:', e);
    errorHandlers.forEach(function (fn) { try { fn(e); } catch (x) {} });
  }

  function flushNow() {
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
      return tx(KV, 'readwrite', function (os) {
        keys.forEach(function (k) { if (snapshot[k] === undefined) os.delete(k); else os.put(snapshot[k], k); });
      }).then(function () {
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
    onError: function (fn) { errorHandlers.push(fn); },
    onChange: function (fn) { changeHandlers.push(fn); },
    mode: function () { return mode; },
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
