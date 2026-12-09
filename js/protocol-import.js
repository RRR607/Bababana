'use strict';

/* ── «📄 Додати протокол»: дані з протоколу DOCX → форма нового дослідження ── */
var pendingProtocolFile = null;
function setPendingProtocol(file) {
  pendingProtocolFile = file || null;
  var el = document.getElementById('pendingProtocol');
  if (!el) return;
  el.classList.toggle('hidden', !file);
  if (!file) pendingAi = null;
  el.innerHTML = file ? '📎 <span>Протокол <strong>' + escapeHtml(file.name) + '</strong> прикріпиться до дослідження після «Додати дослідження».</span>' +
    '<button type="button" class="small" id="pendingProtocolDrop">Не прикріплювати</button>' + aiBannerHtml() : '';
  var b = document.getElementById('pendingProtocolDrop');
  if (b) b.addEventListener('click', function() { setPendingProtocol(null); });
  el.querySelectorAll('[data-ai-drop]').forEach(function(x) {
    x.addEventListener('click', function() { if (pendingAi && pendingAi.items) { pendingAi.items.splice(+x.dataset.aiDrop, 1); setPendingProtocol(pendingProtocolFile); } });
  });
  var rb = document.getElementById('aiRetry');
  if (rb) rb.addEventListener('click', function() { if (pendingAi && pendingAi.text) runPendingAi(pendingAi.text, pendingAi.meta, false, pendingAi.num); });
  var fb = document.getElementById('aiFresh');
  if (fb) fb.addEventListener('click', function() { if (pendingAi && pendingAi.text) runPendingAi(pendingAi.text, pendingAi.meta, true, pendingAi.num); });
}
async function attachImportedProtocol(st, file) {
  try {
    if (!window.CTSync) throw new Error('модуль синхронізації не завантажено');
    st.protocolFile = await window.CTSync.storeFile(st.id, file);
    saveStudies();
    renderStudiesTable();
    renderDetail();
    notify('Створено ' + st.id + ', протокол прикріплено. Щоб відправити в Google — «💾 Зберегти».');
    if (typeof tgAuto === 'function') tgAuto(st, file, false);
  } catch (e) { uiAlert('Дослідження створено, але протокол не прикріпився: ' + e.message + '\nПрикріпіть його вручну в деталях дослідження.'); }
}

// Мінімальне читання ZIP (DOCX) без бібліотек: шукаємо word/document.xml.
async function readZipEntry(buf, wanted) {
  var dv = new DataView(buf), u8 = new Uint8Array(buf);
  var eocd = -1;
  for (var i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('це не файл DOCX');
  var n = dv.getUint16(eocd + 10, true), off = dv.getUint32(eocd + 16, true);
  for (var k = 0; k < n; k++) {
    if (dv.getUint32(off, true) !== 0x02014b50) break;
    var method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
    var nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
    var lho = dv.getUint32(off + 42, true);
    var name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nlen));
    if (name === wanted) {
      var start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      var data = u8.slice(start, start + csize);
      if (method === 0) return new TextDecoder().decode(data);
      if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('браузер не вміє розпакувати DOCX — оновіть браузер');
      var out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      return new TextDecoder().decode(out);
    }
    off += 46 + nlen + elen + clen;
  }
  throw new Error('у файлі немає тексту документа');
}
/* ── PDF: текст через pdf.js (підвантажується лише коли вперше потрібен) ──
   Рядки збираються за положенням на сторінці: усе, що на одній висоті, — один рядок (як рядок таблиці в DOCX). */
var PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
var PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
var pdfjsPromise = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (pdfjsPromise) return pdfjsPromise;
  pdfjsPromise = new Promise(function(resolve, reject) {
    var sc = document.createElement('script');
    sc.src = PDFJS_URL; sc.async = true;
    sc.onload = function() {
      if (!window.pdfjsLib) { reject(new Error('бібліотека PDF не завантажилась')); return; }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      resolve(window.pdfjsLib);
    };
    sc.onerror = function() { pdfjsPromise = null; reject(new Error('не вдалося завантажити бібліотеку для PDF — перевірте інтернет')); };
    document.head.appendChild(sc);
  });
  return pdfjsPromise;
}
function bufIsPdf(buf) { var b = new Uint8Array(buf, 0, Math.min(5, buf.byteLength)); return String.fromCharCode.apply(null, b) === '%PDF-'; }
function pdfDate(v) {   // «D:20261128143000+02'00'» → «2026-11-28»
  var m = /^D?:?(\d{4})(\d{2})(\d{2})/.exec(String(v || ''));
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}
/* Деякі редактори (LibreOffice, Word → PDF) малюють розділові знаки окремим шрифтом поверх уже виведеного рядка:
   «Зона обстеження голова шия» + окремо «:» і «,». Такі дрібні шматки вставляємо всередину рядка за положенням x. */
