/* Швидкі тести шару model/ без браузера: node tests/unit_model.js */
'use strict';
require('../js/model/env.js'); require('../js/model/schema.js'); require('../js/model/search.js');
require('../js/model/patients.js'); require('../js/model/ids.js');
const M = require('../js/model/stats.js');
let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } }
const ids = (l) => l.map((s) => s.id).join();

const S = [
  { id: 'CT-0001', date: '2026-01-10', patientName: 'Рекс', species: 'Собака', breed: 'Лабрадор', age: '9 р', owner: 'Іваненко Олена', bodyParts: ['Таз'], withContrast: true, pathologies: [{ diagnosis: 'Отит', location: 'ліве вухо' }], conclusion: 'Отит' },
  { id: 'CT-0003', date: '2026-03-01', patientName: 'рекс ', species: 'Собака', owner: 'Іваненко О.', bodyParts: ['Черевна порожнина'], withContrast: false, pathologies: [], conclusion: '' },
  { id: 'RG-0002', date: '2026-02-01', patientName: 'Мурка', species: 'Кіт', owner: 'Петренко', bodyParts: ['Груди'], modality: 'xray', pathologies: [], conclusion: 'Норма' },
  { id: 'CT-0010', date: '', patientName: 'Рекси', species: 'Собака', owner: 'Іваненко', bodyParts: [], pathologies: [], conclusion: '' },
];

// пошук і фільтри
check('пошук: діагноз, місце, дата по-українськи', M.matches(S[0], { query: 'вухо' }) && M.matches(S[0], { query: '10.01.2026' }) && !M.matches(S[1], { query: 'вухо' }));
check('пошук не склеює діагнози', !M.matches({ id: 'x', pathologies: [{ diagnosis: 'аб' }, { diagnosis: 'вг' }] }, { query: 'бв' }));
check('фільтри: вид, тип, контраст, ділянка', ids(S.filter((s) => M.matches(s, { species: 'Собака', contrast: 'with' }))) === 'CT-0001'
  && ids(S.filter((s) => M.matches(s, { modality: 'xray' }))) === 'RG-0002' && ids(S.filter((s) => M.matches(s, { bodyPart: 'Таз' }))) === 'CT-0001');
check('чому не видно: кілька причин', JSON.stringify(M.hiddenBy(S[2], { species: 'Собака', query: 'вухо', modality: 'ct' })) === '["species","modality","query"]');
check('власник і вік — частиною', M.matches(S[0], { owner: 'іваненко', age: '9' }) && !M.matches(S[2], { owner: 'іваненко' }));

// сортування
check('сортування за датою: нові зверху, порожні внизу', ids(M.sortStudies(S, { key: 'date', dir: -1 })) === 'CT-0003,RG-0002,CT-0001,CT-0010');
check('сортування ID — числа по-людськи', ids(M.sortStudies([{ id: 'A-10' }, { id: 'A-9' }, { id: 'A-100' }], { key: 'id', dir: 1 })) === 'A-9,A-10,A-100');
check('сортування за типом: у межах типу — свіжіші', ids(M.sortStudies(S, { key: 'modality', dir: 1 })) === 'CT-0003,CT-0001,CT-0010,RG-0002');
check('без ключа — порядок як є (нова копія)', (() => { const r = M.sortStudies(S, { key: '' }); return r !== S && ids(r) === ids(S); })());
const n1 = M.nextSort({ key: '', dir: 1 }, 'date'), n2 = M.nextSort(n1, 'date'), n3 = M.nextSort(n2, 'date');
check('клік по «Дата»: нові → старі → без сортування', n1.dir === -1 && n2.dir === 1 && n3.key === '');

// пацієнти
check('ключ пацієнта: регістр, пробіли, ініціали власника', M.patientKey(S[0]) === M.patientKey(S[1]) && M.patientKey(S[0]) === 'собака|рекс|іваненко');
const idx = M.buildPatientIndex(S);
check('історія пацієнта — від нових', ids(M.patientHistory(idx, S[0])) === 'CT-0003,CT-0001');
check('«можливо та сама»: Рекси ≈ Рекс', ids(M.patientMaybeSame(idx, S[3])) === 'CT-0003');
const S2 = S.map((s) => Object.assign({}, s)); S2[3].notSame = [M.patientKey(S[0])];
check('після «Ні» більше не пропонується', M.patientMaybeSame(M.buildPatientIndex(S2), S2[3]).length === 0);
check('nearlySame', M.nearlySame('рекс', 'рекси') && M.nearlySame('бім', 'бом') && !M.nearlySame('бім', 'рекс'));
check('dateGap', M.dateGap('2025-03-11', '2026-05-14') === '1 р 2 міс 3 дн' && M.dateGap('2026-01-01', '2026-01-01') === '0 дн' && M.dateGap('2026-02-01', '2026-01-01') === '');

const H = M.patientHistory(idx, S[0]), sum = M.patientSummary(H), items = M.historyItems(H);
check('підсумок історії: під наглядом, типи, контраст', sum.span === '1 міс 19 дн' && sum.byType.ct === 2 && sum.contrast.n === 1 && sum.contrast.of === 2, sum);
check('рядки історії: інтервал і перше', items[0].gap === '1 міс 19 дн' && items[1].first && !items[0].first, items.map((i) => [i.gap, i.first]));
const H2 = [{ id: 'b', date: '2026-02-01', pathologies: [{ diagnosis: 'Отит' }, { diagnosis: 'Пухлина' }] }, { id: 'a', date: '2026-01-01', pathologies: [{ diagnosis: 'отит ' }] }];
check('діагноз «нове порівняно з попереднім»', JSON.stringify(M.historyItems(H2)[0].dx) === '[{"name":"Отит","isNew":false},{"name":"Пухлина","isNew":true}]');

