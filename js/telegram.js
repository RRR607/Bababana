/* 📨 Telegram: файл протоколу (PDF) — в один заданий чат. Після «Додати дослідження» з протоколом — вікно «Надіслати? Так / Ні»;
   у деталях — кнопка «📨 Надіслати в Telegram».
   Прикріплення чи заміна файлу в деталях у Telegram не надсилаються.
   Без сервера: сайт сам звертається до Telegram Bot API (sendDocument). Ключ бота й ID чату зберігаються
   лише в цьому браузері (на кожному комп'ютері вводяться один раз). Надсилає той комп'ютер, де файл прикріпили.
   Якщо зв'язку немає — дослідження стає в чергу й надсилається, щойно з'явиться інтернет. */
'use strict';

var TG_KEY = CT_KEYS.telegram, TG_QUEUE_KEY = CT_KEYS.telegramQueue;
var TG_BASE = window.CT_TG_BASE || 'https://api.telegram.org';
function tgCfg() {
  try { return Object.assign({ token: '', chatId: '', chatTitle: '', auto: true }, JSON.parse(localStorage.getItem(TG_KEY) || '{}')); }
  catch (e) { return { token: '', chatId: '', chatTitle: '', auto: true }; }
}
function setTgCfg(c) { try { if (c) localStorage.setItem(TG_KEY, JSON.stringify(c)); else localStorage.removeItem(TG_KEY); } catch (e) {} }
function tgReady() { var c = tgCfg(); return !!(c.token && c.chatId); }
function tgQueue() { try { return JSON.parse(localStorage.getItem(TG_QUEUE_KEY) || '[]') || []; } catch (e) { return []; } }
function setTgQueue(q) { try { localStorage.setItem(TG_QUEUE_KEY, JSON.stringify(q)); } catch (e) {} }

async function tgApi(method, body, token) {
  var c = tgCfg(), r, txt = '';
  // без параметрів (getMe, getUpdates) — GET: порожній multipart Telegram відхиляє з «HTTP 400»
  try { r = await fetch(TG_BASE + '/bot' + String(token || c.token).trim() + '/' + method, body ? { method: 'POST', body: body } : { method: 'GET' }); }
  catch (e) { var ne = new Error('немає зв\'язку з Telegram'); ne.network = true; throw ne; }
  var j = null;
  try { txt = await r.text(); j = JSON.parse(txt); } catch (e) {}
  if (!j || !j.ok) {
    var d = (j && j.description) || ('HTTP ' + r.status + (txt ? ': ' + txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : ''));
    if (r.status === 401 || r.status === 404) d = 'невірний ключ бота (перевірте, що скопійовано весь токен від @BotFather)';
    else if (/chat not found/i.test(d)) d = 'чат не знайдено — перевірте ID чату (для груп він починається з «-», часто «-100…») і що бот доданий у чат';
    else if (/bot was kicked|not a member|have no rights|not enough rights/i.test(d)) d = 'бота немає в чаті або він не має права писати';
    else if (/chat_id is empty|invalid chat_id|chat_id/i.test(d)) d = 'неправильний ID чату: ' + d;
    else if (r.status === 409) d = 'у бота ввімкнено webhook — «Знайти чат» не працює; вкажіть ID чату вручну або вимкніть webhook';
    var er = new Error(d); er.network = r.status >= 500 || r.status === 429; throw er;
  }
  return j.result;
}
/* ID чату: прибрати пробіли; t.me/назва → @назва. Числовий ID лишається як є («-100…» для груп і каналів). */
function normChatId(v) {
  v = String(v || '').replace(/\s+/g, '');
  var m = /^(?:https?:\/\/)?t(?:elegram)?\.me\/([A-Za-z0-9_]{4,})\/?$/.exec(v);
  if (m) return '@' + m[1];
  return v;
}
function tgCaption(st) {
  // у підписі — лише кличка й ПІБ власника (решта — у самому файлі протоколу)
  return [st.patientName ? 'Кличка: ' + st.patientName : '', st.owner ? 'Власник: ' + st.owner : ''].filter(Boolean).join('\n').slice(0, 1000);
}
/* Надіслати файл протоколу дослідження в чат. file — File/Blob (якщо немає — береться з журналу / Диска). */
async function tgSendStudy(st, file, opts) {
  opts = opts || {};
  var c = tgCfg();
  if (!c.token || !c.chatId) throw new Error('Telegram не налаштовано');
  if (!st || !st.protocolFile) throw new Error('у дослідження немає файлу протоколу');
  var blob = file, name = st.protocolFile.name;
  if (/\.pdf$/i.test(name)) {
    if (!blob) { var got = await CTServices.files.download(st); blob = got.blob; }
  } else {
    // DOCX → PDF через Google Диск (у чат іде PDF)
    blob = await CTServices.files.toPdf(st, blob || null);
    name = name.replace(/\.(docx?|rtf|odt)$/i, '') + '.pdf';
  }
  if (blob.size > 50 * 1024 * 1024) throw new Error('файл більший за 50 МБ — Telegram-бот такий не надішле');
  var fd = new FormData();
  fd.append('chat_id', c.chatId);
  fd.append('document', blob, name);
  fd.append('caption', tgCaption(st));
  await tgApi('sendDocument', fd);
  st.tgSent = { at: new Date().toISOString(), file: name, n: tgCount(st) + 1 };
  setTgQueue(tgQueue().filter(function(x) { return x.id !== st.id; }));
  saveStudies();
  if (typeof renderStudiesTable === 'function') renderStudiesTable();
  return true;
}
/* Скільки разів протокол надіслано в Telegram (старі записи без лічильника — 1). */
function tgCount(st) { return st && st.tgSent ? (+st.tgSent.n || 1) : 0; }
function tgTimes(n) { return pluralN(n, 'раз', 'рази', 'разів'); }
/* Автоматично після прикріплення файлу. Помилка зв'язку → у чергу; інша помилка → повідомлення. */
/* Немає входу в Google, а PDF потрібен: повідомлення з кнопкою «🔑 Увійти в Google».
   Повертає true, якщо вхід виконано (тоді можна одразу повторити дію). */
