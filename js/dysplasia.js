/* 🦴 Обстеження на дисплазію кульшових (HD, FCI A–E) і ліктьових (ED, 0–3) суглобів.
   Дані в дослідженні: modality: 'dysplasia', dysplasia: {
     hip: { grade: 'A'…'E', norberg: { l, r }, rim|head|placement|oa|congruence: { l, r } } | null,
     elbow: { grade: '0'|'0/1'|'1'|'2'|'3', trabecular|sclerosis|osteophytes|step|fcp|ocd|uap: { l, r } } | null,
     birthDate, pedigree, microchip }, conclusion — текст висновку. */
'use strict';

var HD_GRADES = [
  ['A', 'немає ознак дисплазії'], ['B', 'близько до норми'], ['C', 'легка дисплазія'], ['D', 'середня дисплазія'], ['E', 'тяжка дисплазія']
];
var ED_GRADES = [
  ['0', 'норма'], ['0/1', 'пограничний стан'], ['1', 'легка дисплазія'], ['2', 'середня дисплазія'], ['3', 'тяжка дисплазія']
];
var NORBERG_MIN = 105;
var HIP_FIELDS = [
  ['rim', 'Краніолатеральний край западини', ['Закриває голівку', 'Незначне сплощення', 'Сплощений']],
  ['head', 'Голівка стегнової кістки', ['Округла', 'Грибоподібна', 'Кутоподібна', 'Сплощена']],
  ['placement', 'Розміщення голівки в западині', ['Глибоке', 'Ексцентричне', 'Підвивих', 'Вивих']],
  ['oa', 'Остеоартроз', ['Відсутній', 'Незначні ознаки', 'Є ознаки']],
  ['congruence', 'Голівка й ацетабулюм', ['Конгруентні', 'Дещо неконгруентні', 'Неконгруентні']]
];
var ELBOW_FIELDS = [
  ['trabecular', 'Трабекулярний контур', ['Проглядається', 'Не проглядається']],
  ['sclerosis', 'Зона склерозу', ['Немає', 'Блокова вирізка ліктьової кістки', 'Ліктьовий відросток', 'Вінцевий відросток']],
  ['osteophytes', 'Остеофіти', ['Відсутні', 'До 2 мм', '2–5 мм', 'Більше 5 мм']],
  ['step', 'Сходинка між променевою та ліктьовою', ['Відсутня', '2–5 мм', 'Більше 5 мм']],
  ['fcp', 'FCP — фрагментація вінцевого відростка', ['Ні', 'Так']],
  ['ocd', 'OCD — остеохондроз', ['Ні', 'Так']],
  ['uap', 'UAP — ізольований ліктьовий відросток', ['Ні', 'Так']]
];
var dysState = null;

function dysEmpty() {
  return { hip: { grade: '', norberg: { l: '', r: '' } }, elbow: { grade: '' }, joints: { hip: true, elbow: true }, birthDate: '', pedigree: '', microchip: '', conclusion: null };
}
function dysJointsChosen() { return !!(dysState && (dysState.joints.hip || dysState.joints.elbow)); }
function gradeIdx(list, g) { for (var i = 0; i < list.length; i++) if (list[i][0] === g) return i; return -1; }
function gradeLevel(kind, g) { var i = gradeIdx(kind === 'hip' ? HD_GRADES : ED_GRADES, g); return i < 0 ? '' : 'g' + i; }
function hdText(g) { var i = gradeIdx(HD_GRADES, g); return i < 0 ? '' : 'HD-' + g + ' — ' + HD_GRADES[i][1]; }
function edText(g) { var i = gradeIdx(ED_GRADES, g); return i < 0 ? '' : 'ED ' + g + ' — ' + ED_GRADES[i][1]; }
function fmtNum(v) { return v === '' || v == null ? '' : String(v).replace('.', ','); }
function numOf(v) { var n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }

