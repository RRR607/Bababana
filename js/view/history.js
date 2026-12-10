/* 🕘 Історія пацієнта в деталях (шар view/): малює те, що дає js/model/patients.js, і обробляє кліки
   «перейти до дослідження», «показати всі в списку», «так, той самий / ні». */
'use strict';

function fmtDateUa(d) { return escapeHtml(uaDate(d) || '—'); }
function patientHistoryHtml(study) {
  var hist = patientHistory(study), maybe = patientMaybeSame(study);
  if (hist.length < 2 && !maybe.length) return '';
  var h = '<div class="grp grp-history" id="patientHistory"><div class="grp-h">🕘 Історія пацієнта · ' + hist.length + ' ' + plural(hist.length, 'дослідження', 'дослідження', 'досліджень') +
    '<span class="hist-sub">' + escapeHtml([study.patientName, study.species, study.owner].filter(Boolean).join(' · ')) + '</span></div>';
  if (hist.length > 1) {
    var sum = CTModel.patientSummary(hist), trend = [], w = sum.weights;   // підрахунки — js/model/patients.js
    if (sum.span) trend.push('Під наглядом <b>' + sum.span + '</b>');
    if (w.length > 1) trend.push('вага ' + w.slice(0, -1).map(escapeHtml).join(' → ') + ' → <b>' + escapeHtml(w[w.length - 1]) + ' кг</b>');
    if (Object.keys(sum.byType).some(function(k) { return k !== MOD_DEFAULT; }))
      trend.push(modalityList().filter(function(d) { return sum.byType[d.key]; }).map(function(d) { return d.name + ': <b>' + sum.byType[d.key] + '</b>'; }).join(' · '));
    if (sum.contrast) trend.push('з контрастом: ' + sum.contrast.n + ' з ' + sum.contrast.of + ' ' + modalityDef(sum.contrast.type).name);
    h += '<div class="hist-trend">' + trend.join(' · ') +
      ' <button type="button" class="small hist-filter" data-key="' + escapeHtml(patientKeyOf(study)) + '">🔎 Показати всі в списку</button></div><ul class="hist">';
    CTModel.historyItems(hist).forEach(function(it) {
      var s = it.study, gap = it.gap;
      var dx = it.dx.map(function(d) {
        return '<span' + (d.isNew ? ' class="new" title="Нове порівняно з попереднім дослідженням">● ' : '>') + escapeHtml(d.name) + '</span>';
      }).join('');
      h += '<li' + (s === study ? ' class="cur"' : '') + '><div class="h-top">' + modalityBadge(s) + '<span class="h-date">' + fmtDateUa(s.date) + '</span>' +
        (s === study ? '<span class="h-id-cur">' + escapeHtml(studyIdLabel(s)) + '</span><span class="h-cur">поточне</span>'
                     : '<a href="#" class="h-id" data-goto="' + escapeHtml(s.id) + '" title="Відкрити це дослідження">' + escapeHtml(studyIdLabel(s)) + '</a>') +
        '<span class="h-gap">' + (!it.first ? (gap ? '+' + gap : '') : 'перше') + '</span>' +
        (s.withContrast ? '<span class="h-c">контраст</span>' : '') + '</div>' +
        ((s.bodyParts || []).length ? '<div class="h-parts">' + s.bodyParts.map(escapeHtml).join(' · ') + '</div>' : '') +
        '<div class="h-dx">' + (modalityDef(s).historyDx ? modalityCall(s, 'historyDx', s) : dx || '<em>без діагнозів</em>') + '</div>' +
        (s.conclusion ? '<div class="h-concl" title="' + escapeHtml(s.conclusion) + '">' + escapeHtml(s.conclusion.length > 140 ? s.conclusion.slice(0, 140) + '…' : s.conclusion) + '</div>' : '') + '</li>';
    });
    h += '</ul>';
  }
  maybe.forEach(function(s) {
    h += '<div class="hist-maybe">❓ Можливо, та сама тварина: <b>' + escapeHtml(s.patientName || '') + '</b> · ' + escapeHtml(s.owner || '') +
      ' · ' + fmtDateUa(s.date) + ' · <a href="#" class="h-id" data-goto="' + escapeHtml(s.id) + '">' + escapeHtml(studyIdLabel(s)) + '</a>' +
      '<button type="button" class="small hist-yes" data-other="' + escapeHtml(s.id) + '">✓ Так, той самий</button>' +
      '<button type="button" class="small hist-no" data-other="' + escapeHtml(s.id) + '">✗ Ні</button></div>';
  });
  return h + '</div>';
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
