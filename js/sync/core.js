/*
 * Журнал КТ — синхронізація з Google прямо з браузера (статичний сайт, GitHub Pages).
 *
 * • Ключ застосунку (Client ID з файлу client_secret_….json, тип «Web application») зберігається
 *   в localStorage цього браузера. Client secret сайту не потрібен і ніде не зберігається.
 * • Вхід — Google Identity Services, доступ лише drive.file (сайт бачить тільки свої файли).
 *   Токен доступу живе ≈1 год (localStorage, лише до свого строку дії); далі вхід повторюється одним кліком.
 * • Дані журналу, стан синхронізації й резервні копії — в IndexedDB (js/store.js); файли до «Зберегти» — там само.
 * • «💾 Зберегти» (Ctrl+S): отримати зміни інших комп'ютерів → вивантажити заключення →
 *   додати свої зміни в чергу («Журнал змін» у таблиці) → оновити огляд. Перемагає пізніше збереження.
 *
 * На Google Диску:
 *   Журнал КТ/
 *     Журнал КТ-досліджень      — таблиця: «Дослідження», «Діагнози», прихований «Журнал змін»
 *     Протоколи/РРРР/ММ/ДД/<ID>  — Google Документ (DOCX) або <ID>.pdf
 */
(function () {
  if (window.CT_BACKEND === 'server') return;   // з власного сервера — Google-синхронізація не працює (js/server/client.js)
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});

  var BASE = window.CT_GOOGLE_BASE || null; // лише для автотестів
  var EP = BASE
    ? { drive: BASE + '/drive/v3', upload: BASE + '/upload/drive/v3', sheets: BASE + '/v4' }
    : { drive: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3', sheets: 'https://sheets.googleapis.com/v4' };
  EP.token = BASE ? BASE + '/token' : 'https://oauth2.googleapis.com/token';
  EP.revoke = BASE ? BASE + '/revoke' : 'https://oauth2.googleapis.com/revoke';
  var SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var K = window.CT_KEYS, KEY = { client: K.googleClient, token: K.googleToken, refresh: K.googleRefresh, skip: K.googleSkip };
  var ROOT_NAME = 'Журнал КТ', SHEET_TITLE = 'Журнал КТ-досліджень', PROTOCOLS = 'Протоколи';
  var TAB_STUDIES = 'Дослідження', TAB_DX = 'Діагнози', TAB_LOG = 'Журнал змін';
  var LOG_HEADERS = ['Збережено', "Комп'ютер", 'ID', 'Дія', 'Дані'];
  var TAB_GEMINI = 'Gemini';
  var TAB_PCACHE = 'Кеш протоколів';
  var PCACHE_HEADERS = ['Час', '№', 'Ключ висновку', 'Ким зроблено', 'Модель', 'Діагнози', 'Дані (JSON)'];
  var PCACHE_OLD_HEADER = "Комп'ютер";   // стара розкладка (8 стовпців) мала його другим
  var GEMINI_HEADERS = ['Час', 'Google-доба', 'Модель', 'Подія', 'Токени', 'Ліміти', 'ID'];
  var TAB_LEARN = 'Навчання';
  var TAB_PTEST = 'Тести промту';
  var PTEST_HEADERS = ['Час', 'Версія сайту', 'Промт', 'Моделі', 'Досліджень', 'Повний збіг', 'Знайдено, %', 'Зайве, %', 'Помилок', 'ID'];
  var LEARN_HEADERS = ['Час', '№', 'Вид', 'Вік', 'Подія', 'Діагноз', 'Локалізація', 'Модель', 'Ключ висновку', 'Висновок', 'ID'];
  var FOLDER_MIME = 'application/vnd.google-apps.folder';
  var DOC_MIME = 'application/vnd.google-apps.document';

  // ── стан синхронізації ────────────────────────────────────────────────
  // Стан живе в IndexedDB (CTStore, ключ «syncState»); до готовності сховища — порожній і не записується.
  CT_.S = normState({});
  CT_.stateLoaded = false;
  function normState(s) {
    s = s && typeof s === 'object' ? s : {};
    s.meta = s.meta || {}; s.rec = s.rec || {}; s.tomb = s.tomb || {}; s.files = s.files || {}; s.snap = s.snap || {};
    // старі знімки були повним JSON дослідження — стискаємо до хешу (порівняння «змінилось чи ні»)
    Object.keys(s.snap).forEach(function (id) { var v = s.snap[id]; if (typeof v === 'string' && v.charAt(0) !== '#') s.snap[id] = hashStr(v); });
    // до появи uid записи ключувались ID: «CT-0101» → «id:CT-0101» (саме такий uid отримують старі записи);
    // файли, що ще чекають вивантаження, лежать у сховищі під старим ключем — запам'ятовуємо його
    if (s.meta.keyV !== 2) {
      ['rec', 'snap', 'tomb', 'files'].forEach(function (part) {
        var o = {};
        Object.keys(s[part]).forEach(function (id) {
          var v = s[part][id], k = id.indexOf('id:') === 0 || id.indexOf('u-') === 0 ? id : 'id:' + id;
          if (v && typeof v === 'object') {
            if (part === 'rec' || part === 'tomb') v.id = v.id || id;
            if (part === 'files' && v.pending && !v.blobKey) v.blobKey = id;
          }
          o[k] = v;
        });
        s[part] = o;
      });
      s.meta.keyV = 2;
    }
    return s;
  }
  function loadState() { CT_.S = normState(window.CTStore.get('syncState')); CT_.stateLoaded = true; }
  function saveState() { if (CT_.stateLoaded) window.CTStore.set('syncState', CT_.S); }
  /* Два незалежні FNV-1a по 32 біти → 64-бітний відбиток. Для «чи змінився запис» колізії практично неможливі. */
  function hashStr(str) {
    var h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193);
      h2 ^= c; h2 = Math.imul(h2, 0x5bd1e995); h2 ^= h2 >>> 15;
    }
    return '#' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }
  function client() { try { return JSON.parse(localStorage.getItem(KEY.client) || 'null'); } catch (e) { return null; } }

  // ── файли, що ще не вивантажені (IndexedDB через CTStore) ─────────────
  var blobPut = function (k, v) { return window.CTStore.blobPut(k, v); };
  var blobGet = function (k) { return window.CTStore.blobGet(k); };
  var blobDel = function (k) { return window.CTStore.blobDel(k); };

  // ── сторінка журналу ──────────────────────────────────────────────────
  // Усі записи журналу: активні + у кошику (deletedAt) — для синхронізації. Огляд у таблиці — лише активні.
  function studiesArr() { return (window.studies || []).concat(window.trash || []); }
  /* Записи синхронізації ключуються постійним uid (js/model/schema.js), а не ID, який вводить лікар:
     ID можна виправити, а два різні дослідження з однаковим ID не перезаписують одне одне. */
  function keyOf(s) { return s ? (s.uid || (typeof legacyStudyUid === 'function' ? legacyStudyUid(s.id) : 'id:' + s.id)) : ''; }
  function findStudy(key) { return studiesArr().filter(function (s) { return keyOf(s) === key; })[0] || null; }
  function findByHumanId(id) { return studiesArr().filter(function (s) { return s.id === id; })[0] || null; }
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === 'object') { var o = {}; Object.keys(v).sort().forEach(function (k) { o[k] = sorted(v[k]); }); return o; }
    return v;
  }
  function clean(study) {
    var c = JSON.parse(JSON.stringify(study));
    if (c.protocolFile) { delete c.protocolFile.pendingUpload; delete c.protocolFile.dataUrl; }
    return c;
  }
  /* Відбиток запису рахується за НОРМАЛІЗОВАНОЮ копією (js/model/schema.js): записи, що відрізняються лише форматом
     (старий формат у Google, новий — у пам'яті), вважаються однаковими й не вивантажуються заново. */
  var CANON_V = 2;
  // uid не входить у відбиток: він незмінний, а в старих записах його ще не було — відбитки лишаються ті самі
  function canonRaw(study) { var c = clean(study); delete c.uid; return JSON.stringify(sorted(c)); }
  function canon(study) {
    var c = clean(study);
    if (typeof normalizeStudy === 'function') normalizeStudy(c);
    delete c.uid;
    return JSON.stringify(sorted(c));
  }
  function canonHash(study) { return hashStr(canon(study)); }
  /* Перехід на CANON_V 2: відбитки, збережені старою версією (без нормалізації), перераховуємо для записів, що
     не змінювались, — інакше після оновлення сайту всі дослідження здалися б «незбереженими». Один раз. */
  /* Журнал нормалізується одразу при завантаженні (loadStudies), а стан синхронізації читається пізніше.
     Тому відбитки записів у тому вигляді, як вони лежали в сховищі (до нормалізації), запам'ятовуємо заздалегідь. */
  var legacyHash = {};
  function rememberLegacy(list) {
    var st0 = window.CTStore && window.CTStore.get('syncState');
    if (st0 && st0.meta && st0.meta.canonV === CANON_V) return;
    (list || []).forEach(function (st) { var k = keyOf(st); if (st && st.id != null && !legacyHash[k]) legacyHash[k] = hashStr(canonRaw(st)); });
  }
  function migrateSnaps() {
    if (!CT_.S || !CT_.S.meta || CT_.S.meta.canonV === CANON_V) return;
    var list = studiesArr();
    if (!list.length && Object.keys(CT_.S.snap || {}).length) return;   // журнал ще не завантажено — пізніше
    var fixed = 0;
    list.forEach(function (st) {
      var k = keyOf(st), old = CT_.S.snap[k];
      if (old && (old === legacyHash[k] || old === hashStr(canonRaw(st)))) { CT_.S.snap[k] = canonHash(st); fixed++; }
    });
    legacyHash = {};
    CT_.S.meta.canonV = CANON_V;
    saveState();
    if (fixed) console.info('[sync] відбитки записів оновлено до формату v' + CANON_V + ': ' + fixed);
  }
  function persistPage() {
    if (window.ctDataChanged) window.ctDataChanged();
    var renum = false;
    try { renum = !!(window.ensureStudySeq && window.ensureStudySeq()); } catch (e) { console.error(e); }
    try { if (window.resolveStudyIdClashes && window.resolveStudyIdClashes()) renum = true; } catch (e) { console.error(e); }   // однакові ID з різних ПК
    window.CTStore.set('studies', studiesArr());
    if (renum) noteLocal();   // дубль № після синхронізації — виправлений номер піде в Google
    try {
      if (window.populateBreedFilter) window.populateBreedFilter();
      if (window.renderStudiesTable) window.renderStudiesTable();
      if (window.renderDetail) window.renderDetail();
    } catch (e) { console.error(e); }
  }
  function backup(kind, study) {
    var arr = (window.CTStore.get('backups') || []).slice();
    arr.push({ at: new Date().toISOString(), kind: kind, study: JSON.parse(JSON.stringify(study)) });
    while (arr.length > 200) arr.shift();   // у IndexedDB місця вистачає — тримаємо більше копій
    window.CTStore.set('backups', arr);
  }

  /* Викликається після кожного збереження журналу: позначає змінені записи «незбереженими». */
  function noteLocal() {
    migrateSnaps();
    var seen = {};
    studiesArr().forEach(function (st) {
      if (!st || !st.id) return;
      var k = keyOf(st);
      seen[k] = true;
      var c = canonHash(st);
      if (CT_.S.snap[k] !== c) {
        var r = CT_.S.rec[k] || { ver: 0, row: 0 };
        CT_.S.rec[k] = { dirty: true, ver: r.ver + 1, row: r.row || 0, id: st.id };
        CT_.S.snap[k] = c;
        if (CT_.S.tomb[k]) delete CT_.S.tomb[k];
      } else if (CT_.S.rec[k] && CT_.S.rec[k].id !== st.id) CT_.S.rec[k].id = st.id;   // ID для рядка видалення
      var f = CT_.S.files[k];
      if (!st.protocolFile && f && !f.deleted) dropFile(k);
    });
    Object.keys(CT_.S.snap).forEach(function (k) {
      if (seen[k]) return;
      var r = CT_.S.rec[k] || {};
      delete CT_.S.snap[k]; delete CT_.S.rec[k];
      CT_.S.tomb[k] = { dirty: true, row: r.row || 0, id: r.id || (k.indexOf('id:') === 0 ? k.slice(3) : '') };
      if (CT_.S.files[k]) dropFile(k);
    });
    saveState();
    CT_.render();
  }
  function dropFile(k) {
    var f = CT_.S.files[k];
    blobDel((f && f.blobKey) || k).catch(function () {});
    if (f && f.driveId) CT_.S.files[k] = { deleted: true, driveId: f.driveId };
    else delete CT_.S.files[k];
  }

  /* Новий файл заключення: зберігаємо в IndexedDB до «Зберегти». */
  function storeFile(key, file) {   // key — uid дослідження
    var prev = CT_.S.files[key];
    return blobPut(key, file).then(function () {
      CT_.S.files[key] = {
        pending: true, blobKey: key, name: file.name, type: file.type, size: file.size,
        driveId: prev && prev.driveId, oldDriveId: prev && prev.driveId // замінений файл піде в кошик
      };
      saveState();
      return { name: file.name, size: file.size, type: file.type, attachedAt: new Date().toISOString(), pendingUpload: true };
    });
  }

  function unsavedCount() {
    var n = 0;
    Object.keys(CT_.S.rec).forEach(function (id) { if (CT_.S.rec[id].dirty) n++; });
    Object.keys(CT_.S.tomb).forEach(function (id) { if (CT_.S.tomb[id].dirty) n++; });
    Object.keys(CT_.S.files).forEach(function (id) {
      var f = CT_.S.files[id];
      if ((f.pending || f.deleted) && !(CT_.S.rec[id] && CT_.S.rec[id].dirty)) n++;
    });
    return n;
  }

  // ── вхід у Google ─────────────────────────────────────────────────────
  function cachedToken() {
    try {
      var t = JSON.parse(localStorage.getItem(KEY.token) || 'null');
      if (t && t.exp > Date.now() + 60000) return t.token;
    } catch (e) {}
    return null;
  }
  function NeedLogin() { this.message = 'Потрібно увійти в Google'; }
  NeedLogin.prototype = Object.create(Error.prototype);

  function storeAccess(resp) {
    localStorage.setItem(KEY.token, JSON.stringify({ token: resp.access_token, exp: Date.now() + (resp.expires_in || 3600) * 1000 }));
    CT_.S.meta.consented = true; saveState();
    return resp.access_token;
  }
  function remembering() { var c = client(); return !!(c && c.remember && c.client_secret); }
  function refreshToken() { return localStorage.getItem(KEY.refresh); }

  function tokenCall(params) {
    var body = Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
    return fetch(EP.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok || j.error) { var e = new Error(explain(j.error_description || j.error || ('HTTP ' + r.status))); e.code = j.error; throw e; }
          return j;
        });
      });
  }

  /* Постійний вхід: тихо оновлює доступ refresh-токеном, без вікон і кліків. */
  CT_.refreshing = null;
  function silentRefresh() {
    var c = client(), rt = refreshToken();
    if (!remembering() || !rt || CT_.S.meta.refreshBroken) return Promise.resolve(null);
    if (!CT_.refreshing) {
      CT_.refreshing = tokenCall({ grant_type: 'refresh_token', refresh_token: rt, client_id: c.client_id, client_secret: c.client_secret })
        .then(function (j) { if (j.refresh_token) localStorage.setItem(KEY.refresh, j.refresh_token); return storeAccess(j); },
          function (e) {
            if (e.code === 'invalid_grant') localStorage.removeItem(KEY.refresh); // відкликано — потрібен новий вхід
            else if (e instanceof TypeError) { CT_.S.meta.refreshBroken = true; saveState(); } // браузер не пускає — звичайний вхід
            console.warn('[ct] тихе оновлення входу не вдалося:', e.message);
            return null;
          })
        .then(function (t) { CT_.refreshing = null; return t; });
    }
    return CT_.refreshing;
  }

  /* interactive=true лише з обробника кліку: Google відкриває вікно входу. */
  function getToken(interactive) {
    var t = cachedToken();
    if (t) return Promise.resolve(t);
    return silentRefresh().then(function (rt) {
      if (rt) return rt;
      if (!interactive) throw new NeedLogin();
      return popupLogin();
    });
  }

  function popupLogin() {
    var c = client();
    if (!c || !c.client_id) return Promise.reject(new Error('Ключ Google не налаштовано.'));
    if (!(window.google && google.accounts && google.accounts.oauth2)) {
      return Promise.reject(new Error('Не завантажилась бібліотека входу Google — перевірте інтернет і оновіть сторінку.'));
    }
    var errCb = function (reject) {
      return function (err) {
        var t = (err && err.type) || '';
        reject(new Error(t === 'popup_closed' ? 'Вікно входу Google закрито.' :
          t === 'popup_failed_to_open' ? 'Браузер заблокував вікно входу Google — дозвольте спливні вікна для цього сайту.' : explain(t || 'помилка входу')));
      };
    };
    if (remembering() && !CT_.S.meta.refreshBroken) {
      // Код авторизації → access + refresh токени (одноразово; далі все автоматично).
      return new Promise(function (resolve, reject) {
        google.accounts.oauth2.initCodeClient({
          client_id: c.client_id, scope: SCOPE, ux_mode: 'popup', select_account: !CT_.S.meta.email,
          login_hint: CT_.S.meta.email || undefined,
          callback: function (resp) {
            if (!resp || resp.error || !resp.code) { reject(new Error(explain((resp && (resp.error_description || resp.error)) || 'вхід скасовано'))); return; }
            tokenCall({ grant_type: 'authorization_code', code: resp.code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: 'postmessage' })
              .then(function (j) {
                if (j.refresh_token) localStorage.setItem(KEY.refresh, j.refresh_token);
                else if (!refreshToken()) CT_.toast('Google не видав постійний вхід. Натисніть «Google → Вийти з Google», потім «Зберегти» ще раз.', 'warn');
                resolve(storeAccess(j));
              }, function (e) {
                if (e instanceof TypeError) { CT_.S.meta.refreshBroken = true; saveState(); reject(new Error('Браузер не дозволив постійний вхід — натисніть «Зберегти» ще раз (звичайний вхід).')); }
                else reject(e);
              });
          },
          error_callback: errCb(reject)
        }).requestCode();
      });
    }
    return new Promise(function (resolve, reject) {
      google.accounts.oauth2.initTokenClient({
        client_id: c.client_id, scope: SCOPE,
        callback: function (resp) {
          if (!resp || resp.error) { reject(new Error(explain((resp && (resp.error_description || resp.error)) || 'вхід скасовано'))); return; }
          resolve(storeAccess(resp));
        },
        error_callback: errCb(reject)
      }).requestAccessToken({ prompt: CT_.S.meta.consented ? '' : 'consent', login_hint: CT_.S.meta.email || undefined });
    });
  }
  function logout() {
    var t = cachedToken(), rt = refreshToken();
    localStorage.removeItem(KEY.token); localStorage.removeItem(KEY.refresh);
    var tok = rt || t;
    if (tok) fetch(EP.revoke + '?token=' + encodeURIComponent(tok), { method: 'POST', mode: 'no-cors' }).catch(function () {});
    CT_.S.meta.consented = false; CT_.S.meta.refreshBroken = false; saveState();
  }

  function explain(msg) {
    var l = String(msg || '').toLowerCase();
    var api = l.indexOf('sheets') !== -1 ? 'Google Sheets API' : 'Google Drive API';
    if (/has not been used|is disabled|service_disabled|accessnotconfigured/.test(l))
      return 'У Google Cloud не увімкнено ' + api + '. Увімкніть його, зачекайте 1–2 хвилини й натисніть «Зберегти» ще раз.';
    if (/origin_mismatch|redirect_uri_mismatch|idpiframe|not a valid origin/.test(l))
      return 'Адресу сайту ' + location.origin + ' не додано в «Authorized JavaScript origins» ключа в Google Cloud.';
    if (/invalid_client|unauthorized_client|deleted_client/.test(l))
      return 'Google не впізнав ключ застосунку. Перевірте Client ID (тип ключа — Web application).';
    if (/access_denied/.test(l))
      return 'Google не дозволив вхід. У Google Cloud → Google Auth Platform → Audience натисніть «Publish app» або додайте свою пошту в Test users.';
    if (/insufficient|scope/.test(l)) return 'Під час входу не надано доступ до Диска — увійдіть ще раз і поставте галочку доступу.';
    return String(msg);
  }

  // ── Google REST ───────────────────────────────────────────────────────
  function AuthExpired() { this.message = 'Сеанс Google завершився — натисніть «Зберегти» ще раз, щоб увійти.'; }
  AuthExpired.prototype = Object.create(Error.prototype);

  function qs(q) {
    if (!q) return '';
    return '?' + Object.keys(q).filter(function (k) { return q[k] !== undefined; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(q[k]); }).join('&');
  }
  function gapi(tok, method, url, o) {
    o = o || {};
    var headers = Object.assign({ Authorization: 'Bearer ' + tok }, o.headers || {});
    var body = o.body;
    if (o.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(o.json); }
    return fetch(url + qs(o.query), { method: method, headers: headers, body: body }).then(function (r) {
      if (r.status === 401) { localStorage.removeItem(KEY.token); throw new AuthExpired(); }
      if (r.status === 404) { var e = new Error('не знайдено'); e.notFound = true; throw e; }
      if (!r.ok) return r.text().then(function (t) {
        var m = t;
        try { var j = JSON.parse(t); m = (j.error && (j.error.message || j.error)) || t; } catch (e) {}
        throw new Error(explain('Google ' + r.status + ': ' + m));
      });
      if (o.raw) return r;
      return r.status === 204 ? {} : r.json();
    });
  }
  var G = {
    find: function (tok, q) {
      var out = [];
      function page(token) {
        return gapi(tok, 'GET', EP.drive + '/files', { query: { q: q, fields: 'nextPageToken,files(id,name,mimeType,createdTime,modifiedTime,appProperties)', orderBy: 'createdTime', pageSize: 200, spaces: 'drive', pageToken: token } })
          .then(function (v) { out = out.concat(v.files || []); return v.nextPageToken ? page(v.nextPageToken) : out; });
      }
      return page();
    },
    findByRole: function (tok, role) {
      return G.find(tok, "appProperties has { key='ctjournal' and value='" + role + "' } and trashed = false")
        .then(function (f) { return f[0] ? f[0].id : null; });
    },
    findChild: function (tok, parent, name) {
      return G.find(tok, "'" + parent + "' in parents and name = '" + name.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "' and mimeType = '" + FOLDER_MIME + "' and trashed = false")
        .then(function (f) { return f[0] ? f[0].id : null; });
    },
    createFolder: function (tok, name, parent, role) {
      var meta = { name: name, mimeType: FOLDER_MIME };
      if (parent) meta.parents = [parent];
      if (role) meta.appProperties = { ctjournal: role };
      return gapi(tok, 'POST', EP.drive + '/files', { query: { fields: 'id' }, json: meta }).then(function (v) { return v.id; });
    },
    setRole: function (tok, id, role) {
      return gapi(tok, 'PATCH', EP.drive + '/files/' + id, { query: { fields: 'id' }, json: { appProperties: { ctjournal: role } } });
    },
    alive: function (tok, id) {
      if (!id) return Promise.resolve(false);
      return gapi(tok, 'GET', EP.drive + '/files/' + id, { query: { fields: 'id,trashed' } })
        .then(function (v) { return !v.trashed; }, function (e) { if (e.notFound) return false; throw e; });
    },
    move: function (tok, id, folder) {
      return gapi(tok, 'GET', EP.drive + '/files/' + id, { query: { fields: 'parents' } }).then(function (v) {
        var parents = v.parents || [];
        if (parents.indexOf(folder) !== -1) return;
        return gapi(tok, 'PATCH', EP.drive + '/files/' + id, { query: { addParents: folder, removeParents: parents.join(','), fields: 'id' }, json: {} });
      });
    },
    trash: function (tok, id) {
      return gapi(tok, 'PATCH', EP.drive + '/files/' + id, { json: { trashed: true } }).catch(function (e) { if (!e.notFound) throw e; });
    },
    upload: function (tok, folder, name, mime, blob, convert, studyId) {
      var boundary = 'ctj' + Math.random().toString(36).slice(2);
      var meta = { name: name, parents: [folder], appProperties: { ctjournal: 'protocol', study: studyId } };
      if (convert) meta.mimeType = DOC_MIME;
      var body = new Blob([
        '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n',
        '--' + boundary + '\r\nContent-Type: ' + (mime || 'application/octet-stream') + '\r\n\r\n',
        blob,
        '\r\n--' + boundary + '--\r\n'
      ]);
      return gapi(tok, 'POST', EP.upload + '/files', {
        query: { uploadType: 'multipart', fields: 'id,webViewLink,modifiedTime' },
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body: body
      });
    },
    download: function (tok, id, isDoc) {
      var url = isDoc ? EP.drive + '/files/' + id + '/export' : EP.drive + '/files/' + id;
      var q = isDoc ? { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } : { alt: 'media' };
      return gapi(tok, 'GET', url, { query: q, raw: true }).then(function (r) { return r.blob(); });
    },
    // Знімок черги змін: окремий файл у теці «Журнал КТ» (gzip, якщо браузер уміє)
    uploadSnapshot: function (tok, folder, name, blob, mime, props) {
      var boundary = 'ctj' + Math.random().toString(36).slice(2);
      var meta = { name: name, parents: [folder], appProperties: props };
      var body = new Blob([
        '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n',
        '--' + boundary + '\r\nContent-Type: ' + mime + '\r\n\r\n', blob, '\r\n--' + boundary + '--\r\n'
      ]);
      return gapi(tok, 'POST', EP.upload + '/files', {
        query: { uploadType: 'multipart', fields: 'id' },
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body: body
      }).then(function (v) { return v.id; });
    },
    about: function (tok) {
      return gapi(tok, 'GET', EP.drive + '/about', { query: { fields: 'user(emailAddress)' } })
        .then(function (v) { return v.user && v.user.emailAddress; }, function () { return null; });
    },
    createSheet: function (tok, tabs) {
      return gapi(tok, 'POST', EP.sheets + '/spreadsheets', { json: {
        properties: { title: SHEET_TITLE, locale: 'uk_UA' },
        sheets: tabs.map(function (t) { return { properties: { title: t[0], hidden: t[1], gridProperties: { frozenRowCount: 1 } } }; })
      } }).then(function (v) { return v.spreadsheetId; });
    },
    ensureTabs: function (tok, ss, tabs) {
      return gapi(tok, 'GET', EP.sheets + '/spreadsheets/' + ss, { query: { fields: 'sheets.properties.title' } }).then(function (v) {
        var have = (v.sheets || []).map(function (s) { return s.properties.title; });
        var missing = tabs.filter(function (t) { return have.indexOf(t[0]) === -1; });
        if (!missing.length) return [];
        return gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: missing.map(function (t) {
          return { addSheet: { properties: { title: t[0], hidden: t[1], gridProperties: { frozenRowCount: 1 } } } };
        }) } }).then(function () { return missing.map(function (t) { return t[0]; }); });
      });
    },
    vurl: function (ss, range, suffix) { return EP.sheets + '/spreadsheets/' + ss + '/values/' + encodeURIComponent(range) + (suffix || ''); },
    append: function (tok, ss, tab, rows, lastCol) {
      return gapi(tok, 'POST', G.vurl(ss, "'" + tab + "'!A1:" + (lastCol || 'E') + '1', ':append'), {
        query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', includeValuesInResponse: 'false' }, json: { values: rows }
      }).then(function (v) {
        var m = /!\D*(\d+)/.exec((v.updates && v.updates.updatedRange) || '');
        if (!m) throw new Error('Незрозуміла відповідь таблиці');
        return parseInt(m[1], 10);
      });
    },
    rows: function (tok, ss, tab, from, limit, lastCol) {
      return gapi(tok, 'GET', G.vurl(ss, "'" + tab + "'!A" + from + ':' + (lastCol || 'E') + (from + limit - 1)), { query: { valueRenderOption: 'UNFORMATTED_VALUE', majorDimension: 'ROWS' } })
        .then(function (v) { return v.values || []; });
    },
    write: function (tok, ss, range, rows) {
      return gapi(tok, 'PUT', G.vurl(ss, range), { query: { valueInputOption: 'RAW' }, json: { values: rows } });
    }
  };

  // спільне для інших частин синхронізації
  CT_.EP = EP;
  CT_.G = G;
  CT_.GEMINI_HEADERS = GEMINI_HEADERS;
  CT_.KEY = KEY;
  CT_.LEARN_HEADERS = LEARN_HEADERS;
  CT_.LOG_HEADERS = LOG_HEADERS;
  CT_.NeedLogin = NeedLogin;
  CT_.PCACHE_HEADERS = PCACHE_HEADERS;
  CT_.PCACHE_OLD_HEADER = PCACHE_OLD_HEADER;
  CT_.PROTOCOLS = PROTOCOLS;
  CT_.PTEST_HEADERS = PTEST_HEADERS;
  CT_.ROOT_NAME = ROOT_NAME;
  CT_.TAB_DX = TAB_DX;
  CT_.TAB_GEMINI = TAB_GEMINI;
  CT_.TAB_LEARN = TAB_LEARN;
  CT_.TAB_LOG = TAB_LOG;
  CT_.TAB_PCACHE = TAB_PCACHE;
  CT_.TAB_PTEST = TAB_PTEST;
  CT_.TAB_STUDIES = TAB_STUDIES;
  CT_.backup = backup;
  CT_.blobDel = blobDel;
  CT_.blobGet = blobGet;
  CT_.cachedToken = cachedToken;
  CT_.canonHash = canonHash;
  CT_.migrateSnaps = migrateSnaps;
  window.ctRememberLegacy = rememberLegacy;
  CT_.clean = clean;
  CT_.client = client;
  CT_.findStudy = findStudy;
  CT_.findByHumanId = findByHumanId;
  CT_.keyOf = keyOf;
  CT_.gapi = gapi;
  CT_.getToken = getToken;
  CT_.hashStr = hashStr;
  CT_.loadState = loadState;
  CT_.logout = logout;
  CT_.normState = normState;
  CT_.noteLocal = noteLocal;
  CT_.persistPage = persistPage;
  CT_.popupLogin = popupLogin;
  CT_.refreshToken = refreshToken;
  CT_.remembering = remembering;
  CT_.saveState = saveState;
  CT_.silentRefresh = silentRefresh;
  CT_.storeFile = storeFile;
  CT_.studiesArr = studiesArr;
  CT_.unsavedCount = unsavedCount;
})();
