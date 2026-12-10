(function () {
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});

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
    var files = await CT_.G.find(tok, "appProperties has { key='ctjournal' and value='snapshot' } and trashed = false");
    return files.filter(function (f) { return f.appProperties && f.appProperties.ss === CT_.S.meta.ss; })
                .sort(function (a, b) { return (+b.appProperties.upTo || 0) - (+a.appProperties.upTo || 0); });
  }
  async function maybeSnapshot(tok) {
    var upTo = CT_.S.meta.pulled || 1;
    if (upTo - (CT_.S.meta.snapUpTo || 1) < SNAPSHOT_EVERY) return false;
    // знімок робимо лише з «чистого» стану: усе своє вже в черзі, отже локальні записи = віддалені
    var dirty = Object.keys(CT_.S.rec).some(function (id) { return CT_.S.rec[id].dirty; }) || Object.keys(CT_.S.tomb).some(function (id) { return CT_.S.tomb[id].dirty; });
    if (dirty) return false;
    var existing = await listSnapshots(tok);
    if (existing[0] && (+existing[0].appProperties.upTo || 0) >= upTo) { CT_.S.meta.snapUpTo = +existing[0].appProperties.upTo; return false; }
    var records = [];
    CT_.studiesArr().forEach(function (st) { var r = CT_.S.rec[st.id]; if (r && r.row) records.push({ id: st.id, row: r.row, data: CT_.clean(st) }); });
    var tombs = Object.keys(CT_.S.tomb).filter(function (id) { return CT_.S.tomb[id].row; }).map(function (id) { return { id: id, row: CT_.S.tomb[id].row }; });
    var text = JSON.stringify({ v: 1, ss: CT_.S.meta.ss, upTo: upTo, at: new Date().toISOString(), device: deviceName(), records: records, tombs: tombs });
    var z = await gzipBlob(text);
    await CT_.G.uploadSnapshot(tok, CT_.S.meta.root, SNAPSHOT_NAME, z.blob, z.enc === 'gzip' ? 'application/gzip' : 'application/json',
                           { ctjournal: 'snapshot', ss: CT_.S.meta.ss, upTo: String(upTo), enc: z.enc, v: '1' });
    CT_.S.meta.snapUpTo = upTo;
    // старі знімки більше не потрібні
    for (var i = 0; i < existing.length; i++) { try { await CT_.G.trash(tok, existing[i].id); } catch (e) {} }
    return true;
  }
  /* Новий комп'ютер (або нова таблиця): стан зі знімка, далі pull дочитує лише хвіст черги. */
  async function loadSnapshot(tok) {
    var snaps = await listSnapshots(tok);
    if (!snaps.length) return 0;
    var f = snaps[0], enc = f.appProperties.enc || 'json';
    var blob = await CT_.G.download(tok, f.id, false);
    var snap = JSON.parse(await readSnapshotBlob(blob, enc));
    if (!snap || snap.v !== 1 || snap.ss !== CT_.S.meta.ss || !(snap.upTo > 1)) return 0;
    var applied = 0;
    (snap.records || []).forEach(function (r) { if (applyRemote(r.row, r.id, 'upsert', r.data)) applied++; });
    (snap.tombs || []).forEach(function (t) { if (applyRemote(t.row, t.id, 'delete', null)) applied++; });
    CT_.S.meta.pulled = Math.max(CT_.S.meta.pulled || 1, snap.upTo);
    CT_.S.meta.snapUpTo = snap.upTo;
    return applied;
  }

  function folderKey(date) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim());
    if (m) return m[1] + '/' + m[2] + '/' + m[3];
    var d = new Date();
    return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
  }
  async function dayFolder(tok, key) {
    CT_.S.meta.folders = CT_.S.meta.folders || {};
    var parent = CT_.S.meta.protocols, path = '';
    var parts = key.split('/');
    for (var i = 0; i < parts.length; i++) {
      path = path ? path + '/' + parts[i] : parts[i];
      var id = CT_.S.meta.folders[path];
      if (!id) {
        id = (await CT_.G.findChild(tok, parent, parts[i])) || (await CT_.G.createFolder(tok, parts[i], parent, null));
        CT_.S.meta.folders[path] = id; CT_.saveState();
      }
      parent = id;
    }
    return parent;
  }
  function isWord(name, mime) {
    return /\.(docx?|odt|rtf)$/i.test(name || '') || /wordprocessingml|msword/.test(mime || '');
  }

  function markDirty(id) {
    var st = CT_.findStudy(id); if (!st) return;
    var r = CT_.S.rec[id] || { ver: 0, row: 0 };
    CT_.S.rec[id] = { dirty: true, ver: r.ver + 1, row: r.row || 0 };
    CT_.S.snap[id] = CT_.canonHash(st);
  }

  async function syncFiles(tok) {
    var n = 0;
    for (var id of Object.keys(CT_.S.files)) {
      var f = CT_.S.files[id];
      if (f.deleted) {
        if (f.driveId) await CT_.G.trash(tok, f.driveId);
        delete CT_.S.files[id]; CT_.saveState(); n++;
        continue;
      }
      var st = CT_.findStudy(id);
      if (!st) continue;
      var key = folderKey(st.date);
      if (f.pending) {
        var blob = await CT_.blobGet(id);
        if (!blob) { console.warn('[ct] файл для ' + id + ' відсутній у браузері'); continue; }
        var folder;
        try { folder = await dayFolder(tok, key); } catch (e) { CT_.S.meta.folders = {}; folder = await dayFolder(tok, key); }
        var convert = isWord(f.name, f.type);
        var ext = (/\.([^.]+)$/.exec(f.name || '') || [])[1];
        var res = await CT_.G.upload(tok, folder, convert || !ext ? id : id + '.' + ext.toLowerCase(), f.type, blob, convert, id);
        if (f.oldDriveId) await CT_.G.trash(tok, f.oldDriveId).catch(function () {});
        CT_.S.files[id] = { driveId: res.id, link: res.webViewLink, kind: convert ? 'doc' : 'file', folderKey: key, name: f.name, type: f.type, size: f.size };
        await CT_.blobDel(id).catch(function () {});
        if (st.protocolFile) {
          st.protocolFile.docId = res.id; st.protocolFile.docUrl = res.webViewLink || null; st.protocolFile.docKind = convert ? 'doc' : 'file';
          delete st.protocolFile.pendingUpload;
        }
        markDirty(id); CT_.saveState(); CT_.persistPage();
        n++;
      } else if (f.driveId) {
        if (!f.folderKey) { f.folderKey = key; continue; }
        if (f.folderKey !== key) { // змінили дату дослідження → документ у теку нової дати
          var nf = await dayFolder(tok, key);
          await CT_.G.move(tok, f.driveId, nf).catch(function (e) { if (!e.notFound) throw e; });
          f.folderKey = key; CT_.saveState();
        }
      }
    }
    return n;
  }

  function deviceName() {
    var ua = navigator.userAgent;
    var os = /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'Linux';
    var br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'браузер';
    return localStorage.getItem(window.CT_KEYS.device) || (os + ' · ' + br);
  }

  async function push(tok) {
    var recs = Object.keys(CT_.S.rec).filter(function (id) { return CT_.S.rec[id].dirty && CT_.findStudy(id); });
    var tombs = Object.keys(CT_.S.tomb).filter(function (id) { return CT_.S.tomb[id].dirty; });
    if (!recs.length && !tombs.length) return 0;
    var now = new Date().toISOString(), dev = deviceName();
    var items = recs.map(function (id) {
      var json = JSON.stringify(CT_.clean(CT_.findStudy(id)));
      if (json.length > 49000) throw new Error('Дослідження ' + id + ' завелике для таблиці Google.');
      return { kind: 'rec', id: id, ver: CT_.S.rec[id].ver, row: [now, dev, id, 'upsert', json] };
    }).concat(tombs.map(function (id) { return { kind: 'tomb', id: id, row: [now, dev, id, 'delete', ''] }; }));
    for (var i = 0; i < items.length; i += 500) {
      var chunk = items.slice(i, i + 500);
      var start = await CT_.G.append(tok, CT_.S.meta.ss, CT_.TAB_LOG, chunk.map(function (x) { return x.row; }));
      chunk.forEach(function (x, j) {
        if (x.kind === 'rec') {
          var r = CT_.S.rec[x.id];
          if (r) { r.row = start + j; if (r.ver === x.ver) r.dirty = false; }
        } else if (CT_.S.tomb[x.id]) { CT_.S.tomb[x.id] = { dirty: false, row: start + j }; }
      });
      CT_.saveState();
    }
    return items.length;
  }

  function applyRemote(row, id, op, data) {
    CT_.migrateSnaps();
    if (op === 'upsert' && data && typeof normalizeStudy === 'function') normalizeStudy(data);   // запис з Google — у поточний формат
    var r = CT_.S.rec[id], t = CT_.S.tomb[id];
    var known = (r && r.row) || (t && t.row) || 0;
    if (row <= known) return false;
    if ((r && r.dirty) || (t && t.dirty)) {
      // Свої незбережені правки перемагають, але файл заключення, прикріплений на іншому
      // комп'ютері, не губимо: переносимо його в локальний запис (піде в Google при «Зберегти»).
      var loc = CT_.findStudy(id), rpf = op === 'upsert' && data && data.protocolFile, lf0 = CT_.S.files[id];
      if (r && r.dirty && loc && rpf && rpf.docId && !(lf0 && (lf0.pending || lf0.deleted)) &&
          (!loc.protocolFile || (loc.protocolFile.docId !== rpf.docId && String(loc.protocolFile.attachedAt || '') <= String(rpf.attachedAt || '')))) {
        loc.protocolFile = rpf;
        CT_.S.files[id] = { driveId: rpf.docId, link: rpf.docUrl, kind: rpf.docKind || 'doc', name: rpf.name, type: rpf.type, size: rpf.size };
        CT_.S.snap[id] = CT_.canonHash(loc);
        return true;
      }
      return false;
    }
    var act = window.studies || [], tr = window.trash || [];
    var arr = act, idx = -1;
    for (var i = 0; i < act.length; i++) if (act[i].id === id) { idx = i; break; }
    if (idx < 0) for (var j = 0; j < tr.length; j++) if (tr[j].id === id) { arr = tr; idx = j; break; }
    if (op === 'delete') {
      if (idx >= 0) { CT_.backup('remote-deleted', arr[idx]); arr.splice(idx, 1); }
      delete CT_.S.rec[id]; delete CT_.S.snap[id];
      CT_.S.tomb[id] = { dirty: false, row: row };
      if (CT_.S.files[id] && !CT_.S.files[id].pending) delete CT_.S.files[id];
      return idx >= 0;
    }
    if (op !== 'upsert' || !data) return false;
    var c = CT_.canonHash(data);
    if (idx >= 0) { if (CT_.canonHash(arr[idx]) !== c) CT_.backup('overwritten', arr[idx]); arr.splice(idx, 1); }
    (data.deletedAt ? tr : act).push(data);   // перенесено в кошик / відновлено на іншому комп'ютері
    CT_.S.rec[id] = { dirty: false, ver: (r ? r.ver : 0) + 1, row: row };
    CT_.S.snap[id] = c;
    delete CT_.S.tomb[id];
    var pf = data.protocolFile, lf = CT_.S.files[id];
    if (!(lf && lf.pending)) {
      if (pf && pf.docId) {
        if (!lf || lf.driveId !== pf.docId) CT_.S.files[id] = { driveId: pf.docId, link: pf.docUrl, kind: pf.docKind || 'doc', name: pf.name, type: pf.type, size: pf.size };
      } else if (!pf && lf) delete CT_.S.files[id];
    }
    return true;
  }

  async function pull(tok) {
    var applied = 0;
    if ((CT_.S.meta.pulled || 1) <= 1 && !CT_.S.meta.snapTried) {
      CT_.S.meta.snapTried = true;
      try { applied += await loadSnapshot(tok); }
      catch (e) { console.warn('Знімок не прочитано — читаю всю чергу змін:', e); }
    }
    for (;;) {
      var from = Math.max(CT_.S.meta.pulled || 1, 1) + 1;
      var rows = await CT_.G.rows(tok, CT_.S.meta.ss, CT_.TAB_LOG, from, 2000);
      if (!rows.length) break;
      rows.forEach(function (r, i) {
        var id = r[2] ? String(r[2]) : '';
        if (!id) return;
        var data = null;
        try { data = r[4] ? JSON.parse(r[4]) : null; } catch (e) {}
        if (applyRemote(from + i, id, String(r[3] || ''), data)) applied++;
      });
      CT_.S.meta.pulled = from + rows.length - 1;
      CT_.saveState();
      if (rows.length < 2000) break;
    }
    if (applied) CT_.persistPage();
    return applied;
  }

  // спільне для інших частин синхронізації
  CT_.SNAPSHOT_EVERY = SNAPSHOT_EVERY;
  CT_.maybeSnapshot = maybeSnapshot;
  CT_.pull = pull;
  CT_.push = push;
  CT_.syncFiles = syncFiles;
})();