function mergePdfRow(items) {
  items.sort(function(a, b) { return a.x - b.x; });
  var base = [];
  items.forEach(function(it) {
    var host = null;
    if (it.s.trim().length <= 3) for (var i = 0; i < base.length; i++) {
      var b = base[i]; if (b.w > 0 && it.x >= b.x - 0.5 && it.x < b.x + b.w - 0.5 && b.s.length > it.s.length) { host = b; break; }
    }
    if (!host) { base.push({ x: it.x, w: it.w, s: it.s, ins: [] }); return; }
    host.ins.push({ f: (it.x - host.x) / host.w, s: it.s.trim() });
  });
  return base.map(function(b) {
    if (!b.ins.length) return b;
    var str = b.s, L = str.length;
    // вставляємо з кінця, щоб позиції не зсувались; знак — у найближчий кінець слова (перед пробілом)
    b.ins.sort(function(a, c) { return c.f - a.f; }).forEach(function(q) {
      var pos = Math.round(q.f * L), best = L, dist = Infinity;
      for (var j = 0; j <= str.length; j++) if ((j === str.length || str[j] === ' ') && j > 0 && str[j - 1] !== ' ') {
        var d = Math.abs(j - pos); if (d < dist) { dist = d; best = j; }
      }
      // апостроф / дефіс усередині слова займають місце пробілу-заглушки: «об' ємних» → «об'ємних»
      var glue = /^['’ʼ\-‐]$/.test(q.s) && str[best] === ' ';
      str = str.slice(0, best) + q.s + str.slice(best + (glue ? 1 : 0));
    });
    return { x: b.x, w: b.w, s: str };
  });
}
async function pdfLines(buf) {
  var lib = await loadPdfJs();
  var pdf = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  var lines = [];
  for (var p = 1; p <= pdf.numPages; p++) {
    var page = await pdf.getPage(p), tc = await page.getTextContent(), rows = [];
    tc.items.forEach(function(it) {
      if (!it.str || !it.str.trim()) return;
      var y = it.transform[5], x = it.transform[4], h = Math.abs(it.transform[3]) || it.height || 10;
      var row = null;
      for (var i = 0; i < rows.length; i++) if (Math.abs(rows[i].y - y) <= h * 0.45) { row = rows[i]; break; }
      if (!row) { row = { y: y, items: [] }; rows.push(row); }
      row.items.push({ x: x, s: it.str, w: it.width || 0 });
    });
    rows.sort(function(a, b) { return b.y - a.y; });
    rows.forEach(function(r) {
      r.items = mergePdfRow(r.items);
      var out = '', end = null;
      r.items.forEach(function(it) {
        if (end !== null && it.x - end > 1.5 && !/\s$/.test(out) && !/^\s/.test(it.s) && !/^[.,:;!?)»]/.test(it.s)) out += ' ';
        out += it.s; end = it.x + it.w;
      });
      out = out.replace(/\s+/g, ' ').trim();
      if (out) lines.push(out);
    });
  }
  var meta = {};
  try { var md = await pdf.getMetadata(); meta = { doctor: md.info && md.info.Author || '', created: pdfDate(md.info && (md.info.CreationDate || md.info.ModDate)) }; } catch (e) {}
  try { pdf.destroy(); } catch (e) {}
  return { lines: lines, meta: meta };
}
/* Рядки протоколу з DOCX або PDF (тип — за вмістом файлу). → { lines, meta:{doctor, created}, kind } */
async function protocolLines(file) {
  var buf = await file.arrayBuffer();
  if (bufIsPdf(buf)) { var r = await pdfLines(buf); r.kind = 'pdf'; return r; }
  var lines = docxLines(await readZipEntry(buf, 'word/document.xml'));
  var dm = await docxMeta(buf);
  return { lines: lines, meta: { doctor: dm.doctor, created: String(dm.created || '').slice(0, 10) }, kind: 'docx' };
}

