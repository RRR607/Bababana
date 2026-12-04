/* Gemini: кеш, навчання, аналіз протоколу, перегляд відповіді */
'use strict';

function addPathologiesToStudy(st, items, model, key) {
  if (!st.pathologies) st.pathologies = [];
  if (key) st.aiKey = key;
  var aiAt = new Date().toISOString(), aiModel = model || geminiLastModel || 'gemini';
  var n = 0;
  items.forEach(function(it) {
    if (st.pathologies.some(function(p) { return p.diagnosis === it.diagnosis && (p.location || '') === (it.location || ''); })) return;
    st.pathologies.push({ id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5), shortId: 'D-' + (st.pathologies.length + 1),
                          diagnosis: it.diagnosis, location: it.location || '', notes: it.notes || '',
                          source: 'gemini', aiModel: aiModel, aiAt: aiAt });
    n++;
  });
  return n;
}
function aiBannerHtml() {
  if (!pendingAi) return '';
  var h = '<div style="flex-basis:100%">';
  if (pendingAi.status === 'loading') h += '<span class="ai-status">✨ ' + escapeHtml(pendingAi.note || 'Gemini аналізує висновок…') + '</span>';
  else if (pendingAi.status === 'skip') h += '<span class="ai-status">✨ У протоколі немає розділу «Висновок» — у Gemini нічого не надсилалось, діагнози додайте вручну.</span>';
  else if (pendingAi.status === 'error') h += '<span class="ai-status err">✨ Gemini: ' + escapeHtml(pendingAi.error) + '</span> <button type="button" class="small" id="aiRetry">Повторити</button>';
  else if (!pendingAi.items.length) h += '<span class="ai-status">✨ Gemini не знайшов діагнозів у висновку.</span>';
  else {
    h += '<span class="ai-status">' + (pendingAi.cached
           ? '♻️ Діагнози з кешу протоколів (' + escapeHtml(cacheSourceText(pendingAi.cached)) + ') — без запиту до Gemini. Додадуться разом із дослідженням (зайве приберіть ✕):'
           : '✨ Діагнози від Gemini' + (pendingAi.model ? ' (' + escapeHtml(pendingAi.model) + ')' : '') + ' додадуться разом із дослідженням (зайве приберіть ✕):') +
         (pendingAi.cached ? ' <button type="button" class="small" id="aiFresh">Запитати Gemini заново</button>' : '') + '</span><div class="ai-chips">' +
      pendingAi.items.map(function(it, i) {
        return '<span class="ai-chip" title="' + escapeHtml([it.location, it.notes].filter(Boolean).join(' · ')) + '">' + escapeHtml(it.diagnosis) +
          (it.location ? ' <small>· ' + escapeHtml(it.location) + '</small>' : '') +
          '<button type="button" data-ai-drop="' + i + '" aria-label="Прибрати">✕</button></span>';
      }).join('') + '</div>';
  }
  if (pendingAi.text) h += sentDetailsHtml(pendingAi.text, pendingAi.meta, pendingAi.status === 'done' && pendingAi.cached);
  return h + '</div>';
}
/* «Що надіслано в Gemini» — для перевірки: вид, вік і текст висновку, більше нічого. */
function sentDetailsHtml(text, meta, cached) {
  var ml = geminiMetaLine(meta);
  return '<details class="ai-sent"><summary>' + (cached ? 'Висновок, за яким знайдено в кеші (у Gemini нічого не надсилалось)' : 'Що надіслано в Gemini') + '</summary>' +
    (ml ? '<div class="ai-sent-meta">' + escapeHtml(ml.charAt(0).toUpperCase() + ml.slice(1)) + '</div>' : '') +
    ((meta && meta.history || []).length && !cached ? '<div class="ai-sent-meta">Попередні дослідження:<br>' + meta.history.map(escapeHtml).join('<br>') + '</div>' : '') +
    '<pre class="ai-src">' + escapeHtml(text) + '</pre></details>';
}
/* ── Кеш протоколів ─────────────────────────────────────────────────────────
   Спершу шукаємо висновок в аркуші «Кеш протоколів» (дочитавши нові рядки з Google), і лише якщо
   його там немає — питаємо Gemini, а відповідь записуємо в кеш. force = true — минаючи кеш. */
