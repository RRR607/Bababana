#!/usr/bin/env python3
"""Мок Google OAuth / Drive v3 / Sheets v4 для наскрізних тестів.

Запуск: python3 mock_google.py <порт>. Службові адреси:
  GET /_state                      — увесь стан (файли, аркуші, виклики)
  GET /_revoke                     — відкликати всі токени
  GET /_disable_sheets|_enable_sheets
  GET /_edit_doc?id=..&content=..  — «правка в Google Документах»
"""
import base64, hashlib, json, re, sys, threading, time, uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, urlencode, unquote

LOCK = threading.RLock()
S = {"codes": {}, "access": set(), "refresh": set(), "files": {}, "sheets": {}, "calls": [], "sheets_disabled": False}
FOLDER = "application/vnd.google-apps.folder"
DOC = "application/vnd.google-apps.document"
SHEET = "application/vnd.google-apps.spreadsheet"


def now():
    time.sleep(0.002)
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def new_id(p):
    return p + uuid.uuid4().hex[:10]


def add_file(fid, name, mime, parents, props=None, content=b""):
    t = now()
    S["files"][fid] = {"name": name, "mimeType": mime, "parents": parents or ["root"], "trashed": False,
                       "content": content, "appProperties": props or {}, "createdTime": t, "modifiedTime": t}


def link(fid):
    f = S["files"][fid]
    return f"https://docs.google.com/document/d/{fid}/edit" if f["mimeType"] == DOC else f"https://drive.google.com/file/d/{fid}/view"


def match_q(f, q):
    """Підтримує умови, які використовує застосунок."""
    for parent in re.findall(r"'([^']+)' in parents", q):
        if parent not in f["parents"]:
            return False
    m = re.search(r"name = '((?:[^'\\]|\\.)*)'", q)
    if m and f["name"] != m.group(1).replace("\\'", "'"):
        return False
    m = re.search(r"mimeType = '([^']+)'", q)
    if m and f["mimeType"] != m.group(1):
        return False
    if "trashed = false" in q and f["trashed"]:
        return False
    for k, v in re.findall(r"appProperties has \{ key='([^']+)' and value='([^']+)' \}", q):
        if f["appProperties"].get(k) != v:
            return False
    m = re.search(r"modifiedTime > '([^']+)'", q)
    if m and not f["modifiedTime"] > m.group(1):
        return False
    return True


def parse_range(r):
    r = unquote(r)
    m = re.fullmatch(r"'([^']+)'(?:!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?)?", r)
    if not m:
        raise ValueError("bad range " + r)
    tab, start, end = m.group(1), int(m.group(3) or 1), int(m.group(5)) if m.group(5) else None
    return tab, start, end