async function pdfLoginPrompt(what, noGoogle) {
  if (noGoogle) {
    var r0 = await uiDialog({ title: '🔑 Потрібен Google', message: 'Щоб ' + what + ', протокол треба перетворити на PDF через Google Диск, а Google ще не підключено до журналу.',
      okText: '⚙️ Налаштувати Google', cancelText: 'Пізніше' });
    if (r0 && r0.ok) CTServices.auth.setup();
    return false;
  }
  var r = await uiDialog({ title: '🔑 Потрібен вхід у Google',
    message: 'Щоб ' + what + ', протокол треба перетворити на PDF через ваш Google Диск, а вхід у Google зараз не виконано.',
    okText: '🔑 Увійти в Google', cancelText: 'Пізніше' });
  if (!r || !r.ok) return false;
  try { await CTServices.auth.signIn(); notify('✓ Вхід у Google виконано.'); return true; }
  catch (e) {
    if (/не налаштовано/i.test(e.message || '')) {
      if (await uiConfirm('Google ще не підключено до журналу. Відкрити налаштування Google?', 'Налаштувати Google')) CTServices.auth.setup();
    } else uiAlert('Не вдалося увійти в Google: ' + e.message);
    return false;
  }
}

/* Після «Додати дослідження»: вікно «Надіслати протокол у Telegram?» — «📨 Надіслати» / «Ні». */
async function tgAuto(st, file, replaced) {
  var c = tgCfg();
  if (!c.auto || !c.token || !c.chatId || !st) return;
  var r = await uiDialog({ title: '📨 Надіслати в Telegram?',
    message: 'Надіслати протокол ' + st.id + (st.patientName ? ' (' + st.patientName + ')' : '') + ' у форматі PDF у Telegram' +
             (c.chatTitle ? ' — чат «' + c.chatTitle + '»' : '') + '?',
    okText: '📨 Надіслати', cancelText: 'Ні' });
  if (!r || !r.ok) { notify('Протокол ' + st.id + ' у Telegram не надсилався. Надіслати можна пізніше кнопкою в деталях.'); return; }
  tgSendStudy(st, file, { replaced: replaced }).then(function(res) {
    notify(res === 'queued' ? '📨 Протокол ' + st.id + ' передано серверу — він надішле його в Telegram.'
      : '📨 Протокол ' + st.id + ' надіслано в Telegram' + (c.chatTitle ? ' («' + c.chatTitle + '»)' : '') + '.');
    if (currentStudy() === st) updateTgUI();
  }).catch(async function(e) {
    if (e.needLogin) {
      setTgQueue(tgQueue().filter(function(x) { return x.id !== st.id; }).concat([{ id: st.id, replaced: !!replaced }]));
      if (currentStudy() === st) updateTgUI();
      if (await pdfLoginPrompt('надіслати протокол ' + st.id + ' у Telegram', e.noGoogle)) tgFlushQueue();
      else notify('📨 Протокол ' + st.id + ' чекає в черзі — надішлеться після входу в Google.');
      return;
    }
    if (e.network || e.retry) {
      setTgQueue(tgQueue().filter(function(x) { return x.id !== st.id; }).concat([{ id: st.id, replaced: !!replaced }]));
      notify(e.retry ? '📨 ' + e.message[0].toUpperCase() + e.message.slice(1) + ' — протокол ' + st.id + ' надішлеться пізніше.'
                     : '📨 Немає зв\'язку з Telegram — протокол ' + st.id + ' надішлеться, щойно з\'явиться інтернет.');
    } else uiAlert('Не вдалося надіслати протокол ' + st.id + ' в Telegram: ' + e.message);
    if (currentStudy() === st) updateTgUI();
  });
}
var tgFlushing = false;
async function tgFlushQueue() {
  if (tgFlushing || !tgReady() || !navigator.onLine) return;
  var q = tgQueue();
  if (!q.length) return;
  tgFlushing = true;
  try {
    for (var i = 0; i < q.length; i++) {
      var st = findStudyById(q[i].id);
      if (!st || !st.protocolFile) { setTgQueue(tgQueue().filter(function(x) { return x.id !== q[i].id; })); continue; }
      try {
        await tgSendStudy(st, null, { replaced: q[i].replaced });
        setTgQueue(tgQueue().filter(function(x) { return x.id !== st.id; }));
        notify('📨 Протокол ' + st.id + ' надіслано в Telegram (з черги).');
      } catch (e) { if (e.network || e.retry) break; setTgQueue(tgQueue().filter(function(x) { return x.id !== st.id; })); }
    }
  } finally { tgFlushing = false; if (currentStudy()) updateTgUI(); }
}
/* Рядок стану й кнопка «📨 Надіслати в Telegram» у блоці «Заключення» деталей. */
function updateTgUI() {
  var st = currentStudy(), info = document.getElementById('tgInfo'), btn = document.getElementById('tgSendBtn');
  var show = !!(tgReady() && st && st.protocolFile);
  if (btn) { btn.classList.toggle('hidden', !show); btn.textContent = st && st.tgSent ? '📨 Надіслати в Telegram ще раз' : '📨 Надіслати в Telegram'; }
  if (!info) return;
  var queued = !!st && tgQueue().some(function(x) { return x.id === st.id; });
  if (!st || !st.protocolFile || (!st.tgSent && !queued)) { setHtml(info, ''); return; }
  setHtml(info, queued ? html`<span class="tg-wait">📨 У черзі на надсилання в Telegram (немає зв'язку або входу в Google)</span>`
    : html`<span class="tg-ok">📨 Надіслано в Telegram ${new Date(st.tgSent.at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}${st.tgSent.file && st.tgSent.file.replace(/\.[^.]+$/, '') !== String(st.protocolFile.name).replace(/\.[^.]+$/, '') ? ' (попередній файл)' : ''}${tgCount(st) > 1 ? ' · усього ' + tgTimes(tgCount(st)) : ''}</span>`);
}
/* Ручне надсилання з деталей. */
async function tgSendCurrent() {
  var st = currentStudy(), btn = document.getElementById('tgSendBtn');
  if (!st) return;
  if (st.tgSent && !(await uiConfirm('Протокол ' + st.id + ' уже надсилався в Telegram. Надіслати ще раз?', 'Надіслати'))) return;
  if (btn) { btn.disabled = true; btn.textContent = '📨 Надсилаю…'; }
  try { var res = await tgSendStudy(st, null, {}); notify(res === 'queued' ? '📨 Протокол ' + st.id + ' передано серверу — він надішле його в Telegram.' : '📨 Протокол ' + st.id + ' надіслано в Telegram.'); }
  catch (e) {
    if (e.needLogin) {
      if (await pdfLoginPrompt('надіслати протокол ' + st.id + ' у Telegram', e.noGoogle)) {
        try { await tgSendStudy(st, null, {}); notify('📨 Протокол ' + st.id + ' надіслано в Telegram.'); }
        catch (e2) { uiAlert('Не вдалося надіслати в Telegram: ' + e2.message); }
      }
    } else uiAlert('Не вдалося надіслати в Telegram: ' + e.message);
  }
  finally { if (btn) btn.disabled = false; updateTgUI(); }
}