function protoCacheAvailable() { return !!(window.CTSync && CTSync.protoKey); }
async function diagnosesWithCache(text, meta, num, onNote, force) {
  var key = protoCacheAvailable() ? CTSync.protoKey(text) : '';
  if (key && !force) {
    if (onNote) onNote('Шукаю протокол у кеші таблиці…');
    await CTSync.protoCacheRefresh();
    var hit = CTSync.protoCacheGet(key);
    if (hit) {
      var items = normalizeAiItems(hit.items);
      return { items: items, key: key, cached: hit, model: hit.model || '' };
    }
  }
  if (onNote) onNote('Gemini аналізує висновок…');
  var got = await geminiDiagnoses(text, onNote, meta);
  var model = geminiLastModel;
  if (key) CTSync.protoCachePut({ key: key, num: num || '', source: 'Gemini', model: model, items: got });
  return { items: got, key: key, cached: null, model: model };
}
function sameDiagnoses(a, b) {
  var k = function(list) { return (list || []).map(function(x) { return (x.diagnosis + '|' + (x.location || '')).toLowerCase(); }).sort().join('\n'); };
  return k(a) === k(b);
}
/* Лікар змінив запропоноване — у кеш іде його варіант («Лікар»), він і діятиме для цього протоколу. */
/* ── Навчання: що лікар зробив із пропозицією Gemini ────────────────────────
   Пишеться лише для пропозицій від Gemini (свіжих або з кешу «Gemini»), не для збережених рішень лікаря. */
