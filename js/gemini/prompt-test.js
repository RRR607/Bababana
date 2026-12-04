/* Gemini: 🧪 тест промту, звіт, історія тестів */
'use strict';

/* ── 🧪 Тест промту ─────────────────────────────────────────────────────────
   Бере останні дослідження з протоколом DOCX і збереженими діагнозами, заново надсилає їхні висновки
   в Gemini (минаючи кеш і нічого не змінюючи) і порівнює відповідь з тим, що зберіг лікар. */
function promptTestCandidates() {
  return studies.filter(function(s) {
    return s.protocolFile && !isPdf(s.protocolFile) && (s.pathologies || []).some(function(p) { return p && p.diagnosis; });
  }).sort(function(a, b) {
    var da = a.date || '', db = b.date || '';
    return da !== db ? (da < db ? 1 : -1) : String(b.id).localeCompare(String(a.id), 'uk', { numeric: true });
  });
}
function compareDiagnoses(doctor, ai) {
  var k = function(x) { return String(x || '').trim().toLowerCase(); };
  var d = [], seen = {};
  doctor.forEach(function(x) { if (x && x.diagnosis && !seen[k(x.diagnosis)]) { seen[k(x.diagnosis)] = 1; d.push(x.diagnosis); } });
  var aiNames = ai.map(function(x) { return x.diagnosis; });
  var aiK = aiNames.map(k), dK = d.map(k);
  return { match: d.filter(function(x) { return aiK.indexOf(k(x)) !== -1; }),
           missing: d.filter(function(x) { return aiK.indexOf(k(x)) === -1; }),
           extra: aiNames.filter(function(x) { return dK.indexOf(k(x)) === -1; }) };
}
/* Звіт тесту промту для аналізу: без кличок, власників і ID — лише вид, вік, висновок і діагнози. */
function promptTestReport(rows, tot) {
  var now = new Date(), pad = function(n) { return (n < 10 ? '0' : '') + n; };
  var dx = function(list) {
    return (list || []).length ? list.map(function(x) {
      return '- ' + x.diagnosis + (x.location ? ' | локалізація: ' + x.location : '') + (x.notes ? ' | примітки: ' + x.notes : '');
    }).join('\n') : '- (немає)';
  };
  var prec = tot.ai ? Math.round(100 * tot.match / tot.ai) : 0, rec = tot.doctor ? Math.round(100 * tot.match / tot.doctor) : 0;
  var out = ['# Тест промту Gemini — Журнал КТ',
    '', 'Дата: ' + now.toLocaleString('uk-UA') + ' · версія сайту: ' + ((document.querySelector('script[src*="js/app.js"]') || { getAttribute: function() { return ''; } }).getAttribute('src').split('v=')[1] || '—'),
    'Перевірено: ' + tot.done + ' · повний збіг: ' + tot.exact + ' · знайдено з діагнозів лікаря: ' + rec + '% · зайвого в Gemini: ' + (tot.ai ? 100 - prec : 0) + '%' + (tot.err ? ' · помилок: ' + tot.err : ''),
    'Клички, власники, породи та ID досліджень у файл не потрапляють; дослідження позначені порядковим № (знайти на сайті — пошуком «№ 123»).', ''];
  rows.forEach(function(r, i) {
    out.push('## ' + (r.seq ? '№ ' + r.seq : 'Випадок ' + (i + 1)) + (r.error ? ' — ПОМИЛКА' : r.exact ? ' — збіг' : ' — розбіжність'));
    out.push('Тварина: ' + ([r.species, r.age].filter(Boolean).join(', ') || '—') + (r.model ? ' · модель: ' + r.model : ''));
    if (r.error) { out.push('Помилка: ' + r.error, ''); return; }
    out.push('', '### Висновок (надіслано в Gemini)', '```', r.text, '```');
    out.push('', '### Лікар зберіг', dx(r.doctor));
    out.push('', '### Gemini відповів', dx(r.ai));
    out.push('', '### Порівняння',
      '- збіглося: ' + (r.cmp.match.join('; ') || '—'),
      '- пропустив Gemini: ' + (r.cmp.missing.join('; ') || '—'),
      '- зайве в Gemini: ' + (r.cmp.extra.join('; ') || '—'), '');
  });
  var hist = promptHistoryList().slice(0, 20);
  if (hist.length) {
    out.push('## Історія тестів (останні ' + hist.length + ')', '| Дата | Версія | Промт | Досл. | Повний збіг | Знайдено, % | Зайве, % |', '|---|---|---|---|---|---|---|');
    hist.forEach(function(r) { out.push('| ' + String(r.at).slice(0, 16).replace('T', ' ') + ' | ' + (r.version || '') + ' | ' + (r.prompt || '') + ' | ' + r.n + ' | ' + r.exact + ' | ' + r.recall + ' | ' + r.extra + ' |'); });
    out.push('');
  }
  out.push('Промт цього тесту: ' + geminiPromptId(), '');
  out.push('## Системна інструкція', '```', GEMINI_RULES.trim(), '```', '',
           '## Довідник (' + DIAGNOSIS_LIST.length + ' назв)', DIAGNOSIS_LIST.join('; '), '');
  return { name: 'gemini-test-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + '.md',
           text: out.join('\n') };
}
function downloadTextFile(name, text) {
  var url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  var a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function() { URL.revokeObjectURL(url); }, 4000);
}
/* ── Історія тестів промту ── */
function siteVersion() {
  var el = document.querySelector('script[src*="js/app.js"]');
  return (el && el.getAttribute('src').split('v=')[1]) || '—';
}
function geminiPromptId() {
  try { return window.CTSync && CTSync.protoKey ? CTSync.protoKey(geminiSystemPrompt()).replace(/^#/, '').slice(0, 6) : ''; } catch (e) { return ''; }
}
function promptTestPercents(tot) {
  return { recall: tot.doctor ? Math.round(100 * tot.match / tot.doctor) : 0, extra: tot.ai ? 100 - Math.round(100 * tot.match / tot.ai) : 0 };
}
function promptHistoryList() {
  var h = window.CTSync && CTSync.promptTestHistory ? CTSync.promptTestHistory() : [];
  return h.slice().sort(function(a, b) { return String(b.at).localeCompare(String(a.at)); });
}
function promptHistoryHtml() {
  var h = promptHistoryList().slice(0, 12);
  if (!h.length) return '<p class="ui-hint">Історії ще немає — вона з\'явиться після першого тесту.</p>';
  var delta = function(cur, prev, better) {
    if (prev === undefined || prev === null || cur === prev) return '';
    var up = cur > prev, good = better === 'up' ? up : !up;
    return ' <span class="pt-d ' + (good ? 'good' : 'bad') + '">' + (up ? '▲' : '▼') + Math.abs(cur - prev) + '</span>';
  };
  return '<table class="pt-hist"><thead><tr><th>Дата</th><th>Версія</th><th>Промт</th><th>Досл.</th><th>Повний збіг</th><th>Знайдено</th><th>Зайве</th></tr></thead><tbody>' +
    h.map(function(r, i) {
      var p = h[i + 1], d = new Date(r.at);
      var ex = r.n ? Math.round(100 * r.exact / r.n) : 0, exP = p && p.n ? Math.round(100 * p.exact / p.n) : undefined;
      return '<tr' + (i === 0 ? ' class="last"' : '') + '><td>' + (isNaN(d) ? '—' : d.toLocaleDateString('uk-UA') + ' ' + d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })) + '</td>' +
        '<td>' + escapeHtml(r.version || '—') + '</td><td><code' + (p && p.prompt !== r.prompt ? ' class="changed" title="Промт змінився порівняно з попереднім тестом"' : '') + '>' + escapeHtml(r.prompt || '—') + '</code></td>' +
        '<td>' + r.n + (r.errors ? ' <span class="pt-d bad" title="Помилок">!' + r.errors + '</span>' : '') + '</td>' +
        '<td>' + r.exact + ' з ' + r.n + ' (' + ex + '%)' + delta(ex, exP, 'up') + '</td>' +
        '<td>' + r.recall + '%' + delta(r.recall, p && p.recall, 'up') + '</td>' +
        '<td>' + r.extra + '%' + delta(r.extra, p && p.extra, 'down') + '</td></tr>';
    }).join('') + '</tbody></table>';
}
function openPromptTest() {
  if (!geminiReady()) { openGeminiSettings(); return; }
  var all = promptTestCandidates();
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog pt-dialog';
  ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>🧪 Тест промту Gemini</h3></div><div class="ui-body">' +
    '<p class="ui-msg">Висновки останніх досліджень заново надсилаються в Gemini з поточним промтом (минаючи кеш), а відповідь порівнюється з діагнозами, які зберіг лікар. Дані в журналі й кеші не змінюються.</p>' +
    (all.length
      ? '<label class="field"><span>Скільки досліджень перевірити (є ' + all.length + ')</span><input type="number" id="ptN" min="1" max="' + Math.min(20, all.length) + '" value="' + Math.min(5, all.length) + '"></label>' +
        '<p class="ui-hint">Кожне дослідження — один запит до Gemini з денного ліміту.</p>'
      : '<p class="ui-err">Немає досліджень із протоколом DOCX і збереженими діагнозами — тестувати нема на чому.</p>') +
    '<div id="ptSummary" class="pt-summary" hidden></div><div id="ptOut" class="pt-out"></div>' +
    '<details class="pt-hist-box" open><summary>📈 Історія тестів</summary><div id="ptHist">' + promptHistoryHtml() + '</div></details></div>' +
    '<div class="ms-footer" style="gap:8px;justify-content:flex-end">' +
    (all.length ? '<button type="button" id="ptSave" disabled title="Звіт у файлі .md — без кличок, власників і ID">💾 Зберегти звіт</button>' : '') +
    '<button type="button" class="ui-cancel">Закрити</button>' +
    (all.length ? '<button type="button" class="ui-ok" id="ptRun" style="background:var(--accent);border-color:var(--accent);color:#fff">Запустити</button>' : '') + '</div></div>';
  document.body.appendChild(ov);
  var $ = function(id) { return ov.querySelector('#' + id); };
  var stop = false, running = false;
  var close = function() { stop = true; if (ov.parentNode) ov.parentNode.removeChild(ov); };
  ov.querySelector('.ui-cancel').onclick = close;
  ov.addEventListener('click', function(e) { if (e.target === ov && !running) close(); });
  if (!all.length) return;
  var report = null;
  $('ptSave').onclick = function() {
    if (!report || !report.rows.length) return;
    var f = promptTestReport(report.rows, report.tot);
    downloadTextFile(f.name, f.text);
    notify('Звіт збережено: ' + f.name);
  };
  $('ptRun').onclick = async function() {
    var n = Math.max(1, Math.min(20, all.length, parseInt($('ptN').value, 10) || 1));
    var list = all.slice(0, n), out = $('ptOut'), sum = $('ptSummary');
    running = true; stop = false;
    $('ptRun').disabled = true; $('ptN').disabled = true; out.innerHTML = '';
    var tot = { done: 0, exact: 0, match: 0, doctor: 0, ai: 0, err: 0 };
    report = { rows: [], tot: tot }; $('ptSave').disabled = true;
    var showSum = function() {
      sum.hidden = false;
      var prec = tot.ai ? Math.round(100 * tot.match / tot.ai) : 0, rec = tot.doctor ? Math.round(100 * tot.match / tot.doctor) : 0;
      sum.innerHTML = '<b>Повний збіг: ' + tot.exact + ' з ' + tot.done + '</b>' +
        ' · знайдено з діагнозів лікаря: ' + rec + '% · зайвого в Gemini: ' + (tot.ai ? 100 - prec : 0) + '%' +
        (tot.err ? ' · помилок: ' + tot.err : '') + (tot.done < list.length && !stop ? ' · перевіряю ' + (tot.done + 1) + ' з ' + list.length + '…' : '');
    };
    showSum();
    for (var i = 0; i < list.length && !stop; i++) {
      var st = list[i], row = document.createElement('div');
      row.className = 'pt-row'; row.dataset.id = st.id;
      row.innerHTML = '<div class="pt-id">' + escapeHtml(st.id) + ' <span>' + escapeHtml([st.patientName, st.species].filter(Boolean).join(', ')) + '</span></div><div class="pt-res">…</div>';
      out.appendChild(row);
      var res = row.querySelector('.pt-res');
      var rep = { species: st.species || '', age: st.age || '', seq: st.seq || '' };
      report.rows.push(rep);
      try {
        var got = await window.CTSync.downloadBlob(st);
        var text = extractConclusion(docxLines(await readZipEntry(await got.blob.arrayBuffer(), 'word/document.xml')));
        if (!text) throw new Error('у протоколі немає розділу «Висновок»');
        text = anonymizeConclusion(text, st);
        var items = await geminiDiagnoses(text, null, geminiMeta(st.species, st.age, geminiHistory(st)));
        var c = compareDiagnoses(st.pathologies || [], items);
        var exact = !c.missing.length && !c.extra.length;
        rep.text = text; rep.model = geminiLastModel || ''; rep.ai = items; rep.cmp = c; rep.exact = exact;
        rep.doctor = (st.pathologies || []).filter(function(p) { return p && p.diagnosis; })
          .map(function(p) { return { diagnosis: p.diagnosis, location: p.location || '', notes: p.notes || '' }; });
        tot.done++; tot.match += c.match.length; tot.doctor += c.match.length + c.missing.length; tot.ai += c.match.length + c.extra.length;
        if (exact) tot.exact++;
        row.classList.add(exact ? 'ok' : 'diff');
        res.innerHTML = (exact ? '<span class="pt-ok">✓ збігається</span> ' : '') +
          c.match.map(function(x) { return '<span class="pt-m">' + escapeHtml(x) + '</span>'; }).join('') +
          c.missing.map(function(x) { return '<span class="pt-miss" title="Є в лікаря, Gemini не знайшов">− ' + escapeHtml(x) + '</span>'; }).join('') +
          c.extra.map(function(x) { return '<span class="pt-extra" title="Gemini додав, у лікаря немає">+ ' + escapeHtml(x) + '</span>'; }).join('') +
          '<span class="pt-model">' + escapeHtml(geminiLastModel || '') + '</span>';
      } catch (e) {
        tot.done++; tot.err++;
        row.classList.add('err');
        rep.error = String(e && e.message || e);
        res.textContent = 'Помилка: ' + (e && e.message || e);
        if (e && (e.kind === 'quota' || e.kind === 'key' || e.kind === 'billing')) stop = true;
      }
      showSum();
      $('ptSave').disabled = false;
    }
    running = false;
    if (tot.done > tot.err && window.CTSync && CTSync.promptTestSave) {
      var models = report.rows.map(function(r) { return r.model; }).filter(Boolean).filter(function(m, i, a) { return a.indexOf(m) === i; });
      var pp = promptTestPercents(tot);
      CTSync.promptTestSave({ version: siteVersion(), prompt: geminiPromptId(), models: models.join(', '), n: tot.done, exact: tot.exact,
                              recall: pp.recall, extra: pp.extra, errors: tot.err });
      var hb = $('ptHist'); if (hb) hb.innerHTML = promptHistoryHtml();
    }
    if (ov.parentNode) { $('ptRun').disabled = false; $('ptN').disabled = false; $('ptRun').textContent = 'Запустити ще раз'; }
    updateGeminiBtn && updateGeminiBtn();
  };
}
