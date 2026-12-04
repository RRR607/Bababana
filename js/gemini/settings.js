/* Gemini: вікно налаштувань */
'use strict';

function openGeminiSettings() {
  var c = geminiCfg();
  var ov = document.createElement('div');
  ov.className = 'dx-overlay ui-dialog';
  ov.innerHTML = '<div class="dx-modal" role="dialog" aria-modal="true"><div class="dx-head"><h3>✨ Gemini — діагнози з протоколу</h3></div><div class="ui-body">' +
    '<p class="ui-msg">Коли ви додаєте протокол DOCX, сайт бере з нього заключення (або опис знахідок), надсилає в Gemini і додає знайдені діагнози до дослідження. Дані власника в Gemini не надсилаються.</p>' +
    '<label class="field"><span>API-ключ Gemini</span><input type="password" id="gmKey" autocomplete="off" placeholder="AIza…"></label>' +
    '<p class="ui-hint">Ключ можна створити безкоштовно в Google AI Studio: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>. Зберігається лише в цьому браузері.</p>' +
    '<label class="field"><span>Модель</span><select id="gmModel"></select></label>' +
    '<p class="ui-hint" id="gmChain"></p>' +
    '<label style="display:flex;gap:8px;align-items:center;font-size:14px;margin-top:6px"><input type="checkbox" id="gmAuto" style="width:17px;height:17px;min-height:0"> Аналізувати заключення автоматично при додаванні протоколу</label>' +
    '<p class="ui-err" hidden></p><p class="ui-hint" id="gmOk" hidden></p></div>' +
    '<div class="ms-footer" style="flex-wrap:wrap;gap:8px"><span>' + (c.key ? '<button type="button" class="danger" id="gmDel">Видалити ключ</button>' : '') + '</span><span style="display:flex;flex-wrap:wrap;gap:8px;margin-left:auto">' +
    '<button type="button" id="gmLearnExport" title="Рішення лікаря щодо пропозицій Gemini — у файл .md для аналізу">📄 Навчання в MD</button>' +
    '<button type="button" id="gmPromptTest" title="Порівняти відповіді Gemini з діагнозами лікаря на останніх дослідженнях">🧪 Тест промту</button>' +
    '<button type="button" id="gmTest">Перевірити</button><button type="button" class="ui-cancel">Скасувати</button>' +
    '<button type="button" class="ui-ok" style="background:var(--accent);border-color:var(--accent);color:#fff">Зберегти</button></span></div></div>';
  document.body.appendChild(ov);
  var $ = function(id) { return ov.querySelector('#' + id); };
  $('gmKey').value = c.key; $('gmAuto').checked = c.auto !== false;
  var fillModels = function(sel) {
    var st = geminiState(), now = Date.now();
    var opts = ['<option value="auto">Авто — сама обирає й перемикає (рекомендовано)</option>'];
    st.models.forEach(function(n) { opts.push('<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + (st.cool[n] > now ? ' — відпочиває' : '') + '</option>'); });
    if (sel && sel !== 'auto' && st.models.indexOf(sel) === -1) opts.push('<option value="' + escapeHtml(sel) + '">' + escapeHtml(sel) + '</option>');
    $('gmModel').innerHTML = opts.join('');
    $('gmModel').value = sel || 'auto';
    var chainTxt = st.models.slice(0, GEMINI_MAX_TRIES).map(function(n) {
      return n + (n === st.lastOk ? ' ✓' : '') + (st.cool[n] > now ? ' (відпочиває до ' + new Date(st.cool[n]).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }) + ')' : '');
    });
    $('gmChain').textContent = chainTxt.length ? 'Порядок у режимі «Авто»: ' + chainTxt.join(' → ') + (st.fetchedAt ? '. Список оновлено ' + new Date(st.fetchedAt).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '.' : '')
                                         : 'Список моделей завантажиться автоматично під час «Перевірити» або першого аналізу.';
  };
  fillModels(c.model);
  var err = ov.querySelector('.ui-err'), ok = $('gmOk');
  var show = function(e, m) { err.hidden = !e; err.textContent = e || ''; ok.hidden = !m; ok.textContent = m || ''; };
  var read = function() { return { key: $('gmKey').value.trim(), model: $('gmModel').value || 'auto', auto: $('gmAuto').checked }; };
  var close = function() { if (ov.parentNode) ov.parentNode.removeChild(ov); };
  ov.querySelector('.ui-cancel').onclick = close;
  $('gmLearnExport').onclick = function() { exportLearningMd(); };
  $('gmPromptTest').onclick = function() {
    var n = read();
    if (!n.key) { show('Спершу вставте API-ключ і натисніть «Зберегти».'); return; }
    if (n.key !== geminiCfg().key || n.model !== geminiCfg().model) { if (n.key !== geminiCfg().key) saveGeminiState({}); setGeminiCfg(n); }
    close(); openPromptTest();
  };
  if ($('gmDel')) $('gmDel').onclick = function() { setGeminiCfg(null); close(); notify('Ключ Gemini видалено з браузера'); };
  $('gmTest').onclick = async function() {
    var n = read(); if (!n.key) { show('Вставте API-ключ.'); return; }
    var old = geminiCfg(); setGeminiCfg(n); show(null, 'Перевіряю…');
    try {
      if (old.key !== n.key) saveGeminiState({});                 // новий ключ — новий список і ліміти
      var list = await refreshGeminiModels(true);
      fillModels(n.model);
      show(null, '✓ Ключ працює. Знайдено моделей Flash: ' + list.length + '. Перша в черзі: ' + (list[0] || '—') + '.');
    } catch (e) { show('Не вдалося: ' + e.message); }
    setGeminiCfg(old.key ? old : null);
  };
  ov.querySelector('.ui-ok').onclick = function() {
    var n = read();
    if (!n.key) { show('Вставте API-ключ або натисніть «Скасувати».'); return; }
    if (n.key !== geminiCfg().key) saveGeminiState({});
    setGeminiCfg(n); close(); notify('Gemini налаштовано');
  };
  ov.addEventListener('click', function(e) { if (e.target === ov) close(); });
}
