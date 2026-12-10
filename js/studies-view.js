/* 📋 Таблиця досліджень (шар view/: лише малює готові дані — відбір і сортування в js/model/search.js)
   і банер пропущених ID. Деталі — js/view/detail.js, історія пацієнта — js/view/history.js, файл — js/view/protocol-file.js. */
'use strict';

/* Таблиця показується частинами: спершу TABLE_PAGE рядків, далі — «Показати ще». Ліміт скидається,
   коли змінюються пошук, фільтри чи сортування; обране дослідження завжди видно. */
var TABLE_PAGE = 200, tableLimit = TABLE_PAGE, tableSig = '';
function renderStudiesTable() {
  var tbody = document.querySelector('#studiesTable tbody');
  if (!tbody) return;
  var flt = currentFilters();
  var filtered = studies.filter(function(s) { return CTModel.matches(s, flt, FILTER_OPT); });
  var sig = [searchQuery, filterPatient, filterSpecies, filterBreed, filterAge, filterOwner, filterBodyPart, filterContrast, filterModality, studySort.key, studySort.dir].join('\u0001');
  if (sig !== tableSig) { tableSig = sig; tableLimit = TABLE_PAGE; }
  filtered = CTModel.sortStudies(filtered, studySort);   // правило — js/model/search.js
  document.querySelectorAll('#studiesTable th.sortable').forEach(function(th) {
    var on = th.dataset.sort === studySort.key;
    th.classList.toggle('sorted', on);
    th.setAttribute('aria-sort', on ? (studySort.dir > 0 ? 'ascending' : 'descending') : 'none');
    th.querySelector('.sort-ind').textContent = on ? (studySort.dir > 0 ? '▲' : '▼') : '↕';
  });
  var rc = document.getElementById('resultCount');
  if (rc) {
    rc.textContent = 'Знайдено: ' + filtered.length + ' з ' + studies.length;
    if (filterPatient) {
      var who = studies.filter(function(s) { return patientKeyOf(s) === filterPatient; })[0];
      addHtml(rc, 'beforeend', html` <span class="patient-filter">🕘 Пацієнт: ${who ? [who.patientName, who.species, who.owner].filter(Boolean).join(' · ') : '—'} <button type="button" class="patient-filter-x" title="Показати всі дослідження">✕</button></span>`);
    }
  }
  var tb = document.getElementById('trashBtn');
  if (tb) { tb.textContent = '🗑 Кошик' + (trash.length ? ' · ' + trash.length : ''); tb.classList.toggle('has-trash', trash.length > 0); }
  if (typeof renderStats === 'function') renderStats();
  renderIdGapBanner();
  renderIdClashBanner();
  renderModTabs();
  var dl = document.getElementById('doctorList');
  if (dl) {
    var docs = {};
    studies.forEach(function(s) { if (s.doctor) docs[s.doctor] = 1; });
    var opts = html`${Object.keys(docs).sort(function(a, b) { return a.localeCompare(b, 'uk'); }).map(function(d) { return html`<option value="${d}"></option>`; })}`;
    if (dl.innerHTML !== String(opts)) setHtml(dl, opts);
  }
  var pcount = patientCounts();
  var shown = filtered.slice(0, tableLimit), rows = [], extra = null;
  // обране дослідження за межами показаних — додаємо його окремим рядком унизу (без перемальовування тисяч рядків)
  if (selectedStudyId && filtered.length > shown.length) {
    for (var si = shown.length; si < filtered.length; si++) if (filtered[si].id === selectedStudyId) { extra = filtered[si]; break; }
  }
  if (extra) shown = shown.concat([extra]);
  var q = searchQuery;
  shown.forEach(function(study) {
    var pc = (study.pathologies && study.pathologies.length) || 0;
    var bClass = pc === 0 ? 'badge zero' : 'badge';
    var dx = pc > 0
      ? html`<div class="dx-badge-row"><span class="${bClass}">${pc}</span></div><div class="dx-list">${study.pathologies.map(function(p) {
          return html`<span class="dx-line">${p.source === 'gemini' ? html`<span class="ai-mini" title="${aiTitle(p)}">✨</span>` : ''}${highlight(p.diagnosis, q)}</span>`;
        })}</div>`
      : html`<span class="${bClass}">0</span> —`;
    var contrast = !modalityDef(study).contrast ? html`<span class="dx-meta">—</span>` : study.withContrast
      ? html`<span class="badge contrast">+</span> ${highlight(study.contrastType || 'так', q)}`
      : html`<span class="badge nocontrast">—</span>`;
    var n = pcount[patientKeyOf(study)], tg = study.tgSent;
    var parts = modalityDef(study).partsCell ? modalityCall(study, 'partsCell', study)
      : (study.bodyParts || []).length ? html`<div class="cell-lines">${study.bodyParts.map(function(b) { return html`<div>${highlight(b, q)}</div>`; })}</div>` : '';
    rows.push(html`<tr data-id="${study.id}"${study.id === selectedStudyId ? raw(' class="selected"') : ''}>
      <td class="id-cell c-id">${highlight(studyIdLabel(study), q)}${study.protocolFile ? ' 📎' : ''}${study.xray && study.xray.description ? html` <span title="Є опис рентгенограми">📝</span>` : ''}</td>
      <td class="c-mod">${modalityBadge(study)}</td>
      <td class="c-date">${highlight(uaDate(study.date), q)}</td>
      <td class="c-name">${highlight(study.patientName || '', q)}${n > 1 ? html` <span class="name-hist" title="Досліджень цього пацієнта: ${n}">🕘 ${n}</span>` : ''}${tg ? html` <span class="name-tg" title="Протокол надіслано в Telegram: ${+tg.n || 1} (останній раз ${uaDate(tg.at)})">📨 ${+tg.n || 1}</span>` : ''}</td>
      <td class="c-species">${highlight(study.species || '', q)}</td>
      <td class="c-breed">${highlight(study.breed || '', q)}</td>
      <td class="c-age">${highlight(study.age || '', q)}</td>
      <td class="c-weight">${highlight(study.weight || '', q)}</td>
      <td class="c-sex">${highlight(study.sex || '', q)}</td>
      <td class="c-owner">${highlight(study.owner || '', q)}</td>
      <td class="c-doctor">${highlight(study.doctor || '', q)}</td>
      <td class="c-parts">${parts}</td>
      <td class="c-contrast">${contrast}</td>
      <td class="dx-cell c-dx">${dx}</td>
      <td class="row-btns c-actions"><button class="edit-study" data-id="${study.id}">Редагувати</button><button class="danger delete-study" data-id="${study.id}">Видалити</button></td></tr>`);
  });
  if (extra) rows.splice(rows.length - 1, 0, html`<tr class="gap-row"><td colspan="15">⋯ обране дослідження (у списку нижче)</td></tr>`);
  setHtml(tbody, htmlJoin(rows));
  var more = document.getElementById('tableMore');
  if (more) {
    var rest = filtered.length - shown.length + (extra ? 1 : 0);
    more.hidden = rest <= 0;
    setHtml(more, rest > 0 ? html`Показано ${shown.length - (extra ? 1 : 0)} з ${filtered.length} <button type="button" class="small" data-more="page">Показати ще ${Math.min(TABLE_PAGE, rest)}</button>${rest > TABLE_PAGE ? html` <button type="button" class="small" data-more="all">Показати всі</button>` : ''}` : '');
  }
}
document.addEventListener('click', function(e) {
  var b = e.target.closest && e.target.closest('#tableMore [data-more]');
  if (!b) return;
  tableLimit = b.dataset.more === 'all' ? Infinity : tableLimit + TABLE_PAGE;
  renderStudiesTable();
});
/* ── ⚠ Однакові ID з різних комп'ютерів: друге дослідження перейменовано на «…-дубль» (js/model/ids.js) ── */
function renderIdClashBanner() {
  var gap = document.getElementById('idGapBanner');
  if (!gap) return;
  var b = document.getElementById('idClashBanner');
  if (!b) { b = document.createElement('div'); b.id = 'idClashBanner'; b.className = 'idgap idclash'; gap.parentNode.insertBefore(b, gap); }
  var list = studies.filter(function(s) { return s.idClash; });
  b.hidden = !list.length;
  setHtml(b, list.length ? html`<span>⚠ Однаковий ID у різних досліджень (внесені на різних комп'ютерах). Нічого не втрачено — друге перейменовано, виправте його ID: ${htmlJoin(list.map(function(s) {
      return html`<button type="button" class="small idclash-fix" data-id="${s.id}" title="Відкрити для виправлення ID">${s.idClash.was} → ${s.id}</button>`;
    }), ' ')}</span>` : '');
}
document.addEventListener('click', function(e) {
  var b = e.target.closest && e.target.closest('#idClashBanner .idclash-fix');
  if (!b) return;
  selectStudy(b.dataset.id);
  startEditStudy(b.dataset.id);
  setTimeout(function() { var i = document.getElementById('studyIdInput'); if (i) { i.focus(); i.select(); } }, 300);
});