/* Короткий текст для таблиці й Telegram: «HD-A · ED 2» */
function dysSummary(st) {
  var d = st && st.dysplasia;
  if (!d) return '';
  return [d.hip && d.hip.grade ? 'HD-' + d.hip.grade : '', d.elbow && d.elbow.grade ? 'ED ' + d.elbow.grade : ''].filter(Boolean).join(' · ');
}
/* Висновок з оцінок — заповнюється сам, доки лікар не змінив його вручну. */
function dysAutoConclusion(d) {
  var out = [], side = function(f) { return f ? [f.l ? 'зліва' : '', f.r ? 'справа' : ''].filter(Boolean).join(' і ') : ''; };
  if (d.joints.hip && d.hip.grade) {
    var nb = d.hip.norberg || {}, nbs = [numOf(nb.l) != null ? 'зліва ' + fmtNum(nb.l) + '°' : '', numOf(nb.r) != null ? 'справа ' + fmtNum(nb.r) + '°' : ''].filter(Boolean).join(', ');
    out.push('Кульшові суглоби: ' + hdText(d.hip.grade) + '.' + (nbs ? ' Кут Норберга: ' + nbs + ' (мінімум ' + NORBERG_MIN + '°).' : ''));
  }
  if (d.joints.elbow && d.elbow.grade) {
    var prim = [['fcp', 'FCP'], ['ocd', 'OCD'], ['uap', 'UAP']].map(function(p) {
      var f = d.elbow[p[0]] || {}, sd = side({ l: f.l === 'Так', r: f.r === 'Так' });
      return sd ? p[1] + ' ' + sd : '';
    }).filter(Boolean);
    out.push('Ліктьові суглоби: ' + edText(d.elbow.grade) + '.' + (prim.length ? ' Первинне ураження: ' + prim.join(', ') + '.' : ''));
  }
  return out.join('\n');
}

