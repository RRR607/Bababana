/* Шар services/ без браузера: node tests/unit_services.js — постачальник підключається й підміняється без змін у решті сайту. */
'use strict';
const S = require('../js/services/index.js');
let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } }
(async () => {
  check('без постачальника: необов\'язкове — «порожнє»', S.journal.unsaved() === 0 && S.journal.account() === null && S.shared.protoKey('x') === ''
    && Array.isArray(S.shared.learnLog()) && S.pins.list().length === 0 && S.pins.dirty() === false);
  let err = ''; try { S.files.store('CT-1', {}); } catch (e) { err = e.message; }
  check('без постачальника: обов\'язкове — зрозуміла помилка', /не завантажено.*files\.store/.test(err), err);
  check('has() — нічого немає', !S.has('files') && !S.has('shared', 'protoKey'));
  const calls = [];
  S.provide('server', { files: { store: async (id) => { calls.push(id); return { name: 'p.docx', id }; }, download: async () => ({ blob: 'B', name: 'p.docx' }) },
                        journal: { unsaved: () => 3 } });
  check('постачальник «server» підключено', S.backend() === 'server' && S.has('files', 'store') && !S.has('files', 'toPdf'));
  const meta = await S.files.store('CT-7', {});
  check('виклик іде до постачальника', meta.id === 'CT-7' && calls[0] === 'CT-7' && S.journal.unsaved() === 3);
  S.provide('server', { files: { toPdf: async () => 'PDF' } });
  check('доповнення розділу не губить інших функцій', (await S.files.toPdf()) === 'PDF' && (await S.files.download()).name === 'p.docx');
  console.log(`${ok}/${ok + fail}`);
  process.exit(fail ? 1 : 0);
})();
