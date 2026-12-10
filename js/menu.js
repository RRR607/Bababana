/* ☰ Меню в шапці: сервіси (Gemini, Telegram, Google), пароль, експорт діагнозів, оновлення сторінки.
   Пункти — ті самі кнопки, що раніше стояли в шапці (ті самі id й обробники), лише зібрані в меню. */
'use strict';
(function() {
  function el(id) { return document.getElementById(id); }
  function isOpen() { var m = el('appMenu'); return m && !m.hidden; }
  function refresh() {
    var g = el('ctGoogleBtn'), s = g && g.querySelector('.am-s');
    if (s) {
      var st = window.CTSync && CTSync.state ? CTSync.state() : null, email = st && st.meta && st.meta.email;
      var has = false; try { has = !!localStorage.getItem(CT_KEYS.googleClient); } catch (e) {}
      s.textContent = !has ? 'не налаштовано' : (email || 'підключено');
      s.classList.toggle('ok', has);
    }
    var gm = el('geminiBtn');
    if (gm && !gm.querySelector('.gm-count')) gm.insertAdjacentHTML('beforeend', '<span class="am-s">не налаштовано</span>');
    var t = el('telegramBtn');
    if (t) {
      var ts = t.querySelector('.am-s');
      if (!ts) { ts = document.createElement('span'); ts.className = 'am-s'; t.appendChild(ts); }
      var on = t.classList.contains('on');
      ts.textContent = on ? '● підключено' : 'не налаштовано'; ts.classList.toggle('ok', on);
    }
  }
  function open() {
    var m = el('appMenu'), b = el('appMenuBtn');
    if (typeof updateGeminiBtn === 'function') updateGeminiBtn();
    if (typeof updateIdGapsMenu === 'function') updateIdGapsMenu();
    refresh();
    m.hidden = false; b.setAttribute('aria-expanded', 'true'); b.classList.add('on');
    var first = m.querySelector('.am-item'); if (first) first.focus({ preventScroll: true });
  }
  function close() {
    var m = el('appMenu'), b = el('appMenuBtn');
    if (!m || m.hidden) return;
    m.hidden = true; b.setAttribute('aria-expanded', 'false'); b.classList.remove('on');
  }
  window.closeAppMenu = close;
  document.addEventListener('DOMContentLoaded', function() {
    var b = el('appMenuBtn'), m = el('appMenu');
    if (!b || !m) return;
    b.addEventListener('click', function(e) { e.stopPropagation(); if (isOpen()) close(); else open(); });
    // пункт спрацював (його власний обробник уже виконався) — меню ховаємо
    m.addEventListener('click', function(e) { if (e.target.closest('.am-item')) setTimeout(close, 0); });
    document.addEventListener('mousedown', function(e) { if (isOpen() && !m.contains(e.target) && !b.contains(e.target)) close(); });
    document.addEventListener('keydown', function(e) {
      if (!isOpen()) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); b.focus(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        var items = [].slice.call(m.querySelectorAll('.am-item')), i = items.indexOf(document.activeElement);
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      }
    });
    var dx = el('menuDxExport');
    if (dx) dx.addEventListener('click', function() { if (typeof exportDiagnosesMd === 'function') exportDiagnosesMd(); });
  });
})();