def start_col(r):
    m = re.fullmatch(r"'([^']+)'!([A-Z]+)\d+.*", unquote(r))
    if not m:
        return 0
    n = 0
    for ch in m.group(2):
        n = n * 26 + ord(ch) - 64
    return n - 1


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def send_json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def send_bytes(self, b, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def authed(self):
        a = self.headers.get("Authorization", "")
        ok = a.startswith("Bearer ") and a[7:] in S["access"]
        if not ok:
            self.send_json(401, {"error": {"message": "invalid token"}})
        return ok

    def route(self, method):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        p = u.path
        with LOCK:
            S["calls"].append(f"{method} {unquote(p)}")
        # ── службові ──
        if p == "/_state":
            with LOCK:
                files = {k: {**v, "content": v["content"].decode("utf-8", "replace")} for k, v in S["files"].items()}
                return self.send_json(200, {"files": files, "sheets": S["sheets"], "calls": S["calls"],
                                            "meta": {sid: {t: {"groups": v["groups"], "links": {f"{a},{b}": u for (a, b), u in v["links"].items()}}
                                                           for t, v in m.items()} for sid, m in S.get("meta", {}).items()},
                                            "batch": S.get("batch", {}), "deleted": S.get("deleted", [])})
        if p == "/_set_rows":
            with LOCK:
                S["sheets"][q["ss"]][q["tab"]] = json.loads(self.body())
            return self.send_json(200, {})
        if p == "/_expand":
            with LOCK:
                for t, v in S["meta"][q["ss"]].items():
                    for g in v["groups"]:
                        g["collapsed"] = False
            return self.send_json(200, {})
        if p in ("/_disable_sheets", "/_enable_sheets"):
            S["sheets_disabled"] = p == "/_disable_sheets"
            return self.send_json(200, {})
        if p == "/_revoke":
            with LOCK:
                S["refresh"].clear(); S["access"].clear()
            return self.send_json(200, {})
        if p == "/_edit_doc":
            with LOCK:
                f = S["files"][q["id"]]
                f["content"] = q["content"].encode(); f["modifiedTime"] = now()
            return self.send_json(200, {})
        # ── тестовий вхід замість Google Identity Services ──
        if p == "/o/test_token":
            if q.get("client_id") != "123-web.apps.googleusercontent.com":
                return self.send_json(200, {"error": "invalid_client"})
            at = new_id("at_")
            with LOCK:
                S["access"].add(at)
            return self.send_json(200, {"access_token": at, "expires_in": 3600, "scope": "drive.file"})
        if p == "/o/test_code":
            code = new_id("code_")
            with LOCK:
                S["codes"][code] = {"client_id": q.get("client_id"), "redirect_uri": "postmessage"}
            return self.send_json(200, {"code": code})
        if p == "/revoke":
            with LOCK:
                S["refresh"].discard(q.get("token")); S["access"].discard(q.get("token"))
                S["calls"].append("REVOKED")
            return self.send_json(200, {})
        # ── OAuth ──
        if p == "/o/oauth2/v2/auth":
            code = new_id("code_")
            with LOCK:
                S["codes"][code] = q
            self.send_response(302)
            self.send_header("Location", q["redirect_uri"] + "?" + urlencode({"code": code, "state": q["state"]}))
            self.end_headers()
            return
        if p == "/token":
            f = {k: v[0] for k, v in parse_qs(self.body().decode()).items()}
            if f.get("grant_type") == "authorization_code":
                if f.get("client_secret") != "mock-secret":
                    return self.send_json(401, {"error": "invalid_client", "error_description": "Unauthorized"})
                req = S["codes"].pop(f.get("code"), None)
                if not req or req["client_id"] != f["client_id"]:
                    return self.send_json(400, {"error": "invalid_grant"})
                if req.get("code_challenge"):
                    ch = base64.urlsafe_b64encode(hashlib.sha256(f["code_verifier"].encode()).digest()).rstrip(b"=").decode()
                    ok = ch == req["code_challenge"]
                else:
                    ok = True
                if not ok or f["redirect_uri"] != req["redirect_uri"]:
                    return self.send_json(400, {"error": "invalid_grant", "error_description": "pkce"})
                at, rt = new_id("at_"), new_id("rt_")
                with LOCK:
                    S["access"].add(at); S["refresh"].add(rt)
                return self.send_json(200, {"access_token": at, "refresh_token": rt, "expires_in": 3600})
            if f.get("grant_type") == "refresh_token":
                if f.get("refresh_token") not in S["refresh"]:
                    return self.send_json(400, {"error": "invalid_grant"})
                at = new_id("at_")
                with LOCK:
                    S["access"].add(at)
                return self.send_json(200, {"access_token": at, "expires_in": 3600})
            return self.send_json(400, {"error": "unsupported_grant_type"})

        if not self.authed():
            return
        # ── Drive ──
        if p == "/drive/v3/about":
            return self.send_json(200, {"user": {"emailAddress": "vet.clinic@gmail.com"}})
        if p == "/drive/v3/files" and method == "GET":
            with LOCK:
                res = [dict(id=k, name=v["name"], mimeType=v["mimeType"], createdTime=v["createdTime"],
                            modifiedTime=v["modifiedTime"], appProperties=v["appProperties"])
                       for k, v in S["files"].items() if match_q(v, q.get("q", ""))]
            res.sort(key=lambda f: f["createdTime"])
            return self.send_json(200, {"files": res})
        m = re.fullmatch(r"/drive/v3/files(?:/([^/]+))?(/export)?", p)
        if m:
            fid, export = m.group(1), m.group(2)
            if method == "POST" and not fid:
                meta = json.loads(self.body() or b"{}")
                fid = new_id("folder_")
                with LOCK:
                    add_file(fid, meta["name"], meta.get("mimeType"), meta.get("parents"), meta.get("appProperties"))
                return self.send_json(200, {"id": fid})
            f = S["files"].get(fid)
            if not f:
                return self.send_json(404, {"error": {"message": "File not found"}})
            if method == "DELETE":
                with LOCK:
                    S["files"].pop(fid, None)
                    S.setdefault("deleted", []).append(fid)
                self.send_response(204); self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers()
                return
            if export:
                assert f["mimeType"] == DOC, "export лише для Google Документів"
                if q.get("mimeType") == "application/pdf":
                    return self.send_bytes(b"%PDF-MOCK:" + f["content"], "application/pdf")
                return self.send_bytes(b"DOCX-EXPORT:" + f["content"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
            if method == "GET" and q.get("alt") == "media":
                return self.send_bytes(f["content"], f.get("mime", "application/octet-stream"))
            if method == "GET":
                return self.send_json(200, {"id": fid, "trashed": f["trashed"], "parents": f["parents"]})
            if method == "PATCH":
                meta = json.loads(self.body() or b"{}")
                with LOCK:
                    if "trashed" in meta:
                        f["trashed"] = meta["trashed"]
                    if "appProperties" in meta:
                        f["appProperties"].update(meta["appProperties"])
                    if "addParents" in q:
                        rm = q.get("removeParents", "").split(",")
                        f["parents"] = [x for x in f["parents"] if x not in rm] + [q["addParents"]]
                return self.send_json(200, {"id": fid})
        if p == "/upload/drive/v3/files" and method == "POST":
            assert q.get("uploadType") == "multipart"
            boundary = self.headers["Content-Type"].split("boundary=")[1].encode()
            parts = [x for x in self.body().split(b"--" + boundary) if x.strip() not in (b"", b"--")]
            meta = json.loads(parts[0].split(b"\r\n\r\n", 1)[1].strip())
            head, content = parts[1].split(b"\r\n\r\n", 1)
            content = content[:-2] if content.endswith(b"\r\n") else content
            src_mime = head.decode().split("Content-Type:")[1].strip()
            fid = new_id("file_")
            with LOCK:
                add_file(fid, meta["name"], meta.get("mimeType", src_mime), meta.get("parents", ["root"]), meta.get("appProperties"), content)
                S["files"][fid]["mime"] = src_mime
                return self.send_json(200, {"id": fid, "webViewLink": link(fid), "modifiedTime": S["files"][fid]["modifiedTime"]})
        # ── Sheets ──
        if p.startswith("/v4/spreadsheets") and S["sheets_disabled"]:
            return self.send_json(403, {"error": {"code": 403, "status": "PERMISSION_DENIED", "message":
                "Google Sheets API has not been used in project 123456 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=123456 then retry."}})
        if p == "/v4/spreadsheets" and method == "POST":
            b = json.loads(self.body())
            sid = new_id("ss_")
            with LOCK:
                add_file(sid, b["properties"]["title"], SHEET, ["root"])
                S["sheets"][sid] = {s["properties"]["title"]: [] for s in b["sheets"]}
                S.setdefault("meta", {})[sid] = {t: {"sheetId": 100 + i, "rowCount": 1000, "columnCount": 26, "groups": [], "links": {}}
                                                  for i, t in enumerate(S["sheets"][sid])}
                S.setdefault("batch", {})[sid] = []
                S.setdefault("hidden", {})[sid] = [s["properties"]["title"] for s in b["sheets"] if s["properties"].get("hidden")]
            return self.send_json(200, {"spreadsheetId": sid})
        m = re.fullmatch(r"/v4/spreadsheets/([^/:]+)(:batchUpdate)?(?:/values(?::(batchClear|batchUpdate)|/([^:]+)(:append)?))?", p)
        if m:
            sid, meta_update, vop, rng, append = m.groups()
            sh = S["sheets"].get(sid)
            if sh is None:
                return self.send_json(404, {"error": {"message": "not found"}})
            with LOCK:
                meta = S.setdefault("meta", {}).setdefault(sid, {})
                for t in sh:
                    meta.setdefault(t, {"sheetId": 100 + len(meta), "rowCount": 1000, "columnCount": 26, "groups": [], "links": {}})
                if meta_update:
                    reqs = json.loads(self.body())["requests"]
                    S.setdefault("batch", {}).setdefault(sid, []).append(reqs)
                    byid = {v["sheetId"]: t for t, v in meta.items()}
                    for r in reqs:
                        k = next(iter(r)); v = r[k]
                        if k == "addSheet":
                            t = v["properties"]["title"]; sh[t] = []
                            meta[t] = {"sheetId": 100 + len(meta), "rowCount": 1000, "columnCount": 26, "groups": [], "links": {}}
                        elif k == "appendDimension":
                            mt = meta[byid[v["sheetId"]]]
                            mt["rowCount" if v["dimension"] == "ROWS" else "columnCount"] += v["length"]
                        elif k == "deleteDimensionGroup":
                            mt = meta[byid[v["range"]["sheetId"]]]; rg = v["range"]
                            before = len(mt["groups"])
                            mt["groups"] = [g for g in mt["groups"] if not (g["range"]["startIndex"] == rg["startIndex"] and g["range"]["endIndex"] == rg["endIndex"])]
                            if len(mt["groups"]) == before:
                                return self.send_json(400, {"error": {"message": "No grouping to delete"}})
                        elif k == "addDimensionGroup":
                            mt = meta[byid[v["range"]["sheetId"]]]; rg = v["range"]
                            if rg["endIndex"] > mt["rowCount"]:
                                return self.send_json(400, {"error": {"message": "exceeds grid limits"}})
                            mt["groups"].append({"range": {"dimension": "ROWS", "startIndex": rg["startIndex"], "endIndex": rg["endIndex"]}, "depth": 1, "collapsed": False})
                        elif k == "updateDimensionGroup":
                            dg = v["dimensionGroup"]; mt = meta[byid[dg["range"]["sheetId"]]]
                            hit = [g for g in mt["groups"] if g["range"]["startIndex"] == dg["range"]["startIndex"] and g["range"]["endIndex"] == dg["range"]["endIndex"]]
                            if not hit:
                                return self.send_json(400, {"error": {"message": "No group found"}})
                            hit[0]["collapsed"] = dg["collapsed"]
                        elif k == "updateCells":
                            if "start" in v:
                                tab = byid[v["start"]["sheetId"]]; mt = meta[tab]; r0 = v["start"].get("rowIndex", 0)
                                if r0 + len(v["rows"]) > mt["rowCount"]:
                                    return self.send_json(400, {"error": {"message": "exceeds grid limits"}})
                                rows = sh[tab]
                                while len(rows) < r0 + len(v["rows"]):
                                    rows.append([])
                                for i, row in enumerate(v["rows"]):
                                    vals = []
                                    for j, c in enumerate(row.get("values", [])):
                                        uv = c.get("userEnteredValue", {})
                                        val = uv.get("stringValue", uv.get("numberValue", ""))
                                        vals.append(val)
                                        for run in c.get("textFormatRuns", []):
                                            if run.get("format", {}).get("link"):
                                                mt["links"][(r0 + i, j)] = run["format"]["link"]["uri"]
                                    while vals and vals[-1] == "":
                                        vals.pop()
                                    rows[r0 + i] = vals
                            else:
                                tab = byid[v["range"]["sheetId"]]
                                sh[tab] = []; meta[tab]["links"] = {}
                    return self.send_json(200, {})
                if not vop and not rng and method == "GET":
                    return self.send_json(200, {"sheets": [{"properties": {"title": t, "sheetId": meta[t]["sheetId"],
                        "gridProperties": {"rowCount": meta[t]["rowCount"], "columnCount": meta[t]["columnCount"]}},
                        "rowGroups": [dict(g) for g in meta[t]["groups"]]} for t in sh]})
                if vop == "batchClear":
                    for r in json.loads(self.body())["ranges"]:
                        sh[parse_range(r)[0]] = []
                    return self.send_json(200, {})
                if vop == "batchUpdate":
                    b = json.loads(self.body())
                    assert b["valueInputOption"] == "RAW"
                    for d in b["data"]:
                        tab, start, _ = parse_range(d["range"])
                        if tab not in sh:
                            return self.send_json(400, {"error": {"message": "Unable to parse range: " + tab}})
                        rows = sh[tab]
                        while len(rows) < start - 1 + len(d["values"]):
                            rows.append([])
                        for i, r in enumerate(d["values"]):
                            rows[start - 1 + i] = r
                    return self.send_json(200, {})
                tab, start, end = parse_range(rng)
                if tab not in sh:
                    return self.send_json(400, {"error": {"message": "Unable to parse range: " + tab}})
                rows = sh[tab]
                if append:
                    assert q.get("valueInputOption") == "RAW" and q.get("insertDataOption") == "INSERT_ROWS"
                    vals = json.loads(self.body())["values"]
                    first = len(rows) + 1
                    rows.extend(vals)
                    return self.send_json(200, {"updates": {"updatedRange": f"'{tab}'!A{first}:E{first + len(vals) - 1}", "updatedRows": len(vals)}})
                if method == "PUT":
                    vals = json.loads(self.body())["values"]
                    while len(rows) < start - 1 + len(vals):
                        rows.append([])
                    c0 = start_col(rng)
                    for i, r in enumerate(vals):
                        if c0:
                            old = list(rows[start - 1 + i])
                            while len(old) < c0 + len(r):
                                old.append("")
                            old[c0:c0 + len(r)] = r
                            rows[start - 1 + i] = old
                        else:
                            rows[start - 1 + i] = r
                    return self.send_json(200, {})
                if method == "GET":
                    part = rows[start - 1:(end if end else len(rows))]
                    while part and not part[-1]:
                        part.pop()
                    return self.send_json(200, {"range": rng, "values": part} if part else {"range": rng})
        self.send_json(404, {"error": {"message": "no route " + method + " " + p}})

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PATCH(self):
        self.route("PATCH")

    def do_PUT(self):
        self.route("PUT")

    def do_DELETE(self):
        self.route("DELETE")


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
