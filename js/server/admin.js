/* ⚙️ Панель «Сервер» — лише для адміністратора, лише на сайті з сервера.
   Стан Pi, резервні копії (диск, розклад, «копія зараз», перевірка, журнал), диски (ролі, місце, підготовка
   нового диска для копій, здоров'я). Усе — через /api/admin/* (server/src/admin.rs). */
'use strict';
(function () {
  if (window.CT_BACKEND !== 'server') return;

  function api(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? { 'X-CT': '1' } : { 'X-CT': '1', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) {
        return r.text().then(function (t) {
          var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
          if (!r.ok) throw new Error((j && (j.error || j.message)) || ('Сервер відповів ' + r.status));
          return j;
        });
      }, function () { throw new Error('Немає зв\'язку з сервером.'); });
  }
  function gb(b) {
    if (b == null) return '—';
    if (b >= 1e12) return (b / 1e12).toFixed(b >= 1e13 ? 0 : 1) + ' ТБ';
    if (b >= 1e9) return (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + ' ГБ';
    return Math.max(1, Math.round(b / 1e6)) + ' МБ';
  }
  function when(utc) {
    if (!utc) return '—';
    var d = new Date(utc);
    return d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function hoursSince(utc) { return utc ? (Date.now() - Date.parse(utc)) / 36e5 : Infinity; }
  var KIND = { daily: 'нічна', day: 'денна', manual: 'вручну' };
  var ROLE = { system: ['Системний', 'Pi завантажується з нього'], main: ['Основний', 'тут дані журналу'], free: ['Вільний', 'можна використати для копій'] };

  var m = null, tab = 'state', cache = {};

  function open(which) {
    if (typeof closeAppMenu === 'function') closeAppMenu();
    tab = which || 'state';
    m = uiModal({ title: '⚙️ Сервер', closeBtn: true, cls: 'srv-admin', width: '760px', body: html`<p class="srv-muted">Завантаження…</p>` });
    load();
  }
  function load() {
    Promise.all([api('GET', '/api/admin/status'), api('GET', '/api/admin/backup'), api('GET', '/api/admin/disks')])
      .then(function (r) { cache = { status: r[0], backup: r[1], disks: r[2] }; draw(); },
            function (e) { if (m) m.setBody(html`<p class="ui-err">${e.message}</p>`); });
  }
  function tabsHtml() {
    var t = [['state', 'Стан'], ['backup', 'Резервні копії'], ['disks', 'Диски']];
    return html`<div class="srv-tabs" role="tablist">${t.map(function (x) {
      return html`<button type="button" role="tab" data-tab="${x[0]}" aria-selected="${x[0] === tab ? 'true' : 'false'}" class="${x[0] === tab ? 'on' : ''}">${x[1]}</button>`;
    })}</div>`;
  }
  function draw() {
    if (!m || !m.isOpen()) return;
    var body = tab === 'backup' ? backupHtml() : tab === 'disks' ? disksHtml() : stateHtml();
    m.setBody(html`${tabsHtml()}<div class="srv-pane">${body}</div>`);
    m.body.querySelectorAll('[data-tab]').forEach(function (b) { b.addEventListener('click', function () { tab = b.dataset.tab; draw(); }); });
    wire();
  }

  // ── Стан ──
  function backupWarning() {
    var b = cache.backup || {};
    if (!b.settings || (!b.settings.disk_uuid && b.target !== 'dir')) return 'Диск для резервних копій ще не вибрано — копії не робляться.';
    if (hoursSince(b.last_ok_at) > 48) return b.last_ok_at ? 'Останній вдалій копії понад 2 доби (' + when(b.last_ok_at) + ').' : 'Вдалої резервної копії ще не було.';
    return '';
  }
  function stateHtml() {
    var s = cache.status || {}, warn = backupWarning();
    var up = s.uptime_s || 0, upTxt = up > 86400 ? Math.floor(up / 86400) + ' дн' : up > 3600 ? Math.floor(up / 3600) + ' год' : Math.floor(up / 60) + ' хв';
    var used = s.disk_total_bytes ? 1 - s.disk_free_bytes / s.disk_total_bytes : 0;
    var rows = [
      ['Версія сервера', s.version + ' · працює ' + upTxt],
      ['Досліджень', s.studies + (s.studies_deleted ? ' (у кошику: ' + s.studies_deleted + ')' : '')],
      ['Файлів протоколів', s.files + ' · ' + gb(s.files_bytes)],
      ['Черга PDF', s.pdf_queue ? s.pdf_queue + ' у роботі' : 'порожня'],
      ['База', gb(s.db_bytes)],
      ['Основний диск', 'вільно ' + gb(s.disk_free_bytes) + ' з ' + gb(s.disk_total_bytes)],
      ['Температура Pi', s.temp_c == null ? '—' : s.temp_c + ' °C'],
      ['Остання вдала копія', when((cache.backup || {}).last_ok_at)]
    ];
    return html`${warn ? html`<div class="srv-warn" role="alert">⚠ ${warn} <button type="button" class="small" data-go="backup">Налаштувати</button></div>` : ''}
      ${used > 0.9 ? html`<div class="srv-warn" role="alert">⚠ На основному диску залишилось менше 10% місця.</div>` : ''}
      ${s.temp_c >= 75 ? html`<div class="srv-warn" role="alert">⚠ Pi дуже гарячий (${s.temp_c} °C) — перевірте охолодження.</div>` : ''}
      <dl class="srv-kv">${rows.map(function (r) { return html`<dt>${r[0]}</dt><dd>${r[1]}</dd>`; })}</dl>`;
  }

  // ── Резервні копії ──
  function backupParts() {
    var out = [];
    ((cache.disks || {}).disks || []).forEach(function (d) {
      if (d.role !== 'free') return;
      (d.parts || []).forEach(function (p) {
        if (!p.uuid) return;
        out.push({ uuid: p.uuid, hardlinks: p.hardlinks, label: (d.model || d.name) + ' · ' + gb(p.size || d.size) + ' · ' + (p.fstype || '?') + (p.label ? ' «' + p.label + '»' : '') });
      });
    });
    return out;
  }
  function backupHtml() {
    var b = cache.backup || {}, s = b.settings || {}, parts = backupParts(), dir = b.target === 'dir';
    var cur = parts.filter(function (p) { return p.uuid === s.disk_uuid; })[0];
    var opts = parts.map(function (p) { return html`<option value="${p.uuid}"${p.uuid === s.disk_uuid ? raw(' selected') : ''}>${p.label}</option>`; });
    if (s.disk_uuid && !cur) opts.unshift(html`<option value="${s.disk_uuid}" selected>${s.disk_label || 'Вибраний диск'} — зараз не підключено</option>`);
    var every = [0, 1, 2, 3, 4, 6].map(function (h) { return html`<option value="${h}"${+s.day_every_h === h ? raw(' selected') : ''}>${h ? 'кожні ' + h + ' год' : 'не робити'}</option>`; });
    var runs = (b.runs || []).map(function (r) {
      var rep = r.report || {};
      var res = r.ok == null ? html`<span class="srv-busy">робиться…</span>`
        : r.ok ? html`<span class="srv-ok">✓</span> ${rep.files_total ? 'нових файлів ' + (rep.files_new || 0) + ' (усього в копії ' + rep.files_total + ')' : 'лише база (файлів ще немає)'}${rep.bytes_new ? ' · ' + gb(rep.bytes_new) : ''} · ${rep.seconds || 0} с${rep.prune_note ? ' · ⚠️ ' + rep.prune_note : ''}`
        : html`<span class="srv-bad">✗</span> ${r.error || 'помилка'}`;
      return html`<tr><td>${r.started_local}</td><td>${KIND[r.kind] || r.kind}</td><td>${res}</td></tr>`;
    });
    return html`
      ${dir ? html`<p class="srv-muted">Режим перевірки: копії йдуть у теку на сервері.</p>` : html`
      <label class="field"><span>Диск для копій</span>
        <select id="srvDisk">${parts.length || s.disk_uuid ? '' : html`<option value="">— підключіть зовнішній диск —</option>`}${opts}</select></label>
      ${!parts.length ? html`<p class="srv-muted">Підключіть зовнішній диск до Pi й натисніть «Оновити». Новий диск можна підготувати у вкладці «Диски».</p>` : ''}`}
      <div class="srv-row">
        <label class="field"><span>Нічна копія о</span><input type="time" id="srvDaily" value="${s.daily_at || '02:30'}"></label>
        <label class="field"><span>Денні копії</span><select id="srvEvery">${every}</select></label>
        <label class="field"><span>з</span><input type="time" id="srvFrom" value="${s.day_from || '08:00'}"></label>
        <label class="field"><span>до</span><input type="time" id="srvTo" value="${s.day_to || '20:00'}"></label>
      </div>
      <p class="srv-muted">На диску одна копія, що лише поповнюється: щоразу — свіжий знімок бази й протоколи, яких у копії ще немає (вже скопійовані не чіпаються й не видаляються). Знімки бази: денні — 2 доби, нічні — 30 днів, далі перший у місяці — 24 місяці, перший у році й ручні — завжди. Час — за годинником Pi (зараз ${(b.now_local || '').slice(11)}).</p>
      <p class="ui-err" id="srvErr" hidden></p>
      <div class="srv-actions">
        <button type="button" id="srvSave" class="primary-ct">Зберегти налаштування</button>
        <button type="button" id="srvRun"${b.running ? raw(' disabled') : ''}>${b.running ? 'Копія робиться…' : 'Зробити копію зараз'}</button>
        <button type="button" id="srvVerify">Перевірити копію</button>
        <button type="button" id="srvRefresh" class="small">Оновити</button>
      </div>
      <p id="srvVerifyRes" class="srv-muted" hidden></p>
      <h4>Журнал копій</h4>
      ${runs.length ? html`<table class="srv-table"><thead><tr><th>Коли</th><th>Яка</th><th>Результат</th></tr></thead><tbody>${runs}</tbody></table>` : html`<p class="srv-muted">Копій ще не було.</p>`}`;
  }

  // ── Диски ──
  function disksHtml() {
    var D = cache.disks || {};
    if (!D.helper) return html`<p class="srv-warn">Служба ct-helper не відповідає: ${D.note || ''}. Список дисків і підготовка дисків недоступні.</p>`;
    return html`${(D.disks || []).map(function (d) {
      var r = ROLE[d.role] || [d.role, ''];
      return html`<div class="srv-disk">
        <div><strong>${d.model || d.name}</strong> <span class="srv-badge srv-${d.role}" title="${r[1]}">${r[0]}</span>
          <span class="srv-muted">${d.path} · ${gb(d.size)}${d.tran ? ' · ' + d.tran.toUpperCase() : ''}</span></div>
        <div class="srv-muted">${(d.parts || []).length ? d.parts.map(function (p) {
          return (p.fstype || 'без файлової системи') + (p.label ? ' «' + p.label + '»' : '') + (p.mountpoints && p.mountpoints.length ? ' → ' + p.mountpoints.join(', ') : '');
        }).join(' · ') : 'порожній'}</div>
        <div class="srv-actions">
          <button type="button" class="small" data-smart="${d.path}">Здоров'я</button>
          ${d.role === 'free' ? html`<button type="button" class="small danger" data-format="${d.path}" data-name="${d.model || d.name}">Підготувати для копій…</button>` : ''}
          <span class="srv-muted" data-smart-res="${d.path}"></span>
        </div></div>`;
    })}<p class="srv-muted">Основний диск: ${D.data ? 'вільно ' + gb(D.data.free) + ' з ' + gb(D.data.total) : '—'}. Перенесення даних на інший основний диск — наступним кроком.</p>`;
  }

  function wire() {
    var $ = function (id) { return m.body.querySelector('#' + id); };
    m.body.querySelectorAll('[data-go]').forEach(function (b) { b.addEventListener('click', function () { tab = b.dataset.go; draw(); }); });
    if ($('srvSave')) $('srvSave').addEventListener('click', function () {
      var sel = $('srvDisk'), opt = sel && sel.selectedOptions[0];
      var body = { disk_uuid: sel ? sel.value : (cache.backup.settings.disk_uuid || ''), disk_label: opt ? opt.textContent.replace(/ — .*$/, '') : (cache.backup.settings.disk_label || ''),
        daily_at: $('srvDaily').value, day_every_h: +$('srvEvery').value, day_from: $('srvFrom').value, day_to: $('srvTo').value };
      api('PUT', '/api/admin/backup', body).then(function () { notify('Налаштування копій збережено.'); load(); },
        function (e) { var x = $('srvErr'); x.textContent = e.message; x.hidden = false; });
    });
    if ($('srvRun')) $('srvRun').addEventListener('click', function () {
      api('POST', '/api/admin/backup/run').then(function () { notify('Копію розпочато.'); poll(); }, function (e) { uiAlert(e.message); });
    });
    if ($('srvVerify')) $('srvVerify').addEventListener('click', function () {
      var out = $('srvVerifyRes'), btn = $('srvVerify');
      btn.disabled = true; out.hidden = false; out.textContent = 'Перевіряю кожен файл останньої копії…';
      api('POST', '/api/admin/backup/verify').then(function (r) {
        out.textContent = r.bad && r.bad.length ? '✗ Копія «' + r.snapshot + '»: пошкоджено ' + r.bad.length + ' з ' + r.files + ' файлів.'
          : '✓ Копія «' + r.snapshot + '» ціла: перевірено ' + r.files + ' файлів і базу.';
      }, function (e) { out.textContent = '✗ ' + e.message; }).then(function () { btn.disabled = false; });
    });
    if ($('srvRefresh')) $('srvRefresh').addEventListener('click', load);
    m.body.querySelectorAll('[data-smart]').forEach(function (b) {
      b.addEventListener('click', function () {
        var out = m.body.querySelector('[data-smart-res="' + b.dataset.smart + '"]');
        out.textContent = 'Перевіряю…';
        api('GET', '/api/admin/disks/smart?path=' + encodeURIComponent(b.dataset.smart)).then(function (r) {
          out.textContent = r.passed === true ? '✓ справний' + (r.temp != null ? ', ' + r.temp + ' °C' : '') + (r.hours != null ? ', ' + r.hours + ' год роботи' : '')
            : r.passed === false ? '✗ диск повідомляє про несправність — замініть його' : (r.note || 'диск не повідомляє стан');
        }, function (e) { out.textContent = e.message; });
      });
    });
    m.body.querySelectorAll('[data-format]').forEach(function (b) {
      b.addEventListener('click', function () { formatDisk(b.dataset.format, b.dataset.name); });
    });
  }
  function poll() {
    load();
    setTimeout(function () { if (m && m.isOpen() && cache.backup && (cache.backup.running || (cache.backup.runs[0] || {}).ok == null)) poll(); }, 2000);
  }
  async function formatDisk(path, name) {
    var r = await uiDialog({
      title: 'Підготувати диск для копій', danger: true, okText: 'Стерти й підготувати',
      message: 'Усе, що зараз є на диску «' + name + '» (' + path + '), буде стерто без можливості відновлення.\n\nДиск буде підготовлено з файловою системою ext4.',
      fields: [{ label: 'Для підтвердження введіть назву диска: ' + name }, { label: 'btrfs замість ext4 (стиснення, знімки)', type: 'checkbox' }],
      validate: function (v) { return v[0].trim() === name ? '' : 'Назва не збігається.'; }
    });
    if (!r.ok) return;
    notify('Готую диск… це може зайняти хвилину.');
    try {
      var res = await api('POST', '/api/admin/disks/format', { path: path, fs: r.values[1] ? 'btrfs' : 'ext4', confirm: r.values[0].trim() });
      if (await uiConfirm('Диск готовий (' + res.fstype + '). Робити резервні копії на нього?', 'Так, вибрати')) {
        var s = Object.assign({}, cache.backup.settings, { disk_uuid: res.uuid, disk_label: name });
        await api('PUT', '/api/admin/backup', s);
        tab = 'backup';
      }
      load();
    } catch (e) { uiAlert('Не вдалося підготувати диск: ' + e.message); }
  }

  /* Адміністраторові після входу — нагадування, якщо копій давно не було. */
  function remind() {
    api('GET', '/api/admin/backup').then(function (b) {
      cache.backup = b;
      var w = backupWarning();
      if (w && typeof window.ctToast === 'function') window.ctToast('⚠ ' + w + ' Меню ☰ → «⚙️ Сервер».', 'warn');
    }, function () {});
  }
  window.CTServerAdmin = { open: open, remind: remind };
})();
