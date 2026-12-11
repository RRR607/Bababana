/* 🛡 Безпечна збірка HTML без браузера: node tests/unit_html.js
   1) html`…` екранує значення, вкладений html`…` і raw() — ні, масиви склеює;
   2) у коді сайту HTML вставляється лише через setHtml/addHtml (жодного .innerHTML / insertAdjacentHTML поза util.js). */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } }

const ctx = { window: {}, console: { warn() {} } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/util.js'), 'utf8').replace("'use strict';", ''), ctx);
const r = (code) => vm.runInContext(code, ctx);

check('значення екрануються (текст і атрибут)', r('String(html`<td title="${"\\"<b>&"}">${"<img onerror=x>"}</td>`)') === '<td title="&quot;&lt;b&gt;&amp;">&lt;img onerror=x&gt;</td>');
check('вкладений html`…` не екранується вдруге', r('String(html`<p>${html`<b>${"<"}</b>`}</p>`)') === '<p><b>&lt;</b></p>');
check('масив склеюється, елементи — за правилами', r('String(html`<ul>${["<", html`<li>a</li>`, 3]}</ul>`)') === '<ul>&lt;<li>a</li>3</ul>');
check('null/undefined/false — порожньо, 0 — «0»', r('String(html`${null}${undefined}${false}${0}`)') === '0');
check('raw() — свідомо готова розмітка', r('String(html`${raw("<br>")}`)') === '<br>');
check('htmlJoin з роздільником', r('String(htmlJoin([html`<i>1</i>`, "<"], " · "))') === '<i>1</i> · &lt;');
check('рядок замість html`…` показується як текст і запам\'ятовується', r('(() => { const el = { innerHTML: "", id: "t" }; setHtml(el, "<b>x</b>"); return el.innerHTML; })()') === '&lt;b&gt;x&lt;/b&gt;'
  && r('window.__htmlUnsafe.length') === 1);
check('setHtml із html`…` — як є', r('(() => { const el = { innerHTML: "" }; setHtml(el, html`<b>${"x"}</b>`); return el.innerHTML; })()') === '<b>x</b>');

// статична перевірка коду сайту
const root = path.join(__dirname, '../js'), bad = [];
(function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) { walk(p); continue; }
    if (!f.endsWith('.js') || p.endsWith(path.join('js', 'util.js'))) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      if (/\.innerHTML\s*[+]?=|insertAdjacentHTML\s*\(|\.outerHTML\s*=/.test(line) && !/textContent/.test(line)) bad.push(path.relative(root, p) + ':' + (i + 1));
    });
  }
})(root);
check('HTML вставляється лише через setHtml/addHtml', bad.length === 0, bad);

console.log(`${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
