/* 🕘 Історія пацієнта в деталях (шар view/): малює те, що дає js/model/patients.js, і обробляє кліки
   «перейти до дослідження», «показати всі в списку», «так, той самий / ні». */
'use strict';

function fmtDateUa(d) { return uaDate(d) || '—'; }
function patientHistoryHtml(study) {   // → html`…`
  var hist = patientHistory(study), maybe = patientMaybeSame(study);
  if (hist.length < 2 && !maybe.length) return '';
  var body = '';
  if (hist.length > 1) {
    var sum = CTModel.patientSummary(hist), trend = [], w = sum.weights;   // підрахунки — js/model/patients.js
    if (sum.span) trend.push(html`Під наглядом <b>${sum.span}</b>`);
    if (w.length > 1) trend.push(html`вага ${w.slice(0, -1).join(' → ')} → <b>${w[w.length - 1]} кг</b>`);
    if (Object.keys(sum.byType).some(function(k) { return k !== MOD_DEFAULT; }))
      trend.push(htmlJoin(modalityList().filter(function(d) { return sum.byType[d.key]; }).map(function(d) { return html`${d.name}: <b>${sum.byType[d.key]}</b>`; }), ' · '));
    if (sum.contrast) trend.push('з контрастом: ' + sum.contrast.n + ' з ' + sum.contrast.of + ' ' + modalityDef(sum.contrast.type).name);
    body = html`<div class="hist-trend">${htmlJoin(trend, ' · ')} <button type="button" class="small hist-filter" data-key="${patientKeyOf(study)}">🔎 Показати всі в списку</button></div>
      <ul class="hist">${CTModel.historyItems(hist).map(function(it) {
        var s = it.study, cur = s === study;
        var dx = it.dx.length ? html`${it.dx.map(function(d) { return d.isNew ? html`<span class="new" title="Нове порівняно з попереднім дослідженням">● ${d.name}</span>` : html`<span>${d.name}</span>`; })}` : html`<em>без діагнозів</em>`;
        var concl = s.conclusion || '';
        return html`<li${cur ? raw(' class="cur"') : ''}><div class="h-top">${modalityBadge(s)}<span class="h-date">${fmtDateUa(s.date)}</span>${cur
            ? html`<span class="h-id-cur">${studyIdLabel(s)}</span><span class="h-cur">поточне</span>`
            : html`<a href="#" class="h-id" data-goto="${s.id}" title="Відкрити це дослідження">${studyIdLabel(s)}</a>`}<span class="h-gap">${!it.first ? (it.gap ? '+' + it.gap : '') : 'перше'}</span>${s.withContrast ? html`<span class="h-c">контраст</span>` : ''}</div>${(s.bodyParts || []).length ? html`<div class="h-parts">${s.bodyParts.join(' · ')}</div>` : ''}<div class="h-dx">${modalityDef(s).historyDx ? modalityCall(s, 'historyDx', s) : dx}</div>${concl ? html`<div class="h-concl" title="${concl}">${concl.length > 140 ? concl.slice(0, 140) + '…' : concl}</div>` : ''}</li>`;
      })}</ul>`;
  }
  return html`<div class="grp grp-history" id="patientHistory"><div class="grp-h">🕘 Історія пацієнта · ${hist.length} ${plural(hist.length, 'дослідження', 'дослідження', 'досліджень')}<span class="hist-sub">${[study.patientName, study.species, study.owner].filter(Boolean).join(' · ')}</span></div>${body}${maybe.map(function(s) {
    return html`<div class="hist-maybe">❓ Можливо, та сама тварина: <b>${s.patientName || ''}</b> · ${s.owner || ''} · ${fmtDateUa(s.date)} · <a href="#" class="h-id" data-goto="${s.id}">${studyIdLabel(s)}</a><button type="button" class="small hist-yes" data-other="${s.id}">✓ Так, той самий</button><button type="button" class="small hist-no" data-other="${s.id}">✗ Ні</button></div>`;
  })}</div>`;
}

document.addEventListener('click', function(e) {
  if (!e.target.closest || !e.target.closest('#studyDetails')) return;
  var go = e.target.closest('[data-goto]');
  if (go) {
    e.preventDefault();
    selectStudy(go.dataset.goto);
    var row = document.querySelector('#studiesTable tbody tr[data-id="' + CSS.escape(go.dataset.goto) + '"]');
    if (row) row.scrollIntoView({ block: 'nearest' });
    return;
  }
  var f = e.target.closest('.hist-filter');
  if (f) { filterPatient = f.dataset.key; renderStudiesTable(); var t = document.getElementById('studiesTable'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  var y = e.target.closest('.hist-yes');
  if (y) { linkSamePatient(selectedStudyId, y.dataset.other); renderStudiesTable(); renderDetail(); notify('Дослідження ' + y.dataset.other + ' додано до історії пацієнта.'); return; }
  var n = e.target.closest('.hist-no');
  if (n) { rejectSamePatient(selectedStudyId, n.dataset.other); renderDetail(); }
});
