//! Інтеграційні тести: справжній сервер на випадковому порту, справжні HTTP-запити.
//! Дані — синтетичні, жодних реальних пацієнтів.

use ct_server::{app, auth, util};
use futures_util::StreamExt;
use reqwest::{header, Client, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;

struct Srv {
    base: String,
    st: app::AppState,
    _dir: tempfile::TempDir,
}

async fn start() -> Srv {
    let dir = tempfile::tempdir().unwrap();
    let st = app::AppState::new(app::Config { data: dir.path().to_path_buf(), insecure_cookie: true }).await.unwrap();
    auth::create_user_db(&st.db, "admin", "Адмін Тестовий", "admin", "admin-pass-1").await.unwrap();
    auth::create_user_db(&st.db, "doc", "Лікар Тестовий", "doctor", "doctor-pass-1").await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = app::router(st.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Srv { base: format!("http://{addr}"), st, _dir: dir }
}

fn client() -> Client {
    Client::builder().cookie_store(true).build().unwrap()
}

impl Srv {
    fn url(&self, p: &str) -> String {
        format!("{}{}", self.base, p)
    }
    async fn post(&self, c: &Client, p: &str, body: Value) -> (StatusCode, Value) {
        let r = c.post(self.url(p)).header("x-ct", "1").json(&body).send().await.unwrap();
        let s = r.status();
        (s, r.json().await.unwrap_or(Value::Null))
    }
    async fn get(&self, c: &Client, p: &str) -> (StatusCode, Value) {
        let r = c.get(self.url(p)).send().await.unwrap();
        let s = r.status();
        (s, r.json().await.unwrap_or(Value::Null))
    }
    async fn login(&self, login: &str, pw: &str) -> Client {
        let c = client();
        let (s, _) = self.post(&c, "/api/login", json!({"login": login, "password": pw})).await;
        assert_eq!(s, StatusCode::OK, "вхід {login}");
        c
    }
    async fn put(&self, c: &Client, kind: &str, key: &str, base_rev: i64, patch: Value) -> (StatusCode, Value) {
        self.post(c, "/api/changes", json!({"ops": [{"kind": kind, "key": key, "base_rev": base_rev, "patch": patch}]})).await
    }
}

#[tokio::test]
async fn login_logout_and_session() {
    let s = start().await;
    let c = client();
    assert_eq!(s.get(&c, "/api/me").await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(s.post(&c, "/api/login", json!({"login": "doc", "password": "wrong"})).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(s.post(&c, "/api/login", json!({"login": "nobody", "password": "x"})).await.0, StatusCode::UNAUTHORIZED);

    let r = c.post(s.url("/api/login")).header("x-ct", "1").json(&json!({"login": "DOC", "password": "doctor-pass-1"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK, "логін без урахування регістру");
    let cookie = r.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().to_string();
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"), "{cookie}");
    let (st, me) = s.get(&c, "/api/me").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(me["role"], "doctor");

    // у базі лежить лише хеш токена
    let token = cookie.split(';').next().unwrap().split('=').nth(1).unwrap();
    let raw: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE token_hash = ?").bind(token).fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(raw, 0);

    assert_eq!(s.post(&c, "/api/logout", json!({})).await.0, StatusCode::OK);
    assert_eq!(s.get(&c, "/api/me").await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn brute_force_is_throttled() {
    let s = start().await;
    let c = client();
    for _ in 0..5 {
        assert_eq!(s.post(&c, "/api/login", json!({"login": "doc", "password": "bad"})).await.0, StatusCode::UNAUTHORIZED);
    }
    let (st, body) = s.post(&c, "/api/login", json!({"login": "doc", "password": "doctor-pass-1"})).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS, "навіть правильний пароль чекає паузу");
    assert!(body["error"].as_str().unwrap().contains("хв"));
}

#[tokio::test]
async fn csrf_header_required_for_changes() {
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    let r = c.post(s.url("/api/changes")).json(&json!({"ops": []})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = c.post(s.url("/api/login")).json(&json!({"login": "doc", "password": "doctor-pass-1"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN, "і вхід теж");
}

#[tokio::test]
async fn roles_and_user_admin() {
    let s = start().await;
    let doc = s.login("doc", "doctor-pass-1").await;
    assert_eq!(s.get(&doc, "/api/admin/users").await.0, StatusCode::FORBIDDEN);
    assert_eq!(s.get(&doc, "/api/admin/status").await.0, StatusCode::FORBIDDEN);

    let adm = s.login("admin", "admin-pass-1").await;
    let (st, users) = s.get(&adm, "/api/admin/users").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(users.as_array().unwrap().len(), 2);
    assert!(users.to_string().find("pw_hash").is_none(), "хешів паролів у відповіді немає");

    let (st, _) = s.post(&adm, "/api/admin/users", json!({"login": "new.doc", "name": "Новий", "role": "doctor", "password": "short"})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "короткий пароль");
    let (st, r) = s.post(&adm, "/api/admin/users", json!({"login": "new.doc", "name": "Новий", "role": "doctor", "password": "new-pass-123"})).await;
    assert_eq!(st, StatusCode::OK);
    let id = r["id"].as_i64().unwrap();
    assert_eq!(s.post(&adm, "/api/admin/users", json!({"login": "NEW.doc", "name": "x", "role": "doctor", "password": "new-pass-123"})).await.0, StatusCode::CONFLICT);

    let nd = s.login("new.doc", "new-pass-123").await;
    assert_eq!(s.get(&nd, "/api/me").await.0, StatusCode::OK);
    // вимкнений — одразу втрачає доступ
    let r = adm.patch(s.url(&format!("/api/admin/users/{id}"))).header("x-ct", "1").json(&json!({"disabled": true})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(s.get(&nd, "/api/me").await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(s.post(&client(), "/api/login", json!({"login": "new.doc", "password": "new-pass-123"})).await.0, StatusCode::UNAUTHORIZED);
    // себе вимкнути не можна
    let me_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE login='admin'").fetch_one(&s.st.db.read).await.unwrap();
    let r = adm.patch(s.url(&format!("/api/admin/users/{me_id}"))).header("x-ct", "1").json(&json!({"disabled": true})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);

    let (st, status) = s.get(&adm, "/api/admin/status").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(status["users"], 2);
    assert!(status["assets"].as_i64().unwrap() > 10, "сайт вбудовано");
}

#[tokio::test]
async fn change_password_logs_out_other_devices() {
    let s = start().await;
    let pc1 = s.login("doc", "doctor-pass-1").await;
    let pc2 = s.login("doc", "doctor-pass-1").await;
    assert_eq!(s.post(&pc1, "/api/me/password", json!({"old": "wrong", "new": "brand-new-pass"})).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(s.post(&pc1, "/api/me/password", json!({"old": "doctor-pass-1", "new": "brand-new-pass"})).await.0, StatusCode::OK);
    assert_eq!(s.get(&pc1, "/api/me").await.0, StatusCode::OK, "поточний пристрій лишається");
    assert_eq!(s.get(&pc2, "/api/me").await.0, StatusCode::UNAUTHORIZED, "інші — виходять");
    s.login("doc", "brand-new-pass").await;
}

#[tokio::test]
async fn sync_merge_delete_restore() {
    let s = start().await;
    let pc1 = s.login("doc", "doctor-pass-1").await;
    let pc2 = s.login("admin", "admin-pass-1").await;
    assert_eq!(s.get(&client(), "/api/changes?since=0").await.0, StatusCode::UNAUTHORIZED);

    let (st, r) = s.put(&pc1, "study", "CT-0001", 0, json!({"id": "CT-0001", "date": "2026-12-01", "patientName": "Тест", "owner": "Власник Т."})).await;
    assert_eq!(st, StatusCode::OK);
    let rev1 = r["rev"].as_i64().unwrap();

    // ПК-2 змінює діагноз, ПК-1 (не бачивши цього) — кличку: обидві правки лишаються
    s.put(&pc2, "study", "CT-0001", rev1, json!({"diagnoses": ["Тест-діагноз"]})).await;
    let (_, r) = s.put(&pc1, "study", "CT-0001", rev1, json!({"patientName": "Тест-2"})).await;
    assert!(r["results"][0].get("overlap").is_none(), "різні поля — перекриття немає: {r}");
    let (_, ch) = s.get(&pc1, "/api/changes?since=0").await;
    let d = &ch["items"][0]["data"];
    assert_eq!(d["patientName"], "Тест-2");
    assert_eq!(d["diagnoses"][0], "Тест-діагноз");
    assert_eq!(ch["items"].as_array().unwrap().len(), 1);

    // те саме поле з двох ПК: лишається пізніше, сервер повідомляє про перекриття, старе є в журналі
    let (_, r) = s.put(&pc2, "study", "CT-0001", rev1, json!({"patientName": "Тест-3"})).await;
    assert_eq!(r["results"][0]["overlap"], json!(["patientName"]));
    let old: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM changes WHERE before LIKE '%Тест-2%'").fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(old, 1);

    // null видаляє поле
    s.put(&pc1, "study", "CT-0001", 0, json!({"owner": null})).await;
    let (_, ch) = s.get(&pc1, "/api/changes?since=0").await;
    assert!(ch["items"][0]["data"].get("owner").is_none());

    // кошик і відновлення
    let (_, r) = s.post(&pc1, "/api/changes", json!({"ops": [{"kind": "study", "key": "CT-0001", "delete": true}]})).await;
    let rev_del = r["rev"].as_i64().unwrap();
    let (_, ch) = s.get(&pc2, &format!("/api/changes?since={}", rev_del - 1)).await;
    assert_eq!(ch["items"][0]["deleted"], true);
    assert_eq!(ch["items"][0]["data"]["patientName"], "Тест-3", "у кошику дані цілі");
    s.post(&pc1, "/api/changes", json!({"ops": [{"kind": "study", "key": "CT-0001", "restore": true}]})).await;
    let (_, ch) = s.get(&pc2, &format!("/api/changes?since={rev_del}")).await;
    assert_eq!(ch["items"][0]["deleted"], false);

    // помилки
    assert_eq!(s.put(&pc1, "secret", "x", 0, json!({"a": 1})).await.0, StatusCode::BAD_REQUEST);
    let (st, _) = s.post(&pc1, "/api/changes", json!({"ops": [{"kind": "study", "key": "CT-9", "delete": true}]})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "видалити неіснуючий");
    let (st, _) = s.post(&pc1, "/api/changes", json!({"ops": [{"kind": "study", "key": "CT-1", "patch": {}, "delete": true}]})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "patch і delete разом");
}

#[tokio::test]
async fn sync_is_atomic_and_paged() {
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    // пачка з помилкою в кінці — не записується нічого
    let (st, _) = s
        .post(&c, "/api/changes", json!({"ops": [
            {"kind": "study", "key": "A", "patch": {"x": 1}},
            {"kind": "study", "key": "B", "delete": true}
        ]}))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (_, ch) = s.get(&c, "/api/changes?since=0").await;
    assert_eq!(ch["items"].as_array().unwrap().len(), 0, "транзакція відкотилась");

    for b in 0..3 {
        let ops: Vec<Value> = (0..1000).map(|i| json!({"kind": "study", "key": format!("CT-{:05}", b * 1000 + i), "patch": {"n": i}})).collect();
        assert_eq!(s.post(&c, "/api/changes", json!({"ops": ops})).await.0, StatusCode::OK);
    }
    let (mut since, mut total, mut pages) = (0i64, 0usize, 0);
    loop {
        let (_, ch) = s.get(&c, &format!("/api/changes?since={since}")).await;
        total += ch["items"].as_array().unwrap().len();
        pages += 1;
        since = ch["rev"].as_i64().unwrap();
        if !ch["more"].as_bool().unwrap() {
            break;
        }
    }
    assert_eq!((total, pages), (3000, 2));
    let (_, ch) = s.get(&c, &format!("/api/changes?since={since}")).await;
    assert_eq!(ch["items"].as_array().unwrap().len(), 0, "нових змін немає");
}

#[tokio::test]
async fn events_announce_new_changes() {
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    let resp = c.get(s.url("/api/events")).send().await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/event-stream"));
    let mut stream = resp.bytes_stream();
    let first = String::from_utf8(stream.next().await.unwrap().unwrap().to_vec()).unwrap();
    assert!(first.contains("event: rev") && first.contains("data: 0"), "{first}");

    let other = s.login("admin", "admin-pass-1").await;
    let (_, r) = s.put(&other, "study", "CT-7", 0, json!({"id": "CT-7"})).await;
    let rev = r["rev"].as_i64().unwrap();
    let got = tokio::time::timeout(Duration::from_secs(3), stream.next()).await.expect("подія прийшла").unwrap().unwrap();
    assert!(String::from_utf8_lossy(&got).contains(&format!("data: {rev}")));
}

fn fake_docx(n: usize) -> Vec<u8> {
    let mut v = b"PK\x03\x04 synthetic test protocol ".to_vec();
    v.extend((0..n).map(|i| (i % 251) as u8));
    v
}

#[tokio::test]
async fn files_upload_download_range() {
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    let body = fake_docx(300_000);
    let sha = util::sha256_hex(&body);
    let put = |sha: String, name: &'static str, b: Vec<u8>| {
        c.put(s.url(&format!("/api/files/{sha}?name={}", urlencode(name)))).header("x-ct", "1").body(b).send()
    };

    let r = put(sha.clone(), "Протокол тест.docx", body.clone()).await.unwrap();
    assert_eq!(r.status(), StatusCode::CREATED);
    let m: Value = r.json().await.unwrap();
    assert_eq!(m["pdf_status"], "queued", "DOCX стає в чергу на PDF");
    assert_eq!(m["size"], body.len());
    assert_eq!(put(sha.clone(), "інше ім'я.docx", body.clone()).await.unwrap().status(), StatusCode::OK, "повторно не пишеться");

    // пошкоджений при передачі
    let mut broken = body.clone();
    broken[100] ^= 1;
    assert_eq!(put(sha.clone().replace('a', "b"), "x.docx", broken).await.unwrap().status(), StatusCode::BAD_REQUEST);
    let leftovers = std::fs::read_dir(s.st.cfg.data.join("tmp")).unwrap().count();
    assert_eq!(leftovers, 0, "тимчасові файли прибрано");
    // чужі формати і шляхи
    let exe = b"MZ".to_vec();
    assert_eq!(put(util::sha256_hex(&exe), "virus.exe", exe).await.unwrap().status(), StatusCode::BAD_REQUEST);
    assert_eq!(c.get(s.url("/api/files/..%2F..%2Fjournal.db")).send().await.unwrap().status(), StatusCode::BAD_REQUEST);

    // завантаження цілим і частинами
    let r = c.get(s.url(&format!("/api/files/{sha}"))).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(r.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().contains("filename*=UTF-8''%D0%9F"));
    assert!(r.headers()[header::CACHE_CONTROL].to_str().unwrap().contains("immutable"));
    assert_eq!(r.bytes().await.unwrap().to_vec(), body);
    let r = c.get(s.url(&format!("/api/files/{sha}"))).header(header::RANGE, "bytes=1000-1999").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT, "докачування");
    assert_eq!(r.bytes().await.unwrap().to_vec(), body[1000..2000].to_vec());
    assert_eq!(client().get(s.url(&format!("/api/files/{sha}"))).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);

    // на диску ім'я — лише хеш
    let path: String = sqlx::query_scalar("SELECT path FROM files").fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(path, format!("files/{}/{sha}.docx", &sha[..2]));
}

fn urlencode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'.' { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

#[tokio::test]
async fn site_is_served_compressed_and_cached() {
    let s = start().await;
    let c = client();
    let r = c.get(s.url("/")).header(header::ACCEPT_ENCODING, "br, gzip").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()[header::CACHE_CONTROL], "no-cache", "index.html перевіряється щоразу");
    assert_eq!(r.headers()[header::CONTENT_ENCODING], "br");
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    let etag = r.headers()[header::ETAG].clone();

    let r = c.get(s.url("/")).header(header::IF_NONE_MATCH, etag).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NOT_MODIFIED);

    let r = c.get(s.url("/js/app.js?v=1")).header(header::ACCEPT_ENCODING, "gzip").send().await.unwrap();
    assert_eq!(r.headers()[header::CONTENT_ENCODING], "gzip");
    assert!(r.headers()[header::CACHE_CONTROL].to_str().unwrap().contains("immutable"));
    assert!(r.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/javascript"));

    assert_eq!(c.get(s.url("/server/src/main.rs")).send().await.unwrap().status(), StatusCode::NOT_FOUND, "вихідний код сервера не роздається");
    assert_eq!(c.get(s.url("/tests/e2e_site.py")).send().await.unwrap().status(), StatusCode::NOT_FOUND);
    let r = c.get(s.url("/api/nope")).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
    let (st, h) = s.get(&c, "/healthz").await;
    assert_eq!((st, h["ok"].as_bool()), (StatusCode::OK, Some(true)));
}

#[tokio::test]
async fn identical_patch_creates_no_new_change() {
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    let (_, r1) = s.put(&c, "study", "CT-1", 0, json!({"id": "CT-1", "species": "Кіт"})).await;
    let (_, r2) = s.put(&c, "study", "CT-1", 0, json!({"species": "Кіт"})).await;
    assert_eq!(r1["results"][0]["rev"], r2["results"][0]["rev"], "повтор із черги браузера не плодить змін");
    let (_, r3) = s.put(&c, "study", "CT-1", 0, json!({"species": "Собака"})).await;
    assert!(r3["rev"].as_i64() > r1["rev"].as_i64());
    let log: (String, String) = sqlx::query_as("SELECT before, after FROM changes ORDER BY rev DESC LIMIT 1").fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(log, (r#"{"species":"Кіт"}"#.to_string(), r#"{"species":"Собака"}"#.to_string()), "у журналі лише змінене поле");
}
