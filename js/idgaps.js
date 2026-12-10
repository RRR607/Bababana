/* ☰ → «🔢 Пропущені номери»: усі прогалини в ID по журналу (обчислення — findIdGaps у core.js).
   «Не пропуск» — номер свідомо не використано (більше не показується). */
'use strict';

function openIdGaps() {
  var m = uiModal({ cls: 'idgaps-dialog',
    footer: html`<span></span><span><button type="button" class="ig-copy">⧉ Скопіювати список</button><button type="button" class="ui-cancel">Закрити</button></span>` });
  var who = function(s) { return html`<b>${studyIdLabel(s)}</b> ${[s.patientName, s.species].filter(Boolean).join(' · ')}${trash.indexOf(s) !== -1 ? html` <span class="ig-trash">(у кошику)</span>` : ''}`; };
  var dd = function(s) { var x = uaDate(s.date); return x ? x.slice(0, 5) : '—'; };
  var nums = function(n) { return html`<em>${pluralN(n, 'номер', 'номери', 'номерів')}</em>`; };
  var r;
  var render = function() {
    r = findIdGaps();
    var ign = idGapIgnored().filter(function(x) { return x.indexOf('far:') !== 0; });
    var rows = r.gaps.map(function(g, i) {
      var ms = g.missing, label = ms[0];
      if (ms.length > 1) label = html`${+idParts(ms[ms.length - 1]).n - idParts(ms[0]).n + 1 === ms.length ? ms[0] + '–' + ms[ms.length - 1] : ms.join(', ')}${nums(ms.length)}`;
      return html`<tr data-i="${i}"><td class="ig-id">${label}</td><td class="ig-nb">${who(g.a)} &nbsp;→&nbsp; ${who(g.b)}</td><td class="ig-d">${dd(g.a)} → ${dd(g.b)}</td>
        <td class="row-btns"><button type="button" class="ig-skip" title="Номер свідомо не використано — більше не показувати">Не пропуск</button></td></tr>`;
    }).concat(r.jumps.map(function(j, i) {
      return html`<tr class="ig-jump" data-j="${i}"><td>ℹ ${j.a.id} → ${j.b.id}</td><td colspan="2">великий розрив нумерації (${j.diff - 1}) — не рахується як пропуск (нова серія номерів?)</td>
        <td class="row-btns"><button type="button" class="ig-skipj">Не показувати</button></td></tr>`;
    }));
    var ranges = Object.keys(r.ranges).map(function(k) { return r.ranges[k][0] + '–' + r.ranges[k][1]; }).join(', ');
    m.setTitle('🔢 Пропущені номери' + (r.count ? ' · ' + r.count : ''));
    m.setBody(html`<p class="ui-msg">${r.count
        ? html`Номерів, яких немає в журналі (ні серед досліджень, ні в кошику): <b>${r.count}</b> у ${r.gaps.length} ${plural(r.gaps.length, 'місці', 'місцях', 'місцях')}. Можливо, їх пропустили під час внесення.`
        : '✓ Пропусків немає' + (ranges ? ' — номери ' + ranges + ' ідуть підряд.' : '.')}</p>${rows.length
      ? html`<div class="trash-wrap"><table class="trash-table ig-table"><thead><tr><th>Пропущено</th><th>Між дослідженнями</th><th>Дати</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
      <p class="ui-hint">«Не пропуск» — номер свідомо не використано: більше не показується (і в попередженні після додавання дослідження).${ign.length ? html` <a href="#" class="ig-show">Позначено «не пропуск»: ${ign.length} · повернути всі</a>` : ''}</p>`);
    m.$('.ig-copy').disabled = !r.count;
  };
  render();
  m.root.addEventListener('click', function(e) {
    var tr = e.target.closest('tr');
    if (e.target.closest('.ig-skip')) { ignoreIdGaps(r.gaps[+tr.dataset.i].missing); render(); updateIdGapsMenu(); renderIdGapBanner(); }
    else if (e.target.closest('.ig-skipj')) { ignoreIdGaps([r.jumps[+tr.dataset.j].key]); render(); }
    else if (e.target.closest('.ig-show')) { e.preventDefault(); unignoreIdGaps(idGapIgnored().filter(function(x) { return x.indexOf('far:') !== 0; })); render(); updateIdGapsMenu(); }
    else if (e.target.closest('.ig-copy')) {
      var txt = r.gaps.map(function(g) { return g.missing.join(', '); }).join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function() { notify('Список пропущених номерів скопійовано.'); }, function() { uiAlert(txt); });
    }
  });
}
/* Лічильник на пункті меню. */
function updateIdGapsMenu() {
  var b = document.getElementById('idGapsBtn'); if (!b) return;
  var n = findIdGaps().count, s = b.querySelector('.am-s');
  if (!s) { s = document.createElement('span'); s.className = 'am-s'; b.appendChild(s); }
  s.textContent = n ? '⚠ ' + n : '✓ немає'; s.classList.toggle('warn', !!n); s.classList.toggle('ok', !n);
}
