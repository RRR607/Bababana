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
  'use strict';

  var BASE = window.CT_GOOGLE_BASE || null; // лише для автотестів
  var EP = BASE
    ? { drive: BASE + '/drive/v3', upload: BASE + '/upload/drive/v3', sheets: BASE + '/v4' }
    : { drive: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3', sheets: 'https://sheets.googleapis.com/v4' };
  EP.token = BASE ? BASE + '/token' : 'https://oauth2.googleapis.com/token';
  EP.revoke = BASE ? BASE + '/revoke' : 'https://oauth2.googleapis.com/revoke';
  var SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var KEY = { client: 'ctGoogleClient', token: 'ctGoogleToken', refresh: 'ctGoogleRefresh', skip: 'ctGoogleSkip' };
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
  var S = normState({});
  var stateLoaded = false;
  function normState(s) {
    s = s && typeof s === 'object' ? s : {};
    s.meta = s.meta || {}; s.rec = s.rec || {}; s.tomb = s.tomb || {}; s.files = s.files || {}; s.snap = s.snap || {};
    // старі знімки були повним JSON дослідження — стискаємо до хешу (порівняння «змінилось чи ні»)
    Object.keys(s.snap).forEach(function (id) { var v = s.snap[id]; if (typeof v === 'string' && v.charAt(0) !== '#') s.snap[id] = hashStr(v); });
    return s;
  }
  function loadState() { S = normState(window.CTStore.get('syncState')); stateLoaded = true; }
  function saveState() { if (stateLoaded) window.CTStore.set('syncState', S); }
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
  function findStudy(id) { return studiesArr().filter(function (s) { return s.id === id; })[0] || null; }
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
  function canon(study) { return JSON.stringify(sorted(clean(study))); }
  function canonHash(study) { return hashStr(canon(study)); }
  function persistPage() {
    var renum = false;
    try { renum = !!(window.ensureStudySeq && window.ensureStudySeq()); } catch (e) { console.error(e); }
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
    var seen = {};
    studiesArr().forEach(function (st) {
      if (!st || !st.id) return;
      seen[st.id] = true;
      var c = canonHash(st);
      if (S.snap[st.id] !== c) {
        var r = S.rec[st.id] || { ver: 0, row: 0 };
        S.rec[st.id] = { dirty: true, ver: r.ver + 1, row: r.row || 0 };
        S.snap[st.id] = c;
        if (S.tomb[st.id]) delete S.tomb[st.id];
      }
      var f = S.files[st.id];
      if (!st.protocolFile && f && !f.deleted) dropFile(st.id);
    });
    Object.keys(S.snap).forEach(function (id) {
      if (seen[id]) return;
      var r = S.rec[id] || {};
      delete S.snap[id]; delete S.rec[id];
      S.tomb[id] = { dirty: true, row: r.row || 0 };
      if (S.files[id]) dropFile(id);
    });
    saveState();
    render();
  }
  function dropFile(id) {
    var f = S.files[id];
    blobDel(id).catch(function () {});
    if (f && f.driveId) S.files[id] = { deleted: true, driveId: f.driveId };
    else delete S.files[id];
  }

  /* Новий файл заключення: зберігаємо в IndexedDB до «Зберегти». */
  function storeFile(studyId, file) {
    var prev = S.files[studyId];
    return blobPut(studyId, file).then(function () {
      S.files[studyId] = {
        pending: true, name: file.name, type: file.type, size: file.size,
        driveId: prev && prev.driveId, oldDriveId: prev && prev.driveId // замінений файл піде в кошик
      };
      saveState();
      return { name: file.name, size: file.size, type: file.type, attachedAt: new Date().toISOString(), pendingUpload: true };
    });
  }

  function unsavedCount() {
    var n = 0;
    Object.keys(S.rec).forEach(function (id) { if (S.rec[id].dirty) n++; });
    Object.keys(S.tomb).forEach(function (id) { if (S.tomb[id].dirty) n++; });
    Object.keys(S.files).forEach(function (id) {
      var f = S.files[id];
      if ((f.pending || f.deleted) && !(S.rec[id] && S.rec[id].dirty)) n++;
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
    S.meta.consented = true; saveState();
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
  var refreshing = null;
  function silentRefresh() {
    var c = client(), rt = refreshToken();
    if (!remembering() || !rt || S.meta.refreshBroken) return Promise.resolve(null);
    if (!refreshing) {
      refreshing = tokenCall({ grant_type: 'refresh_token', refresh_token: rt, client_id: c.client_id, client_secret: c.client_secret })
        .then(function (j) { if (j.refresh_token) localStorage.setItem(KEY.refresh, j.refresh_token); return storeAccess(j); },
          function (e) {
            if (e.code === 'invalid_grant') localStorage.removeItem(KEY.refresh); // відкликано — потрібен новий вхід
            else if (e instanceof TypeError) { S.meta.refreshBroken = true; saveState(); } // браузер не пускає — звичайний вхід
            console.warn('[ct] тихе оновлення входу не вдалося:', e.message);
            return null;
          })
        .then(function (t) { refreshing = null; return t; });
    }
    return refreshing;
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
    if (remembering() && !S.meta.refreshBroken) {
      // Код авторизації → access + refresh токени (одноразово; далі все автоматично).
      return new Promise(function (resolve, reject) {
        google.accounts.oauth2.initCodeClient({
          client_id: c.client_id, scope: SCOPE, ux_mode: 'popup', select_account: !S.meta.email,
          login_hint: S.meta.email || undefined,
          callback: function (resp) {
            if (!resp || resp.error || !resp.code) { reject(new Error(explain((resp && (resp.error_description || resp.error)) || 'вхід скасовано'))); return; }
            tokenCall({ grant_type: 'authorization_code', code: resp.code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: 'postmessage' })
              .then(function (j) {
                if (j.refresh_token) localStorage.setItem(KEY.refresh, j.refresh_token);
                else if (!refreshToken()) toast('Google не видав постійний вхід. Натисніть «Google → Вийти з Google», потім «Зберегти» ще раз.', 'warn');
                resolve(storeAccess(j));
              }, function (e) {
                if (e instanceof TypeError) { S.meta.refreshBroken = true; saveState(); reject(new Error('Браузер не дозволив постійний вхід — натисніть «Зберегти» ще раз (звичайний вхід).')); }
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
      }).requestAccessToken({ prompt: S.meta.consented ? '' : 'consent', login_hint: S.meta.email || undefined });
    });
  }
  function logout() {
    var t = cachedToken(), rt = refreshToken();
    localStorage.removeItem(KEY.token); localStorage.removeItem(KEY.refresh);
    var tok = rt || t;
    if (tok) fetch(EP.revoke + '?token=' + encodeURIComponent(tok), { method: 'POST', mode: 'no-cors' }).catch(function () {});
    S.meta.consented = false; S.meta.refreshBroken = false; saveState();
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

  // ── синхронізація ─────────────────────────────────────────────────────
  var TABS = [[TAB_STUDIES, false], [TAB_DX, false], [TAB_LOG, true], [TAB_GEMINI, false], [TAB_PCACHE, false], [TAB_LEARN, false], [TAB_PTEST, false]];

  async function ensureWorkspace(tok) {
    var m = S.meta;
    if (!(await G.alive(tok, m.root))) m.root = (await G.findByRole(tok, 'root')) || (await G.createFolder(tok, ROOT_NAME, null, 'root'));
    var prevSs = m.ss;
    if (!(await G.alive(tok, m.ss))) {
      var ss = await G.findByRole(tok, 'db');
      if (!ss) {
        ss = await G.createSheet(tok, TABS);
        await G.move(tok, ss, m.root).catch(function () {});
        await G.setRole(tok, ss, 'db');
        await G.write(tok, ss, "'" + TAB_LOG + "'!A1:E1", [LOG_HEADERS]);
        await G.write(tok, ss, "'" + TAB_GEMINI + "'!A1:G1", [GEMINI_HEADERS]);
        await G.write(tok, ss, "'" + TAB_PCACHE + "'!A1:G1", [PCACHE_HEADERS]);
        await G.write(tok, ss, "'" + TAB_LEARN + "'!A1:K1", [LEARN_HEADERS]);
        await G.write(tok, ss, "'" + TAB_PTEST + "'!A1:J1", [PTEST_HEADERS]);
      }
      m.ss = ss;
      if (prevSs && prevSs !== ss) resetRemote();
    }
    var added = await G.ensureTabs(tok, m.ss, TABS);
    if (added.indexOf(TAB_LOG) !== -1) await G.write(tok, m.ss, "'" + TAB_LOG + "'!A1:E1", [LOG_HEADERS]);
    if (added.indexOf(TAB_GEMINI) !== -1) await G.write(tok, m.ss, "'" + TAB_GEMINI + "'!A1:G1", [GEMINI_HEADERS]);
    if (added.indexOf(TAB_PCACHE) !== -1) await G.write(tok, m.ss, "'" + TAB_PCACHE + "'!A1:G1", [PCACHE_HEADERS]);
    if (added.indexOf(TAB_LEARN) !== -1) await G.write(tok, m.ss, "'" + TAB_LEARN + "'!A1:K1", [LEARN_HEADERS]);
    if (added.indexOf(TAB_PTEST) !== -1) await G.write(tok, m.ss, "'" + TAB_PTEST + "'!A1:J1", [PTEST_HEADERS]);
    if (!(await G.alive(tok, m.protocols))) {
      m.protocols = (await G.findByRole(tok, 'protocols')) || (await G.createFolder(tok, PROTOCOLS, m.root, 'protocols'));
      m.folders = {};
    }
    if (!m.email) m.email = await G.about(tok);
    saveState();
  }
  function resetRemote() {
    Object.keys(S.rec).forEach(function (id) { S.rec[id] = { dirty: true, ver: S.rec[id].ver + 1, row: 0 }; });
    Object.keys(S.tomb).forEach(function (id) { if (!S.tomb[id].dirty) delete S.tomb[id]; else S.tomb[id].row = 0; });
    Object.keys(S.files).forEach(function (id) { var f = S.files[id]; if (f.deleted) delete S.files[id]; else if (!f.pending) delete S.files[id]; });
    S.meta.pulled = 1; S.meta.folders = {};
    S.meta.snapTried = false; S.meta.snapUpTo = 0;
    if (S.meta.gm) { S.meta.gm.pulled = 1; S.meta.gm.layout = ''; }   // нова таблиця — лічильник Gemini перечитуємо з неї
    if (S.meta.pc) { S.meta.pc.pulled = 1; S.meta.pc.layout = ''; }   // і кеш протоколів теж
  }

  // ── спільний лічильник Gemini (аркуш «Gemini») ─────────────────────────
  // Кожен запит до Gemini з будь-якого комп'ютера — рядок в аркуші. Кожен комп'ютер дочитує нові
  // рядки (як чергу змін) і рахує запити й токени за поточну Google-добу для всіх моделей.
  // Свої події враховуються одразу (до запису в таблицю), а повтор при читанні відсікається за ID.
  function gmState() {
    var g = S.meta.gm || (S.meta.gm = {});
    g.pulled = g.pulled || 1; g.day = g.day || ''; g.models = g.models || {}; g.limits = g.limits || {}; g.ids = g.ids || {};
    S.gmPending = S.gmPending || [];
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
    if (client()) {                         // без Google рахуємо лише локально
      S.gmPending.push(ev);
      if (S.gmPending.length > 1000) S.gmPending.splice(0, S.gmPending.length - 1000);
      scheduleGmFlush();
    }
    saveState();
  }
  var gmTimer = null;
  function scheduleGmFlush() {
    clearTimeout(gmTimer);
    gmTimer = setTimeout(function () {
      if (!S.meta.ss || !(cachedToken() || (remembering() && refreshToken()))) return;   // підуть із наступним «Зберегти»
      if (!(S.gmPending || []).length && !(S.pcPending || []).length && !(S.lnPending || []).length && !(S.ptPending || []).length) return;
      enqueue(function () { return getToken(false).then(function (tok) { return gmFlush(tok).then(function () { return pcFlush(tok); }).then(function () { return lnFlush(tok); }).then(function () { return ptFlush(tok); }); }); })
        .catch(function (e) { if (!(e instanceof NeedLogin)) console.warn('Лічильник Gemini не записано:', e); });
    }, window.CT_GM_FLUSH_DELAY !== undefined ? window.CT_GM_FLUSH_DELAY : 1500);
  }
  async function gmFlush(tok) {
    gmState();
    if (!S.meta.ss || !S.gmPending.length) return 0;
    var batch = S.gmPending.slice(0, 500);
    await gmMigrate(tok);
    await G.append(tok, S.meta.ss, TAB_GEMINI, batch.map(gmRow), 'G');
    S.gmPending.splice(0, batch.length);
    saveState();
    return batch.length;
  }
  // стара розкладка мала другим стовпцем «Комп'ютер»; у новій другий — Google-доба (рррр-мм-дд)
  function gmIsOldRow(r) { return !/^\d{4}-\d{2}-\d{2}$/.test(String(r[1] || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(r[2] || '')); }
  async function gmMigrate(tok) {
    var g = gmState();
    if (g.layout === 2 + ':' + S.meta.ss) return;
    await dropComputerColumn(tok, TAB_GEMINI, GEMINI_HEADERS, gmIsOldRow);
    g.layout = 2 + ':' + S.meta.ss;
    saveState();
  }
  async function gmPull(tok) {
    var g = gmState(), n = 0;
    await gmMigrate(tok);
    for (;;) {
      var from = g.pulled + 1;
      var rows = await G.rows(tok, S.meta.ss, TAB_GEMINI, from, 2000, 'H');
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
    if (n) saveState();
    return n;
  }
  // ── аркуш «Тести промту»: підсумки кожного 🧪 тесту (спільні для комп'ютерів) ──
  function ptState() {
    var t = S.meta.pt || (S.meta.pt = {});
    if (t.ss !== S.meta.ss) { t.ss = S.meta.ss; t.pulled = 1; }
    t.pulled = t.pulled || 1;
    S.ptPending = S.ptPending || [];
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
    if (client()) { S.ptPending.push(r); scheduleGmFlush(); }
    saveState();
    return r;
  }
  async function ptFlush(tok) {
    ptState();
    if (!S.meta.ss || !S.ptPending.length) return 0;
    var batch = S.ptPending.slice(0, 200);
    await G.append(tok, S.meta.ss, TAB_PTEST, batch.map(function (e) {
      return [e.at, e.version || '', e.prompt || '', e.models || '', e.n || 0, e.exact || 0, e.recall || 0, e.extra || 0, e.errors || 0, e.id];
    }), 'J');
    S.ptPending.splice(0, batch.length);
    saveState();
    return batch.length;
  }
  async function ptPull(tok) {
    var t = ptState(), n = 0;
    for (;;) {
      var from = t.pulled + 1;
      var rows = await G.rows(tok, S.meta.ss, TAB_PTEST, from, 2000, 'J');
      if (!rows.length) break;
      n += ptAdd(rows.filter(function (r) { return r[9]; }).map(function (r) {
        return { at: r[0], version: r[1] || '', prompt: r[2] || '', models: r[3] || '', n: +r[4] || 0, exact: +r[5] || 0,
                 recall: +r[6] || 0, extra: +r[7] || 0, errors: +r[8] || 0, id: r[9] };
      }));
      t.pulled = from + rows.length - 1;
      if (rows.length < 2000) break;
    }
    saveState();
    return n;
  }

  // ── аркуш «Навчання»: рішення лікаря щодо пропозицій Gemini ─────────────
  // Кожна подія — рядок (прийнято / відхилено / додано лікарем / видалено лікарем) з № і знеособленим висновком.
  // Локальне дзеркало (CTStore «learning») — з усіх комп'ютерів; з нього будується звіт для аналізу.
  function lnState() {
    var l = S.meta.ln || (S.meta.ln = {});
    if (l.ss !== S.meta.ss) { l.ss = S.meta.ss; l.pulled = 1; }
    l.pulled = l.pulled || 1;
    S.lnPending = S.lnPending || [];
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
    if (client()) {
      S.lnPending = S.lnPending.concat(evs);
      if (S.lnPending.length > 5000) S.lnPending.splice(0, S.lnPending.length - 5000);
      scheduleGmFlush();
    }
    saveState();
  }
  async function lnFlush(tok) {
    lnState();
    if (!S.meta.ss || !S.lnPending.length) return 0;
    var batch = S.lnPending.slice(0, 500);
    await G.append(tok, S.meta.ss, TAB_LEARN, batch.map(lnRow), 'K');
    S.lnPending.splice(0, batch.length);
    saveState();
    return batch.length;
  }
  async function lnPull(tok) {
    var l = lnState(), n = 0;
    for (;;) {
      var from = l.pulled + 1;
      var rows = await G.rows(tok, S.meta.ss, TAB_LEARN, from, 2000, 'K');
      if (!rows.length) break;
      n += lnAdd(rows.filter(function (r) { return r[10]; }).map(function (r) {
        return { at: r[0], num: String(r[1] || ''), species: r[2] || '', age: r[3] || '', event: r[4] || '', diagnosis: r[5] || '',
                 location: r[6] || '', model: r[7] || '', key: r[8] || '', text: r[9] || '', id: r[10] };
      }));
      l.pulled = from + rows.length - 1;
      if (rows.length < 2000) break;
    }
    saveState();
    return n;
  }

  // ── кеш протоколів (аркуш «Кеш протоколів») ────────────────────────────
  // Ключ — відбиток тексту висновку (без різниці в пробілах і регістрі). Рядок у таблиці: номер
  // протоколу, ким зроблено (Gemini · модель / Лікар), діагнози. Повторний протокол бере діагнози
  // звідси без запиту до Gemini. Таблиця лише доповнюється; діє останній рядок для ключа.
  // Локально тримається дзеркало (S.meta.pc.map), щоб пошук був миттєвим і працював без мережі.
  function pcState() {
    var c = S.meta.pc || (S.meta.pc = {});
    c.pulled = c.pulled || 1; c.map = c.map || {};
    S.pcPending = S.pcPending || [];
    return c;
  }
  function protoKey(text) {
    return hashStr(String(text || '').toLowerCase().replace(/[ʼ’']/g, "'").replace(/\s+/g, ' ').trim());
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
    if (client()) {
      S.pcPending.push(e);
      if (S.pcPending.length > 500) S.pcPending.splice(0, S.pcPending.length - 500);
      scheduleGmFlush();              // той самий фоновий запис, що й для лічильника Gemini
    }
    saveState();
    return e;
  }
  function protoCacheGet(key) { var c = pcState(); return c.map[key] || null; }
  async function pcFlush(tok) {
    pcState();
    if (!S.meta.ss || !S.pcPending.length) return 0;
    var batch = S.pcPending.slice(0, 200);
    await pcMigrate(tok);
    await G.append(tok, S.meta.ss, TAB_PCACHE, batch.map(pcRow), 'G');
    S.pcPending.splice(0, batch.length);
    saveState();
    return batch.length;
  }
  /* Один раз на таблицю: прибираємо зі старих рядків стовпець «Комп'ютер» (B), щоб аркуш мав одну розкладку
     (7 стовпців замість 8). Рядки, вже записані по-новому, лишаються як є. */
  async function dropComputerColumn(tok, tab, headers, isOldRow) {
    var head = await G.rows(tok, S.meta.ss, tab, 1, 1, 'H');
    if (!head[0] || head[0][1] !== PCACHE_OLD_HEADER) return false;
    var all = [], from = 1;
    for (;;) {
      var part = await G.rows(tok, S.meta.ss, tab, from, 2000, 'H');
      all = all.concat(part);
      if (part.length < 2000) break;
      from += part.length;
    }
    var fixed = all.map(function (r, i) {
      var row = i === 0 ? headers.slice() : isOldRow(r) ? [r[0]].concat(r.slice(2, 8)) : r.slice(0, 7);
      while (row.length < 7) row.push('');
      return row.concat(['']);   // очищаємо колишній 8-й стовпець
    });
    await G.write(tok, S.meta.ss, "'" + tab + "'!A1:H" + fixed.length, fixed);
    return true;
  }
  function pcIsOldRow(r) { return r.length >= 8 || (r[7] && String(r[7]).charAt(0) === '{'); }
  async function pcMigrate(tok) {
    var c = pcState();
    if (c.layout === 3 + ':' + S.meta.ss) return;
    var dropped = await dropComputerColumn(tok, TAB_PCACHE, PCACHE_HEADERS, pcIsOldRow);
    await pcIdsToSeq(tok, dropped);
    c.layout = 3 + ':' + S.meta.ss;
    saveState();
  }
  /* Один раз на таблицю: у стовпці B замість ID дослідження («Номер протоколу») — порядковий №.
     ID, для яких дослідження вже немає, стираються. Локальне дзеркало кешу — так само. */
  function idToSeq(v) {
    v = String(v || '').trim();
    if (!v) return '';
    var st = findStudy(v);
    return st && st.seq ? String(st.seq) : '';
  }
  async function pcIdsToSeq(tok, force) {
    var head = await G.rows(tok, S.meta.ss, TAB_PCACHE, 1, 1, 'H');
    if (!head[0] || (head[0][1] === '№' && !force)) return false;
    var col = [], from = 1;
    for (;;) {
      var part = await G.rows(tok, S.meta.ss, TAB_PCACHE, from, 2000, 'H');
      part.forEach(function (r) { col.push(r[1] || ''); });
      if (part.length < 2000) break;
      from += part.length;
    }
    var fixed = col.map(function (v, i) { return [i === 0 ? '№' : idToSeq(v)]; });
    await G.write(tok, S.meta.ss, "'" + TAB_PCACHE + "'!B1:B" + fixed.length, fixed);
    var m = pcState().map;
    Object.keys(m).forEach(function (k) { if (m[k].num && findStudy(m[k].num)) m[k].num = idToSeq(m[k].num); });
    return true;
  }
  async function pcPull(tok) {
    var c = pcState(), n = 0;
    await pcMigrate(tok);
    for (;;) {
      var from = c.pulled + 1;
      var rows = await G.rows(tok, S.meta.ss, TAB_PCACHE, from, 1000, 'H');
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
    if (n) saveState();
    return n;
  }
  /* «Спочатку таблиця»: перед пошуком у кеші дочитуємо нові рядки з Google (інші комп'ютери).
     Не довше ніж за кілька секунд; без мережі чи входу — шукаємо в локальному дзеркалі. */
  function protoCacheRefresh() {
    if (!client() || !S.meta.ss || !(cachedToken() || (remembering() && refreshToken()))) return Promise.resolve(false);
    var job = enqueue(function () { return getToken(false).then(function (tok) { return pcFlush(tok).then(function () { return pcPull(tok); }); }); })
      .then(function () { return true; }, function () { return false; });
    var limit = window.CT_PCACHE_TIMEOUT || 6000;
    return Promise.race([job, new Promise(function (r) { setTimeout(function () { r(false); }, limit); })]);
  }

  /* Для js/gemini.js: використання за поточну Google-добу (спільне, якщо підключено Google). */
  function geminiShared(today) {
    var g = gmState();
    return { shared: !!(client() && S.meta.ss), day: g.day === today ? g.day : today,
             models: g.day === today ? g.models : {}, limits: g.limits, pending: S.gmPending.length,
             readAt: S.meta.gmReadAt || null };
  }

  // ── знімок черги змін ─────────────────────────────────────────────────
  // Черга «Журнал змін» лише росте. Щоб новий комп'ютер не читав її від початку, після збереження
  // (раз на SNAPSHOT_EVERY нових рядків) у теку кладеться знімок: останній стан кожного запису
  // з номером рядка. Новий комп'ютер бере знімок і дочитує лише рядки після нього.
  // Черга при цьому не змінюється — знімок лише прискорення; якщо з ним щось не так, читається вся черга.
  var SNAPSHOT_EVERY = window.CT_SNAPSHOT_EVERY || 300;
  var SNAPSHOT_NAME = 'Знімок журналу (не видаляти).json';
  function gzipBlob(text) {
    if (!window.CompressionStream) return Promise.resolve({ blob: new Blob([text], { type: 'application/json' }), enc: 'json' });
    var gz = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(gz).blob().then(function (b) { return { blob: b, enc: 'gzip' }; });
  }
  function readSnapshotBlob(blob, enc) {
    if (enc !== 'gzip') return blob.text();
    if (!window.DecompressionStream) throw new Error('браузер не вміє розпакувати знімок');
    return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  async function listSnapshots(tok) {
    var files = await G.find(tok, "appProperties has { key='ctjournal' and value='snapshot' } and trashed = false");
    return files.filter(function (f) { return f.appProperties && f.appProperties.ss === S.meta.ss; })
                .sort(function (a, b) { return (+b.appProperties.upTo || 0) - (+a.appProperties.upTo || 0); });
  }
  async function maybeSnapshot(tok) {
    var upTo = S.meta.pulled || 1;
    if (upTo - (S.meta.snapUpTo || 1) < SNAPSHOT_EVERY) return false;
    // знімок робимо лише з «чистого» стану: усе своє вже в черзі, отже локальні записи = віддалені
    var dirty = Object.keys(S.rec).some(function (id) { return S.rec[id].dirty; }) || Object.keys(S.tomb).some(function (id) { return S.tomb[id].dirty; });
    if (dirty) return false;
    var existing = await listSnapshots(tok);
    if (existing[0] && (+existing[0].appProperties.upTo || 0) >= upTo) { S.meta.snapUpTo = +existing[0].appProperties.upTo; return false; }
    var records = [];
    studiesArr().forEach(function (st) { var r = S.rec[st.id]; if (r && r.row) records.push({ id: st.id, row: r.row, data: clean(st) }); });
    var tombs = Object.keys(S.tomb).filter(function (id) { return S.tomb[id].row; }).map(function (id) { return { id: id, row: S.tomb[id].row }; });
    var text = JSON.stringify({ v: 1, ss: S.meta.ss, upTo: upTo, at: new Date().toISOString(), device: deviceName(), records: records, tombs: tombs });
    var z = await gzipBlob(text);
    await G.uploadSnapshot(tok, S.meta.root, SNAPSHOT_NAME, z.blob, z.enc === 'gzip' ? 'application/gzip' : 'application/json',
                           { ctjournal: 'snapshot', ss: S.meta.ss, upTo: String(upTo), enc: z.enc, v: '1' });
    S.meta.snapUpTo = upTo;
    // старі знімки більше не потрібні
    for (var i = 0; i < existing.length; i++) { try { await G.trash(tok, existing[i].id); } catch (e) {} }
    return true;
  }
  /* Новий комп'ютер (або нова таблиця): стан зі знімка, далі pull дочитує лише хвіст черги. */
  async function loadSnapshot(tok) {
    var snaps = await listSnapshots(tok);
    if (!snaps.length) return 0;
    var f = snaps[0], enc = f.appProperties.enc || 'json';
    var blob = await G.download(tok, f.id, false);
    var snap = JSON.parse(await readSnapshotBlob(blob, enc));
    if (!snap || snap.v !== 1 || snap.ss !== S.meta.ss || !(snap.upTo > 1)) return 0;
    var applied = 0;
    (snap.records || []).forEach(function (r) { if (applyRemote(r.row, r.id, 'upsert', r.data)) applied++; });
    (snap.tombs || []).forEach(function (t) { if (applyRemote(t.row, t.id, 'delete', null)) applied++; });
    S.meta.pulled = Math.max(S.meta.pulled || 1, snap.upTo);
    S.meta.snapUpTo = snap.upTo;
    return applied;
  }

  function folderKey(date) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim());
    if (m) return m[1] + '/' + m[2] + '/' + m[3];
    var d = new Date();
    return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
  }
  async function dayFolder(tok, key) {
    S.meta.folders = S.meta.folders || {};
    var parent = S.meta.protocols, path = '';
    var parts = key.split('/');
    for (var i = 0; i < parts.length; i++) {
      path = path ? path + '/' + parts[i] : parts[i];
      var id = S.meta.folders[path];
      if (!id) {
        id = (await G.findChild(tok, parent, parts[i])) || (await G.createFolder(tok, parts[i], parent, null));
        S.meta.folders[path] = id; saveState();
      }
      parent = id;
    }
    return parent;
  }
  function isWord(name, mime) {
    return /\.(docx?|odt|rtf)$/i.test(name || '') || /wordprocessingml|msword/.test(mime || '');
  }

  function markDirty(id) {
    var st = findStudy(id); if (!st) return;
    var r = S.rec[id] || { ver: 0, row: 0 };
    S.rec[id] = { dirty: true, ver: r.ver + 1, row: r.row || 0 };
    S.snap[id] = canonHash(st);
  }

  async function syncFiles(tok) {
    var n = 0;
    for (var id of Object.keys(S.files)) {
      var f = S.files[id];
      if (f.deleted) {
        if (f.driveId) await G.trash(tok, f.driveId);
        delete S.files[id]; saveState(); n++;
        continue;
      }
      var st = findStudy(id);
      if (!st) continue;
      var key = folderKey(st.date);
      if (f.pending) {
        var blob = await blobGet(id);
        if (!blob) { console.warn('[ct] файл для ' + id + ' відсутній у браузері'); continue; }
        var folder;
        try { folder = await dayFolder(tok, key); } catch (e) { S.meta.folders = {}; folder = await dayFolder(tok, key); }
        var convert = isWord(f.name, f.type);
        var ext = (/\.([^.]+)$/.exec(f.name || '') || [])[1];
        var res = await G.upload(tok, folder, convert || !ext ? id : id + '.' + ext.toLowerCase(), f.type, blob, convert, id);
        if (f.oldDriveId) await G.trash(tok, f.oldDriveId).catch(function () {});
        S.files[id] = { driveId: res.id, link: res.webViewLink, kind: convert ? 'doc' : 'file', folderKey: key, name: f.name, type: f.type, size: f.size };
        await blobDel(id).catch(function () {});
        if (st.protocolFile) {
          st.protocolFile.docId = res.id; st.protocolFile.docUrl = res.webViewLink || null; st.protocolFile.docKind = convert ? 'doc' : 'file';
          delete st.protocolFile.pendingUpload;
        }
        markDirty(id); saveState(); persistPage();
        n++;
      } else if (f.driveId) {
        if (!f.folderKey) { f.folderKey = key; continue; }
        if (f.folderKey !== key) { // змінили дату дослідження → документ у теку нової дати
          var nf = await dayFolder(tok, key);
          await G.move(tok, f.driveId, nf).catch(function (e) { if (!e.notFound) throw e; });
          f.folderKey = key; saveState();
        }
      }
    }
    return n;
  }

  function deviceName() {
    var ua = navigator.userAgent;
    var os = /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'Linux';
    var br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'браузер';
    return localStorage.getItem('ctDeviceName') || (os + ' · ' + br);
  }

  async function push(tok) {
    var recs = Object.keys(S.rec).filter(function (id) { return S.rec[id].dirty && findStudy(id); });
    var tombs = Object.keys(S.tomb).filter(function (id) { return S.tomb[id].dirty; });
    if (!recs.length && !tombs.length) return 0;
    var now = new Date().toISOString(), dev = deviceName();
    var items = recs.map(function (id) {
      var json = JSON.stringify(clean(findStudy(id)));
      if (json.length > 49000) throw new Error('Дослідження ' + id + ' завелике для таблиці Google.');
      return { kind: 'rec', id: id, ver: S.rec[id].ver, row: [now, dev, id, 'upsert', json] };
    }).concat(tombs.map(function (id) { return { kind: 'tomb', id: id, row: [now, dev, id, 'delete', ''] }; }));
    for (var i = 0; i < items.length; i += 500) {
      var chunk = items.slice(i, i + 500);
      var start = await G.append(tok, S.meta.ss, TAB_LOG, chunk.map(function (x) { return x.row; }));
      chunk.forEach(function (x, j) {
        if (x.kind === 'rec') {
          var r = S.rec[x.id];
          if (r) { r.row = start + j; if (r.ver === x.ver) r.dirty = false; }
        } else if (S.tomb[x.id]) { S.tomb[x.id] = { dirty: false, row: start + j }; }
      });
      saveState();
    }
    return items.length;
  }

  function applyRemote(row, id, op, data) {
    var r = S.rec[id], t = S.tomb[id];
    var known = (r && r.row) || (t && t.row) || 0;
    if (row <= known) return false;
    if ((r && r.dirty) || (t && t.dirty)) {
      // Свої незбережені правки перемагають, але файл заключення, прикріплений на іншому
      // комп'ютері, не губимо: переносимо його в локальний запис (піде в Google при «Зберегти»).
      var loc = findStudy(id), rpf = op === 'upsert' && data && data.protocolFile, lf0 = S.files[id];
      if (r && r.dirty && loc && rpf && rpf.docId && !(lf0 && (lf0.pending || lf0.deleted)) &&
          (!loc.protocolFile || (loc.protocolFile.docId !== rpf.docId && String(loc.protocolFile.attachedAt || '') <= String(rpf.attachedAt || '')))) {
        loc.protocolFile = rpf;
        S.files[id] = { driveId: rpf.docId, link: rpf.docUrl, kind: rpf.docKind || 'doc', name: rpf.name, type: rpf.type, size: rpf.size };
        S.snap[id] = canonHash(loc);
        return true;
      }
      return false;
    }
    var act = window.studies || [], tr = window.trash || [];
    var arr = act, idx = -1;
    for (var i = 0; i < act.length; i++) if (act[i].id === id) { idx = i; break; }
    if (idx < 0) for (var j = 0; j < tr.length; j++) if (tr[j].id === id) { arr = tr; idx = j; break; }
    if (op === 'delete') {
      if (idx >= 0) { backup('remote-deleted', arr[idx]); arr.splice(idx, 1); }
      delete S.rec[id]; delete S.snap[id];
      S.tomb[id] = { dirty: false, row: row };
      if (S.files[id] && !S.files[id].pending) delete S.files[id];
      return idx >= 0;
    }
    if (op !== 'upsert' || !data) return false;
    var c = canonHash(data);
    if (idx >= 0) { if (canonHash(arr[idx]) !== c) backup('overwritten', arr[idx]); arr.splice(idx, 1); }
    (data.deletedAt ? tr : act).push(data);   // перенесено в кошик / відновлено на іншому комп'ютері
    S.rec[id] = { dirty: false, ver: (r ? r.ver : 0) + 1, row: row };
    S.snap[id] = c;
    delete S.tomb[id];
    var pf = data.protocolFile, lf = S.files[id];
    if (!(lf && lf.pending)) {
      if (pf && pf.docId) {
        if (!lf || lf.driveId !== pf.docId) S.files[id] = { driveId: pf.docId, link: pf.docUrl, kind: pf.docKind || 'doc', name: pf.name, type: pf.type, size: pf.size };
      } else if (!pf && lf) delete S.files[id];
    }
    return true;
  }

  async function pull(tok) {
    var applied = 0;
    if ((S.meta.pulled || 1) <= 1 && !S.meta.snapTried) {
      S.meta.snapTried = true;
      try { applied += await loadSnapshot(tok); }
      catch (e) { console.warn('Знімок не прочитано — читаю всю чергу змін:', e); }
    }
    for (;;) {
      var from = Math.max(S.meta.pulled || 1, 1) + 1;
      var rows = await G.rows(tok, S.meta.ss, TAB_LOG, from, 2000);
      if (!rows.length) break;
      rows.forEach(function (r, i) {
        var id = r[2] ? String(r[2]) : '';
        if (!id) return;
        var data = null;
        try { data = r[4] ? JSON.parse(r[4]) : null; } catch (e) {}
        if (applyRemote(from + i, id, String(r[3] || ''), data)) applied++;
      });
      S.meta.pulled = from + rows.length - 1;
      saveState();
      if (rows.length < 2000) break;
    }
    if (applied) persistPage();
    return applied;
  }

  // ── Оглядові аркуші «Дослідження» (тварини з діагнозами в згорнутих групах) і «Діагнози» (плоский, для фільтрів) ──
  var FMT_VERSION = 'v12';
  var OVERVIEW_CHUNK = window.CT_OVERVIEW_CHUNK || 1500;   // рядків в одному updateCells
  var STUDY_COLS = ['ID', 'Дата', 'Кличка', 'Вид', 'Порода', 'Вік', 'Вага, кг', 'Стать', 'Власник', 'Ділянки тіла', 'Контраст', 'Діагнози', 'Локалізація', 'Примітки', 'Висновок', 'Протокол', 'Лікар', 'Протокол створено'];
  var STUDY_W = [80, 92, 110, 80, 150, 70, 70, 110, 150, 150, 130, 320, 200, 240, 260, 90, 170, 140];
  var DX_COLS = ['ID', 'Дата', 'Кличка', 'Вид', 'Порода', 'Власник', '№', 'Діагноз', 'Локалізація', 'Примітки', 'Джерело', 'Протокол'];
  var DX_W = [80, 92, 110, 80, 150, 150, 50, 300, 220, 260, 170, 90];
  function rgb(hex) { var n = parseInt(hex.slice(1), 16); return { red: (n >> 16 & 255) / 255, green: (n >> 8 & 255) / 255, blue: (n & 255) / 255 }; }
  function dateSerial(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
    return m ? Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000) : null;
  }
  function plDx(n) {
    var a = n % 10, b = n % 100;
    return n + ' ' + (a === 1 && b !== 11 ? 'діагноз' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'діагнози' : 'діагнозів');
  }
  // Клітинка для updateCells: рядок, число, дата або посилання «Відкрити».
  function cell(v) {
    if (v === null || v === undefined || v === '') return {};
    if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
    if (typeof v === 'object' && v.link) return { userEnteredValue: { stringValue: v.text }, textFormatRuns: [{ startIndex: 0, format: { link: { uri: v.link } } }] };
    return { userEnteredValue: { stringValue: String(v) } };
  }
  function rowData(arr) { return { values: arr.map(cell) }; }
  function sortedStudies() {
    return (window.studies || []).slice().sort(function (a, b) {
      var da = a.date || '', db = b.date || '';
      if (da !== db) return da < db ? 1 : -1;
      return String(b.id).localeCompare(String(a.id), 'uk', { numeric: true });
    });
  }
  function overviewData() {
    var st = [STUDY_COLS], dx = [DX_COLS], groups = []; // groups: [id, startRow, endRow) у 0-індексах
    sortedStudies().forEach(function (s) {
      var p = (s.pathologies || []).filter(function (x) { return x && x.diagnosis; });
      var pf = s.protocolFile, link = pf && pf.docUrl ? { link: pf.docUrl, text: 'Відкрити' } : '';
      var w = parseFloat(String(s.weight || '').replace(',', '.'));
      var date = dateSerial(s.date);
      st.push([s.id, date !== null ? date : (s.date || ''), s.patientName || '', s.species || '', s.breed || '', s.age || '', isFinite(w) && w > 0 ? w : '',
               s.sex || '', s.owner || '', (s.bodyParts || []).join(', '), s.withContrast ? (s.contrastType || 'так') : '—',
               p.length ? '▸ ' + plDx(p.length) + ': ' + p.map(function (x) { return x.diagnosis; }).join(', ') : 'без діагнозів', '', '', s.conclusion || '', link, s.doctor || '', s.protocolCreated ? String(s.protocolCreated).replace('T', ' ') : '']);
      if (p.length) {
        var start = st.length;
        p.forEach(function (x) { st.push(['', '', '', '', '', '', '', '', '', '', '', (x.source === 'gemini' ? '• ✨ ' : '• ') + x.diagnosis, x.location || '', x.notes || '', '', '', '', '']); });
        groups.push([s.id, start, st.length]);
      }
      p.forEach(function (x, i) {
        dx.push([s.id, date !== null ? date : (s.date || ''), s.patientName || '', s.species || '', s.breed || '', s.owner || '',
                 x.shortId || ('D-' + (i + 1)), x.diagnosis, x.location || '', x.notes || '',
                 x.source === 'gemini' ? '✨ Gemini' + (x.aiModel ? ' · ' + x.aiModel : '') : 'Лікар', link]);
      });
    });
    return { studies: st, dx: dx, groups: groups };
  }
  function formatRequests(sid, sidDx, sidGm, sidPc, sidLn) {
    var R = [];
    var hdr = { userEnteredFormat: { backgroundColor: rgb('#185fa5'), textFormat: { foregroundColor: rgb('#ffffff'), bold: true }, verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP' } };
    [[sid, STUDY_W], [sidDx, DX_W]].forEach(function (t) {
      var id = t[0], widths = t[1];
      R.push({ updateSheetProperties: { properties: { sheetId: id, gridProperties: { frozenRowCount: 1, frozenColumnCount: 1, rowGroupControlAfter: false } },
                                        fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount,gridProperties.rowGroupControlAfter' } });
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1 }, cell: { userEnteredFormat: { verticalAlignment: 'TOP', wrapStrategy: 'CLIP' } },
                             fields: 'userEnteredFormat(verticalAlignment,wrapStrategy)' } });
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 0, endRowIndex: 1, endColumnIndex: widths.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 34 }, fields: 'pixelSize' } });
      widths.forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      // ID — моноширинний синій; дата — дд.мм.рррр
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
                             cell: { userEnteredFormat: { textFormat: { fontFamily: 'Roboto Mono', bold: true, foregroundColor: rgb('#185fa5') } } }, fields: 'userEnteredFormat.textFormat' } });
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 },
                             cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd.mm.yyyy' }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: id }, warningOnly: true,
        description: 'Аркуш заповнюється автоматично з «Журналу КТ». Ручні зміни зникнуть після наступного «Зберегти» — редагуйте дані на сайті.' } } });
    });
    // «Дослідження»: вага числом; рядок тварини — жирний на блакитному тлі; контраст — бірюзовий; «без діагнозів» — сірий
    R.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: 6, endColumnIndex: 7 },
                           cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0.##' }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } });
    R.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: 11, endColumnIndex: 15 },
                           cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: STUDY_COLS.length }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=$A2<>""' }] }, format: { backgroundColor: rgb('#eef4fb'), textFormat: { bold: true } } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 11 }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=LEN($K2)>1' }] }, format: { backgroundColor: rgb('#9fe1cb'), textFormat: { foregroundColor: rgb('#085041') } } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 11, endColumnIndex: 12 }],
      booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: 'без діагнозів' }] }, format: { textFormat: { foregroundColor: rgb('#8a939c'), italic: true } } } } } });
    // «Діагнози»: смуги по дослідженнях, «Джерело» Gemini — фіолетове, фільтри в заголовку
    R.push({ repeatCell: { range: { sheetId: sidDx, startRowIndex: 1, startColumnIndex: 8, endColumnIndex: 10 },
                           cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidDx, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: DX_COLS.length }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=ISEVEN(COUNTUNIQUE($A$2:$A2))' }] }, format: { backgroundColor: rgb('#f3f5f7') } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidDx, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 11 }],
      booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: '✨' }] }, format: { backgroundColor: rgb('#eeedfe'), textFormat: { foregroundColor: rgb('#3c3489') } } } } } });
    R.push({ setBasicFilter: { filter: { range: { sheetId: sidDx, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: DX_COLS.length } } } });
    if (sidGm !== undefined) {   // аркуш «Gemini»: лише заголовок, ширини й попередження
      R.push({ repeatCell: { range: { sheetId: sidGm, startRowIndex: 0, endRowIndex: 1, endColumnIndex: GEMINI_HEADERS.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      [160, 100, 190, 80, 80, 200, 150].forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: sidGm, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: sidGm }, warningOnly: true,
        description: 'Лічильник Gemini заповнюється автоматично з «Журналу КТ» — не редагуйте, інакше ліміти на сайті рахуватимуться неправильно.' } } });
    }
    if (sidLn !== undefined) {   // аркуш «Навчання»: заголовок, ширини, фільтр, попередження
      R.push({ repeatCell: { range: { sheetId: sidLn, startRowIndex: 0, endRowIndex: 1, endColumnIndex: LEARN_HEADERS.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      R.push({ updateSheetProperties: { properties: { sheetId: sidLn, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } });
      [160, 60, 80, 70, 130, 260, 180, 150, 130, 420, 110].forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: sidLn, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      [['прийнято', '#e1f5ee', '#085041'], ['відхилено', '#fcebeb', '#791f1f'], ['видалено лікарем', '#fcebeb', '#791f1f'], ['додано лікарем', '#faeeda', '#633806']].forEach(function (x) {
        R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidLn, startRowIndex: 1, startColumnIndex: 4, endColumnIndex: 5 }],
          booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: x[0] }] }, format: { backgroundColor: rgb(x[1]), textFormat: { foregroundColor: rgb(x[2]) } } } } } });
      });
      R.push({ setBasicFilter: { filter: { range: { sheetId: sidLn, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: LEARN_HEADERS.length } } } });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: sidLn }, warningOnly: true,
        description: 'Навчання Gemini заповнюється автоматично з «Журналу КТ» — не редагуйте.' } } });
    }
    if (sidPc !== undefined) {   // аркуш «Кеш протоколів»
      R.push({ repeatCell: { range: { sheetId: sidPc, startRowIndex: 0, endRowIndex: 1, endColumnIndex: PCACHE_HEADERS.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      [160, 120, 150, 120, 160, 420, 120].forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: sidPc, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      R.push({ repeatCell: { range: { sheetId: sidPc, startRowIndex: 1, startColumnIndex: 5, endColumnIndex: 6 },
                             cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat(wrapStrategy,verticalAlignment)' } });
      R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidPc, startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 }],
        booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: 'Gemini' }] }, format: { backgroundColor: rgb('#eeedfe'), textFormat: { foregroundColor: rgb('#3c3489') } } } } } });
      R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidPc, startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 }],
        booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: 'Лікар' }] }, format: { backgroundColor: rgb('#eaf3de'), textFormat: { foregroundColor: rgb('#27500a') } } } } } });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: sidPc }, warningOnly: true,
        description: 'Кеш протоколів заповнюється автоматично з «Журналу КТ». Видалений рядок означає, що протокол знову піде в Gemini.' } } });
    }
    return R;
  }
  async function writeOverview(tok) {
    var ss = S.meta.ss;
    var info = await gapi(tok, 'GET', EP.sheets + '/spreadsheets/' + ss, { query: { fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),rowGroups)' } });
    var byTitle = {};
    (info.sheets || []).forEach(function (sh) { byTitle[sh.properties.title] = sh; });
    var shS = byTitle[TAB_STUDIES], shD = byTitle[TAB_DX];
    if (!shS || !shD) throw new Error('У таблиці немає аркушів «' + TAB_STUDIES + '» / «' + TAB_DX + '»');
    var sid = shS.properties.sheetId, sidDx = shD.properties.sheetId;
    var d = overviewData();
    var shG = byTitle[TAB_GEMINI], sidGm = shG ? shG.properties.sheetId : undefined;
    var shP = byTitle[TAB_PCACHE], sidPc = shP ? shP.properties.sheetId : undefined;
    var shL = byTitle[TAB_LEARN], sidLn = shL ? shL.properties.sheetId : undefined;
    var fmtKey = FMT_VERSION + ':' + ss + ':' + sid + ':' + sidDx + ':' + sidGm + ':' + sidPc + ':' + sidLn;
    var ovHash = hashStr(ss + JSON.stringify(d));
    if (S.meta.ovHash === ovHash && S.meta.fmt === fmtKey) { S.meta.ovPending = false; saveState(); return 'unchanged'; }
    // Які тварини були розгорнуті — лишаємо розгорнутими
    var layout = S.meta.grpLayout || {}, expanded = {};
    (shS.rowGroups || []).forEach(function (g) { if (!g.collapsed && layout[g.range.startIndex]) expanded[layout[g.range.startIndex]] = 1; });
    var R = [];
    (shS.rowGroups || []).slice().sort(function (a, b) { return (b.depth || 1) - (a.depth || 1); }).forEach(function (g) {
      R.push({ deleteDimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g.range.startIndex, endIndex: g.range.endIndex } } });
    });
    // Великі журнали пишемо частинами: один запит Sheets API не має бути надто важким.
    var chunks = [];
    [[shS, d.studies, STUDY_COLS.length], [shD, d.dx, DX_COLS.length]].forEach(function (t) {
      var gp = t[0].properties.gridProperties || {}, id = t[0].properties.sheetId;
      var needRows = t[1].length + 50, needCols = t[2];
      if ((gp.rowCount || 0) < needRows) R.push({ appendDimension: { sheetId: id, dimension: 'ROWS', length: needRows - (gp.rowCount || 0) } });
      if ((gp.columnCount || 0) < needCols) R.push({ appendDimension: { sheetId: id, dimension: 'COLUMNS', length: needCols - (gp.columnCount || 0) } });
      var rows = Math.max(gp.rowCount || 0, needRows);
      R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'ROWS', startIndex: 1, endIndex: rows }, properties: { hiddenByUser: false }, fields: 'hiddenByUser' } });
      R.push({ updateCells: { range: { sheetId: id, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: Math.max(gp.columnCount || 0, needCols) }, fields: 'userEnteredValue,textFormatRuns' } });
      for (var i = 0; i < t[1].length; i += OVERVIEW_CHUNK) {
        chunks.push({ updateCells: { start: { sheetId: id, rowIndex: i, columnIndex: 0 }, rows: t[1].slice(i, i + OVERVIEW_CHUNK).map(rowData), fields: 'userEnteredValue,textFormatRuns' } });
      }
    });
    // перша частина йде разом з очищенням, решта — окремими запитами
    if (chunks.length) R.push(chunks.shift());
    await gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: R } });
    while (chunks.length) await gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: chunks.splice(0, 2) } });
    R = [];
    var newLayout = {};
    d.groups.forEach(function (g) {
      R.push({ addDimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g[1], endIndex: g[2] } } });
      newLayout[g[1]] = g[0];
    });
    d.groups.forEach(function (g) {
      if (expanded[g[0]]) return;
      R.push({ updateDimensionGroup: { dimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g[1], endIndex: g[2] }, depth: 1, collapsed: true }, fields: 'collapsed' } });
    });
    if (R.length) await gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: R } });
    S.meta.grpLayout = newLayout;
    S.meta.ovHash = ovHash;
    S.meta.ovPending = false;
    // Оформлення — один раз для кожної таблиці (не ламає збереження, якщо не вдалося)
    if (S.meta.fmt !== fmtKey) {
      try {
        // попереднє оформлення (старої версії) прибираємо, щоб правила й захист не дублювалися
        var old = await gapi(tok, 'GET', EP.sheets + '/spreadsheets/' + ss, { query: { fields: 'sheets(properties(sheetId),conditionalFormats,protectedRanges(protectedRangeId,description),basicFilter)' } });
        var clean = [];
        (old.sheets || []).forEach(function (sh) {
          var id = sh.properties.sheetId;
          if (id !== sid && id !== sidDx && id !== sidGm && id !== sidPc && id !== sidLn) return;
          for (var k = (sh.conditionalFormats || []).length - 1; k >= 0; k--) clean.push({ deleteConditionalFormatRule: { sheetId: id, index: k } });
          (sh.protectedRanges || []).forEach(function (pr) { if (/Журнал(у)? КТ/.test(pr.description || '')) clean.push({ deleteProtectedRange: { protectedRangeId: pr.protectedRangeId } }); });
          if (sh.basicFilter) clean.push({ clearBasicFilter: { sheetId: id } });
        });
        await gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: clean.concat(formatRequests(sid, sidDx, sidGm, sidPc, sidLn)) } });
        S.meta.fmt = fmtKey;
      } catch (e) { console.warn('Оформлення таблиці не застосовано:', e); }
    }
    saveState();
  }

  async function run(tok, save) {
    await ensureWorkspace(tok);
    var rep = { pulled: await pull(tok), pushed: 0, files: 0 };
    S.meta.lastPull = new Date().toISOString();
    if (save) {
      rep.files = await syncFiles(tok);
      rep.pushed = await push(tok);
      for (var k = 0; k < 3; k++) {
        var got = await pull(tok);
        rep.pulled += got;
        if (!got) break;
      }
      S.meta.lastSync = S.meta.lastPull = new Date().toISOString();
      S.meta.ovPending = true;   // аркуші огляду оновляться у фоні — збереження їх не чекає
    }
    try {
      await gmFlush(tok);
      if (await gmPull(tok) >= 0) S.meta.gmReadAt = new Date().toISOString();
      await pcFlush(tok);
      await pcPull(tok);
      await lnFlush(tok);
      await lnPull(tok);
      await ptFlush(tok);
      await ptPull(tok);
      if (window.updateGeminiBtn) window.updateGeminiBtn();
    } catch (e) { console.warn('Лічильник Gemini не синхронізовано:', e); }
    saveState();
    persistPage();
    if (S.meta.ovPending) scheduleOverview();
    return rep;
  }

  // ── аркуші огляду у фоні ──────────────────────────────────────────────
  // Кілька «Зберегти» поспіль → один перезапис; якщо дані не змінились — запиту немає взагалі.
  var ovTimer = null, ovIdle = Promise.resolve(), ovResolve = null;
  function scheduleOverview() {
    if (!ovResolve) ovIdle = new Promise(function (r) { ovResolve = r; });
    clearTimeout(ovTimer);
    var delay = window.CT_OVERVIEW_DELAY !== undefined ? window.CT_OVERVIEW_DELAY : 2500;
    ovTimer = setTimeout(function () {
      ovTimer = null;
      enqueue(function () {
        return getToken(false).then(function (tok) {
          return writeOverview(tok).then(function () {
            return maybeSnapshot(tok).catch(function (e) { console.warn('Знімок не створено:', e); });
          });
        });
      }).then(function () { S.meta.overviewError = ''; },
              function (e) { if (!(e instanceof NeedLogin)) { S.meta.overviewError = (e && e.message) || String(e); console.warn('Оглядові аркуші не оновлено:', e); } })
        .then(function () {
          saveState(); render();
          if (!ovTimer && ovResolve) { var r = ovResolve; ovResolve = null; r(); }
        });
    }, delay);
  }

  // Черга: команди виконуються по одній, повторні натискання не змішуються.
  var queue = Promise.resolve(), busy = false, lastError = null;
  function enqueue(fn) {
    var p = queue.then(fn);
    queue = p.catch(function () {});
    return p;
  }

  function save() {
    // Спершу переносимо в журнал те, що введено у формах сторінки (напр. обрані діагнози).
    try { if (window.beforeCTSave && window.beforeCTSave() === false) return Promise.resolve(); } catch (e) { console.error(e); }
    if (!client()) { openSetup(); return Promise.resolve(); }
    busy = true; render();
    // Вікно входу треба відкрити синхронно в обробнику кліку, інакше браузер його заблокує.
    var tokP = cachedToken() ? Promise.resolve(cachedToken())
      : (remembering() && refreshToken() && !S.meta.refreshBroken)
        ? silentRefresh().then(function (t) { if (t) return t; throw new Error('Постійний вхід більше не діє — натисніть «Зберегти» ще раз, щоб увійти в Google.'); })
        : popupLogin();
    return enqueue(function () {
      return tokP.then(function (tok) { return run(tok, true); });
    }).then(function (rep) {
      lastError = null;
      var parts = [];
      if (rep.pushed) parts.push('надіслано змін: ' + rep.pushed);
      if (rep.pulled) parts.push('отримано з інших ПК: ' + rep.pulled);
      if (rep.files) parts.push('файлів: ' + rep.files);
      toast('Збережено в Google' + (parts.length ? ' — ' + parts.join(', ') : '') + '.', 'ok');
    }, function (e) {
      lastError = e.message || String(e);
      toast(lastError, 'err', true);
    }).then(function () { busy = false; render(); });
  }

  var lastPull = 0;
  function pullQuiet() {
    if (!client() || !(cachedToken() || (remembering() && refreshToken()))) return;
    if (busy || Date.now() - lastPull < 4000) return;
    lastPull = Date.now();
    busy = true; render();
    enqueue(function () { return getToken(false).then(function (tok) { return run(tok, false); }); })
      .then(function (rep) { lastError = null; if (rep.pulled) toast('Отримано змін з інших комп\'ютерів: ' + rep.pulled, 'ok'); if (S.meta.ovPending && !ovTimer) scheduleOverview(); },
            function (e) { if (!(e instanceof NeedLogin)) lastError = e.message; })
      .then(function () { busy = false; render(); });
  }

  // ── файли заключень для сторінки ──────────────────────────────────────
  function downloadBlob(study) {
    var f = S.files[study.id], pf = study.protocolFile || {};
    if (f && f.pending) {
      return blobGet(study.id).then(function (b) {
        if (!b) throw new Error('Файл не знайдено в цьому браузері.');
        return { blob: b, name: f.name || pf.name };
      });
    }
    var id = pf.docId || (f && f.driveId);
    if (!id) return Promise.reject(new Error('Файл ще не завантажено в Google — натисніть «Зберегти».'));
    var isDoc = (pf.docKind || (f && f.kind)) !== 'file';
    return getToken(true).then(function (tok) { return G.download(tok, id, isDoc); })
      .then(function (b) { return { blob: b, name: isDoc ? study.id + '.docx' : (pf.name || study.id) }; });
  }

  // ── інтерфейс: кнопка «Зберегти», індикатор, повідомлення, налаштування ─
  var btn, badge, pill, chip, toastEl, toastTimer;
  var COLORS = { ok: ['#e6f4ec', '#146c43', '#b7dfc7'], busy: ['#e7f2f6', '#0b566e', '#c4dfe8'], warn: ['#fff6d6', '#7a5800', '#efd88a'], err: ['#fdecea', '#b42318', '#efc2bd'] };

  function toast(text, kind, withLink) {
    if (!toastEl) return;
    var c = COLORS[kind] || COLORS.ok;
    toastEl.textContent = text;
    if (withLink) {
      var a = document.createElement('a');
      a.href = '#'; a.textContent = ' Налаштування Google →';
      a.style.cssText = 'color:inherit;font-weight:600;margin-left:6px;';
      a.onclick = function (e) { e.preventDefault(); openSetup(); };
      toastEl.appendChild(a);
    }
    toastEl.style.background = c[0]; toastEl.style.color = c[1]; toastEl.style.borderColor = c[2];
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.style.display = 'none'; }, kind === 'ok' ? 4000 : 10000);
  }

  function render() {
    if (!pill) return;
    var n = unsavedCount(), kind, text;
    if (busy) { kind = 'busy'; text = '⟳ Синхронізація з Google…'; }
    else if (!client()) { kind = 'warn'; text = '● Google не налаштовано'; }
    else if (lastError) { kind = 'err'; text = '⚠ Помилка синхронізації'; }
    else if (n > 0) { kind = 'warn'; text = '● Не збережено в Google: ' + n; }
    else if (!cachedToken() && !S.meta.lastSync) { kind = 'warn'; text = '● Увійдіть у Google («Зберегти»)'; }
    else { kind = 'ok'; text = '✓ Збережено в Google' + (S.meta.lastSync ? ' · ' + new Date(S.meta.lastSync).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }) : ''); }
    var c = COLORS[kind];
    pill.textContent = text;
    pill.style.background = c[0]; pill.style.color = c[1]; pill.style.borderColor = c[2];
    pill.title = (lastError ? lastError + '\n' : '') + 'Налаштування Google';
    // Коли є індикатор біля «Зберегти», плашка внизу потрібна лише як заклик налаштувати Google
    pill.style.display = chip && client() ? 'none' : '';
    renderChip(n);
    if (btn) {
      btn.disabled = busy;
      btn.firstChild.nodeValue = busy ? '⟳ Зберігаю…' : '💾 Зберегти';
      badge.textContent = n > 0 ? String(n) : '';
      badge.style.display = n > 0 ? 'inline-block' : 'none';
    }
  }

  /* Індикатор стану біля «Зберегти»: що відбувається і коли востаннє був обмін з Google. */
  function ago(iso) {
    if (!iso) return '';
    var t = new Date(iso).getTime(), d = Math.max(0, Date.now() - t), m = Math.floor(d / 60000);
    if (m < 1) return 'щойно';
    if (m < 60) return m + ' хв тому';
    var sameDay = new Date(t).toDateString() === new Date().toDateString();
    return sameDay ? 'о ' + new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })
                   : new Date(t).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function renderChip(n) {
    if (!chip) return;
    if (!client()) { chip.hidden = true; return; }
    chip.hidden = false;
    var last = [S.meta.lastPull, S.meta.lastSync].filter(Boolean).sort().pop();
    var kind, text, tip;
    if (busy) { kind = 'busy'; text = 'Синхронізація…'; tip = 'Обмін даними з Google'; }
    else if (navigator.onLine === false) { kind = 'off'; text = 'Немає мережі'; tip = 'Зміни зберігаються в браузері й підуть у Google, коли з\'явиться інтернет і ви натиснете «Зберегти»'; }
    else if (lastError) { kind = 'err'; text = 'Помилка'; tip = lastError; }
    else if (n > 0) { kind = 'warn'; text = n + ' не збережено'; tip = 'Натисніть «Зберегти», щоб відправити в Google' + (last ? '. Останній обмін: ' + ago(last) : ''); }
    else if (!last) { kind = 'warn'; text = 'Ще не синхронізовано'; tip = 'Натисніть «Зберегти»'; }
    else { kind = 'ok'; text = 'Синхронізовано · ' + ago(last); tip = 'Останнє отримання змін: ' + (S.meta.lastPull ? new Date(S.meta.lastPull).toLocaleString('uk-UA') : '—') +
                                                                 '\nОстаннє збереження в Google: ' + (S.meta.lastSync ? new Date(S.meta.lastSync).toLocaleString('uk-UA') : '—'); }
    chip.className = 'ct-chip ' + kind;
    chip.querySelector('.t').textContent = text;
    chip.title = tip + '\n(натисніть — подробиці)';
    chip.setAttribute('aria-label', 'Стан синхронізації: ' + text);
  }

  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* Вікно налаштування Google: файл ключа → Client ID у localStorage. */
  function fillStoreInfo() {
    window.CTStore.estimate().then(function (e) {
      var el = document.getElementById('ctStoreInfo');
      if (el && e && e.usage) el.textContent += ' · зайнято ' + (e.usage / 1048576).toFixed(1) + ' МБ' + (e.quota ? ' з ~' + Math.round(e.quota / 1073741824) + ' ГБ' : '');
    }).catch(function () {});
  }
  function openSetup() {
    setTimeout(fillStoreInfo, 0);
    var old = document.getElementById('ctSetup'); if (old) old.remove();
    var c = client();
    var ov = el('<div class="dx-overlay" id="ctSetup"><div class="dx-modal" role="dialog" aria-modal="true" style="width:600px">' +
      '<div class="dx-head"><h3>' + (c ? 'Google: синхронізація' : 'Підключення Google') + '</h3><button type="button" class="dx-close" aria-label="Закрити">&times;</button></div>' +
      '<div class="ct-setup-body" style="padding:16px 18px;overflow:auto;display:flex;flex-direction:column;gap:12px"></div></div></div>');
    var body = ov.querySelector('.ct-setup-body');
    if (c) {
      var n = unsavedCount();
      body.innerHTML =
        '<dl style="display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:0;font-size:14px">' +
        '<dt style="color:var(--muted)">Акаунт</dt><dd style="margin:0">' + esc(S.meta.email || (cachedToken() ? 'вхід виконано' : 'ще не входили в цій вкладці')) + '</dd>' +
        '<dt style="color:var(--muted)">Остання синхронізація</dt><dd style="margin:0">' + (S.meta.lastSync ? new Date(S.meta.lastSync).toLocaleString('uk-UA') : '—') + '</dd>' +
        '<dt style="color:var(--muted)">Не збережено в Google</dt><dd style="margin:0">' + n + (n ? ' — натисніть «Зберегти», інакше інші комп\'ютери їх не побачать' : '') + '</dd>' +
        '<dt style="color:var(--muted)">Спільна таблиця</dt><dd style="margin:0">' + (S.meta.ss ? 'змін у черзі: ' + Math.max((S.meta.pulled || 1) - 1, 0) + ' · …' + esc(String(S.meta.ss).slice(-6)) : 'ще не підключено') + '</dd>' +
        (S.meta.overviewError ? '<dt style="color:var(--muted)">Аркуші огляду</dt><dd style="margin:0;color:#b42318">не оновлено: ' + esc(S.meta.overviewError) + ' (дані збережено, спробуйте «Зберегти» ще раз)</dd>' : '') +
        '<dt style="color:var(--muted)">Знімок черги</dt><dd style="margin:0">' + (S.meta.snapUpTo > 1 ? 'до рядка ' + S.meta.snapUpTo + ' (новий комп\'ютер дочитує лише нові зміни)' : 'ще не створено — з\'явиться після ' + SNAPSHOT_EVERY + ' змін') + '</dd>' +
        '<dt style="color:var(--muted)">Сховище браузера</dt><dd style="margin:0" id="ctStoreInfo">' + (window.CTStore.mode() === 'idb' ? 'IndexedDB' : 'localStorage (обмежено)') + '</dd>' +
        '<dt style="color:var(--muted)">Досліджень у браузері</dt><dd style="margin:0">' + studiesArr().length + '</dd>' +
        '<dt style="color:var(--muted)">Постійний вхід</dt><dd style="margin:0">' + (remembering() && refreshToken() ? 'увімкнено' : remembering() ? 'увімкнеться після «Зберегти»' : 'вимкнено — «Змінити ключ», щоб увімкнути') + '</dd>' +
        '<dt style="color:var(--muted)">Client ID</dt><dd style="margin:0;word-break:break-all;font-size:12.5px">' + esc(c.client_id) + '</dd>' +
        (lastError ? '<dt style="color:var(--danger)">Помилка</dt><dd style="margin:0;color:var(--danger)">' + esc(lastError) + '</dd>' : '') +
        '</dl>' +
        '<div class="form-buttons"><button type="button" data-a="save" class="primary-ct">💾 Зберегти зараз</button>' +
        (S.meta.ss ? '<button type="button" data-a="sheet">Відкрити таблицю</button><button type="button" data-a="folder">Тека на Диску</button>' : '') + '</div>' +
        '<hr style="border:none;border-top:1px solid var(--border);margin:4px 0">' +
        '<div class="form-buttons"><button type="button" data-a="logout">Вийти з Google</button>' +
        '<button type="button" data-a="change">Змінити ключ</button>' +
        '<button type="button" data-a="forget" class="danger">Забути ключ у цьому браузері</button></div>' +
        '<p class="hint" style="margin:0">Ключ і дані журналу зберігаються лише в цьому браузері. Щоб працювати на іншому комп\'ютері, відкрийте сайт там, оберіть той самий файл ключа й натисніть «Зберегти» — журнал завантажиться з Google.</p>';
    } else {
      body.innerHTML = setupFormHtml();
    }
    document.body.appendChild(ov);
    var close = function () { ov.remove(); };
    ov.querySelector('.dx-close').onclick = close;
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) close(); });
    body.addEventListener('click', function (e) {
      var a = e.target.closest('[data-a]'); if (!a) return;
      var act = a.dataset.a;
      if (act === 'save') { close(); save(); }
      else if (act === 'sheet') window.open('https://docs.google.com/spreadsheets/d/' + S.meta.ss, '_blank', 'noopener');
      else if (act === 'folder') window.open('https://drive.google.com/drive/folders/' + S.meta.root, '_blank', 'noopener');
      else if (act === 'logout') { logout(); close(); toast('Ви вийшли з Google у цій вкладці.', 'ok'); render(); }
      else if (act === 'change') { body.innerHTML = setupFormHtml(); bindForm(body, close); }
      else if (act === 'forget') {
        window.uiConfirm('Забути ключ Google у цьому браузері? Дані журналу залишаться тут і в Google; щоб синхронізуватися знову, потрібно буде обрати файл ключа.', 'Забути', true)
          .then(function (ok) { if (!ok) return; logout(); localStorage.removeItem(KEY.client); close(); render(); });
      }
    });
    if (!c) bindForm(body, close);
  }

  function setupFormHtml() {
    var origin = location.origin;
    return '<p style="margin:0">Журнал зберігає все в цьому браузері, а кнопка «💾 Зберегти» синхронізує його з вашою Google Таблицею й Диском. Підходить звичайний Gmail.</p>' +
      '<p style="margin:0;font-size:13.5px">Адреса цього сайту для ключа Google («Authorized JavaScript origins»): <code style="user-select:all">' + esc(origin) + '</code></p>' +
      '<details><summary style="cursor:pointer;font-weight:600">Як отримати файл ключа (одноразово)</summary><ol style="margin:8px 0 0;padding-left:20px;font-size:14px">' +
      '<li><a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud Console</a> → створіть проєкт (або оберіть наявний).</li>' +
      '<li>Увімкніть <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">Google Drive API</a> і <a href="https://console.cloud.google.com/apis/library/sheets.googleapis.com" target="_blank" rel="noopener">Google Sheets API</a>.</li>' +
      '<li><a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noopener">Google Auth Platform</a>: назва застосунку, тип External; у «Audience» натисніть <b>Publish app</b>.</li>' +
      '<li>«Clients» → <b>Create client</b> → тип <b>Web application</b>. У «Authorized JavaScript origins» додайте адресу цього сайту:<br><code style="user-select:all">' + esc(origin) + '</code></li>' +
      '<li>Завантажте JSON-файл ключа й оберіть його нижче.</li></ol></details>' +
      '<label class="field"><span>Файл ключа (client_secret_….json)</span><input type="file" id="ctKeyFile" accept=".json,application/json"></label>' +
      '<label class="field"><span>…або Client ID вручну</span><input type="text" id="ctClientId" placeholder="….apps.googleusercontent.com" autocomplete="off"></label>' +
      '<label class="field"><span>Client secret (з того самого файлу)</span><input type="password" id="ctClientSecret" autocomplete="off"></label>' +
      '<label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;cursor:pointer"><input type="checkbox" id="ctRemember" checked style="width:auto;min-height:0;margin-top:3px">' +
      '<span><b>Пам\'ятати вхід на цьому комп\'ютері</b> — Google більше не питатиме, сайт сам оновлює доступ і при відкритті отримує зміни. Не вмикайте на чужих і спільних комп\'ютерах.</span></label>' +
      '<p class="ct-setup-msg" style="margin:0;font-size:13.5px"></p>' +
      '<div class="form-buttons"><button type="button" id="ctSetupGo" class="primary-ct">Зберегти ключ і увійти в Google</button>' +
      '<button type="button" id="ctSetupSkip">Поки що без Google</button></div>' +
      '<p class="hint" style="margin:0">Ключ зберігається лише в цьому браузері (localStorage). Client secret потрібен тільки для постійного входу.</p>';
  }

  function bindForm(body, close) {
    var msg = body.querySelector('.ct-setup-msg');
    function say(t, bad) { msg.textContent = t; msg.style.color = bad ? 'var(--danger)' : 'var(--ok)'; }
    body.querySelector('#ctKeyFile').addEventListener('change', function (e) {
      var f = e.target.files[0]; if (!f) return;
      f.text().then(function (t) {
        var j = JSON.parse(t);
        if (j.installed && !j.web) throw new Error('це ключ типу «Desktop app». Для сайту потрібен ключ типу «Web application» з адресою ' + location.origin + ' в «Authorized JavaScript origins».');
        var w = j.web || j;
        if (!w.client_id) throw new Error('у файлі немає client_id');
        body.querySelector('#ctClientId').value = w.client_id;
        body.querySelector('#ctClientSecret').value = w.client_secret || '';
        var origins = w.javascript_origins || [];
        if (origins.length && origins.indexOf(location.origin) === -1) say('Увага: у ключі немає адреси ' + location.origin + ' серед «Authorized JavaScript origins» — вхід не спрацює, доки її не додати.', true);
        else say('Ключ прочитано.', false);
      }).catch(function (err) { say('Не вдалося використати файл: ' + err.message, true); });
    });
    body.querySelector('#ctSetupGo').addEventListener('click', function () {
      var id = body.querySelector('#ctClientId').value.trim();
      if (!/\.apps\.googleusercontent\.com$/.test(id)) { say('Client ID має закінчуватися на .apps.googleusercontent.com', true); return; }
      var secret = body.querySelector('#ctClientSecret').value.trim();
      var remember = body.querySelector('#ctRemember').checked;
      if (remember && !secret) { say('Для постійного входу потрібен Client secret — оберіть JSON-файл ключа або вимкніть галочку.', true); return; }
      var prev = client();
      if (prev && prev.client_id !== id) { localStorage.removeItem(KEY.token); localStorage.removeItem(KEY.refresh); S.meta.consented = false; }
      if (remember && !refreshToken()) localStorage.removeItem(KEY.token); // щоб одразу отримати постійний вхід
      if (!remember) localStorage.removeItem(KEY.refresh);
      S.meta.refreshBroken = false; saveState();
      localStorage.setItem(KEY.client, JSON.stringify({ client_id: id, client_secret: remember ? secret : undefined, remember: remember, savedAt: new Date().toISOString() }));
      localStorage.removeItem(KEY.skip);
      close(); render();
      save(); // вхід (у цьому ж кліку) + перша синхронізація
    });
    body.querySelector('#ctSetupSkip').addEventListener('click', function () { localStorage.setItem(KEY.skip, '1'); close(); render(); });
  }

  // ── підключення до сторінки ───────────────────────────────────────────
  window.CTSync = {
    noteLocal: noteLocal, storeFile: storeFile, downloadBlob: downloadBlob,
    save: save, openSetup: openSetup, unsaved: unsavedCount, state: function () { return S; },
    overviewIdle: function () { return ovIdle; },
    geminiEvent: geminiEvent, geminiShared: geminiShared,
    protoKey: protoKey, protoCacheGet: protoCacheGet, protoCachePut: protoCachePut, protoCacheRefresh: protoCacheRefresh,
    learnEvents: learnEvents, learnLog: lnMirror,
    promptTestSave: promptTestSave, promptTestHistory: ptMirror
  };
  window.ctToast = toast;

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyS' || e.key === 's' || e.key === 'S' || e.key === 'і' || e.key === 'ы')) { e.preventDefault(); save(); }
  });

  document.addEventListener('DOMContentLoaded', function () {
    var css = document.createElement('style');
    css.textContent =
      '#ctSaveBtn,.primary-ct{background:#0e6a87!important;border-color:#0e6a87!important;color:#fff!important}' +
      '#ctSaveBtn{display:inline-flex;align-items:center;gap:6px}#ctSaveBtn:hover,.primary-ct:hover{background:#0b566e!important}' +
      '#ctSaveBtn[disabled]{opacity:.7;cursor:progress}' +
      '#ctSaveBtn .ct-badge{min-width:20px;padding:0 6px;border-radius:999px;background:#fff;color:#0b566e;font-size:12px;font-weight:700;line-height:18px;text-align:center}' +
      '#ctToast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:20000;max-width:min(640px,90vw);display:none;padding:10px 16px;border:1px solid;border-radius:10px;font:500 14px system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 6px 20px rgba(16,24,40,.15)}' +
      '.ct-chip{display:inline-flex;align-items:center;gap:7px;min-height:32px;padding:4px 11px;border-radius:999px;border:1px solid #d5dde3;background:#fff;color:#3d4650;font:500 12.5px system-ui,-apple-system,"Segoe UI",sans-serif;cursor:pointer;white-space:nowrap}' +
      '.ct-chip[hidden]{display:none}' +
      '.ct-chip .d{width:8px;height:8px;border-radius:50%;background:#8a939c;flex-shrink:0}' +
      '.ct-chip.ok .d{background:#3b6d11}.ct-chip.ok{color:#27500a;border-color:#c0dd97;background:#f4f9ee}' +
      '.ct-chip.warn .d{background:#ba7517}.ct-chip.warn{color:#633806;border-color:#fac775;background:#fdf6e9}' +
      '.ct-chip.err .d,.ct-chip.off .d{background:#e24b4a}.ct-chip.err,.ct-chip.off{color:#791f1f;border-color:#f7c1c1;background:#fcebeb}' +
      '.ct-chip.busy .d{background:#185fa5;animation:ctPulse 1s ease-in-out infinite}.ct-chip.busy{color:#0c447c;border-color:#b5d4f4;background:#eef4fb}' +
      '@keyframes ctPulse{50%{opacity:.25}}@media (prefers-reduced-motion:reduce){.ct-chip.busy .d{animation:none}}' +
      '#ctPill{position:fixed;right:16px;bottom:16px;z-index:9000;font:500 13px system-ui,-apple-system,"Segoe UI",sans-serif;padding:7px 12px;min-height:32px;border-radius:999px;border:1px solid;cursor:pointer;box-shadow:0 2px 8px rgba(16,24,40,.12)}';
    document.head.appendChild(css);

    var toolbar = document.querySelector('.toolbar');
    if (toolbar) {
      btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'ctSaveBtn'; btn.title = 'Синхронізувати з Google (Ctrl+S)';
      btn.appendChild(document.createTextNode('💾 Зберегти'));
      badge = document.createElement('span'); badge.className = 'ct-badge'; btn.appendChild(badge);
      btn.addEventListener('click', save);
      toolbar.insertBefore(btn, toolbar.firstChild);
      chip = document.createElement('button');
      chip.type = 'button'; chip.id = 'ctSyncChip'; chip.className = 'ct-chip'; chip.hidden = true;
      chip.setAttribute('aria-live', 'polite');
      chip.innerHTML = '<span class="d" aria-hidden="true"></span><span class="t"></span>';
      chip.addEventListener('click', openSetup);
      toolbar.insertBefore(chip, btn);   // індикатор ліворуч від «Зберегти», «Додати протокол» лишається одразу праворуч
      var gbtn = document.createElement('button');
      gbtn.type = 'button'; gbtn.id = 'ctGoogleBtn'; gbtn.textContent = 'Google';
      gbtn.addEventListener('click', openSetup);
      toolbar.appendChild(gbtn);
    }
    pill = document.createElement('button');
    pill.type = 'button'; pill.id = 'ctPill'; pill.setAttribute('aria-live', 'polite');
    pill.addEventListener('click', openSetup);
    document.body.appendChild(pill);
    toastEl = document.createElement('div'); toastEl.id = 'ctToast'; toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);

    // Чекаємо, поки сховище відкриється, а сторінка завантажить журнал; тоді дані,
    // яких ще немає в стані синхронізації, позначаються «незбереженими».
    whenStudiesLoaded(function () {
      loadState();
      window.CTStore.onChange(function (keys) {
        // інша вкладка зберегла журнал або стан синхронізації — підхоплюємо
        if (keys.indexOf('syncState') !== -1) S = normState(window.CTStore.get('syncState'));
        render();
      });
      noteLocal();
      if (!client() && !localStorage.getItem(KEY.skip)) openSetup();
      else pullQuiet();
      // Автоматичне отримання змін з інших комп'ютерів: кожні 2 хв і при поверненні до вкладки.
      setInterval(function () { if (!document.hidden) pullQuiet(); }, 120000);
      setInterval(render, 30000);                      // «5 хв тому» оновлюється саме
      window.addEventListener('online', function () { render(); pullQuiet(); });
      window.addEventListener('offline', render);
      window.addEventListener('focus', pullQuiet);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) pullQuiet(); });
    });
  });
  function whenStudiesLoaded(fn) {
    if (window.ctStudiesLoaded) fn();
    else window.addEventListener('ct:studies-loaded', fn, { once: true });
  }
})();