/* ── ⚠ Пропущені ID після додавання дослідження ── */
function renderIdGapBanner() {
  var b = document.getElementById('idGapBanner');
  if (!b) return;
  var g = lastIdGap;
  if (g) {
    var ids = {};
    studies.concat(trash).forEach(function(s) { ids[s.id] = 1; });
    var ign = idGapIgnored();
    g.missing = g.missing.filter(function(x) { return !ids[x] && ign.indexOf(x) === -1; });
    if (g.far && ign.indexOf('far:' + g.id) !== -1) g.far = null;
    if (!ids[g.id]) g = lastIdGap = null;
  }
  if (!g || (!g.missing.length && !g.far)) { b.hidden = true; setHtml(b, ''); return; }
  var msg = g.missing.length
    ? html`⚠ Після додавання <b>${g.id}</b>: серед 10 найближчих досліджень немає ${plural(g.missing.length, 'номера', 'номерів', 'номерів')} <b>${g.missing.join(', ')}</b>. Можливо, ${g.missing.length > 1 ? 'їх' : 'його'} пропустили під час внесення.`
    : html`⚠ ID <b>${g.id}</b> далеко від інших (найближчий — <b>${g.far}</b>). Перевірте, чи немає помилки в номері.`;
  setHtml(b, html`<span>${msg}</span><span class="idgap-btns"><button type="button" class="small idgap-ignore">Не нагадувати про ${g.missing.length ? (g.missing.length > 1 ? 'ці номери' : 'цей номер') : 'цей ID'}</button><button type="button" class="small idgap-close" title="Закрити">✕</button></span>`);
  b.hidden = false;
}
document.addEventListener('click', function(e) {
  if (!e.target.closest || !e.target.closest('#idGapBanner')) return;
  if (e.target.closest('.idgap-ignore') && lastIdGap) {
    ignoreIdGaps(lastIdGap.missing.length ? lastIdGap.missing : ['far:' + lastIdGap.id]);
    lastIdGap = null; renderIdGapBanner();
  } else if (e.target.closest('.idgap-close')) { lastIdGap = null; renderIdGapBanner(); }
});
