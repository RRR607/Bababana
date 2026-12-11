/* Швидкі тести формату запису (без браузера): node tests/unit_schema.js */
'use strict';
const S = require('../js/model/schema.js');
let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } }
const clone = (o) => JSON.parse(JSON.stringify(o));

// найстаріший формат
let a = { id: ' 2393 ', date: '09.12.2026', bodyPart: 'Таз', conclusion: null, weight: 32.5, withContrast: 'true' };
let n = S.normalizeStudy(a);
check('0 → 2: bodyPart → bodyParts, висновок, файл, дата, ID, вага текстом, контраст', JSON.stringify(a) === JSON.stringify({
  id: '2393', date: '2026-12-09', conclusion: '', weight: '32.5', withContrast: true, bodyParts: ['Таз'], protocolFile: null, pathologies: [], uid: 'id:2393', schema: 2 }), a);
check('звіт про зміни', ['bodyPart → bodyParts', 'conclusion', 'id', 'weight', 'date', 'pathologies', 'withContrast'].every(t => n.includes(t)), n);
const once = clone(a);
check('ідемпотентно: повторно нічого не змінює', S.normalizeStudy(a).length === 0 && JSON.stringify(a) === JSON.stringify(once));

// сучасний запис не змінюється (окрім позначки версії)
let b = { id: 'RG-0002', date: '2026-12-02', modality: 'xray', bodyParts: ['Таз'], pathologies: [{ diagnosis: 'Отит' }], conclusion: 'Норма', protocolFile: null, withContrast: false };
let b0 = clone(b);
check('сучасний запис: лише uid і schema', JSON.stringify(S.normalizeStudy(b)) === '["uid"]' && JSON.stringify(Object.assign({}, b0, { uid: 'id:RG-0002', schema: 2 })) === JSON.stringify(b), b);
check('uid: наявний не змінюється, новий — «u-…» і різний', (() => { const x = { id: 'A', uid: 'u-1' }; S.normalizeStudy(x); const u1 = S.newStudyUid(), u2 = S.newStudyUid(); return x.uid === 'u-1' && /^u-/.test(u1) && u1 !== u2; })());

// зламаний запис поточної версії (напр. ручна правка в Google)
let c = { id: 'CT-1', schema: 2, bodyParts: ['Груди', '', null, ' Таз '], pathologies: [null, { diagnosis: 'X' }, 'сміття'], modality: 'ct', conclusion: '', protocolFile: 'abc' };
S.normalizeStudy(c);
check('поточна версія: прибрано порожні ділянки й діагнози, КТ → \'\', файл → null',
  JSON.stringify(c.bodyParts) === '["Груди","Таз"]' && c.pathologies.length === 1 && c.modality === '' && c.protocolFile === null, c);

// новіша версія — не чіпаємо
let d = { id: 'X', schema: 99, bodyPart: 'Таз', futureField: { a: 1 } }, d0 = clone(d);
check('запис з новішої версії сайту не змінюється', S.normalizeStudy(d).length === 0 && JSON.stringify(d) === JSON.stringify(d0));

// невідомі поля зберігаються
let e = { id: 'CT-5', bodyParts: [], customNote: 'лишити', linkedTo: 'k', notSame: ['z'] };
S.normalizeStudy(e);
check('невідомі й службові поля не видаляються', e.customNote === 'лишити' && e.linkedTo === 'k' && e.notSame[0] === 'z');

// дати
check('дати: 9/1/2026, ISO, порожня', S.normStudyDate('9/1/2026') === '2026-01-09' && S.normStudyDate('2026-12-01') === '2026-12-01' && S.normStudyDate('') === '');

// список
const r = S.normalizeStudies([clone(once), { id: 'Y', bodyPart: 'Шия' }, null]);
check('normalizeStudies: рахує змінені й причини', r.changed === 1 && r.notes['bodyPart → bodyParts'] === 1, r);

console.log(`${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
