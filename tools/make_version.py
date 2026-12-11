#!/usr/bin/env python3
"""Створює version.json: версія з index.html (?v=...) і SHA-256 кожного файлу сайту.
Запуск: python3 tools/make_version.py (з кореня сайту)."""
import hashlib, json, os, re, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
html = open(os.path.join(root, 'index.html'), encoding='utf-8').read()
ver = re.search(r'<meta name="ct-version" content="([^"]+)"', html).group(1)
refs = re.findall(r'(?:src|href)="((?:js|css)/[^"?]+)\?v=([^"]+)"', html)
bad = sorted({f for f, v in refs if v != ver})
if bad: sys.exit('Різні ?v= для: ' + ', '.join(bad))
# js/backend.js сервер підміняє своїм вмістом ('server') — його вміст і не має збігатися
files = ['index.html', 'manifest.webmanifest'] + sorted({f for f, _ in refs} - {'js/backend.js'})
def sha(p): return hashlib.sha256(open(os.path.join(root, p), 'rb').read()).hexdigest()
json.dump({'version': ver, 'files': {f: sha(f) for f in files}}, open(os.path.join(root, 'version.json'), 'w'), indent=1, ensure_ascii=False)
print(ver, len(files), 'файлів')