/* ── Форма ── */
function sideSelect(kind, key, side, opts, val) {
  return '<select class="dys-sel" data-k="' + kind + '.' + key + '.' + side + '" aria-label="' + escapeHtml(key + ' ' + side) + '"><option value="">—</option>' +
    opts.map(function(o) { return '<option' + (o === val ? ' selected' : '') + '>' + escapeHtml(o) + '</option>'; }).join('') + '</select>';
}
function gradeButtons(kind, list, cur) {
  return '<div class="dys-grades" role="group">' + list.map(function(g, i) {
    return '<button type="button" class="dys-g g' + i + (g[0] === cur ? ' on' : '') + '" data-grade="' + kind + ':' + g[0] + '" title="' + escapeHtml(g[1]) + '">' +
      (kind === 'hip' ? g[0] : g[0]) + '</button>';
  }).join('') + '</div>';
}
function fieldsTable(kind, fields, data) {
  return '<table class="dys-tbl"><thead><tr><th></th><th>Зліва</th><th>Справа</th></tr></thead><tbody>' + fields.map(function(f) {
    var v = data[f[0]] || {};
    return '<tr><td>' + escapeHtml(f[1]) + '</td><td>' + sideSelect(kind, f[0], 'l', f[2], v.l) + '</td><td>' + sideSelect(kind, f[0], 'r', f[2], v.r) + '</td></tr>';
  }).join('') + '</tbody></table>';
}
function renderDysForm() {
  var box = document.getElementById('dysBlock');
  if (!box || formModality !== 'dysplasia') return;
  if (!dysState) dysState = dysEmpty();
  var d = dysState, nb = d.hip.norberg || {};
  var low = function(v) { var n = numOf(v); return n != null && n < NORBERG_MIN ? ' low' : ''; };
  box.innerHTML =
    '<div class="dys-extra">' +
      '<label class="field"><span>Дата народження</span><input type="date" data-x="birthDate" value="' + escapeHtml(d.birthDate || '') + '"></label>' +
      '<label class="field"><span>Номер родоводу</span><input type="text" data-x="pedigree" value="' + escapeHtml(d.pedigree || '') + '" placeholder="напр. UKU.0123456"></label>' +
      '<label class="field"><span>Мікрочіп</span><input type="text" data-x="microchip" inputmode="numeric" value="' + escapeHtml(d.microchip || '') + '" placeholder="15 цифр"></label>' +
      '<div class="dys-joints"><span>Обстежено</span><label><input type="checkbox" data-j="hip"' + (d.joints.hip ? ' checked' : '') + '> Кульшові суглоби</label>' +
        '<label><input type="checkbox" data-j="elbow"' + (d.joints.elbow ? ' checked' : '') + '> Ліктьові суглоби</label></div>' +
    '</div>' +
    '<div class="dys-cols">' +
      (d.joints.hip ? '<div class="dys-card"><div class="dys-h">Кульшові суглоби · HD (FCI)</div>' + gradeButtons('hip', HD_GRADES, d.hip.grade) +
        '<div class="dys-gtext">' + escapeHtml(hdText(d.hip.grade) || 'Оберіть ступінь') + '</div>' +
        '<div class="dys-nb"><span>Кут Норберга</span><label>зліва <input type="text" inputmode="decimal" class="' + low(nb.l) + '" data-nb="l" value="' + escapeHtml(fmtNum(nb.l)) + '">°</label>' +
          '<label>справа <input type="text" inputmode="decimal" class="' + low(nb.r) + '" data-nb="r" value="' + escapeHtml(fmtNum(nb.r)) + '">°</label><em>мінімум ' + NORBERG_MIN + '°</em></div>' +
        fieldsTable('hip', HIP_FIELDS, d.hip) + '</div>' : '') +
      (d.joints.elbow ? '<div class="dys-card"><div class="dys-h">Ліктьові суглоби · ED (IEWG)</div>' + gradeButtons('elbow', ED_GRADES, d.elbow.grade) +
        '<div class="dys-gtext">' + escapeHtml(edText(d.elbow.grade) || 'Оберіть ступінь') + '</div>' +
        fieldsTable('elbow', ELBOW_FIELDS, d.elbow) + '</div>' : '') +
    '</div>' +
    '<div class="dys-concl"><label for="dysConclusion">Висновок <span class="hint">складається з оцінок автоматично, можна правити</span></label>' +
      '<textarea id="dysConclusion" name="dysConclusion" rows="3"></textarea></div>';
  var ta = document.getElementById('dysConclusion');
  ta.value = d.conclusion != null ? d.conclusion : dysAutoConclusion(d);
}
/* dysState.conclusion: null — висновок складається з оцінок; рядок — лікар правив вручну, більше не перезаписуємо. */
function dysRefreshConclusion() {
  if (!dysState || dysState.conclusion != null) return;
  var ta = document.getElementById('dysConclusion');
  if (ta) ta.value = dysAutoConclusion(dysState);
}
function dysFormData() {
  var d = dysState || dysEmpty(), ta = document.getElementById('dysConclusion');
  var hip = d.joints.hip ? JSON.parse(JSON.stringify(d.hip)) : null, elbow = d.joints.elbow ? JSON.parse(JSON.stringify(d.elbow)) : null;
  if (hip) hip.norberg = { l: numOf(hip.norberg.l), r: numOf(hip.norberg.r) };
  var parts = [d.joints.hip ? 'Кульшові суглоби' : '', d.joints.elbow ? 'Ліктьові суглоби' : ''].filter(Boolean);
  return {
    dysplasia: { hip: hip, elbow: elbow, birthDate: d.birthDate || '', pedigree: (d.pedigree || '').trim(), microchip: (d.microchip || '').trim() },
    bodyParts: parts,
    conclusion: ((ta && ta.value) || dysAutoConclusion(d)).trim()
  };
}
function dysReset() { dysState = null; }
function dysFill(st) {
  if (modalityOf(st) !== 'dysplasia') { dysState = null; return; }
  var src = st.dysplasia || {}, d = dysEmpty();
  d.joints = { hip: !!src.hip, elbow: !!src.elbow };
  if (src.hip) { d.hip = JSON.parse(JSON.stringify(src.hip)); d.hip.norberg = d.hip.norberg || { l: '', r: '' }; }
  if (src.elbow) d.elbow = JSON.parse(JSON.stringify(src.elbow));
  d.birthDate = src.birthDate || ''; d.pedigree = src.pedigree || ''; d.microchip = src.microchip || '';
  d.conclusion = st.conclusion && st.conclusion !== dysAutoConclusion(d) ? st.conclusion : null;
  dysState = d;
}