function learnAvailable() { return !!(window.CTSync && CTSync.learnEvents); }
function learnBase(st, key, model, meta) {
  return { num: st && st.seq || '', species: (meta && meta.species) || (st && st.species) || '', age: (meta && meta.age) || (st && st.age) || '',
           model: model || '', key: key || '' };
}
function learnReview(st, r, text, meta, proposed, chosen, existing) {
  if (!learnAvailable() || !r || !r.key) return;
  if (r.cached && /^Лікар/.test(r.cached.source || '')) return;
  var k = function(x) { return String(x || '').trim().toLowerCase(); };
  var ch = (chosen || []).map(function(x) { return k(x.diagnosis); });
  var ex = (existing || []).map(function(x) { return k(x.diagnosis); });
  var base = learnBase(st, r.key, r.model || (r.cached && r.cached.model), meta);
  var evs = (proposed || []).map(function(it) {
    var ev = ch.indexOf(k(it.diagnosis)) !== -1 ? 'прийнято' : ex.indexOf(k(it.diagnosis)) !== -1 ? 'вже було' : 'відхилено';
    return Object.assign({}, base, { event: ev, diagnosis: it.diagnosis, location: it.location || '' });
  });
  if (evs.length) evs[0].text = text || '';
  CTSync.learnEvents(evs);
}
/* Пізніші дії лікаря в дослідженні, діагнози якого пропонував Gemini. */
function learnLater(st, event, p) {
  if (!learnAvailable() || !st || !st.aiKey || !p) return;
  CTSync.learnEvents([Object.assign(learnBase(st, st.aiKey, p.aiModel || '', null),
    { event: event, diagnosis: p.diagnosis, location: p.location || '' })]);
}
window.learnLater = learnLater;
function rememberDoctorChoice(key, num, model, original, final) {
  if (!key || !protoCacheAvailable() || sameDiagnoses(original, final)) return;
  CTSync.protoCachePut({ key: key, num: num || '', source: 'Лікар', model: model || '', items: final });
}
function cacheSourceText(hit) {
  if (!hit) return '';
  var d = hit.at ? new Date(hit.at) : null;
  return (/^Лікар/.test(hit.source || '') ? 'Лікар' : 'Gemini' + (hit.model ? ' · ' + hit.model : '')) +
         (d && !isNaN(d) ? ', ' + d.toLocaleDateString('uk-UA') : '') + (hit.num ? ', № ' + hit.num : '');
}
function runPendingAi(text, meta, force, num) {
  var job = { status: 'loading', items: [], text: text, meta: meta || {}, num: num || '', targetId: (pendingAi && pendingAi.targetId) || null };
  pendingAi = job;
  if (pendingProtocolFile) setPendingProtocol(pendingProtocolFile);
  return diagnosesWithCache(text, job.meta, job.num, function(note) {
    job.note = note;
    if (pendingAi === job && pendingProtocolFile) setPendingProtocol(pendingProtocolFile);
  }, force).then(function(r) {
    job.status = 'done'; job.items = r.items; job.model = r.model; job.key = r.key; job.cached = r.cached;
    job.original = r.items.slice();
  },
                                    function(e) { job.status = 'error'; job.error = e.message; })
    .then(function() {
      if (job.targetId) { // дослідження вже створено, поки Gemini думав
        var st = studies.filter(function(x) { return x.id === job.targetId; })[0];
        if (st && job.status === 'done' && job.items.length) {
          var n = addPathologiesToStudy(st, job.items, job.model, job.key); saveStudies(); renderStudiesTable(); renderDetail();
          notify('Gemini: додано діагнозів до ' + st.id + ': ' + n);
        } else if (job.status === 'error') uiAlert('Gemini не зміг визначити діагнози для ' + job.targetId + ': ' + job.error + '\nДодайте їх вручну.');
      } else if (pendingAi === job && pendingProtocolFile) setPendingProtocol(pendingProtocolFile);
    });
}
/* Файл прикріплено в деталях наявного дослідження → показуємо знайдені діагнози на підтвердження. */
/* manual = true — запуск кнопкою «✨ Діагнози з протоколу»: тоді пояснюємо, чому нічого не сталося. */
async function analyzeFileForStudy(file, studyId, manual, force) {
  var text;
  try { text = extractConclusion(docxLines(await readZipEntry(await file.arrayBuffer(), 'word/document.xml'))); }
  catch (e) { if (manual) uiAlert('Не вдалося прочитати протокол: ' + e.message); return; }
  if (!text) {
    if (manual) uiAlert('У протоколі не знайдено розділу «Висновок» — у Gemini нічого не надсилалось.');
    else notify('У протоколі немає розділу «Висновок» — Gemini не викликався.');
    return;
  }
  var st0 = studies.filter(function(x) { return x.id === studyId; })[0];
  var meta = geminiMeta(st0 && st0.species, st0 && st0.age, geminiHistory(st0));
  var num = st0 && st0.seq || '';
  text = anonymizeConclusion(text, st0);
  var r;
  try { r = await diagnosesWithCache(text, meta, num, function(n) { notify('✨ ' + n); }, force); }
  catch (e) { uiAlert('Gemini: ' + e.message); return; }
  var items = r.items;
  var st = studies.filter(function(x) { return x.id === studyId; })[0];
  if (!st) return;
  if (!items.length) { (manual ? uiAlert : notify)('Gemini не знайшов діагнозів у висновку.'); return; }
  var res = await reviewAiDiagnoses(items, st.id, text, st.pathologies || [], meta, r);
  if (res === 'fresh') return analyzeFileForStudy(file, studyId, manual, true);
  if (!res) return;
  rememberDoctorChoice(r.key, num, r.model, items, res.kept);
  learnReview(st, r, text, meta, items, res.chosen, st.pathologies || []);
  var chosen = res.chosen;
  if (!chosen.length) return;
  var n = addPathologiesToStudy(st, chosen, r.model, r.key);
  saveStudies(); renderStudiesTable(); renderDetail();
  notify('Додано діагнозів до ' + st.id + ': ' + n + '. Щоб відправити в Google — «💾 Зберегти».');
}
/* Повторний аналіз кнопкою: протокол береться з цього браузера (ще не вивантажений) або з Google Диска. */
var reanalyzing = false;
async function reanalyzeProtocol() {
  var st = currentStudy();
  if (!st || !st.protocolFile || reanalyzing) return;
  if (!geminiReady()) { openGeminiSettings(); return; }
  if (isPdf(st.protocolFile)) { uiAlert('Дані з PDF не зчитуються — прикріпіть протокол у форматі DOCX.'); return; }
  var btn = document.getElementById('reanalyzeProtocolBtn');
  reanalyzing = true;
  if (btn) { btn.disabled = true; btn.textContent = '✨ Аналізую…'; }
  try {
    var got = await window.CTSync.downloadBlob(st);       // для Google Документа — експорт у DOCX
    await analyzeFileForStudy(got.blob, st.id, true);
  } catch (e) {
    uiAlert('Не вдалося отримати протокол: ' + (e && e.message || e));
  } finally {
    reanalyzing = false;
    if (btn) { btn.disabled = false; btn.textContent = '✨ Діагнози з протоколу'; }
  }
}
/* Повертає { chosen: що додати, kept: що лікар визнав правильним (для кешу) } або 'fresh' / null. */
function reviewAiDiagnoses(items, sid, text, existing, meta, r) {
  var cached = r && r.cached;
  return new Promise(function(resolve) {
    var ov = document.createElement('div');
    ov.className = 'dx-overlay ui-dialog';
    ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>✨ Діагнози з заключення · ' + escapeHtml(sid) + '</h3></div>' +
      '<div class="ui-body"><p class="ui-msg" style="margin-bottom:8px">' + (cached
        ? '♻️ З кешу протоколів (' + escapeHtml(cacheSourceText(cached)) + ') — без запиту до Gemini. Зніміть позначки з зайвого:'
        : 'Gemini (' + escapeHtml((r && r.model) || geminiLastModel || '') + ') знайшов у протоколі. Зніміть позначки з зайвого:') + '</p><div class="ai-review">' +
      items.map(function(it, i) {
        var dup = (existing || []).some(function(p) { return String(p.diagnosis || '').toLowerCase() === it.diagnosis.toLowerCase(); });
        return '<label' + (dup ? ' class="dup"' : '') + '><input type="checkbox"' + (dup ? '' : ' checked') + ' data-i="' + i + '"><span><strong>' + escapeHtml(it.diagnosis) + '</strong>' +
          (dup ? ' <em class="dup-tag">уже є в дослідженні</em>' : '') +
          '<small>' + escapeHtml([it.location, it.notes].filter(Boolean).join(' · ') || '—') + '</small></span></label>';
      }).join('') + '</div>' + sentDetailsHtml(text, meta, cached) + '</div>' +
      '<div class="ms-footer"><span>' + (cached ? '<button type="button" class="ai-fresh">Запитати Gemini заново</button>' : '') + '</span><span><button type="button" class="ui-cancel">Скасувати</button><button type="button" class="ui-ok" style="background:var(--accent);border-color:var(--accent);color:#fff">Додати обрані</button></span></div></div>';
    document.body.appendChild(ov);
    var close = function(v) { if (ov.parentNode) ov.parentNode.removeChild(ov); resolve(v); };
    ov.querySelector('.ui-cancel').onclick = function() { close(null); };
    var fresh = ov.querySelector('.ai-fresh');
    if (fresh) fresh.onclick = function() { close('fresh'); };
    ov.querySelector('.ui-ok').onclick = function() {
      var inputs = Array.prototype.slice.call(ov.querySelectorAll('.ai-review input'));
      var chosen = [], kept = [];
      inputs.forEach(function(x) {
        var it = items[+x.dataset.i], dup = x.closest('label').classList.contains('dup');
        if (x.checked) chosen.push(it);
        if (x.checked || dup) kept.push(it);   // «уже є» не відмічено, але це не відмова
      });
      close({ chosen: chosen, kept: kept });
    };
    ov.addEventListener('click', function(e) { if (e.target === ov) close(null); });
  });
}
