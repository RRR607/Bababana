/* Gemini: вікно налаштувань */
'use strict';

function openGeminiSettings() {
  var c = geminiCfg();
  var m = uiModal({ title: '✨ Gemini — діагнози з протоколу', backdrop: true,
    body: '<p class="ui-msg">Коли ви додаєте протокол (DOCX або PDF), сайт бере з нього висновок, надсилає в Gemini і додає знайдені діагнози до дослідження. Дані власника в Gemini не надсилаються.</p>' +
      '<label class="field"><span>API-ключ Gemini</span><input type="password" id="gmKey" autocomplete="off" placeholder="AIza…"></label>' +
      '<p class="ui-hint">Ключ можна створити безкоштовно в Google AI Studio: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>. Зберігається лише в цьому браузері.</p>' +
      '<label class="field"><span>Модель</span><select id="gmModel"></select></label>' +
      '<p class="ui-hint" id="gmChain"></p>' +
      '<label class="check-line"><input type="checkbox" id="gmAuto"> Аналізувати висновок автоматично при додаванні протоколу</label>' +
      '<p class="ui-err" hidden></p><p class="ui-hint" id="gmOk" hidden></p>',
    footer: '<span>' + (c.key ? '<button type="button" class="danger" id="gmDel">Видалити ключ</button>' : '') + '</span><span class="btn-row">' +
      '<button type="button" id="gmLearnExport" title="Рішення лікаря щодо пропозицій Gemini — у файл .md для аналізу">📄 Навчання в MD</button>' +
      '<button type="button" id="gmPromptTest" title="Порівняти відповіді Gemini з діагнозами лікаря на останніх дослідженнях">🧪 Тест промту</button>' +
      '<button type="button" id="gmTest">Перевірити</button><button type="button" class="ui-cancel">Скасувати</button>' +
      '<button type="button" class="ui-ok">Зберегти</button></span>' });
  var ov = m.root;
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
  var close = function() { m.close(); };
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
}