document.addEventListener('click', function(e) {
  var g = e.target.closest && e.target.closest('#dysBlock [data-grade]');
  if (!g) return;
  var p = g.dataset.grade.split(':');
  dysState[p[0]].grade = dysState[p[0]].grade === p[1] ? '' : p[1];
  renderDysForm(); dysRefreshConclusion(); saveStudyDraft();
});
document.addEventListener('change', function(e) {
  var t = e.target;
  if (!t.closest || !t.closest('#dysBlock') || !dysState) return;
  if (t.dataset.k) {
    var k = t.dataset.k.split('.');
    var f = dysState[k[0]][k[1]] || (dysState[k[0]][k[1]] = { l: '', r: '' });
    f[k[2]] = t.value;
  } else if (t.dataset.j) {
    dysState.joints[t.dataset.j] = t.checked;
    renderDysForm();
  } else if (t.dataset.x) { dysState[t.dataset.x] = t.value; if (t.dataset.x === 'birthDate') dysFillAge(); }
  dysRefreshConclusion(); saveStudyDraft();
});
document.addEventListener('input', function(e) {
  var t = e.target;
  if (!dysState) return;
  if (t.dataset && t.dataset.nb) {
    dysState.hip.norberg[t.dataset.nb] = t.value;
    var n = numOf(t.value);
    t.classList.toggle('low', n != null && n < NORBERG_MIN);
    dysRefreshConclusion();
  } else if (t.id === 'dysConclusion') dysState.conclusion = t.value;
});

/* ── Таблиця й деталі ── */
function dysCellHtml(st) {
  var d = st.dysplasia || {}, out = [];
  if (d.hip) out.push('<span class="dys-chip ' + gradeLevel('hip', d.hip.grade) + '">HD' + (d.hip.grade ? '-' + escapeHtml(d.hip.grade) : ' ?') + '</span>');
  if (d.elbow) out.push('<span class="dys-chip ' + gradeLevel('elbow', d.elbow.grade) + '">ED' + (d.elbow.grade ? ' ' + escapeHtml(d.elbow.grade) : ' ?') + '</span>');
  return '<div class="dys-chips">' + out.join('') + '</div>';
}
function dysDetailHtml(st) {
  if (modalityOf(st) !== 'dysplasia') return '';
  var d = st.dysplasia || {};
  var rows = function(fields, data) {
    return fields.map(function(f) {
      var v = data[f[0]] || {};
      if (!v.l && !v.r) return '';
      return '<tr><td>' + escapeHtml(f[1]) + '</td><td>' + escapeHtml(v.l || '—') + '</td><td>' + escapeHtml(v.r || '—') + '</td></tr>';
    }).join('');
  };
  var card = function(title, kind, g, text, extra, fields, data) {
    var r = rows(fields, data);
    return '<div class="dys-dcard"><div class="dys-dh">' + title + '</div><div class="dys-big ' + gradeLevel(kind, g) + '">' + escapeHtml(g ? (kind === 'hip' ? 'HD-' : 'ED ') + g : '—') + '</div>' +
      '<div class="dys-gtext">' + escapeHtml(text || 'ступінь не вказано') + '</div>' + extra +
      (r ? '<table class="dys-tbl ro"><thead><tr><th></th><th>Зліва</th><th>Справа</th></tr></thead><tbody>' + r + '</tbody></table>' : '') + '</div>';
  };
  var nb = d.hip && d.hip.norberg || {};
  var nbHtml = d.hip && (nb.l != null || nb.r != null) ? '<div class="dys-nbv">Кут Норберга: ' +
    [['зліва', nb.l], ['справа', nb.r]].filter(function(x) { return x[1] != null && x[1] !== ''; }).map(function(x) {
      return x[0] + ' <b class="' + (numOf(x[1]) < NORBERG_MIN ? 'low' : '') + '">' + escapeHtml(fmtNum(x[1])) + '°</b>';
    }).join(' · ') + ' <em>(мін. ' + NORBERG_MIN + '°)</em></div>' : '';
  var meta = [d.birthDate ? 'Дата народження: ' + escapeHtml(uaDate(d.birthDate)) : '', d.pedigree ? 'Родовід: ' + escapeHtml(d.pedigree) : '', d.microchip ? 'Мікрочіп: ' + escapeHtml(d.microchip) : ''].filter(Boolean).join(' · ');
  return '<div class="grp grp-dys"><div class="grp-h">🦴 Дисплазія суглобів' + (meta ? '<span class="dys-meta">' + meta + '</span>' : '') + '</div><div class="dys-dcols">' +
    (d.hip ? card('Кульшові суглоби', 'hip', d.hip.grade, hdText(d.hip.grade), nbHtml, HIP_FIELDS, d.hip) : '') +
    (d.elbow ? card('Ліктьові суглоби', 'elbow', d.elbow.grade, edText(d.elbow.grade), '', ELBOW_FIELDS, d.elbow) : '') + '</div>' +
    (st.conclusion ? '<div class="dys-dconcl"><div class="xr-h">Висновок</div>' + escapeHtml(st.conclusion).replace(/\n/g, '<br>') + '</div>' : '') + '</div>';
}

