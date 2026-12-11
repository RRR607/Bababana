/* 📦 Протоколи одним ZIP (js/transfer.js) і їх розпізнавання на сервері («📁 З теки», js/server/client.js): node tests/unit_transfer.js
   1) makeZip дає справжній ZIP (перевіряє python3 zipfile, якщо є);
   2) імена файлів з архіву сервер зіставляє з тими самими дослідженнями. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } }

global.document = { addEventListener() {} };
const T = require('../js/transfer.js');

// 2) шлях у архіві → ім'я файлу → дослідження (функція з client.js, вирізана з тексту)
const src = fs.readFileSync(path.join(__dirname, '../js/server/client.js'), 'utf8');
const body = src.slice(src.indexOf('function matchGoogleFiles'), src.indexOf('function migrateFromFolder'));
const keyOf = (s) => s.uid;
const matchGoogleFiles = eval('(' + body.trim() + ')');
const studies = [
  { uid: 'a', id: 'CT-0001', date: '2026-03-01' },
  { uid: 'b', id: 'RG 5/26', date: '2025-12-30', modality: 'xray' },
  { uid: 'c', id: 'CT-0002', date: '', deletedAt: '2026-01-01' },
];
const paths = [T.protoZipPath(studies[0], '.docx'), T.protoZipPath(studies[1], '.pdf'), T.protoZipPath(studies[2], '.docx')];
check('структура тек', paths.join('|') === 'протоколи/КТ/2026/CT-0001.docx|протоколи/Рентген/2025/RG 5_26.pdf|протоколи/_кошик/КТ/без дати/CT-0002.docx', paths);
const m = matchGoogleFiles(paths.map((p) => ({ name: p.split('/').pop() })), studies);
check('сервер знаходить усі дослідження за іменами з архіву', m.pairs.map((p) => p.key).join('') === 'abc' && !m.unknown.length, m);

// 1) ZIP
const enc = new TextEncoder();
const blob = T.makeZip(paths.map((p, i) => ({ name: p, data: enc.encode('файл ' + i) })));
blob.arrayBuffer().then((buf) => {
  const u8 = new Uint8Array(buf);
  check('ZIP починається з PK\\3\\4 і закінчується каталогом', u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 3 && u8[3] === 4 && new DataView(buf).getUint32(u8.length - 22, true) === 0x06054b50);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ctzip-')), 't.zip');
  fs.writeFileSync(f, u8);
  const py = cp.spawnSync('python3', ['-I', '-c',
    'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("|".join(i.filename+"="+z.read(i).decode() for i in z.infolist()))', f], { encoding: 'utf8' });
  if (py.error) console.log('SKIP python3 немає — перевірка zipfile пропущена');
  else check('python zipfile читає архів (CRC, UTF-8 імена)', py.stdout.trim() === paths.map((p, i) => p + '=файл ' + i).join('|'), py.stdout + py.stderr);
  console.log(`${ok}/${ok + fail}`);
  process.exit(fail ? 1 : 0);
});