// ID і №
check('idParts', JSON.stringify(M.idParts('33564732-2393')) === '{"pre":"33564732-","n":2393,"w":4}' && M.idParts('abc') === null);
const g = M.findIdGaps([{ id: 'CT-0001' }, { id: 'CT-0004' }, { id: 'CT-0200' }, { id: 'RG-1' }, { id: 'RG-2' }], ['CT-0003']);
check('пропуски: з нулями, «не пропуск», стрибок', JSON.stringify(g.gaps.map((x) => x.missing)) === '[["CT-0002"]]' && g.jumps.length === 1 && g.count === 1, g);
const c = M.checkIdGaps('CT-0007', [{ id: 'CT-0004' }, { id: 'CT-0005' }], []);
check('перевірка нового ID: пропущено 0006', JSON.stringify(c.missing) === '["CT-0006"]' && c.far === null, c);
check('нового ID далеко — можлива помилка', M.checkIdGaps('CT-0900', [{ id: 'CT-0004' }], []).far === 'CT-0004');
const L = [{ id: 'b', date: '2026-02-01' }, { id: 'a', date: '2026-01-01', seq: 5 }, { id: 'c', date: '2026-03-01', seq: 5 }];
const r = M.assignSeq(L, 5);
check('№: дубль — старіше лишає, без номера — наступні вільні за датою', r.changed && L[1].seq === 5 && L[0].seq === 6 && L[2].seq === 7 && r.max === 7, L);
check('№: повторно нічого не змінює', !M.assignSeq(L, 7).changed);

// однакові ID з різних ПК
const C = [{ id: '50', uid: 'u-zz' }, { id: '50', uid: 'id:50' }, { id: '50', uid: 'u-aa' }, { id: '50-дубль', uid: 'u-00' }];
const cl = M.resolveIdClashes(C);
check('однакові ID: старий запис лишає ID, інші — «-дубль2/3» за uid, позначка idClash', C[1].id === '50' && C[2].id === '50-дубль2' && C[0].id === '50-дубль3' && C[3].id === '50-дубль'
  && cl.length === 2 && C[0].idClash.was === '50' && !C[1].idClash, C.map((x) => x.id));
check('однакові ID: на іншому ПК той самий результат (порядок не важливий)', (() => { const D = [{ id: '50', uid: 'u-aa' }, { id: '50-дубль', uid: 'u-00' }, { id: '50', uid: 'u-zz' }, { id: '50', uid: 'id:50' }];
  M.resolveIdClashes(D); return D.map((x) => x.uid + '=' + x.id).sort().join() === C.map((x) => x.uid + '=' + x.id).sort().join(); })());
check('без однакових ID — нічого не змінюється', M.resolveIdClashes([{ id: 'a', uid: '1' }, { id: 'b', uid: '2' }]).length === 0);
check('різні типи з однаковим номером — не дублі', M.resolveIdClashes([{ id: '0123', uid: 'u-1' }, { id: '0123', uid: 'u-2', modality: 'xray' }, { id: '0123', uid: 'u-3', modality: 'dysplasia' }]).length === 0);
check('кошик не рахується', M.resolveIdClashes([{ id: '7', uid: 'u-1' }, { id: '7', uid: 'u-2', deletedAt: '2026-01-01' }]).length === 0);
check('регістр і пробіли — той самий ID (як на сервері)', (() => { const E = [{ id: 'ct-1 ', uid: 'u-2' }, { id: 'CT-1', uid: 'u-1' }]; M.resolveIdClashes(E); return E[0].id === 'CT-1-дубль' && E[1].id === 'CT-1'; })());
check('КТ «ct» і порожній тип — один тип', M.resolveIdClashes([{ id: '9', uid: 'u-1', modality: '' }, { id: '9', uid: 'u-2', modality: 'ct' }]).length === 1);

// статистика
const st = M.statsCount(S);
check('лічильники: типи, контраст лише КТ, собаки/коти', st.all === 4 && st.ct === 3 && st.xray === 1 && st.contrast === 1 && st.noContrast === 2 && st.dogs === 3 && st.cats === 1, st);
const yr = M.statsRange({ p: 'year' }, new Date(2026, 11, 10));
check('період «рік»: з 1 січня, порівняння з тим самим відрізком минулого року', yr.from === '2026-01-01' && yr.to === '2026-12-10' && yr.prev.from === '2025-01-01' && yr.prev.to === '2025-12-10', yr);
const mo = M.statsRange({ p: 'month' }, new Date(2026, 2, 31));
check('період «місяць» наприкінці місяця', mo.from === '2026-03-01' && mo.to === '2026-03-31', mo);
check('inRange: без дати — поза періодом', !M.inRange({ date: '' }, yr) && M.inRange({ date: '2026-05-01' }, yr) && M.inRange({ date: '' }, { from: '', to: '' }));

console.log(`${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