/* ── Налаштування ── */
function openTelegramSettings() {
  var c = tgCfg();
  var m = uiModal({ title: '📨 Telegram', cls: 'tg-dialog', backdrop: false,
    body: html`<p class="ui-msg">Після натискання «Додати дослідження» з прикріпленим протоколом сайт запитує, чи надіслати протокол <b>у форматі PDF</b> в один заданий чат Telegram (DOCX перетворюється на PDF через ваш Google Диск, тож потрібен вхід у Google). Файли, прикріплені чи замінені пізніше в деталях, автоматично не надсилаються — для них є кнопка «📨 Надіслати в Telegram» у деталях.</p>
    <ol class="tg-steps"><li>У Telegram відкрийте <b>@BotFather</b> → <code>/newbot</code> → скопіюйте ключ (токен) бота.</li>
    <li>Додайте бота в потрібний чат і надішліть там <code>/start</code> (у групах бот бачить лише команди) — або напишіть боту в особисті.</li>
    <li>Вставте ключ нижче й натисніть «🔎 Знайти чат».</li></ol>
    <label class="field"><span>Ключ бота (токен)</span><input type="password" id="tgToken" autocomplete="off" placeholder="123456789:AA…" value="${c.token}"></label>
    <div class="tg-row"><label class="field"><span>ID чату</span><input type="text" id="tgChat" autocomplete="off" placeholder="напр. -1001234567890 або @назва_каналу" value="${c.chatId}"></label><button type="button" id="tgFind">🔎 Знайти чат</button></div>
    <div id="tgMsg" class="ui-hint"></div><div id="tgChats" class="tg-chats"></div>
    <label class="tg-check"><input type="checkbox" id="tgAuto"${c.auto ? raw(' checked') : ''}> Після «Додати дослідження» питати, чи надіслати протокол</label>
    <p class="ui-hint">Ключ і чат зберігаються лише в цьому браузері. На іншому комп'ютері введіть їх так само — тоді й звідти протоколи надсилатимуться.</p>`,
    footer: html`${c.token ? html`<button type="button" id="tgDel" class="danger push-left">Вимкнути</button>` : html`<span></span>`}<span class="btn-row"><button type="button" id="tgTest">✉️ Надіслати тест</button><button type="button" class="ui-cancel">Скасувати</button><button type="button" class="ui-ok" id="tgSave">Зберегти</button></span>` });
  var ov = m.root;
  var $ = function(id) { return ov.querySelector('#' + id); };
  var msg = function(t, bad) { setHtml($('tgMsg'), t instanceof SafeHtml ? t : html`${t}`); $('tgMsg').className = bad ? 'ui-err' : 'ui-hint'; };   // t — текст або html`…`
  var read = function() {
    $('tgChat').value = normChatId($('tgChat').value);
    return { token: $('tgToken').value.trim(), chatId: $('tgChat').value, chatTitle: $('tgChat').dataset.title || (c.chatId === $('tgChat').value.trim() ? c.chatTitle : ''),
             auto: $('tgAuto').checked };
  };
  var close = function() { m.close(); };
  $('tgFind').onclick = async function() {
    var tok = $('tgToken').value.trim();
    if (!tok) { msg('Спершу вставте ключ бота.', true); return; }
    msg('Шукаю чати…');
    try {
      var me = await tgApi('getMe', null, tok);
      var ups = await tgApi('getUpdates', null, tok), seen = {}, list = [];
      ups.forEach(function(u) {
        var m = u.message || u.channel_post || u.edited_message || u.my_chat_member || u.edited_channel_post, ch = m && m.chat;
        if (!ch || seen[ch.id]) return;
        seen[ch.id] = 1;
        list.push({ id: String(ch.id), title: ch.title || [ch.first_name, ch.last_name].filter(Boolean).join(' ') || ch.username || String(ch.id), type: ch.type });
      });
      if (!list.length) { msg(html`Бот <b>@${me.username || ''}</b> знайдений, але повідомлень ще не бачив. Надішліть у потрібному чаті <code>/start@${me.username || ''}</code> (або видаліть і знову додайте бота в чат) і натисніть «Знайти чат» ще раз.`); setHtml($('tgChats'), ''); return; }
      msg(html`Бот <b>@${me.username || ''}</b>. Оберіть чат:`);
      setHtml($('tgChats'), html`${list.map(function(x) {
        return html`<button type="button" class="tg-chat" data-id="${x.id}" data-title="${x.title}">${x.type === 'private' ? '👤 ' : x.type === 'channel' ? '📢 ' : '👥 '}${x.title} <small>${x.id}</small></button>`;
      })}`);
    } catch (e) { msg('Помилка: ' + e.message, true); }
  };
  $('tgChats').onclick = function(e) {
    var b = e.target.closest('.tg-chat');
    if (!b) return;
    $('tgChat').value = b.dataset.id; $('tgChat').dataset.title = b.dataset.title;
    ov.querySelectorAll('.tg-chat').forEach(function(x) { x.classList.toggle('on', x === b); });
  };
  $('tgTest').onclick = async function() {
    var n = read();
    if (!n.token || !n.chatId) { msg('Вкажіть ключ бота і ID чату.', true); return; }
    msg('Надсилаю…');
    try {
      var fd = new FormData(); fd.append('chat_id', n.chatId); fd.append('text', '✅ Журнал КТ підключено: сюди надходитимуть файли протоколів.');
      await tgApi('sendMessage', fd, n.token);
      msg('✓ Тестове повідомлення надіслано — перевірте чат.');
    } catch (e) { msg('Помилка: ' + e.message, true); }
  };
  $('tgSave').onclick = function() {
    var n = read();
    if (!n.token || !n.chatId) { msg('Вкажіть ключ бота і ID чату.', true); return; }
    setTgCfg(n); close(); updateTgBtn(); if (currentStudy()) updateTgUI();
    notify('Telegram налаштовано' + (n.auto ? ': після «Додати дослідження» сайт запитає, чи надіслати протокол.' : ' (надсилати можна кнопкою в деталях).'));
    tgFlushQueue();
  };
  if ($('tgDel')) $('tgDel').onclick = function() { setTgCfg(null); setTgQueue([]); close(); updateTgBtn(); if (currentStudy()) updateTgUI(); notify('Telegram вимкнено.'); };
}
function updateTgBtn() {
  var b = document.getElementById('telegramBtn');
  if (b) { b.classList.toggle('on', tgReady()); b.title = tgReady() ? 'Telegram підключено' + (tgCfg().chatTitle ? ': «' + tgCfg().chatTitle + '»' : '') : 'Налаштувати надсилання протоколів у Telegram'; }
}
/* ── Журнал на власному сервері: бот працює на сервері ──
   Ключ бота й чат налаштовує адміністратор (зберігаються на сервері, у браузер ключ не потрапляє).
   Браузер лише просить «надіслати дослідження» — сервер сам робить PDF, надсилає, повторює без зв'язку
   й ставить позначку «надіслано» (вона приходить синхронізацією). Тутешня черга — лише якщо немає зв'язку з сервером. */
