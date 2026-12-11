/* 🔌 Шар services/ — єдиний вхід до всього, що лежить поза браузером: збереження журналу, файли протоколів, вхід,
   спільні дані Gemini (кеш відповідей, ліміти, навчання). Решта сайту викликає лише CTServices.* і не знає,
   хто саме це робить. Зараз постачальник — Google (js/sync/ui.js реєструє його через CTServices.provide('google', …));
   для власного сервера на Raspberry Pi достатньо зареєструвати інший постачальник з тими самими функціями.

   Розділи й функції постачальника:
     journal: changed()            журнал змінено локально — позначити записи «незбереженими»
              save()                синхронізувати зараз
              unsaved()             скільки змін ще не збережено
              account()             { email } — хто увійшов (або null)
     files:   store(uid, blob)      зберегти файл протоколу дослідження (за його uid) → метадані для study.protocolFile
              download(study)       → { blob, name } — оригінал (Google Документ — як DOCX)
              toPdf(study, blob?)   → Blob PDF
              open(study)           відкрити у вкладці (необов'язково; без нього — docUrl Google)
              state(protocolFile)   'ready' | 'pending' | 'error' | 'google' (необов'язково)
     auth:    signIn()              увійти (може відкрити вікно входу)
              setup()               відкрити налаштування підключення
     shared:  geminiEvent(ev), geminiQuota(day), protoKey(text), protoGet(key), protoPut(rec), protoRefresh(),
              learnEvents(list), learnLog(), promptTestSave(rec), promptTestHistory()
     settings: changed(key)         змінено спільне налаштування (напр. пароль) — синхронізувати
     dicts:    changed()             змінено довідники (ділянки, діагнози, перейменування)
     pins:     list(), set(list), dirty(), configured(), sync(interactive)   закріплені працівники графіка
   Постачальники: 'google' (js/sync/*, сайт на GitHub Pages) і 'server' (js/server/client.js, сайт з Raspberry Pi).
   Обов'язкові (files, auth, journal.save) без постачальника кидають помилку; необов'язкові повертають «порожнє». */
'use strict';

var CTServices = (function () {
  var impl = {}, backendName = '';
  function fnOf(area, fn) { var a = impl[area]; return a && typeof a[fn] === 'function' ? a[fn] : null; }
  function required(area, fn) {
    return function () {
      var f = fnOf(area, fn);
      if (!f) throw new Error('модуль синхронізації не завантажено (' + area + '.' + fn + ')');
      return f.apply(null, arguments);
    };
  }
  function optional(area, fn, empty) {
    return function () { var f = fnOf(area, fn); return f ? f.apply(null, arguments) : (typeof empty === 'function' ? empty() : empty); };
  }
  return {
    provide: function (name, parts) {
      backendName = name;
      // функції додаються до розділу (не замінюють його цілком): постачальника можна збирати з кількох файлів,
      // а тест — підмінити одну функцію
      Object.keys(parts || {}).forEach(function (k) { impl[k] = Object.assign({}, impl[k] || {}, parts[k]); });
    },
    backend: function () { return backendName; },
    has: function (area, fn) { return !!(fn ? fnOf(area, fn) : impl[area]); },
    journal: {
      changed: optional('journal', 'changed'),
      save: required('journal', 'save'),
      unsaved: optional('journal', 'unsaved', 0),
      account: optional('journal', 'account', null)
    },
    files: {
      store: required('files', 'store'),
      download: required('files', 'download'),
      toPdf: required('files', 'toPdf'),
      open: optional('files', 'open', null),
      state: optional('files', 'state', '')
    },
    auth: {
      signIn: required('auth', 'signIn'),
      setup: required('auth', 'setup')
    },
    shared: {
      geminiEvent: optional('shared', 'geminiEvent'),
      geminiQuota: optional('shared', 'geminiQuota', null),
      protoKey: optional('shared', 'protoKey', ''),
      protoGet: optional('shared', 'protoGet', null),
      protoPut: optional('shared', 'protoPut'),
      protoRefresh: optional('shared', 'protoRefresh', function () { return Promise.resolve(); }),
      learnEvents: optional('shared', 'learnEvents'),
      learnLog: optional('shared', 'learnLog', function () { return []; }),
      promptTestSave: optional('shared', 'promptTestSave'),
      promptTestHistory: optional('shared', 'promptTestHistory', function () { return []; })
    },
    settings: { changed: optional('settings', 'changed') },
    dicts: { changed: optional('dicts', 'changed') },
    pins: {
      list: optional('pins', 'list', function () { return []; }),
      set: optional('pins', 'set'),
      dirty: optional('pins', 'dirty', false),
      configured: optional('pins', 'configured', false),
      sync: optional('pins', 'sync', function () { return Promise.resolve(null); })
    }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CTServices;