function docxLines(xml) {
  var doc = new DOMParser().parseFromString(xml, 'application/xml');
  var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  var body = doc.getElementsByTagNameNS(W, 'body')[0];
  var lines = [];
  var ptext = function(el) {
    var out = '';
    var walk = function(n) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType !== 1) continue;
        if (c.namespaceURI === W && c.localName === 't') out += c.textContent;
        else if (c.namespaceURI === W && (c.localName === 'tab')) out += ' ';
        else if (c.namespaceURI === W && (c.localName === 'br' || c.localName === 'cr')) out += ' ';
        else if (c.namespaceURI === W && (c.localName === 'sdtPr' || c.localName === 'rPr' || c.localName === 'pPr' || c.localName === 'delText')) continue;
        else walk(c);
      }
    };
    walk(el);
    return out.replace(/\s+/g, ' ').trim();
  };
  var cellText = function(tc) {
    return Array.prototype.map.call(tc.getElementsByTagNameNS(W, 'p'), ptext).filter(Boolean).join('\n');
  };
  var visit = function(n) {
    for (var c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1 || c.namespaceURI !== W) continue;
      if (c.localName === 'p') lines.push(ptext(c));
      else if (c.localName === 'tbl') {
        Array.prototype.forEach.call(c.getElementsByTagNameNS(W, 'tr'), function(tr) {
          var cells = Array.prototype.filter.call(tr.childNodes, function(x) { return x.localName === 'tc' || x.localName === 'sdt'; });
          // абзаци всередині клітинки — окремими рядками (інакше «ознакам:Рецидивуючого…» злипається)
          lines.push(cells.map(cellText).filter(Boolean).join(' '));
        });
      } else if (c.localName === 'sdt') { var sc = c.getElementsByTagNameNS(W, 'sdtContent')[0]; if (sc) visit(sc); }
    }
  };
  if (body) visit(body);
  return lines.filter(Boolean);
}
var PROTO_SEP = '\\s*(?:[:\\-–—.]\\s*|\\s+|$)';
var PROTO_LABELS = [
  ['studyId', new RegExp('^(?:ID|ІД|№)(?:\\s*(?:пацієнта|дослідження|карти|тварини))?\\s*[:№.]\\s*', 'i')],
  ['owner', new RegExp('^Власник(?:\\s+тварини)?' + PROTO_SEP, 'i')],
  ['species', new RegExp('^Вид(?:\\s+тварини)?\\s*[:\\-–—]\\s*', 'i')],
  ['breed', new RegExp('^Пор[оі]да(?:\\s+тварини)?' + PROTO_SEP, 'i')],
  ['patientName', new RegExp('^(?:Кличка|Ім.я\\s+тварини)' + PROTO_SEP, 'i')],
  ['age', new RegExp('^Вік' + PROTO_SEP, 'i')],
  ['weight', new RegExp('^Вага[^:]*[:\\-–—]\\s*', 'i')],
  ['sex', new RegExp('^Стать' + PROTO_SEP, 'i')],
  ['zone', new RegExp('^(?:Зон[аи]|Ділянк[аи]|Област[ьі])\\s+(?:обстеження|дослідження|сканування)' + PROTO_SEP, 'i')],
  ['date', new RegExp('^Дата[^:]*:\\s*', 'i')]
];
/* Метадані DOCX (docProps/core.xml): хто заповнив (останній, хто редагував; інакше — автор) і коли створено.
   Повертає { doctor, created } — created як локальний час «YYYY-MM-DDTHH:MM» (для поля datetime-local). */