if (window.CT_BACKEND === 'server') (function() {
  var srv = { configured: false, auto: true, chat_title: '', queue: [] }, watching = {};
  var api = function(m, p, b) { return window.CTServer.api(m, p, b); };
  function refresh() {
    if (!window.CTServer || !window.CTServer.user()) return Promise.resolve(srv);   // до входу не питаємо (інакше вискакувало б вікно входу)
    return api('GET', '/api/telegram').then(function(r) { srv = r || srv; updateTgBtn(); if (currentStudy()) updateTgUI(); return srv; }, function() { return srv; });
  }
  function item(st) { var k = st && window.CTServer.keyOf(st); return srv.queue.filter(function(x) { return x.key === k; })[0]; }
  tgReady = function() { return !!srv.configured; };
  tgCfg = function() { return srv.configured ? { token: 'server', chatId: 'server', chatTitle: srv.chat_title || '', auto: srv.auto !== false } : { token: '', chatId: '', chatTitle: '', auto: true }; };
  tgSendStudy = async function(st) {
    if (!st || !st.protocolFile || !st.protocolFile.sha256) throw new Error('у дослідження немає файлу протоколу на сервері');
    var key = window.CTServer.keyOf(st);
    try { await api('POST', '/api/telegram/send', { key: key, sha256: st.protocolFile.sha256 }); }
    catch (e) { if (e.status === 0) e.network = true; throw e; }   // без зв'язку з сервером — у тутешню чергу (tgAuto)
    setTgQueue(tgQueue().filter(function(x) { return x.id !== st.id; }));
    await refresh();
    watch(st);
    return 'queued';
  };
  /* Стежимо, доки сервер не надішле: «не вдалося» — показати причину. */
  function watch(st) {
    var key = window.CTServer.keyOf(st), started = Date.now();
    if (watching[key]) return;
    watching[key] = 1;
    (function tick() {
      setTimeout(function() {
        refresh().then(function() {
          var q = item(st);
          if (q && (q.status === 'queued' || q.status === 'sending') && Date.now() - started < 600000) return tick();
          delete watching[key];
          if (q && q.status === 'failed') uiAlert('Не вдалося надіслати протокол ' + st.id + ' в Telegram: ' + (q.last_error || 'помилка') + '.\nНадіслати знову можна кнопкою в деталях.');
        });
      }, 3000);
    })();
  }
  /* Тутешня черга (не було зв'язку з сервером) → на сервер. Стара черга з часів надсилання з браузера — теж. */
  tgFlushQueue = async function() {
    var q = tgQueue();
    if (!q.length || !srv.configured || !navigator.onLine) return;
    for (var i = 0; i < q.length; i++) {
      var st = findStudyById(q[i].id);
      try { if (st && st.protocolFile) await tgSendStudy(st); else setTgQueue(tgQueue().filter(function(x) { return x.id !== q[i].id; })); }
      catch (e) { if (e.network) break; setTgQueue(tgQueue().filter(function(x) { return x.id !== q[i].id; })); }
    }
  };
  updateTgUI = function() {
    var st = currentStudy(), info = document.getElementById('tgInfo'), btn = document.getElementById('tgSendBtn');
    var show = !!(tgReady() && st && st.protocolFile);
    var q = st && item(st), local = !!st && tgQueue().some(function(x) { return x.id === st.id; });
    var busy = q && (q.status === 'queued' || q.status === 'sending');
    if (btn) { btn.classList.toggle('hidden', !show); btn.textContent = st && st.tgSent ? '📨 Надіслати в Telegram ще раз' : '📨 Надіслати в Telegram'; }
    if (!info) return;
    if (!st || !st.protocolFile) { setHtml(info, ''); return; }
    if (busy || local) setHtml(info, html`<span class="tg-wait">📨 У черзі на надсилання в Telegram${local ? ' (немає зв\'язку з сервером)' : q.last_error ? ' — ' + q.last_error : ''}</span>`);
    else if (q && q.status === 'failed' && !(st.tgSent && st.tgSent.at > q.created_at)) setHtml(info, html`<span class="tg-wait">⚠️ Не надіслано в Telegram: ${q.last_error || 'помилка'}</span>`);
    else if (st.tgSent) setHtml(info, html`<span class="tg-ok">📨 Надіслано в Telegram ${new Date(st.tgSent.at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}${tgCount(st) > 1 ? ' · усього ' + tgTimes(tgCount(st)) : ''}</span>`);
    else setHtml(info, '');
  };
  /* Налаштування — лише адміністратор; ключ бота зберігається на сервері. */
  openTelegramSettings = async function() {
    var u = window.CTServer && window.CTServer.user();
    if (!u || u.role !== 'admin') { uiAlert('Telegram налаштовує адміністратор сервера: увійдіть як адміністратор і відкрийте ☰ → 📨 Telegram.' + (srv.configured ? '\nЗараз протоколи надсилаються в чат «' + (srv.chat_title || '…') + '».' : '')); return; }
    var c; try { c = await api('GET', '/api/admin/telegram'); } catch (e) { uiAlert('Не вдалося відкрити налаштування Telegram: ' + e.message); return; }
    var old = (function() { try { return JSON.parse(localStorage.getItem(TG_KEY) || '{}') || {}; } catch (e) { return {}; } })();
    var carry = !c.token_set && old.token;   // ключ, що досі жив у цьому браузері, — перенести на сервер
    var m = uiModal({ title: '📨 Telegram', cls: 'tg-dialog', backdrop: false,
      body: html`<p class="ui-msg">Протоколи надсилає <b>сервер</b>: у форматі PDF, в один чат. Після «Додати дослідження» журнал питає, чи надіслати; у деталях — кнопка «📨 Надіслати в Telegram». Без інтернету сервер повторює сам.</p>
      <ol class="tg-steps"><li>У Telegram відкрийте <b>@BotFather</b> → <code>/newbot</code> → скопіюйте ключ (токен) бота.</li>
      <li>Додайте бота в потрібний чат і надішліть там <code>/start</code> — або напишіть боту в особисті.</li>
      <li>Вставте ключ нижче й натисніть «🔎 Знайти чат».</li></ol>
      ${carry ? html`<p class="ui-hint">Ключ і чат підставлено з цього браузера — після «Зберегти» вони зберігатимуться на сервері.</p>` : ''}
      <label class="field"><span>Ключ бота (токен)</span><input type="password" id="tgToken" autocomplete="off" placeholder="${c.token_set ? 'збережено на сервері — залиште порожнім, щоб не змінювати' : '123456789:AA…'}" value="${carry ? old.token : ''}"></label>
      <div class="tg-row"><label class="field"><span>ID чату</span><input type="text" id="tgChat" autocomplete="off" placeholder="напр. -1001234567890 або @назва_каналу" value="${c.chat_id || (carry ? old.chatId || '' : '')}"></label><button type="button" id="tgFind">🔎 Знайти чат</button></div>
      <div id="tgMsg" class="ui-hint"></div><div id="tgChats" class="tg-chats"></div>
      <label class="tg-check"><input type="checkbox" id="tgAuto"${c.auto !== false ? raw(' checked') : ''}> Після «Додати дослідження» питати, чи надіслати протокол</label>
      <p class="ui-hint">Ключ бота зберігається лише на сервері й у браузери не передається. Налаштування діють для всіх комп'ютерів.</p>`,
      footer: html`${c.token_set ? html`<button type="button" id="tgDel" class="danger push-left">Вимкнути</button>` : html`<span></span>`}<span class="btn-row"><button type="button" id="tgTest">✉️ Надіслати тест</button><button type="button" class="ui-cancel">Скасувати</button><button type="button" class="ui-ok" id="tgSave">Зберегти</button></span>` });
    var ov = m.root, $ = function(id) { return ov.querySelector('#' + id); };
    var title = c.chat_title || (carry ? old.chatTitle || '' : '');
    var msg = function(t, bad) { setHtml($('tgMsg'), t instanceof SafeHtml ? t : html`${t}`); $('tgMsg').className = bad ? 'ui-err' : 'ui-hint'; };
    var read = function() { $('tgChat').value = normChatId($('tgChat').value); return { token: $('tgToken').value.trim(), chat_id: $('tgChat').value, chat_title: title, auto: $('tgAuto').checked }; };
    $('tgChat').addEventListener('input', function() { title = ''; });
    $('tgFind').onclick = async function() {
      msg('Шукаю чати…');
      try {
        var r = await api('POST', '/api/admin/telegram/find', { token: $('tgToken').value.trim() });
        if (!r.chats.length) { msg(html`Бот <b>@${r.bot || ''}</b> знайдений, але повідомлень ще не бачив. Надішліть у потрібному чаті <code>/start@${r.bot || ''}</code> і натисніть «Знайти чат» ще раз.`); setHtml($('tgChats'), ''); return; }
        msg(html`Бот <b>@${r.bot || ''}</b>. Оберіть чат:`);
        setHtml($('tgChats'), html`${r.chats.map(function(x) { return html`<button type="button" class="tg-chat" data-id="${x.id}" data-title="${x.title}">${x.type === 'private' ? '👤 ' : x.type === 'channel' ? '📢 ' : '👥 '}${x.title} <small>${x.id}</small></button>`; })}`);
      } catch (e) { msg(e.message, true); }
    };
    $('tgChats').onclick = function(e) {
      var b = e.target.closest('.tg-chat'); if (!b) return;
      $('tgChat').value = b.dataset.id; title = b.dataset.title;
      ov.querySelectorAll('.tg-chat').forEach(function(x) { x.classList.toggle('on', x === b); });
    };
    $('tgTest').onclick = async function() {
      var n = read(); if (!n.chat_id) { msg('Вкажіть ID чату.', true); return; }
      msg('Надсилаю…');
      try { await api('POST', '/api/admin/telegram/test', { token: n.token, chat_id: n.chat_id }); msg('✓ Тестове повідомлення надіслано — перевірте чат.'); }
      catch (e) { msg(e.message, true); }
    };
    $('tgSave').onclick = async function() {
      try { await api('PUT', '/api/admin/telegram', read()); }
      catch (e) { msg(e.message, true); return; }
      setTgCfg(null);   // ключ більше не тримаємо в браузері
      m.close(); await refresh(); notify('Telegram налаштовано на сервері — для всіх комп\'ютерів.'); tgFlushQueue();
    };
    if ($('tgDel')) $('tgDel').onclick = async function() {
      try { await api('PUT', '/api/admin/telegram', { clear: true }); } catch (e) { msg(e.message, true); return; }
      m.close(); await refresh(); notify('Telegram вимкнено.');
    };
  };
  document.addEventListener('DOMContentLoaded', function() {
    setTimeout(function() { refresh().then(tgFlushQueue); }, 3000);
    setInterval(refresh, 300000);
  });
})();

document.addEventListener('DOMContentLoaded', function() {
  var b = document.getElementById('telegramBtn');
  if (b) b.addEventListener('click', openTelegramSettings);
  var sb = document.getElementById('tgSendBtn');
  if (sb) sb.addEventListener('click', tgSendCurrent);
  updateTgBtn();
  window.addEventListener('online', tgFlushQueue);
  setInterval(tgFlushQueue, 120000);
  setTimeout(tgFlushQueue, 4000);
});
