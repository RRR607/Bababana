/* Налаштування сайту в цьому браузері (localStorage) — усі ключі в одному місці.
   Раніше назви були різні (vetCTJournal…, ctjournal_…, ctGoogle…); тепер — «ct.<назва>».
   Під час першого запуску нової версії старі значення переносяться автоматично.
   Великі дані (дослідження, кеші) — не тут, а в IndexedDB (js/store.js). */
'use strict';

var CT_KEYS = {
  password: 'ct.password',              // пароль на видалення (хеш)
  dicts: 'ct.dicts',                    // довідники: свої ділянки/діагнози/породи, перейменування, прибрані
  dictSync: 'ct.dicts.sync',            // знімок останньої синхронізації довідників
  draftStudy: 'ct.draft.study',         // чернетка форми дослідження
  draftDx: 'ct.draft.dx',               // чернетка обраних діагнозів
  sort: 'ct.table.sort',                // сортування таблиці
  cols: 'ct.table.cols',                // приховані колонки
  idgapIgnore: 'ct.idgaps.ignore',      // «не пропуск»
  tableModality: 'ct.table.modality',     // перемикач КТ / Рентген / Усі над таблицею
  versionOk: 'ct.version.ok',           // версія, для якої вже перевірено цілісність файлів
  seqMax: 'ct.seq.max',                 // найбільший порядковий номер (для Gemini)
  stats: 'ct.stats',                    // період і стан статистики
  device: 'ct.device',                  // назва комп'ютера в журналі змін
  googleClient: 'ct.google.client',     // Client ID (і secret для постійного входу)
  googleToken: 'ct.google.token',
  googleRefresh: 'ct.google.refresh',
  googleSkip: 'ct.google.skip',
  gemini: 'ct.gemini',                  // ключ, модель, автоаналіз
  geminiModels: 'ct.gemini.models',
  geminiUsage: 'ct.gemini.usage',
  telegram: 'ct.telegram',              // токен бота, чат
  telegramQueue: 'ct.telegram.queue',
  schedule: 'ct.schedule',              // адреса графіка
  scheduleCols: 'ct.schedule.cols',
  schedulePass: 'ct.schedule.pass',
  scheduleRules: 'ct.schedule.rules',
  colors: 'ct.colors'                   // кольори груп і полів (js/colors.js)
};
var CT_LEGACY_KEYS = {
  password: 'vetCTJournalPassword', dicts: 'vetCTJournalCustomOptions', dictSync: 'ctDictSync',
  draftStudy: 'vetCTJournalStudyDraft', draftDx: 'vetCTJournalDraftDiagnoses', sort: 'vetCTJournalSort',
  cols: 'ctjournal_cols', idgapIgnore: 'ctjournal_idgap_ignore', seqMax: 'ctjournal_seq_max', stats: 'ctjournal_stats',
  device: 'ctDeviceName', googleClient: 'ctGoogleClient', googleToken: 'ctGoogleToken', googleRefresh: 'ctGoogleRefresh',
  googleSkip: 'ctGoogleSkip', gemini: 'ctGemini', geminiModels: 'ctGeminiModels', geminiUsage: 'ctGeminiUsage',
  telegram: 'ctTelegram', telegramQueue: 'ctTelegramQueue', schedule: 'ctSchedule', scheduleCols: 'ctScheduleCols',
  schedulePass: 'ctSchedulePass', scheduleRules: 'ctScheduleRules'
};
(function migrate() {
  try {
    Object.keys(CT_LEGACY_KEYS).forEach(function(n) {
      var old = CT_LEGACY_KEYS[n], v = localStorage.getItem(old);
      if (v === null) return;
      if (localStorage.getItem(CT_KEYS[n]) === null) localStorage.setItem(CT_KEYS[n], v);
      localStorage.removeItem(old);
    });
  } catch (e) {}
})();

var CTSettings = {
  key: function(n) { return CT_KEYS[n] || n; },
  get: function(n, def) { try { var v = localStorage.getItem(CTSettings.key(n)); return v === null ? (def === undefined ? null : def) : v; } catch (e) { return def === undefined ? null : def; } },
  set: function(n, v) { try { if (v === null || v === undefined) localStorage.removeItem(CTSettings.key(n)); else localStorage.setItem(CTSettings.key(n), String(v)); } catch (e) {} },
  remove: function(n) { try { localStorage.removeItem(CTSettings.key(n)); } catch (e) {} },
  getJson: function(n, def) { try { var v = JSON.parse(localStorage.getItem(CTSettings.key(n)) || 'null'); return v === null ? def : v; } catch (e) { return def; } },
  setJson: function(n, v) { try { if (v === null || v === undefined) localStorage.removeItem(CTSettings.key(n)); else localStorage.setItem(CTSettings.key(n), JSON.stringify(v)); } catch (e) {} }
};
