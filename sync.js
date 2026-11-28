/*
 * Журнал КТ — синхронізація з Google прямо з браузера (статичний сайт, GitHub Pages).
 *
 * • Ключ застосунку (Client ID з файлу client_secret_….json, тип «Web application») зберігається
 *   в localStorage цього браузера. Client secret сайту не потрібен і ніде не зберігається.
 * • Вхід — Google Identity Services, доступ лише drive.file (сайт бачить тільки свої файли).
 *   Токен доступу живе ≈1 год (localStorage, лише до свого строку дії); далі вхід повторюється одним кліком.
 * • Дані журналу — у localStorage браузера; вкладені файли до «Зберегти» — в IndexedDB.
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
  var KEY = { client: 'ctGoogleClient', state: 'ctSyncState', token: 'ctGoogleToken', refresh: 'ctGoogleRefresh', backups: 'ctBackups', skip: 'ctGoogleSkip' };
  var ROOT_NAME = 'Журнал КТ', SHEET_TITLE = 'Журнал КТ-досліджень', PROTOCOLS = 'Протоколи';
  var TAB_STUDIES = 'Дослідження', TAB_DX = 'Діагнози', TAB_LOG = 'Журнал змін';
  var LOG_HEADERS = ['Збережено', "Комп'ютер", 'ID', 'Дія', 'Дані'];
  var FOLDER_MIME = 'application/vnd.google-apps.folder';
  var DOC_MIME = 'application/vnd.google-apps.document';

  // ── стан синхронізації ────────────────────────────────────────────────
  var S = loadState();
  function loadState() {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(KEY.state) || '{}') || {}; } catch (e) {}
    s.meta = s.meta || {}; s.rec = s.rec || {}; s.tomb = s.tomb || {}; s.files = s.files || {}; s.snap = s.snap || {};
    return s;
  }
  function saveState() { localStorage.setItem(KEY.state, JSON.stringify(S)); }
  function client() { try { return JSON.parse(localStorage.getItem(KEY.client) || 'null'); } catch (e) { return null; } }

  // ── IndexedDB для файлів, що ще не вивантажені ───────────────────────
  var dbp = null;
  function idb() {
    if (!dbp) dbp = new Promise(function (res, rej) {
      var r = indexedDB.open('ctjournal', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('blobs'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function idbOp(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction('blobs', mode), st = tx.objectStore('blobs'), req = fn(st);
        tx.oncomplete = function () { res(req && req.result); };
        tx.onerror = function () { rej(tx.error); };
      });
    });
  }
  var blobPut = function (k, v) { return idbOp('readwrite', function (s) { return s.put(v, k); }); };
  var blobGet = function (k) { return idbOp('readonly', function (s) { return s.get(k); }); };
  var blobDel = function (k) { return idbOp('readwrite', function (s) { return s.delete(k); }); };

  // ── сторінка журналу ──────────────────────────────────────────────────
  function studiesArr() { return window.studies || []; }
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
  function persistPage() {
    try { localStorage.setItem('vetCTJournal', JSON.stringify(studiesArr())); } catch (e) { console.error(e); }
    try {
      if (window.populateBreedFilter) window.populateBreedFilter();
      if (window.renderStudiesTable) window.renderStudiesTable();
      if (window.renderDetail) window.renderDetail();
    } catch (e) { console.error(e); }
  }
  function backup(kind, study) {
    var arr = [];
    try { arr = JSON.parse(localStorage.getItem(KEY.backups) || '[]'); } catch (e) {}
    arr.push({ at: new Date().toISOString(), kind: kind, study: study });
    while (arr.length > 50) arr.shift();
    try { localStorage.setItem(KEY.backups, JSON.stringify(arr)); } catch (e) {}
  }

  /* Викликається після кожного збереження журналу: позначає змінені записи «незбереженими». */
  function noteLocal() {
    var seen = {};
    studiesArr().forEach(function (st) {
      if (!st || !st.id) return;
      seen[st.id] = true;
      var c = canon(st);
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
    append: function (tok, ss, tab, rows) {
      return gapi(tok, 'POST', G.vurl(ss, "'" + tab + "'!A1:E1", ':append'), {
        query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', includeValuesInResponse: 'false' }, json: { values: rows }
      }).then(function (v) {
        var m = /!\D*(\d+)/.exec((v.updates && v.updates.updatedRange) || '');
        if (!m) throw new Error('Незрозуміла відповідь таблиці');
        return parseInt(m[1], 10);
      });
    },
    rows: function (tok, ss, tab, from, limit) {
      return gapi(tok, 'GET', G.vurl(ss, "'" + tab + "'!A" + from + ':E' + (from + limit - 1)), { query: { valueRenderOption: 'UNFORMATTED_VALUE', majorDimension: 'ROWS' } })
        .then(function (v) { return v.values || []; });
    },
    write: function (tok, ss, range, rows) {
      return gapi(tok, 'PUT', G.vurl(ss, range), { query: { valueInputOption: 'RAW' }, json: { values: rows } });
    },
    writeTabs: function (tok, ss, data) {
      return gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + '/values:batchClear', { json: { ranges: data.map(function (d) { return "'" + d[0] + "'"; }) } })
        .then(function () {
          return gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + '/values:batchUpdate', { json: {
            valueInputOption: 'RAW', data: data.map(function (d) { return { range: "'" + d[0] + "'!A1", values: d[1] }; })
          } });
        });
    }
  };

  // ── синхронізація ─────────────────────────────────────────────────────
  var TABS = [[TAB_STUDIES, false], [TAB_DX, false], [TAB_LOG, true]];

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
      }
      m.ss = ss;
      if (prevSs && prevSs !== ss) resetRemote();
    }
    var added = await G.ensureTabs(tok, m.ss, TABS);
    if (added.indexOf(TAB_LOG) !== -1) await G.write(tok, m.ss, "'" + TAB_LOG + "'!A1:E1", [LOG_HEADERS]);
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
    S.snap[id] = canon(st);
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
        S.snap[id] = canon(loc);
        return true;
      }
      return false;
    }
    var arr = studiesArr(), idx = -1;
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) { idx = i; break; }
    if (op === 'delete') {
      if (idx >= 0) { backup('remote-deleted', arr[idx]); arr.splice(idx, 1); }
      delete S.rec[id]; delete S.snap[id];
      S.tomb[id] = { dirty: false, row: row };
      if (S.files[id] && !S.files[id].pending) delete S.files[id];
      return idx >= 0;
    }
    if (op !== 'upsert' || !data) return false;
    var c = canon(data);
    if (idx >= 0) { if (canon(arr[idx]) !== c) backup('overwritten', arr[idx]); arr[idx] = data; } else arr.push(data);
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
  var FMT_VERSION = 'v3';
  var STUDY_COLS = ['ID', 'Дата', 'Кличка', 'Вид', 'Порода', 'Вік', 'Вага, кг', 'Стать', 'Власник', 'Ділянки тіла', 'Контраст', 'Діагнози', 'Категорія', 'Локалізація', 'Примітки', 'Висновок', 'Протокол'];
  var STUDY_W = [80, 92, 110, 80, 150, 70, 70, 110, 150, 150, 130, 280, 170, 190, 220, 260, 90];
  var DX_COLS = ['ID', 'Дата', 'Кличка', 'Вид', 'Порода', 'Власник', '№', 'Діагноз', 'Категорія', 'Локалізація', 'Примітки', 'Джерело', 'Протокол'];
  var DX_W = [80, 92, 110, 80, 150, 150, 50, 280, 170, 200, 240, 170, 90];
  var CAT_COLORS = {
    'Загальні / Онкоскринінг': ['#afa9ec', '#26215c'], 'Новоутворення': ['#f0997b', '#4a1b0c'], 'Метастазування': ['#ed93b1', '#4b1528'],
    'Голова та ЦНС': ['#cecbf6', '#3c3489'], 'Хребет та спинний мозок': ['#f4c0d1', '#72243e'], 'Грудна клітка': ['#b5d4f4', '#0c447c'],
    'Черевна порожнина': ['#f5c4b3', '#712b13'], 'Сечостатева система': ['#fac775', '#633806'], 'Опорно-руховий апарат': ['#d3d1c7', '#444441'],
    "М'які тканини": ['#c0dd97', '#27500a'], 'Лімфатична система': ['#9fe1cb', '#085041'], 'Судини та серце': ['#f7c1c1', '#791f1f'],
    'Онкоскринінг': ['#afa9ec', '#26215c'], 'Інше': ['#e7eaed', '#3d4650']
  };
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
    return studiesArr().slice().sort(function (a, b) {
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
      var cats = [];
      p.forEach(function (x) { if (x.category && cats.indexOf(x.category) === -1) cats.push(x.category); });
      st.push([s.id, date !== null ? date : (s.date || ''), s.patientName || '', s.species || '', s.breed || '', s.age || '', isFinite(w) && w > 0 ? w : '',
               s.sex || '', s.owner || '', (s.bodyParts || []).join(', '), s.withContrast ? (s.contrastType || 'так') : '—',
               p.length ? '▸ ' + plDx(p.length) : 'без діагнозів', cats.join(', '), '', '', s.conclusion || '', link]);
      if (p.length) {
        var start = st.length;
        p.forEach(function (x) { st.push(['', '', '', '', '', '', '', '', '', '', '', (x.source === 'gemini' ? '• ✨ ' : '• ') + x.diagnosis, x.category || '', x.location || '', x.notes || '', '', '']); });
        groups.push([s.id, start, st.length]);
      }
      p.forEach(function (x, i) {
        dx.push([s.id, date !== null ? date : (s.date || ''), s.patientName || '', s.species || '', s.breed || '', s.owner || '',
                 x.shortId || ('D-' + (i + 1)), x.diagnosis, x.category || '', x.location || '', x.notes || '',
                 x.source === 'gemini' ? '✨ Gemini' + (x.aiModel ? ' · ' + x.aiModel : '') : 'Лікар', link]);
      });
    });
    return { studies: st, dx: dx, groups: groups };
  }
  function formatRequests(sid, sidDx) {
    var R = [];
    var hdr = { userEnteredFormat: { backgroundColor: rgb('#185fa5'), textFormat: { foregroundColor: rgb('#ffffff'), bold: true }, verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP' } };
    var catRules = function (sheetId, col) {
      return Object.keys(CAT_COLORS).map(function (c) {
        return { addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sheetId, startRowIndex: 1, startColumnIndex: col, endColumnIndex: col + 1 }],
          booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: c }] },
                         format: { backgroundColor: rgb(CAT_COLORS[c][0]), textFormat: { foregroundColor: rgb(CAT_COLORS[c][1]) } } } } } };
      });
    };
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
    R.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: 13, endColumnIndex: 16 },
                           cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: STUDY_COLS.length }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=$A2<>""' }] }, format: { backgroundColor: rgb('#eef4fb'), textFormat: { bold: true } } } } } });
    R = R.concat(catRules(sid, 12));
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 11 }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=LEN($K2)>1' }] }, format: { backgroundColor: rgb('#9fe1cb'), textFormat: { foregroundColor: rgb('#085041') } } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 11, endColumnIndex: 12 }],
      booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: 'без діагнозів' }] }, format: { textFormat: { foregroundColor: rgb('#8a939c'), italic: true } } } } } });
    // «Діагнози»: кольорові категорії, смуги по дослідженнях, фільтри в заголовку
    R.push({ repeatCell: { range: { sheetId: sidDx, startRowIndex: 1, startColumnIndex: 9, endColumnIndex: 11 },
                           cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidDx, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: DX_COLS.length }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=ISEVEN(COUNTUNIQUE($A$2:$A2))' }] }, format: { backgroundColor: rgb('#f3f5f7') } } } } });
    R = R.concat(catRules(sidDx, 8));
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidDx, startRowIndex: 1, startColumnIndex: 11, endColumnIndex: 12 }],
      booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: '✨' }] }, format: { backgroundColor: rgb('#eeedfe'), textFormat: { foregroundColor: rgb('#3c3489') } } } } } });
    R.push({ setBasicFilter: { filter: { range: { sheetId: sidDx, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: DX_COLS.length } } } });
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
    // Які тварини були розгорнуті — лишаємо розгорнутими
    var layout = S.meta.grpLayout || {}, expanded = {};
    (shS.rowGroups || []).forEach(function (g) { if (!g.collapsed && layout[g.range.startIndex]) expanded[layout[g.range.startIndex]] = 1; });
    var R = [];
    (shS.rowGroups || []).slice().sort(function (a, b) { return (b.depth || 1) - (a.depth || 1); }).forEach(function (g) {
      R.push({ deleteDimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g.range.startIndex, endIndex: g.range.endIndex } } });
    });
    [[shS, d.studies, STUDY_COLS.length], [shD, d.dx, DX_COLS.length]].forEach(function (t) {
      var gp = t[0].properties.gridProperties || {}, id = t[0].properties.sheetId;
      var needRows = t[1].length + 50, needCols = t[2];
      if ((gp.rowCount || 0) < needRows) R.push({ appendDimension: { sheetId: id, dimension: 'ROWS', length: needRows - (gp.rowCount || 0) } });
      if ((gp.columnCount || 0) < needCols) R.push({ appendDimension: { sheetId: id, dimension: 'COLUMNS', length: needCols - (gp.columnCount || 0) } });
      var rows = Math.max(gp.rowCount || 0, needRows);
      R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'ROWS', startIndex: 1, endIndex: rows }, properties: { hiddenByUser: false }, fields: 'hiddenByUser' } });
      R.push({ updateCells: { range: { sheetId: id, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: Math.max(gp.columnCount || 0, needCols) }, fields: 'userEnteredValue,textFormatRuns' } });
      R.push({ updateCells: { start: { sheetId: id, rowIndex: 0, columnIndex: 0 }, rows: t[1].map(rowData), fields: 'userEnteredValue,textFormatRuns' } });
    });
    var newLayout = {};
    d.groups.forEach(function (g) {
      R.push({ addDimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g[1], endIndex: g[2] } } });
      newLayout[g[1]] = g[0];
    });
    d.groups.forEach(function (g) {
      if (expanded[g[0]]) return;
      R.push({ updateDimensionGroup: { dimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g[1], endIndex: g[2] }, depth: 1, collapsed: true }, fields: 'collapsed' } });
    });
    await gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: R } });
    S.meta.grpLayout = newLayout;
    // Оформлення — один раз для кожної таблиці (не ламає збереження, якщо не вдалося)
    var fmtKey = FMT_VERSION + ':' + ss + ':' + sid + ':' + sidDx;
    if (S.meta.fmt !== fmtKey) {
      try {
        // попереднє оформлення (старої версії) прибираємо, щоб правила й захист не дублювалися
        var old = await gapi(tok, 'GET', EP.sheets + '/spreadsheets/' + ss, { query: { fields: 'sheets(properties(sheetId),conditionalFormats,protectedRanges(protectedRangeId,description),basicFilter)' } });
        var clean = [];
        (old.sheets || []).forEach(function (sh) {
          var id = sh.properties.sheetId;
          if (id !== sid && id !== sidDx) return;
          for (var k = (sh.conditionalFormats || []).length - 1; k >= 0; k--) clean.push({ deleteConditionalFormatRule: { sheetId: id, index: k } });
          (sh.protectedRanges || []).forEach(function (pr) { if (/Журналу КТ/.test(pr.description || '')) clean.push({ deleteProtectedRange: { protectedRangeId: pr.protectedRangeId } }); });
          if (sh.basicFilter) clean.push({ clearBasicFilter: { sheetId: id } });
        });
        await gapi(tok, 'POST', EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: clean.concat(formatRequests(sid, sidDx)) } });
        S.meta.fmt = fmtKey;
      } catch (e) { console.warn('Оформлення таблиці не застосовано:', e); }
    }
    saveState();
  }

  async function run(tok, save) {
    await ensureWorkspace(tok);
    var rep = { pulled: await pull(tok), pushed: 0, files: 0 };
    if (save) {
      rep.files = await syncFiles(tok);
      rep.pushed = await push(tok);
      for (var k = 0; k < 3; k++) {
        rep.pulled += await pull(tok);
        try { await writeOverview(tok); S.meta.overviewError = ''; }
        catch (e) { S.meta.overviewError = e.message || String(e); console.warn('Оглядові аркуші не оновлено:', e); }
        var next = (S.meta.pulled || 1) + 1;
        if (!(await G.rows(tok, S.meta.ss, TAB_LOG, next, 1)).length) break;
      }
      S.meta.lastSync = new Date().toISOString();
    }
    saveState();
    persistPage();
    return rep;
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
      .then(function (rep) { lastError = null; if (rep.pulled) toast('Отримано змін з інших комп\'ютерів: ' + rep.pulled, 'ok'); },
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
  var btn, badge, pill, toastEl, toastTimer;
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
    if (btn) {
      btn.disabled = busy;
      btn.firstChild.nodeValue = busy ? '⟳ Зберігаю…' : '💾 Зберегти';
      badge.textContent = n > 0 ? String(n) : '';
      badge.style.display = n > 0 ? 'inline-block' : 'none';
    }
  }

  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* Вікно налаштування Google: файл ключа → Client ID у localStorage. */
  function openSetup() {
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
    save: save, openSetup: openSetup, unsaved: unsavedCount, state: function () { return S; }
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

    // Перший запуск: дані з журналу, яких ще немає в стані синхронізації, — «незбережені».
    setTimeout(function () {
      noteLocal();
      if (!client() && !localStorage.getItem(KEY.skip)) openSetup();
      else pullQuiet();
      // Автоматичне отримання змін з інших комп'ютерів: кожні 2 хв і при поверненні до вкладки.
      setInterval(function () { if (!document.hidden) pullQuiet(); }, 120000);
      window.addEventListener('focus', pullQuiet);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) pullQuiet(); });
    }, 0);
  });
})();