function xmlText(xml, tag) {
  var m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([^<]*)</' + tag + '>').exec(xml || '');
  return m ? m[1].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : '';
}
function localDateTime(iso) {
  var d = new Date(iso);
  if (!iso || isNaN(d)) return '';
  var p = function(n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}
async function docxMeta(buf) {
  var xml = '';
  try { xml = await readZipEntry(buf, 'docProps/core.xml'); } catch (e) { return {}; }
  var doctor = xmlText(xml, 'cp:lastModifiedBy') || xmlText(xml, 'dc:creator');
  if (/^(user|admin|администратор|адміністратор|користувач|microsoft office user|пользователь)$/i.test(doctor)) doctor = '';
  return { doctor: doctor, created: localDateTime(xmlText(xml, 'dcterms:created') || xmlText(xml, 'dcterms:modified')) };
}
/* Підпис наприкінці протоколу: рядок «28.11.2026» і «Лікар вет. медицини Альошина В.С.» (зазвичай у таблиці
   після «Увага! Висновок актуальний…»). Шукаємо в останніх 20 рядках, знизу вгору. */
var DOCTOR_RE = /(?:^|\s)((?:ветеринарний\s+)?лікар(?=[\s.,:\-‑–]|$).*|(?:виконав|виконала|дослідження\s+(?:провів|провела|виконав|виконала))(?=[\s:\-–]|$).*)$/i;
var DOCTOR_PREFIX = /^(?:ветеринарний\s+)?лікар(?:\s*[-‑–]\s*[а-яіїєґ']+)?(?:\s+(?:вет(?:еринарної)?\.?|ветеринарної))?(?:\s+медицини)?(?:\s*[-‑–]\s*[а-яіїєґ']+)?\s*[:\-–]?\s*|^(?:виконав|виконала|дослідження\s+(?:провів|провела|виконав|виконала))\s*[:\-–]?\s*/i;
var SIG_DATE_RE = /(?:^|\s)(\d{1,2}(?:\s*[.\/,]\s*|\s)\d{1,2}(?:\s*[.\/,]\s*|\s)\d{4})(?:\s*р\.?)?(?=\s|$)/;
/* Ім'я лікаря з «брудного» рядка підпису: зайві слова (посада, «КТ», «підпис», «М.П.»), символи (_ / | * ( )),
   пробіли в ініціалах, латинські літери-двійники в кириличних словах. Результат — «Прізвище І.Б.» або «Прізвище Ім'я».
   Якщо такий лікар уже є в журналі (те саме прізвище), береться його написання. */
var LAT2CYR = { a: 'а', e: 'е', i: 'і', o: 'о', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', I: 'І', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' };
function fixHomoglyphs(t) {
  t = String(t || '');
  // латинські ініціали в кириличному тексті: «Альошина B.C.» → «В.С.»
  if (/[А-ЯІЇЄҐа-яіїєґ]/.test(t)) t = t.replace(/(^|[\s.])([ABCEHIKMOPTXY])(?=\s*\.)/g, function(m0, pre, ch) { return pre + LAT2CYR[ch]; });
  return t.replace(/[A-Za-zА-ЯІЇЄҐа-яіїєґ'’ʼ]+/g, function(w) {
    return /[А-ЯІЇЄҐа-яіїєґ]/.test(w) && /[A-Za-z]/.test(w) ? w.replace(/[A-Za-z]/g, function(ch) { return LAT2CYR[ch] || ch; }) : w;
  });
}
var DOC_STOP = /^(лікар[а-яіїєґ]*|ветеринарн[а-яіїєґ]*|вет|медицин[а-яіїєґ]*|мед|рентгенолог[а-яіїєґ]*|радіолог[а-яіїєґ]*|кт|мрт|відділення|підпис|печатка|виконав|виконала|провів|провела|дослідження|спеціаліст|лікаря|ветлікар|зав|завідувач[а-яіїєґ]*)$/i;
var UP = 'А-ЯІЇЄҐ', LO = "а-яіїєґ'’ʼ";
function cleanDoctorName(raw) {
  var t = fixHomoglyphs(String(raw || ''))
    .replace(/\(\s*(?:підпис|печатка|м\.?\s*п\.?)\s*\)/gi, ' ')
    .replace(/(?:^|\s)(?:підпис|печатка|м\.\s*п\.?)(?=\s|$|[.,:;])/gi, ' ')
    .replace(/[_*•·|\/\\<>«»"“”]+/g, ' ').replace(/[()\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  var m, sur = '([' + UP + '][' + LO + ']+(?:-[' + UP + '][' + LO + ']+)?)', ini = '([' + UP + '])\\s*\\.\\s*([' + UP + '])\\s*\\.?';
  var name = '';
  if ((m = new RegExp(sur + '\\s+' + ini).exec(t)) && !DOC_STOP.test(m[1])) name = m[1] + ' ' + m[2] + '.' + m[3] + '.';
  else if ((m = new RegExp(ini + '\\s*' + sur).exec(t)) && !DOC_STOP.test(m[3])) name = m[3] + ' ' + m[1] + '.' + m[2] + '.';
  else if ((m = new RegExp(sur + '\\s+([' + UP + '])\\s*\\.(?!\\s*[' + UP + ']\\s*\\.)').exec(t)) && !DOC_STOP.test(m[1])) name = m[1] + ' ' + m[2] + '.';
  else {
    var words = t.split(' ').filter(function(w) { return new RegExp('^[' + UP + '][' + LO + ']+(?:-[' + UP + '][' + LO + ']+)?$').test(w) && !DOC_STOP.test(w); });
    if (words.length >= 2) name = words.slice(0, 3).join(' ');
    else if (words.length === 1) name = words[0];
  }
  if (!name) return '';
  // узгодити з лікарями, які вже є в журналі (те саме прізвище й ініціали — береться наявне написання)
  if (typeof studies !== 'undefined') {
    var key = function(n) { var p = n.toLowerCase().replace(/[.\s]+/g, ' ').trim().split(' '); return p; };
    var mine = key(name), known = {};
    studies.forEach(function(s) { if (s.doctor) known[s.doctor] = 1; });
    var hit = Object.keys(known).filter(function(k) {
      var o = key(k);
      if (o[0] !== mine[0]) return false;
      if (mine.length === 1 || o.length === 1) return true;
      return o[1].charAt(0) === mine[1].charAt(0);
    });
    if (hit.length === 1) return hit[0];
  }
  return name;
}
function parseSignature(lines) {
  var flat = [];
  (lines || []).forEach(function(l) { String(l).split('\n').forEach(function(x) { x = fixHomoglyphs(x).replace(/\s+/g, ' ').trim(); if (x) flat.push(x); }); });
  var tail = flat.slice(-20), out = {};
  for (var i = tail.length - 1; i >= 0; i--) {
    var l = tail[i];
    if (l.length > 140) continue;                       // підпис — короткий рядок, не текст висновку
    if (!out.doctor) {
      var dm = DOCTOR_RE.exec(l);
      if (dm && !/консультац|рекоменд/i.test(l)) {
        var name = cleanDoctorName(dm[1].replace(DOCTOR_PREFIX, ''));
        if (name && name.length <= 60) out.doctor = name;
      }
    }
    if (!out.date) { var m = SIG_DATE_RE.exec(l); if (m) out.date = mapDate(m[1]); }
    if (out.doctor && out.date) break;
  }
  return out;
}
function fmtDateTimeUa(v) {
  var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || '');
  if (m) return m[3] + '.' + m[2] + '.' + m[1] + ' ' + m[4] + ':' + m[5];
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
  return m ? m[3] + '.' + m[2] + '.' + m[1] : (v || '');
}
function isPlaceholder(v) { return /^(Виберіть елемент|Клацніть або торкніться|Click or tap|Choose an item)/i.test(v || ''); }
function parseProtocolLines(lines) {
  lines = (lines || []).map(function(l) { return String(l).replace(/\n/g, ' '); });
  var head = [];
  for (var i = 0; i < lines.length && i < 80; i++) { if (/^Провівши аналіз/i.test(lines[i])) break; head.push(lines[i]); }
  var labelOf = function(line) { for (var j = 0; j < PROTO_LABELS.length; j++) if (PROTO_LABELS[j][1].test(line)) return PROTO_LABELS[j]; return null; };
  var out = {};
  head.forEach(function(line, idx) {
    var L = labelOf(line);
    if (!L || out[L[0]]) return;
    var v = line.replace(L[1], '').trim();
    if (!v && head[idx + 1] && !labelOf(head[idx + 1]) && head[idx + 1].length < 80) v = head[idx + 1].trim();
    v = v.replace(/^[:\-–\s]+/, '').replace(/\s+/g, ' ').trim();
    if (v && !isPlaceholder(v)) out[L[0]] = v;
  });
  // Рядок про контрастування: «В / в контрастування: без контрастного посилення та з контрастним (iohexol)…»
  for (var c = 0; c < head.length; c++) {
    if (/контраст/i.test(head[c]) && !labelOf(head[c])) { out.contrast = head[c]; break; }
  }
  return out;
}
function mapSpecies(v) {
  var t = (v || '').toLowerCase();
  var map = [[/собак|пес|dog/, 'Собака'], [/кішк|кошк|cat/, 'Кішка'], [/^кіт|^кот/, 'Кіт'], [/крол/, 'Кролик'], [/свинк|мурчак/, 'Мурчак'],
             [/щур|пацюк|криса/, 'Пацюк'], [/птах|папуг/, 'Птах'], [/зм[іи]/, 'Змія'], [/черепах|ящір|рептил/, 'Рептилія']];
  for (var i = 0; i < map.length; i++) if (map[i][0].test(t)) return map[i][1];
  return t ? 'Інше' : '';
}
function mapSex(v) {
  var t = (v || '').toLowerCase();
  if (/невід|unknown/.test(t)) return 'Невідомо';
  var female = /female|самк|сука|кішк|жін|^ж/.test(t), castr = /кастр|стерил|castr|neut|spay/.test(t);
  if (female) return castr ? 'Самка (стерилізована)' : 'Самка';
  if (/male|самец|самець|кобел|кот|чол|^ч/.test(t)) return castr ? 'Самець (кастрований)' : 'Самець';
  return '';
}
function mapDate(v) {
  var t = (v || '').trim(), m;
  if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t))) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  // ДД.ММ.РРРР; роздільник може бути пропущений чи помилковий: «20 01.2026», «20.01 2026», «20. 01. 2026», «20,01,2026», «20/01/26»
  var re = /(?:^|[^\d])(\d{1,2})(?:\s*[.\/\-,]+\s*|\s+)(\d{1,2})(?:\s*[.\/\-,]+\s*|\s+)(\d{4}|\d{2})(?!\d)/g;
  while ((m = re.exec(t))) {
    var d = +m[1], mo = +m[2];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    var y = m[3].length === 2 ? '20' + m[3] : m[3];
    return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
  }
  var months = ['січ', 'лют', 'бер', 'квіт', 'трав', 'черв', 'лип', 'серп', 'верес', 'жовт', 'листоп', 'груд'];
  if ((m = /(\d{1,2})\s+([а-яіїєґ']+)\s+(\d{4})/i.exec(t))) {
    for (var i = 0; i < months.length; i++) if (m[2].toLowerCase().indexOf(months[i]) === 0) return m[3] + '-' + ('0' + (i + 1)).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  }
  return '';
}
/* Повертає значення для поля «Контраст»: NO_CONTRAST, тип контрастування або '' (не визначено). */
function mapContrast(line) {
  var t = String(line || '').toLowerCase().replace(/\s+/g, ' ');
  if (!t) return '';
  var NB = "(?:^|[^а-яіїєґa-z'])";
  var agent = /iohexol|йогексол|омніпак|omnipaque|ультравіст|ultravist|йопромід|iopromide|візипак|визипак|visipaque|оптирей|optiray|ioversol|йоверсол|гадо|gado|урографін|тразограф|барі[йю]|barium/;
  var withC = new RegExp(NB + '(?:з|із|зі)\\s+(?:внутрішньовенн\\S*\\s+)?контраст').test(t) || agent.test(t) ||
              /контраст\S*\s+(?:препарат\S*\s+)?(?:введен|вводил|застосован)/.test(t) && !/не\s+(?:введен|вводил|застосов)/.test(t);
  var noneC = /без\s+контраст|не\s+(?:проводил|застосов|вводил|використов)|нативн/.test(t);
  if (!withC) return noneC ? NO_CONTRAST : '';
  var kinds = [[/мієлограф/, 'Мієлографія'], [/цистограф/, 'Ретроградна цистографія'], [/фістулограф/, 'Фістулографія'],
               [/сіалограф/, 'Сіалографія'], [/дакріоцист/, 'Дакріоцистографія'], [/лімфограф/, 'Лімфографія'],
               [/перорал|орал|per os|через рот/, 'Орального'],
               [/внутрішньовенн|в\s*\/\s*в|\bi\.?v\b|внутрівенн/, 'Внутрішньовенно']];
  for (var i = 0; i < kinds.length; i++) if (kinds[i][0].test(t)) return kinds[i][1];
  return 'Внутрішньовенно';
}
var ZONE_ABBR = { 'очп': ['Черевна порожнина'], 'огп': ['Грудна клітка'], 'огк': ['Грудна клітка'], 'огкл': ['Грудна клітка'],
                  'омт': ['Таз'], 'гм': ['Голова'], 'гп': ['Грудна клітка'], 'чп': ['Черевна порожнина'],
                  'огп+очп': ['Грудна клітка', 'Черевна порожнина'], 'огк+очп': ['Грудна клітка', 'Черевна порожнина'] };
function mapBodyParts(v) {
  var base = listFromDatalist('bodyPartList');
  var parts = [];
  var add = function(x) { if (x && parts.indexOf(x) === -1) parts.push(x); };
  String(v || '').split(/[,;+\/]|\sта\s|\sі\s|\sй\s/).forEach(function(raw) {
    var t = raw.trim().replace(/[.]+$/, ''), l = t.toLowerCase();
    if (!t) return;
    var exact = base.filter(function(b) { return b.toLowerCase() === l; })[0];
    if (exact) return add(exact);
    var ab = l.replace(/[.\s]/g, '');
    if (ZONE_ABBR[ab]) return ZONE_ABBR[ab].forEach(add);
    if (/органи?\s+черевн/.test(l)) return add('Черевна порожнина');
    if (/органи?\s+грудн/.test(l)) return add('Грудна клітка');
    if (/органи?\s+малого\s+таз/.test(l)) return add('Таз');
    if (/хреб|шийн.*відд|грудн.*відд|поперек|крижов/.test(l)) {
      if (/ший|шийн/.test(l)) add('Хребет (шия)');
      if (/груд/.test(l)) add('Хребет (груди)');
      if (/попер/.test(l)) add('Хребет (поперек)');
      if (/криж/.test(l)) add('Хребет (крижі)');
      if (!/ший|шийн|груд|попер|криж/.test(l)) add(t.charAt(0).toUpperCase() + t.slice(1));
      return;
    }
    if (/голов|череп|мозок|мозку|носов|вух|орбіт/.test(l)) return add('Голова');
    if (/ши[яї]/.test(l)) return add('Шия');
    if (/груд/.test(l)) return add('Грудна клітка');
    if (/черев|абдом/.test(l)) return add('Черевна порожнина');
    if (/таз|кульш/.test(l)) return add('Таз');
    if (/все тіло|усе тіло|ціле тіло|тотальн/.test(l)) return add('Все тіло');
    if (/передн|грудн.*кінц/.test(l)) return add('Кінцівка (передня)');
    if (/задн|тазов.*кінц/.test(l)) return add('Кінцівка (задня)');
    add(t.charAt(0).toUpperCase() + t.slice(1));
  });
  return parts;
}
function normalizeBreed(v) {
  v = String(v || '').replace(/[.;,]+$/, '').replace(/\s+/g, ' ').trim();
  if (!v || /^(-|—|–|н\/д|невідом\S*)$/i.test(v)) return '';
  var all = withCustom('breed', listFromDatalist('breedList')), l = v.toLowerCase();
  var alias = { 'безпорідна': 'Безпородна', 'безпородний': 'Безпородна', 'безпорідний': 'Безпородна', 'метис': 'Метис', 'дпк': 'Безпородна', 'дворова': 'Безпородна', 'європейська': 'Безпородна' };
  if (alias[l]) return alias[l];
  for (var i = 0; i < all.length; i++) if (all[i].toLowerCase() === l) return all[i];
  var x = l.replace(/['’ʼ\s-]/g, ''), hits = [];
  for (var k = 0; k < all.length; k++) {
    var b = all[k].toLowerCase().replace(/['’ʼ\s-]/g, '');
    if (b === x) return all[k];
    if (x.length >= 4 && b.indexOf(x) === 0) hits.push(all[k]);
  }
  if (hits.length === 1) return hits[0];
  return v.charAt(0).toUpperCase() + v.slice(1);
}
function idFromFileName(name) {
  var b = String(name || '').replace(/\.[^.]+$/, '').replace(/[_\s]+$/, '').trim();
  return /\d/.test(b) && /^[\wА-Яа-яІіЇїЄєҐґ-]{2,40}$/.test(b) ? b : '';
}
async function importProtocol(file) {
  var isDocx = /\.docx$/i.test(file.name), isPdfFile = /\.pdf$/i.test(file.name);
  if (!isDocx && !isPdfFile && !/\.doc$/i.test(file.name)) { uiAlert('Підтримуються протоколи DOCX і PDF — дані з них зчитуються автоматично.'); return; }
  var info = {}, allLines = [], readable = isDocx || isPdfFile;
  if (readable) {
    try {
      if (isPdfFile) notify('📄 Читаю PDF…');
      var pl = await protocolLines(file);
      allLines = pl.lines; info = parseProtocolLines(allLines);
      var sig = parseSignature(allLines);
      info.doctor = sig.doctor || cleanDoctorName(pl.meta.doctor) || pl.meta.doctor || '';
      info.created = sig.date || pl.meta.created || '';
      if (isPdfFile && !allLines.length) readable = false;   // скан без тексту
    }
    catch (e) { uiAlert('Не вдалося прочитати протокол: ' + e.message); return; }
  }
  if (!info.studyId) { var fid = idFromFileName(file.name); if (fid) info.studyId = fid; }
  var form = document.getElementById('newStudyForm');
  if (editingId) cancelEditStudy();
  resetStudyForm(form);
  var put = function(name, val) { if (val && form.elements[name]) form.elements[name].value = val; };
  put('studyId', info.studyId); put('patientName', info.patientName); put('owner', info.owner); put('age', info.age);
  if (!info.breed && info.species) {
    // «кішка, британська» / «собака (такса)» — порода разом із видом
    var sm = /^\s*([^,;()\/]+?)\s*[,;(\/]\s*([^)]+?)\)?\s*$/.exec(info.species);
    if (sm) { info.species = sm[1]; info.breed = sm[2]; }
  }
  if (info.breed) info.breed = normalizeBreed(info.breed);
  put('breed', info.breed); put('species', mapSpecies(info.species)); put('sex', mapSex(info.sex)); put('date', mapDate(info.date));
  put('doctor', info.doctor); put('protocolCreated', info.created);
  if (info.weight) { var w = /(\d+(?:[.,]\d+)?)/.exec(info.weight); if (w) put('weight', w[1]); }
  if (info.breed) rememberCustom('breed', [info.breed], listFromDatalist('breedList'));
  var cv = mapContrast(info.contrast);
  if (cv) { var cEl = document.getElementById('contrastInput'); if (cEl) cEl.value = cv; }
  if (info.zone) {
    bodyPartsBuffer = mapBodyParts(info.zone);
    rememberCustom('bodyPart', bodyPartsBuffer, listFromDatalist('bodyPartList'));
    renderBodyPartChips();
  }
  saveStudyDraft();
  pendingAi = null;
  setPendingProtocol(file);
  var conclusion = extractConclusion(allLines);
  if (readable && geminiReady() && geminiCfg().auto) {
    if (conclusion) {
      var who = { id: form.elements.studyId.value, patientName: form.elements.patientName.value, owner: form.elements.owner.value };
      who.seq = seqForId(who.id);
      runPendingAi(anonymizeConclusion(conclusion, who), geminiMeta(form.elements.species.value, form.elements.age.value,
        geminiHistory({ id: who.id, patientName: who.patientName, owner: who.owner, species: form.elements.species.value, date: form.elements.date.value })), false, who.seq);
    }
    else { pendingAi = { status: 'skip', items: [] }; setPendingProtocol(file); }
  }
  var missing = validateStudyForm(form);
  var sec = document.getElementById('study-form-section');
  if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  var got = ['studyId', 'owner', 'patientName', 'species', 'breed', 'age', 'sex', 'zone', 'date', 'contrast'].filter(function(k) { return info[k]; }).length;
  if (info.studyId && idTaken(info.studyId)) {
    form.elements.studyId.classList.add('invalid');
    uiAlert('Дослідження з ID «' + info.studyId + '» вже є в журналі. Змініть ID або прикріпіть протокол до наявного дослідження в його деталях.', 'ID вже існує');
  } else if (isPdfFile && !readable) uiAlert('У цьому PDF немає тексту (схоже, це скан) — заповніть поля вручну. Файл прикріпиться після «Додати дослідження».', 'Протокол PDF');
  else if (!readable) uiAlert('Зі старого формату DOC дані не зчитуються — заповніть поля вручну. Файл прикріпиться після «Додати дослідження».', 'Протокол DOC');
  else if (missing.length) uiAlert('З протоколу заповнено полів: ' + got + '.\nДозаповніть: ' + missing.join(', ') + '.\nПотім натисніть «Додати дослідження» — протокол прикріпиться автоматично.', 'Протокол прочитано');
  else notify('Протокол прочитано — перевірте поля й натисніть «Додати дослідження».');
}
