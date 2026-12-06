(function () {
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});

  // ── аркуші огляду у фоні ──────────────────────────────────────────────
  // Кілька «Зберегти» поспіль → один перезапис; якщо дані не змінились — запиту немає взагалі.
  CT_.ovTimer = null, CT_.ovIdle = Promise.resolve(), CT_.ovResolve = null;
  function scheduleOverview() {
    if (!CT_.ovResolve) CT_.ovIdle = new Promise(function (r) { CT_.ovResolve = r; });
    clearTimeout(CT_.ovTimer);
    var delay = window.CT_OVERVIEW_DELAY !== undefined ? window.CT_OVERVIEW_DELAY : 2500;
    CT_.ovTimer = setTimeout(function () {
      CT_.ovTimer = null;
      enqueue(function () {
        return CT_.getToken(false).then(function (tok) {
          return CT_.writeOverview(tok).then(function () {
            return CT_.maybeSnapshot(tok).catch(function (e) { console.warn('Знімок не створено:', e); });
          });
        });
      }).then(function () { CT_.S.meta.overviewError = ''; },
              function (e) { if (!(e instanceof CT_.NeedLogin)) { CT_.S.meta.overviewError = (e && e.message) || String(e); console.warn('Оглядові аркуші не оновлено:', e); } })
        .then(function () {
          CT_.saveState(); render();
          if (!CT_.ovTimer && CT_.ovResolve) { var r = CT_.ovResolve; CT_.ovResolve = null; r(); }
        });
    }, delay);
  }

  // Черга: команди виконуються по одній, повторні натискання не змішуються.
  CT_.queue = Promise.resolve(), CT_.busy = false, CT_.lastError = null;
  function enqueue(fn) {
    var p = CT_.queue.then(fn);
    CT_.queue = p.catch(function () {});
    return p;
  }

  function save() {
    // Спершу переносимо в журнал те, що введено у формах сторінки (напр. обрані діагнози).
    try { if (window.beforeCTSave && window.beforeCTSave() === false) return Promise.resolve(); } catch (e) { console.error(e); }
    if (!CT_.client()) { openSetup(); return Promise.resolve(); }
    CT_.busy = true; render();
    // Вікно входу треба відкрити синхронно в обробнику кліку, інакше браузер його заблокує.
    var tokP = CT_.cachedToken() ? Promise.resolve(CT_.cachedToken())
      : (CT_.remembering() && CT_.refreshToken() && !CT_.S.meta.refreshBroken)
        ? CT_.silentRefresh().then(function (t) { if (t) return t; throw new Error('Постійний вхід більше не діє — натисніть «Зберегти» ще раз, щоб увійти в Google.'); })
        : CT_.popupLogin();
    return enqueue(function () {
      return tokP.then(function (tok) { return CT_.run(tok, true); });
    }).then(function (rep) {
      CT_.lastError = null;
      var parts = [];
      if (rep.pushed) parts.push('надіслано змін: ' + rep.pushed);
      if (rep.pulled) parts.push('отримано з інших ПК: ' + rep.pulled);
      if (rep.files) parts.push('файлів: ' + rep.files);
      toast('Збережено в Google' + (parts.length ? ' — ' + parts.join(', ') : '') + '.', 'ok');
    }, function (e) {
      CT_.lastError = e.message || String(e);
      toast(CT_.lastError, 'err', true);
    }).then(function () { CT_.busy = false; render(); });
  }

  CT_.lastPull = 0;
  function pullQuiet() {
    if (!CT_.client() || !(CT_.cachedToken() || (CT_.remembering() && CT_.refreshToken()))) return;
    if (CT_.busy || Date.now() - CT_.lastPull < 4000) return;
    CT_.lastPull = Date.now();
    CT_.busy = true; render();
    enqueue(function () { return CT_.getToken(false).then(function (tok) { return CT_.run(tok, false); }); })
      .then(function (rep) { CT_.lastError = null; if (rep.pulled) toast('Отримано змін з інших комп\'ютерів: ' + rep.pulled, 'ok'); if (CT_.S.meta.ovPending && !CT_.ovTimer) scheduleOverview(); },
            function (e) { if (!(e instanceof CT_.NeedLogin)) CT_.lastError = e.message; })
      .then(function () { CT_.busy = false; render(); });
  }

  // ── файли заключень для сторінки ──────────────────────────────────────
  function downloadBlob(study) {
    var f = CT_.S.files[study.id], pf = study.protocolFile || {};
    if (f && f.pending) {
      return CT_.blobGet(study.id).then(function (b) {
        if (!b) throw new Error('Файл не знайдено в цьому браузері.');
        return { blob: b, name: f.name || pf.name };
      });
    }
    var id = pf.docId || (f && f.driveId);
    if (!id) return Promise.reject(new Error('Файл ще не завантажено в Google — натисніть «Зберегти».'));
    var isDoc = (pf.docKind || (f && f.kind)) !== 'file';
    return CT_.getToken(true).then(function (tok) { return CT_.G.download(tok, id, isDoc); })
      .then(function (b) { return { blob: b, name: isDoc ? study.id + '.docx' : (pf.name || study.id) }; });
  }

  /* PDF із протоколу (для Telegram). Google Doc на Диску — одразу «експорт у PDF»; ще не завантажений DOCX —
     тимчасово кладемо на Диск як Google Doc, експортуємо PDF і одразу видаляємо тимчасовий файл.
     Без входу в Google — помилка з retry=true (Telegram поставить у чергу й спробує пізніше). */
  async function toPdf(study, localBlob) {
    var pf = study.protocolFile || {}, f = CT_.S.files[study.id];
    var tok;
    try { tok = await CT_.getToken(false); }
    catch (e) {
      var ne = new Error(CT_.client() ? 'щоб зробити PDF, потрібен вхід у Google' : 'щоб зробити PDF, потрібно підключити Google (кнопка «Google»)');
      ne.retry = true; ne.needLogin = true; ne.noGoogle = !CT_.client(); throw ne;
    }
    var exportPdf = function (id) {
      return CT_.gapi(tok, 'GET', CT_.EP.drive + '/files/' + id + '/export', { query: { mimeType: 'application/pdf' }, raw: true }).then(function (r) { return r.blob(); });
    };
    var id = pf.docId || (f && f.driveId), isDoc = (pf.docKind || (f && f.kind)) !== 'file';
    if (id && isDoc && !(f && f.pending)) return exportPdf(id);
    var blob = localBlob || (await downloadBlob(study)).blob;
    var boundary = 'ctj' + Math.random().toString(36).slice(2);
    var meta = { name: 'tmp-pdf-' + study.id, mimeType: 'application/vnd.google-apps.document', appProperties: { ctjournal: 'tmp-pdf' } };
    var body = new Blob(['--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n',
      '--' + boundary + '\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n', blob, '\r\n--' + boundary + '--\r\n']);
    var tmp = await CT_.gapi(tok, 'POST', CT_.EP.upload + '/files', { query: { uploadType: 'multipart', fields: 'id' },
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body: body });
    try { return await exportPdf(tmp.id); }
    finally { CT_.gapi(tok, 'DELETE', CT_.EP.drive + '/files/' + tmp.id, { raw: true }).catch(function () {}); }
  }

  // ── інтерфейс: кнопка «Зберегти», індикатор, повідомлення, налаштування ─
  CT_.btn, CT_.badge, CT_.pill, CT_.chip, CT_.toastEl, CT_.toastTimer;
  var COLORS = { ok: ['#e6f4ec', '#146c43', '#b7dfc7'], busy: ['#e7f2f6', '#0b566e', '#c4dfe8'], warn: ['#fff6d6', '#7a5800', '#efd88a'], err: ['#fdecea', '#b42318', '#efc2bd'] };

  function toast(text, kind, withLink) {
    if (!CT_.toastEl) return;
    var c = COLORS[kind] || COLORS.ok;
    CT_.toastEl.textContent = text;
    if (withLink) {
      var a = document.createElement('a');
      a.href = '#'; a.textContent = ' Налаштування Google →';
      a.style.cssText = 'color:inherit;font-weight:600;margin-left:6px;';
      a.onclick = function (e) { e.preventDefault(); openSetup(); };
      CT_.toastEl.appendChild(a);
    }
    CT_.toastEl.style.background = c[0]; CT_.toastEl.style.color = c[1]; CT_.toastEl.style.borderColor = c[2];
    CT_.toastEl.style.display = 'block';
    clearTimeout(CT_.toastTimer);
    CT_.toastTimer = setTimeout(function () { CT_.toastEl.style.display = 'none'; }, kind === 'ok' ? 4000 : 10000);
  }

  function render() {
    if (!CT_.pill) return;
    var n = CT_.unsavedCount(), kind, text;
    if (CT_.busy) { kind = 'busy'; text = '⟳ Синхронізація з Google…'; }
    else if (!CT_.client()) { kind = 'warn'; text = '● Google не налаштовано'; }
    else if (CT_.lastError) { kind = 'err'; text = '⚠ Помилка синхронізації'; }
    else if (n > 0) { kind = 'warn'; text = '● Не збережено в Google: ' + n; }
    else if (!CT_.cachedToken() && !CT_.S.meta.lastSync) { kind = 'warn'; text = '● Увійдіть у Google («Зберегти»)'; }
    else { kind = 'ok'; text = '✓ Збережено в Google' + (CT_.S.meta.lastSync ? ' · ' + new Date(CT_.S.meta.lastSync).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }) : ''); }
    var c = COLORS[kind];
    CT_.pill.textContent = text;
    CT_.pill.style.background = c[0]; CT_.pill.style.color = c[1]; CT_.pill.style.borderColor = c[2];
    CT_.pill.title = (CT_.lastError ? CT_.lastError + '\n' : '') + 'Налаштування Google';
    // Коли є індикатор біля «Зберегти», плашка внизу потрібна лише як заклик налаштувати Google
    CT_.pill.style.display = CT_.chip && CT_.client() ? 'none' : '';
    var st = renderChip(n);
    if (CT_.btn) {
      CT_.btn.disabled = CT_.busy;
      CT_.btn.firstChild.nodeValue = CT_.busy ? '⟳ Зберігаю…' : '💾 Зберегти';
      CT_.badge.textContent = n > 0 ? String(n) : '';
      CT_.badge.style.display = n > 0 ? 'inline-flex' : 'none';
      // стан на самій кнопці: ✓ — усе в Google; число — незбережені зміни; ! — проблема (деталі — у підказці)
      var mk = !st || CT_.busy || n > 0 ? '' : st.kind === 'ok' ? 'ok' : st.kind === 'off' || st.kind === 'err' ? 'bad' : 'warn';
      CT_.mark.className = 'ct-mark ' + mk;
      CT_.mark.textContent = mk === 'ok' ? '✓' : mk ? '!' : '';
      CT_.mark.style.display = mk ? 'inline-flex' : 'none';
      CT_.btn.title = (st ? st.text + '\n' + st.tip + '\n\n' : '') + 'Синхронізувати з Google (Ctrl+S)';
      CT_.btn.setAttribute('aria-label', 'Зберегти' + (st ? '. ' + st.text : ''));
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
    if (!CT_.chip) return;
    if (!CT_.client()) { CT_.chip.hidden = true; return; }
    CT_.chip.hidden = false;
    var last = [CT_.S.meta.lastPull, CT_.S.meta.lastSync].filter(Boolean).sort().pop();
    var kind, text, tip;
    if (CT_.busy) { kind = 'busy'; text = 'Синхронізація…'; tip = 'Обмін даними з Google'; }
    else if (navigator.onLine === false) { kind = 'off'; text = 'Немає мережі'; tip = 'Зміни зберігаються в браузері й підуть у Google, коли з\'явиться інтернет і ви натиснете «Зберегти»'; }
    else if (CT_.lastError) { kind = 'err'; text = 'Помилка'; tip = CT_.lastError; }
    else if (n > 0) { kind = 'warn'; text = n + ' не збережено'; tip = 'Натисніть «Зберегти», щоб відправити в Google' + (last ? '. Останній обмін: ' + ago(last) : ''); }
    else if (!last) { kind = 'warn'; text = 'Ще не синхронізовано'; tip = 'Натисніть «Зберегти»'; }
    else { kind = 'ok'; text = 'Синхронізовано · ' + ago(last); tip = 'Останнє отримання змін: ' + (CT_.S.meta.lastPull ? new Date(CT_.S.meta.lastPull).toLocaleString('uk-UA') : '—') +
                                                                 '\nОстаннє збереження в Google: ' + (CT_.S.meta.lastSync ? new Date(CT_.S.meta.lastSync).toLocaleString('uk-UA') : '—'); }
    // на кнопці — коротко (частина «Зберегти»), повний текст — у підказці
    var short = kind === 'busy' ? 'синхронізую…' : kind === 'off' ? 'офлайн' : kind === 'err' ? 'помилка' :
      n > 0 ? 'не збережено' : !last ? 'не синхр.' : ago(last).replace(/ тому$/, '');
    CT_.chip.className = 'ct-chip ' + kind;
    CT_.chip.querySelector('.t').textContent = short;
    CT_.chip.title = text + '\n' + tip + '\n(натисніть — подробиці)';
    CT_.chip.setAttribute('aria-label', 'Стан синхронізації: ' + text);
    return { kind: kind, text: text, tip: tip };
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
    var c = CT_.client();
    var ov = el('<div class="dx-overlay" id="ctSetup"><div class="dx-modal" role="dialog" aria-modal="true" style="width:600px">' +
      '<div class="dx-head"><h3>' + (c ? 'Google: синхронізація' : 'Підключення Google') + '</h3><button type="button" class="dx-close" aria-label="Закрити">&times;</button></div>' +
      '<div class="ct-setup-body" style="padding:16px 18px;overflow:auto;display:flex;flex-direction:column;gap:12px"></div></div></div>');
    var body = ov.querySelector('.ct-setup-body');
    if (c) {
      var n = CT_.unsavedCount();
      body.innerHTML =
        '<dl style="display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:0;font-size:14px">' +
        '<dt style="color:var(--muted)">Акаунт</dt><dd style="margin:0">' + esc(CT_.S.meta.email || (CT_.cachedToken() ? 'вхід виконано' : 'ще не входили в цій вкладці')) + '</dd>' +
        '<dt style="color:var(--muted)">Остання синхронізація</dt><dd style="margin:0">' + (CT_.S.meta.lastSync ? new Date(CT_.S.meta.lastSync).toLocaleString('uk-UA') : '—') + '</dd>' +
        '<dt style="color:var(--muted)">Не збережено в Google</dt><dd style="margin:0">' + n + (n ? ' — натисніть «Зберегти», інакше інші комп\'ютери їх не побачать' : '') + '</dd>' +
        '<dt style="color:var(--muted)">Спільна таблиця</dt><dd style="margin:0">' + (CT_.S.meta.ss ? 'змін у черзі: ' + Math.max((CT_.S.meta.pulled || 1) - 1, 0) + ' · …' + esc(String(CT_.S.meta.ss).slice(-6)) : 'ще не підключено') + '</dd>' +
        (CT_.S.meta.overviewError ? '<dt style="color:var(--muted)">Аркуші огляду</dt><dd style="margin:0;color:#b42318">не оновлено: ' + esc(CT_.S.meta.overviewError) + ' (дані збережено, спробуйте «Зберегти» ще раз)</dd>' : '') +
        '<dt style="color:var(--muted)">Знімок черги</dt><dd style="margin:0">' + (CT_.S.meta.snapUpTo > 1 ? 'до рядка ' + CT_.S.meta.snapUpTo + ' (новий комп\'ютер дочитує лише нові зміни)' : 'ще не створено — з\'явиться після ' + CT_.SNAPSHOT_EVERY + ' змін') + '</dd>' +
        '<dt style="color:var(--muted)">Сховище браузера</dt><dd style="margin:0" id="ctStoreInfo">' + (window.CTStore.mode() === 'idb' ? 'IndexedDB' : 'localStorage (обмежено)') + '</dd>' +
        '<dt style="color:var(--muted)">Досліджень у браузері</dt><dd style="margin:0">' + CT_.studiesArr().length + '</dd>' +
        '<dt style="color:var(--muted)">Постійний вхід</dt><dd style="margin:0">' + (CT_.remembering() && CT_.refreshToken() ? 'увімкнено' : CT_.remembering() ? 'увімкнеться після «Зберегти»' : 'вимкнено — «Змінити ключ», щоб увімкнути') + '</dd>' +
        '<dt style="color:var(--muted)">Client ID</dt><dd style="margin:0;word-break:break-all;font-size:12.5px">' + esc(c.client_id) + '</dd>' +
        (CT_.lastError ? '<dt style="color:var(--danger)">Помилка</dt><dd style="margin:0;color:var(--danger)">' + esc(CT_.lastError) + '</dd>' : '') +
        '</dl>' +
        '<div class="form-buttons"><button type="button" data-a="save" class="primary-ct">💾 Зберегти зараз</button>' +
        (CT_.S.meta.ss ? '<button type="button" data-a="sheet">Відкрити таблицю</button><button type="button" data-a="folder">Тека на Диску</button>' : '') + '</div>' +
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
      else if (act === 'sheet') window.open('https://docs.google.com/spreadsheets/d/' + CT_.S.meta.ss, '_blank', 'noopener');
      else if (act === 'folder') window.open('https://drive.google.com/drive/folders/' + CT_.S.meta.root, '_blank', 'noopener');
      else if (act === 'logout') { CT_.logout(); close(); toast('Ви вийшли з Google у цій вкладці.', 'ok'); render(); }
      else if (act === 'change') { body.innerHTML = setupFormHtml(); bindForm(body, close); }
      else if (act === 'forget') {
        window.uiConfirm('Забути ключ Google у цьому браузері? Дані журналу залишаться тут і в Google; щоб синхронізуватися знову, потрібно буде обрати файл ключа.', 'Забути', true)
          .then(function (ok) { if (!ok) return; CT_.logout(); localStorage.removeItem(CT_.KEY.client); close(); render(); });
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
      var prev = CT_.client();
      if (prev && prev.client_id !== id) { localStorage.removeItem(CT_.KEY.token); localStorage.removeItem(CT_.KEY.refresh); CT_.S.meta.consented = false; }
      if (remember && !CT_.refreshToken()) localStorage.removeItem(CT_.KEY.token); // щоб одразу отримати постійний вхід
      if (!remember) localStorage.removeItem(CT_.KEY.refresh);
      CT_.S.meta.refreshBroken = false; CT_.saveState();
      localStorage.setItem(CT_.KEY.client, JSON.stringify({ client_id: id, client_secret: remember ? secret : undefined, remember: remember, savedAt: new Date().toISOString() }));
      localStorage.removeItem(CT_.KEY.skip);
      close(); render();
      save(); // вхід (у цьому ж кліку) + перша синхронізація
    });
    body.querySelector('#ctSetupSkip').addEventListener('click', function () { localStorage.setItem(CT_.KEY.skip, '1'); close(); render(); });
  }

  // ── підключення до сторінки ───────────────────────────────────────────
  window.CTSync = {
    noteLocal: CT_.noteLocal, storeFile: CT_.storeFile, downloadBlob: downloadBlob, toPdf: toPdf,
    save: save, openSetup: openSetup,
    signIn: function () { return CT_.getToken(true).then(function () { render(); return true; }); }, unsaved: CT_.unsavedCount, state: function () { return CT_.S; },
    overviewIdle: function () { return CT_.ovIdle; },
    geminiEvent: CT_.geminiEvent, geminiShared: CT_.geminiShared,
    protoKey: CT_.protoKey, protoCacheGet: CT_.protoCacheGet, protoCachePut: CT_.protoCachePut, protoCacheRefresh: CT_.protoCacheRefresh,
    learnEvents: CT_.learnEvents, learnLog: CT_.lnMirror,
    promptTestSave: CT_.promptTestSave, promptTestHistory: CT_.ptMirror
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
      '#ctSaveBtn .ct-badge{min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:#ffb020;color:#3a2600;font-size:12px;font-weight:800;align-items:center;justify-content:center}' +
      '#ctSaveBtn .ct-mark{width:20px;height:20px;border-radius:50%;align-items:center;justify-content:center;font-size:12px;font-weight:800;line-height:1}' +
      '#ctSaveBtn .ct-mark.ok{background:#5ee08a;color:#0b3d1e}#ctSaveBtn .ct-mark.warn{background:#ffb020;color:#3a2600}#ctSaveBtn .ct-mark.bad{background:#ff6b6b;color:#fff}' +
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
      CT_.btn = document.createElement('button');
      CT_.btn.type = 'button'; CT_.btn.id = 'ctSaveBtn'; CT_.btn.title = 'Синхронізувати з Google (Ctrl+S)';
      CT_.btn.appendChild(document.createTextNode('💾 Зберегти'));
      CT_.badge = document.createElement('span'); CT_.badge.className = 'ct-badge'; CT_.btn.appendChild(CT_.badge);
      CT_.mark = document.createElement('span'); CT_.mark.className = 'ct-mark'; CT_.mark.setAttribute('aria-hidden', 'true'); CT_.btn.appendChild(CT_.mark);
      CT_.btn.addEventListener('click', save);
      toolbar.insertBefore(CT_.btn, toolbar.firstChild);
      CT_.chip = document.createElement('button');
      CT_.chip.type = 'button'; CT_.chip.id = 'ctSyncChip'; CT_.chip.className = 'ct-chip'; CT_.chip.hidden = true;
      CT_.chip.setAttribute('aria-live', 'polite');
      CT_.chip.innerHTML = '<span class="d" aria-hidden="true"></span><span class="t"></span>';
      CT_.chip.addEventListener('click', openSetup);
      toolbar.insertBefore(CT_.chip, CT_.btn);   // індикатор ліворуч від «Зберегти», «Додати протокол» лишається одразу праворуч
      var gbtn = document.createElement('button');
      gbtn.type = 'button'; gbtn.id = 'ctGoogleBtn'; gbtn.className = 'am-item'; gbtn.setAttribute('role', 'menuitem');
      gbtn.innerHTML = '☁️ Google <span class="am-s"></span>';
      gbtn.addEventListener('click', openSetup);
      var slot = document.getElementById('amGoogleSlot');
      if (slot) slot.parentNode.replaceChild(gbtn, slot); else toolbar.appendChild(gbtn);
    }
    CT_.pill = document.createElement('button');
    CT_.pill.type = 'button'; CT_.pill.id = 'ctPill'; CT_.pill.setAttribute('aria-live', 'polite');
    CT_.pill.addEventListener('click', openSetup);
    document.body.appendChild(CT_.pill);
    CT_.toastEl = document.createElement('div'); CT_.toastEl.id = 'ctToast'; CT_.toastEl.setAttribute('role', 'status');
    document.body.appendChild(CT_.toastEl);

    // Чекаємо, поки сховище відкриється, а сторінка завантажить журнал; тоді дані,
    // яких ще немає в стані синхронізації, позначаються «незбереженими».
    whenStudiesLoaded(function () {
      CT_.loadState();
      window.CTStore.onChange(function (keys) {
        // інша вкладка зберегла журнал або стан синхронізації — підхоплюємо
        if (keys.indexOf('syncState') !== -1) CT_.S = CT_.normState(window.CTStore.get('syncState'));
        render();
      });
      CT_.noteLocal();
      if (!CT_.client() && !localStorage.getItem(CT_.KEY.skip)) openSetup();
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

  // спільне для інших частин синхронізації
  CT_.enqueue = enqueue;
  CT_.render = render;
  CT_.scheduleOverview = scheduleOverview;
  CT_.toast = toast;
})();