/* ── Імпорт бланка «Висновок обстеження … на дисплазію» (DOCX з полями-галочками) ── */
function isDysplasiaText(lines) { return /дисплаз/i.test((lines || []).slice(0, 6).join(' ')); }
/* Таблиці документа: [[ [ {text, checked} ] ]] — галочки з полів Word (w14:checkbox) або символів ☒/☐. */
function docxTables(xml) {
  var doc = new DOMParser().parseFromString(xml, 'application/xml');
  var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
  return Array.prototype.map.call(doc.getElementsByTagNameNS(W, 'tbl'), function(tbl) {
    return Array.prototype.filter.call(tbl.getElementsByTagNameNS(W, 'tr'), function(tr) { return tr.parentNode === tbl; }).map(function(tr) {
      return Array.prototype.filter.call(tr.getElementsByTagNameNS(W, 'tc'), function(tc) { return tc.parentNode === tr; }).map(function(tc) {
        var text = Array.prototype.map.call(tc.getElementsByTagNameNS(W, 't'), function(t) { return t.textContent; }).join('').trim();
        var cbs = tc.getElementsByTagNameNS(W14, 'checkbox'), checked = null;
        if (cbs.length) {
          var c = cbs[0].getElementsByTagNameNS(W14, 'checked')[0];
          checked = !!c && (c.getAttributeNS(W14, 'val') === '1' || c.getAttribute('w14:val') === '1');
        } else if (/^[☒☐]$/.test(text)) checked = text === '☒';
        return { text: checked === null ? text : '', checked: checked };
      });
    });
  });
}
/* Пари «підпис → галочки зліва/справа» в рядку: [підпис, L, R, (порожня), підпис2, L, R]. */
function labelledChecks(rows) {
  var out = [];
  rows.forEach(function(cells) {
    for (var i = 0; i < cells.length - 2; i++) {
      if (cells[i].checked === null && cells[i].text && cells[i + 1].checked !== null && cells[i + 2].checked !== null) {
        // група — за положенням у рядку: ліва половина таблиці чи права (ліва клітинка буває порожньою)
        out.push({ label: cells[i].text, l: cells[i + 1].checked, r: cells[i + 2].checked, grp: cells.length > 3 && i >= cells.length / 2 ? 1 : 0 });
        i += 2;
      }
    }
  });
  return out;
}
var DYS_MAP = [   // [таблиця впізнається за словом, група, поле, [[шаблон підпису, значення]]]
  [/закриває\s+голівку/i, 0, 'hip.rim', [[/закриває/i, 'Закриває голівку'], [/незначне/i, 'Незначне сплощення']]],
  [/закриває\s+голівку/i, 1, 'hip.rim', [[/сплощ/i, 'Сплощений']]],
  [/округл/i, 0, 'hip.head', [[/округл/i, 'Округла'], [/гриб/i, 'Грибоподібна']]],
  [/округл/i, 1, 'hip.head', [[/кутопод/i, 'Кутоподібна'], [/сплощ/i, 'Сплощена']]],
  [/глибоке/i, 0, 'hip.placement', [[/глибок/i, 'Глибоке'], [/ексцентр/i, 'Ексцентричне']]],
  [/глибоке/i, 1, 'hip.placement', [[/підвивих/i, 'Підвивих'], [/вивих/i, 'Вивих']]],
  [/остеоартроз/i, 0, 'hip.oa', [[/відсутн/i, 'Відсутній'], [/незначн/i, 'Незначні ознаки']]],
  [/остеоартроз/i, 1, 'hip.oa', [[/ознаки/i, 'Є ознаки']]],
  [/конгруентн/i, 0, 'hip.congruence', [[/дещо/i, 'Дещо неконгруентні'], [/конгруентн/i, 'Конгруентні']]],
  [/конгруентн/i, 1, 'hip.congruence', [[/неконгруентн/i, 'Неконгруентні']]],
  [/блокової/i, 0, 'elbow.trabecular', [[/^не\s/i, 'Не проглядається'], [/проглядаєт/i, 'Проглядається']]],
  [/блокової/i, 1, 'elbow.sclerosis', [[/блокової/i, 'Блокова вирізка ліктьової кістки'], [/ліктьового\s+відрост/i, 'Ліктьовий відросток'], [/вінцевого/i, 'Вінцевий відросток'], [/^не\s/i, 'Немає']]],
  [/більше\s+5/i, 0, 'elbow.osteophytes', [[/відсутн/i, 'Відсутні'], [/до\s*2/i, 'До 2 мм'], [/від\s*2\s*до\s*5/i, '2–5 мм'], [/більше\s*5/i, 'Більше 5 мм']]],
  [/більше\s+5/i, 1, 'elbow.step', [[/відсутн/i, 'Відсутня'], [/від\s*2\s*до\s*5/i, '2–5 мм'], [/більше\s*5/i, 'Більше 5 мм']]],
  [/FCP/, 0, 'elbow.fcp', [[/FCP/, 'Так']]],
  [/FCP/, 0, 'elbow.ocd', [[/OCD/, 'Так']]],
  [/FCP/, 0, 'elbow.uap', [[/UAP/, 'Так']]]
];
var DYS_HEAD = [
  ['owner', /^Власник[^:]*:\s*(.*)$/i], ['sex', /^[CС]тать[^:]*:\s*(.*)$/i], ['patientName', /^Кличка[^:]*:\s*(.*)$/i],
  ['birthDate', /^Дата\s+народження[^:]*:\s*(.*)$/i], ['breed', /^Порода[^:]*:\s*(.*)$/i], ['pedigree', /^Номер\s+родоводу[^:]*:\s*(.*)$/i],
  ['microchip', /^Мікро\s*чіп[^:]*:\s*(.*)$/i], ['date', /^Дата\s+обстеження[^:]*:\s*(.*)$/i]
];
function parseDysplasiaDoc(xml, lines) {
  var d = dysEmpty(), tables = docxTables(xml), flat = (lines || []).join('\n');
  tables.forEach(function(rows) {
    var tText = rows.map(function(r) { return r.map(function(c) { return c.text; }).join(' '); }).join(' ');
    var checks = labelledChecks(rows);
    DYS_MAP.forEach(function(m) {
      if (!m[0].test(tText)) return;
      var path = m[2].split('.');
      checks.filter(function(c) { return c.grp === m[1]; }).forEach(function(c) {
        for (var i = 0; i < m[3].length; i++) {
          if (!m[3][i][0].test(c.label)) continue;
          var f = d[path[0]][path[1]] || (d[path[0]][path[1]] = { l: '', r: '' });
          if (c.l) f.l = m[3][i][1];
          if (c.r) f.r = m[3][i][1];
          break;
        }
      });
    });
    // кут Норберга: таблиця з двома числами «Зліва / Справа»
    if (/зліва/i.test(tText) && rows.length === 2 && rows[1].length === 2) {
      var l = numOf(rows[1][0].text), r = numOf(rows[1][1].text);
      if (l != null || r != null) d.hip.norberg = { l: l == null ? '' : l, r: r == null ? '' : r };
    }
  });
  // FCP/OCD/UAP без позначки = «Ні», якщо таблицю заповнено
  ['fcp', 'ocd', 'uap'].forEach(function(k) { var f = d.elbow[k]; if (f) { f.l = f.l || 'Ні'; f.r = f.r || 'Ні'; } });
  var hd = /HD\s*[-–]\s*([A-E])\b/.exec(flat);
  if (hd) d.hip.grade = hd[1];
  var ed = /(0\/1|[0-3])\s*[cс]тупінь\s*ED/i.exec(flat);
  if (ed) d.elbow.grade = ed[1];
  var head = {};
  tables.forEach(function(rows) { rows.forEach(function(r) { r.forEach(function(c) {
    DYS_HEAD.forEach(function(h) { var m = h[1].exec(c.text); if (m && !head[h[0]]) head[h[0]] = m[1].replace(/\s+/g, ' ').trim(); });
  }); }); });
  d.microchip = (head.microchip || '').replace(/\s+/g, '');
  d.pedigree = /\d/.test(head.pedigree || '') ? head.pedigree : '';   // лише префікс «uku.» без номера — порожньо
  d.birthDate = mapDate(head.birthDate || '') || '';
  d.head = head;
  d.joints = { hip: true, elbow: true };
  return d;
}
async function applyImportedDysplasia(file, lines) {
  var buf = await file.arrayBuffer(), xml = await readZipEntry(buf, 'word/document.xml');
  dysState = parseDysplasiaDoc(xml, lines);
  dysState.conclusion = null;
  setFormModality('dysplasia');
  var form = document.getElementById('newStudyForm'), flat = (lines || []).join('\n');
  // значення з бланка переважають загальний розбір протоколу (той, напр., бере «Дата народження» за дату дослідження)
  var put = function(name, val) { if (val && form.elements[name]) form.elements[name].value = val; };

  var h = dysState.head || {};
  delete dysState.head;
  ['owner', 'patientName', 'breed', 'date', 'sex'].forEach(function(k) { if (form.elements[k]) form.elements[k].value = ''; });  // загальний розбір тут помиляється
  put('owner', h.owner);
  put('patientName', h.patientName || dysNameFromFile(file.name));
  put('breed', h.breed ? normalizeBreed(h.breed) : '');
  put('date', mapDate(h.date || ''));
  if (h.sex) put('sex', mapSex(h.sex));
  var doc = /Лікар,?\s+що\s+виконав\s+дослідження\s*:\s*([^\n]*?)(?:\s+Сертифікат|$)/im.exec(flat);
  if (doc && doc[1].trim()) put('doctor', doc[1].trim());
  if (form.elements.species && !form.elements.species.value) form.elements.species.value = 'Собака';
  if (form.elements.age) form.elements.age.value = '';
  dysFillAge();
  renderDysForm();
  var ma = document.getElementById('modAuto');
  if (ma) { ma.hidden = false; ma.textContent = '✓ визначено з протоколу: дисплазія'; }
  return dysState;
}
/* Вік за датою народження на дату обстеження: «2 р 8 міс», «7 міс». */
function ageFromBirth(birth, at) {
  var b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth || ''), a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at || '') || /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDay());
  if (!b || !a) return '';
  var m = (+a[1] - +b[1]) * 12 + (+a[2] - +b[2]) - (+a[3] < +b[3] ? 1 : 0);
  if (m < 0) return '';
  var y = Math.floor(m / 12), mm = m % 12;
  return y ? y + ' р' + (mm ? ' ' + mm + ' міс' : '') : mm + ' міс';
}
function dysFillAge() {
  var form = document.getElementById('newStudyForm');
  if (!form || !dysState || !form.elements.age || form.elements.age.value.trim()) return;
  var a = ageFromBirth(dysState.birthDate, form.elements.date && form.elements.date.value);
  if (a) form.elements.age.value = a;
}
/* «Висновок_по_дисплазії_Rex_of_Something.docx» → «Rex of Something» */
function dysNameFromFile(name) {
  var b = String(name || '').replace(/\.[^.]+$/, '');
  var m = /дисплаз[^_\s]*[_\s]+(.+)$/i.exec(b);
  return m ? m[1].replace(/_+/g, ' ').trim() : '';
}
