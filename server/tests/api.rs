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
    let st = app::AppState::new(app::Config { data: dir.path().to_path_buf(), insecure_cookie: true, ..Default::default() }).await.unwrap();
    auth::create_user_db(&st.db, "admin", "Адмін Тестовий", "admin", "admin-pass-1").await.unwrap();
    auth::create_user_db(&st.db, "doc", "Лікар Тестовий", "doctor", "doctor-pass-1").await.unwrap();
    set_delete_password(&st).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = app::router(st.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Srv { base: format!("http://{addr}"), st, _dir: dir }
}

/// Пароль на видалення в тестах — «delete-pass-1».
async fn set_delete_password(st: &app::AppState) {
    ct_server::admin::put_setting(st, "delete_password", &json!({"hash": auth::hash_password("delete-pass-1")}), None).await.unwrap();
}

fn client() -> Client {
    ct_server::telegram::tls_init();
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
    /// Перевірити пароль на видалення для цих досліджень (як робить браузер перед видаленням).
    async fn allow_delete(&self, c: &Client, keys: &[&str]) {
        let (st, v) = self.post(c, "/api/delete-password/check", json!({"password": "delete-pass-1", "keys": keys})).await;
        assert_eq!(st, StatusCode::OK, "{v}");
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
    // логін: після 5 невдалих — затримка, але правильний пароль усе одно пускає (бот не може заблокувати лікаря)
    for _ in 0..5 {
        assert_eq!(s.post(&c, "/api/login", json!({"login": "doc", "password": "bad"})).await.0, StatusCode::UNAUTHORIZED);
    }
    let t = std::time::Instant::now();
    assert_eq!(s.post(&c, "/api/login", json!({"login": "doc", "password": "doctor-pass-1"})).await.0, StatusCode::OK, "лікар входить");
    assert!(t.elapsed() >= Duration::from_millis(900), "але з паузою");
    // адреса: 10 невдалих (різні логіни) → пауза 15 хв навіть для правильного пароля з цієї адреси
    let bot = client();
    for i in 0..10 {
        let r = bot.post(s.url("/api/login")).header("x-ct", "1").header("x-forwarded-for", "100.100.1.2")
            .json(&json!({"login": format!("u{i}"), "password": "bad"})).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
    let r = bot.post(s.url("/api/login")).header("x-ct", "1").header("x-forwarded-for", "100.100.1.2")
        .json(&json!({"login": "doc", "password": "doctor-pass-1"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS, "адресу бота заблоковано");
    let body: Value = r.json().await.unwrap();
    assert!(body["error"].as_str().unwrap().contains("хв"));
    // з іншої адреси лікар входить без проблем; бот не може підставити адресу першим значенням заголовка
    let r = client().post(s.url("/api/login")).header("x-ct", "1").header("x-forwarded-for", "100.100.1.2, 100.100.9.9")
        .json(&json!({"login": "doc", "password": "doctor-pass-1"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    // журнал входів бачить адмін
    let adm = s.login("admin", "admin-pass-1").await;
    let (st, log) = s.get(&adm, "/api/admin/logins").await;
    assert_eq!(st, StatusCode::OK);
    let l = log.as_array().unwrap();
    assert!(l.iter().any(|e| e["ip"] == "100.100.1.2" && e["reason"] == "throttled"));
    assert!(l.iter().filter(|e| e["ok"] == false && e["reason"] == "bad-password").count() >= 15);
    assert_eq!(s.get(&s.login("doc", "doctor-pass-1").await, "/api/admin/logins").await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn only_tailnet_and_allowed_accounts() {
    let s = start().await;
    let get = |xff: Option<&'static str>, extra: Option<(&'static str, &'static str)>| {
        let mut r = client().get(s.url("/"));
        if let Some(x) = xff { r = r.header("x-forwarded-for", x); }
        if let Some((k, v)) = extra { r = r.header(k, v); }
        r.send()
    };
    assert_eq!(get(None, None).await.unwrap().status(), StatusCode::OK, "з самого Pi");
    assert_eq!(get(Some("100.101.102.103"), None).await.unwrap().status(), StatusCode::OK, "з Tailscale");
    assert_eq!(get(Some("fd7a:115c:a1e0::5"), None).await.unwrap().status(), StatusCode::OK, "з Tailscale (IPv6)");
    assert_eq!(get(Some("8.8.8.8"), None).await.unwrap().status(), StatusCode::FORBIDDEN, "з інтернету — ні");
    assert_eq!(get(Some("100.101.102.103, 8.8.8.8"), None).await.unwrap().status(), StatusCode::FORBIDDEN, "підставлена перша адреса не допомагає");
    assert_eq!(get(Some("100.101.102.103"), Some(("tailscale-funnel-request", "?1"))).await.unwrap().status(), StatusCode::FORBIDDEN, "Funnel — ні");
    let r = get(Some("8.8.8.8"), None).await.unwrap();
    assert!(r.text().await.unwrap().contains("Tailscale"));
    // список дозволених облікових записів Tailscale
    let dir = tempfile::tempdir().unwrap();
    let st = app::AppState::new(app::Config { data: dir.path().to_path_buf(), insecure_cookie: true, allow_ts_users: vec!["likar@gmail.com".into()], ..Default::default() }).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app::router(st)).await.unwrap() });
    let g = |who: &'static str| client().get(format!("{base}/")).header("x-forwarded-for", "100.64.0.9").header("tailscale-user-login", who).send();
    assert_eq!(g("Likar@Gmail.com").await.unwrap().status(), StatusCode::OK);
    assert_eq!(g("chuzhyi@gmail.com").await.unwrap().status(), StatusCode::FORBIDDEN);
    // режим --allow-public
    let dir2 = tempfile::tempdir().unwrap();
    let st2 = app::AppState::new(app::Config { data: dir2.path().to_path_buf(), insecure_cookie: true, allow_public: true, ..Default::default() }).await.unwrap();
    let l2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let b2 = format!("http://{}", l2.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l2, app::router(st2)).await.unwrap() });
    assert_eq!(client().get(format!("{b2}/")).header("x-forwarded-for", "8.8.8.8").send().await.unwrap().status(), StatusCode::OK);
}

#[tokio::test]
async fn security_headers_and_weak_passwords() {
    let s = start().await;
    let r = client().get(s.url("/")).send().await.unwrap();
    let h = r.headers();
    let csp = h.get("content-security-policy").unwrap().to_str().unwrap();
    assert!(csp.contains("default-src 'self'") && csp.contains("frame-ancestors 'none'") && !csp.contains("script-src 'self' 'unsafe-inline'"), "{csp}");
    assert!(h.get("strict-transport-security").is_some());
    let adm = s.login("admin", "admin-pass-1").await;
    for (pw, why) in [("password123", "поширений"), ("qwertyuiop", "поширений"), ("ivanenko2026", "логін із цифрами")] {
        let (st, b) = s.post(&adm, "/api/admin/users", json!({"login": "ivanenko", "name": "Іваненко", "role": "doctor", "password": pw})).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{why}: {b}");
    }
    let doc = s.login("doc", "doctor-pass-1").await;
    let (st, _) = s.post(&doc, "/api/me/password", json!({"old": "doctor-pass-1", "new": "12345678"})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "зміна на слабкий пароль");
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
    s.allow_delete(&pc1, &["CT-0001"]).await;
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
    s.allow_delete(&pc1, &["CT-9"]).await;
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
    s.allow_delete(&c, &["B"]).await;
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
    let fake = b"MZ\x90\x00 not a document".to_vec();
    let r = put(util::sha256_hex(&fake), "protocol.docx", fake.clone()).await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST, "програма з розширенням .docx не приймається");
    assert!(r.text().await.unwrap().contains("не справжній DOCX"));
    let fake_pdf = b"PK\x03\x04 zip".to_vec();
    assert_eq!(put(util::sha256_hex(&fake_pdf), "scan.pdf", fake_pdf).await.unwrap().status(), StatusCode::BAD_REQUEST);
    let pdf = b"%PDF-1.4 synthetic".to_vec();
    assert_eq!(put(util::sha256_hex(&pdf), "scan.pdf", pdf).await.unwrap().status(), StatusCode::CREATED);
    assert_eq!(c.get(s.url("/api/files/..%2F..%2Fjournal.db")).send().await.unwrap().status(), StatusCode::BAD_REQUEST);

    // завантаження цілим і частинами
    let r = c.get(s.url(&format!("/api/files/{sha}"))).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(r.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().contains("filename*=UTF-8''%D0%9F"));
    assert!(r.headers()[header::CACHE_CONTROL].to_str().unwrap().contains("immutable"));
    assert_eq!(r.bytes().await.unwrap().to_vec(), body);
    for q in ["?download=1", "?download=true"] {
        let r = c.get(s.url(&format!("/api/files/{sha}{q}"))).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::OK, "{q}");
        assert!(r.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment"), "{q}");
    }
    let r = c.get(s.url(&format!("/api/files/{sha}"))).header(header::RANGE, "bytes=1000-1999").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT, "докачування");
    assert_eq!(r.bytes().await.unwrap().to_vec(), body[1000..2000].to_vec());
    assert_eq!(client().get(s.url(&format!("/api/files/{sha}"))).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);

    // на диску ім'я — лише хеш
    let path: String = sqlx::query_scalar("SELECT path FROM files WHERE sha256 = ?").bind(&sha).fetch_one(&s.st.db.read).await.unwrap();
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

/// Сервер з робітником PDF; `soffice` — шлях до програми-перетворювача.
async fn start_pdf(soffice: &str) -> Srv {
    let dir = tempfile::tempdir().unwrap();
    let cfg = app::Config { data: dir.path().to_path_buf(), insecure_cookie: true, soffice: Some(soffice.into()), ..Default::default() };
    let st = app::AppState::new(cfg).await.unwrap();
    auth::create_user_db(&st.db, "doc", "Лікар Тестовий", "doctor", "doctor-pass-1").await.unwrap();
    set_delete_password(&st).await;
    ct_server::pdf::spawn_worker(st.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let router = app::router(st.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Srv { base: format!("http://{addr}"), st, _dir: dir }
}

/// Підставний «LibreOffice»: пише PDF у --outdir; файл з «FAIL» усередині — помилка.
fn fake_soffice(dir: &std::path::Path) -> String {
    let p = dir.join("fake-soffice.sh");
    std::fs::write(
        &p,
        "#!/bin/sh\nout=''\nprev=''\nfor a in \"$@\"; do [ \"$prev\" = --outdir ] && out=\"$a\"; prev=\"$a\"; src=\"$a\"; done\n\
         if grep -q FAIL \"$src\"; then echo 'зламаний документ' >&2; exit 1; fi\n\
         b=$(basename \"$src\" .docx)\nprintf '%%PDF-1.4\\n1 0 obj << /Type /Pages >> endobj 2 0 obj << /Type /Page >> endobj 3 0 obj << /Type /Page >> endobj\\n' > \"$out/$b.pdf\"\n",
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p.display().to_string()
}

async fn wait_pdf(s: &Srv, c: &Client, sha: &str, want: &str) -> Value {
    for _ in 0..200 {
        let (_, m) = s.get(c, &format!("/api/files/{sha}/meta")).await;
        if m["pdf_status"] == want {
            return m;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("PDF не дійшов до стану {want}");
}

#[tokio::test]
async fn docx_to_pdf_queue() {
    let tools = tempfile::tempdir().unwrap();
    let s = start_pdf(&fake_soffice(tools.path())).await;
    let c = s.login("doc", "doctor-pass-1").await;
    let put = |b: Vec<u8>, name: &str| c.put(s.url(&format!("/api/files/{}?name={}", util::sha256_hex(&b), urlencode(name)))).header("x-ct", "1").body(b).send();

    let body = fake_docx(5000);
    let sha = util::sha256_hex(&body);
    assert_eq!(put(body, "Протокол Барсік.docx").await.unwrap().status(), StatusCode::CREATED);
    let m = wait_pdf(&s, &c, &sha, "ready").await;
    let pdf_sha = m["pdf_sha256"].as_str().unwrap().to_string();
    let pages: Option<i64> = sqlx::query_scalar("SELECT pdf_pages FROM files WHERE sha256 = ?").bind(&sha).fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(pages, Some(2), "сторінки без /Pages");

    // перегляд: PDF у вкладці, ім'я як у протоколу, без загальної CSP сайту
    let r = c.get(s.url(&format!("/api/files/{sha}/pdf"))).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()[header::CONTENT_TYPE], "application/pdf");
    let disp = r.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().to_string();
    assert!(disp.starts_with("inline") && disp.contains(".pdf"), "{disp}");
    assert!(!r.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("object-src"));
    assert!(r.bytes().await.unwrap().starts_with(b"%PDF-"));
    // PDF — окремий файл, оригінал DOCX не змінився
    let (st, pm) = s.get(&c, &format!("/api/files/{pdf_sha}/meta")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pm["name"], "Протокол Барсік.pdf");
    assert!(c.get(s.url(&format!("/api/files/{sha}"))).send().await.unwrap().bytes().await.unwrap().starts_with(b"PK"));
    // без входу — ні
    assert_eq!(client().get(s.url(&format!("/api/files/{sha}/pdf"))).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);

    // зламаний документ: зрозуміла сторінка з посиланням на DOCX, потім повтор
    let mut bad = b"PK\x03\x04 FAIL ".to_vec();
    bad.extend(fake_docx(100));
    let bad_sha = util::sha256_hex(&bad);
    put(bad.clone(), "<script>x</script>.docx").await.unwrap();
    let m = wait_pdf(&s, &c, &bad_sha, "failed").await;
    assert!(m["pdf_status"] == "failed");
    let r = c.get(s.url(&format!("/api/files/{bad_sha}/pdf"))).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let t = r.text().await.unwrap();
    assert!(t.contains("зламаний документ") && t.contains("?download=1"), "{t}");
    assert!(!t.contains("<script>x"), "ім'я файлу екрановано");
    let r = c.get(s.url(&format!("/api/files/{bad_sha}/pdf"))).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(r.text().await.unwrap().contains("зламаний документ"));
    assert_eq!(c.post(s.url(&format!("/api/files/{bad_sha}/pdf"))).send().await.unwrap().status(), StatusCode::FORBIDDEN, "без X-CT");
    let (st, m) = s.post(&c, &format!("/api/files/{bad_sha}/pdf"), json!({})).await;
    assert_eq!(st, StatusCode::OK);
    assert!(m["pdf_status"] == "queued" || m["pdf_status"] == "processing");
    wait_pdf(&s, &c, &bad_sha, "failed").await;

    // PDF-файл відкривається сам собою
    let pdf = b"%PDF-1.4 scan".to_vec();
    let psha = util::sha256_hex(&pdf);
    put(pdf, "скан.pdf").await.unwrap();
    let r = c.get(s.url(&format!("/api/files/{psha}/pdf"))).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(r.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("inline"));
    assert_eq!(std::fs::read_dir(s.st.cfg.data.join("tmp")).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with("pdf-")).count(), 0, "тимчасові теки прибрано");
}

#[tokio::test]
async fn pdf_waiting_page_and_restart() {
    // без робітника: файл чекає, вкладка показує сторінку, що оновлюється сама
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    let body = fake_docx(1000);
    let sha = util::sha256_hex(&body);
    c.put(s.url(&format!("/api/files/{sha}?name=a.docx"))).header("x-ct", "1").body(body).send().await.unwrap();
    let r = c.get(s.url(&format!("/api/files/{sha}/pdf"))).header(header::ACCEPT, "text/html,*/*").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::ACCEPTED);
    let t = r.text().await.unwrap();
    assert!(t.contains("http-equiv=\"refresh\"") && t.contains("Готую PDF"), "{t}");
    let (st, j) = s.get(&c, &format!("/api/files/{sha}/pdf")).await;
    assert_eq!(st, StatusCode::ACCEPTED);
    assert_eq!(j["status"], "queued");
    // «завислий» після перезапуску повертається в чергу
    sqlx::query("UPDATE files SET pdf_status = 'processing'").execute(&s.st.db.write).await.unwrap();
    ct_server::pdf::reset_stuck(&s.st).await.unwrap();
    assert_eq!(s.get(&c, &format!("/api/files/{sha}/meta")).await.1["pdf_status"], "queued");
}

/// Справжній LibreOffice, якщо встановлений (на Pi і в CI з LibreOffice). Документ — синтетичний.
#[tokio::test]
async fn real_libreoffice_if_installed() {
    let Ok(docx) = std::env::var("CT_TEST_DOCX") else {
        eprintln!("пропущено: задайте CT_TEST_DOCX=<синтетичний.docx>");
        return;
    };
    let s = start_pdf("soffice").await;
    let c = s.login("doc", "doctor-pass-1").await;
    let body = std::fs::read(docx).unwrap();
    let sha = util::sha256_hex(&body);
    c.put(s.url(&format!("/api/files/{sha}?name=test.docx"))).header("x-ct", "1").body(body).send().await.unwrap();
    for _ in 0..1200 {
        let (_, m) = s.get(&c, &format!("/api/files/{sha}/meta")).await;
        if m["pdf_status"] == "ready" {
            let r = c.get(s.url(&format!("/api/files/{sha}/pdf"))).send().await.unwrap();
            assert!(r.bytes().await.unwrap().starts_with(b"%PDF-"));
            return;
        }
        assert_ne!(m["pdf_status"], "failed", "{m}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("LibreOffice не встиг");
}

/// Чекає, поки умова на диску справдиться (папки оновлюються у фоні після збереження).
async fn wait_disk(what: &str, f: impl Fn() -> bool) {
    for _ in 0..200 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("не дочекались: {what}");
}

fn tree(root: &std::path::Path) -> Vec<String> {
    fn walk(base: &std::path::Path, p: &std::path::Path, out: &mut Vec<String>) {
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                let path = e.path();
                if path.is_dir() {
                    walk(base, &path, out);
                } else {
                    out.push(path.strip_prefix(base).unwrap().display().to_string());
                }
            }
        }
    }
    let mut out = vec![];
    for r in ["Дослідження", "_кошик"] {
        walk(root, &root.join(r), &mut out);
    }
    out.sort();
    out
}

#[tokio::test]
async fn study_folders_follow_records() {
    use std::os::unix::fs::MetadataExt;
    let tools = tempfile::tempdir().unwrap();
    let s = start_pdf(&fake_soffice(tools.path())).await;
    let c = s.login("doc", "doctor-pass-1").await;
    let data = s.st.cfg.data.clone();
    let upload = |b: Vec<u8>| {
        let c = c.clone();
        let url = s.url(&format!("/api/files/{}?name=p.docx", util::sha256_hex(&b)));
        async move { c.put(url).header("x-ct", "1").body(b).send().await.unwrap() }
    };
    let v1 = fake_docx(2000);
    let sha1 = util::sha256_hex(&v1);
    upload(v1).await;

    // нове КТ з протоколом
    let st = json!({"id": "0123", "patientName": "Барсік", "date": "2026-03-05", "modality": "", "protocolFile": {"name": "p.docx", "sha256": sha1}});
    let (code, _) = s.put(&c, "study", "u-1", 0, st).await;
    assert_eq!(code, StatusCode::OK);
    let dir = data.join("Дослідження/КТ/2026/CT-0123 Барсік");
    wait_disk("DOCX і PDF у папці", || dir.join("CT-0123 Барсік.docx").exists() && dir.join("CT-0123 Барсік.pdf").exists()).await;
    // жорстке посилання на сховище: та сама інформація на диску, місце не дублюється
    let store: String = sqlx::query_scalar("SELECT path FROM files WHERE sha256 = ?").bind(&sha1).fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(std::fs::metadata(dir.join("CT-0123 Барсік.docx")).unwrap().ino(), std::fs::metadata(data.join(&store)).unwrap().ino());

    // змінили кличку і рік → папку перейменовано й перенесено, старі порожні теки прибрано
    s.put(&c, "study", "u-1", 0, json!({"patientName": "Барсік Другий", "date": "2025-12-31"})).await;
    let dir2 = data.join("Дослідження/КТ/2025/CT-0123 Барсік Другий");
    wait_disk("перейменування", || dir2.join("CT-0123 Барсік Другий.docx").exists()).await;
    assert!(dir2.join("CT-0123 Барсік Другий.pdf").exists());
    assert!(!data.join("Дослідження/КТ/2026").exists(), "порожня тека року прибрана");

    // нова версія протоколу → стара в _попередні/
    let v2 = fake_docx(3000);
    let sha2 = util::sha256_hex(&v2);
    upload(v2).await;
    s.put(&c, "study", "u-1", 0, json!({"protocolFile": {"name": "p2.docx", "sha256": sha2}})).await;
    wait_disk("нова версія з PDF", || {
        let t = tree(&data);
        t.iter().filter(|p| p.contains("/_попередні/")).count() == 2 && dir2.join("CT-0123 Барсік Другий.pdf").exists()
    })
    .await;
    let cur = std::fs::read(dir2.join("CT-0123 Барсік Другий.docx")).unwrap();
    assert_eq!(util::sha256_hex(&cur), sha2, "поточна — нова версія");

    // рентген: ID вже з приставкою — не дублюється; погані символи в кличці
    s.put(&c, "study", "u-2", 0, json!({"id": "RG-0045", "patientName": "Рекс/../../x", "date": "2026-01-02", "modality": "xray"})).await;
    wait_disk("папка рентгену", || data.join("Дослідження/Рентген/2026/RG-0045 Рекс_.._.._x").is_dir()).await;
    // однаковий ID у двох рентгенів — сервер дає другому «-дубль», і папка в нього своя
    s.put(&c, "study", "u-3", 0, json!({"id": "RG-0045", "patientName": "Рекс/../../x", "date": "2026-02-02", "modality": "xray"})).await;
    wait_disk("друга папка", || data.join("Дослідження/Рентген/2026/RG-0045-дубль Рекс_.._.._x").is_dir()).await;
    // без дати
    s.put(&c, "study", "u-4", 0, json!({"id": "7", "patientName": "Бакс", "modality": "dysplasia"})).await;
    wait_disk("дисплазія без дати", || data.join("Дослідження/Дисплазія/Без дати/DYS-7 Бакс").is_dir()).await;

    // кошик і повернення
    s.allow_delete(&c, &["u-1"]).await;
    s.post(&c, "/api/changes", json!({"ops": [{"kind": "study", "key": "u-1", "delete": true}]})).await;
    let trash = data.join("_кошик/КТ/2025/CT-0123 Барсік Другий");
    wait_disk("у кошику", || trash.join("CT-0123 Барсік Другий.docx").exists()).await;
    assert!(!dir2.exists());
    s.post(&c, "/api/changes", json!({"ops": [{"kind": "study", "key": "u-1", "restore": true}]})).await;
    wait_disk("повернуто", || dir2.join("CT-0123 Барсік Другий.docx").exists()).await;
    assert!(dir2.join("_попередні").is_dir(), "попередні версії повернулись разом з папкою");
    assert!(!data.join("_кошик/КТ").exists());

    // повна перевірка нічого не змінює; зникла вручну папка відновлюється
    tokio::time::sleep(Duration::from_millis(200)).await;
    let before = tree(&data);
    assert_eq!(ct_server::folders::sync_all(&s.st).await.unwrap(), 4);
    assert_eq!(tree(&data), before);
    std::fs::remove_dir_all(&dir2).unwrap();
    ct_server::folders::sync_all(&s.st).await.unwrap();
    assert!(dir2.join("CT-0123 Барсік Другий.docx").exists() && dir2.join("CT-0123 Барсік Другий.pdf").exists());

    // протокол прибрали — файли не зникають, а йдуть у _попередні/
    s.put(&c, "study", "u-1", 0, json!({"protocolFile": null})).await;
    wait_disk("без протоколу", || !dir2.join("CT-0123 Барсік Другий.docx").exists()).await;
    assert!(std::fs::read_dir(dir2.join("_попередні")).unwrap().count() >= 2);
}

#[test]
fn folder_names_are_safe() {
    use ct_server::folders::{clean, wanted_dir};
    assert_eq!(clean("  a:b*c?\"d<e>f|g\\h/i  ", 80), "a_b_c__d_e_f_g_h_i");
    assert_eq!(clean("...", 80), "");
    assert_eq!(clean("a\nb   c", 80), "a_b c");
    assert_eq!(wanted_dir(&json!({"id": "CT-5", "patientName": "Мурка"}), "u-x", false), "Дослідження/КТ/Без дати/CT-5 Мурка");
    assert_eq!(wanted_dir(&json!({"id": "ct-5", "date": "2024-05-01"}), "u-x", true), "_кошик/КТ/2024/ct-5");
    assert_eq!(wanted_dir(&json!({"patientName": ""}), "u-abcdef123456789", false), "Дослідження/КТ/Без дати/u-abcdef1234");
}

#[tokio::test]
async fn study_ids_unique_per_type() {
    let s = start().await;
    let c = s.login("doc", "doctor-pass-1").await;
    let study = |id: &str, m: &str| json!({"id": id, "modality": m, "patientName": "Барсік", "date": "2026-03-05"});
    let id_of = |key: &'static str| {
        let s = &s;
        async move { sqlx::query_scalar::<_, String>("SELECT study_id FROM records WHERE key = ?").bind(key).fetch_one(&s.st.db.read).await.unwrap() }
    };

    s.put(&c, "study", "u-b", 0, study("CT-1", "")).await;
    // старший ключ (u-a < u-b) з тим самим ID (інший регістр і пробіл) — ID лишається за ним, той, що в базі, стає дублем
    let (code, r) = s.put(&c, "study", "u-a", 0, study(" ct-1", "ct")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(r["renamed"][0]["key"], "u-b", "{r}");
    assert_eq!(id_of("u-b").await, "ct-1-дубль");
    // молодший ключ — дублем стає він сам, наступний вільний номер
    let (_, r) = s.put(&c, "study", "u-c", 0, study("CT-1", "")).await;
    assert_eq!(r["renamed"][0]["key"], "u-c");
    assert_eq!(r["renamed"][0]["was"], "CT-1");
    assert_eq!(id_of("u-c").await, "ct-1-дубль2");
    let data: String = sqlx::query_scalar("SELECT data FROM records WHERE key = 'u-c'").fetch_one(&s.st.db.read).await.unwrap();
    let d: Value = serde_json::from_str(&data).unwrap();
    assert_eq!(d["idClash"]["was"], "CT-1", "позначка для червоної смуги на сайті");
    // інший тип — той самий номер дозволено
    let (_, r) = s.put(&c, "study", "u-x", 0, study("CT-1", "xray")).await;
    assert!(r.get("renamed").is_none(), "{r}");
    // перейменування іншого запису — звичайна зміна від сервера, браузери її отримають
    let (_, ch) = s.get(&c, "/api/changes?since=0").await;
    assert!(ch["items"].as_array().unwrap().iter().any(|i| i["key"] == "u-b" && i["data"]["id"] == "ct-1-дубль"));
    let sys: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM changes WHERE key = 'u-b' AND user_id IS NULL").fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(sys, 1);

    // кошик не рахується; відновлення в зайнятий ID — за тим самим правилом
    s.allow_delete(&c, &["u-a"]).await;
    s.post(&c, "/api/changes", json!({"ops": [{"kind": "study", "key": "u-a", "delete": true}]})).await;
    let (_, r) = s.put(&c, "study", "u-d", 0, study("CT-1", "")).await;
    assert!(r.get("renamed").is_none(), "ID у кошику вільний: {r}");
    let (_, r) = s.post(&c, "/api/changes", json!({"ops": [{"kind": "study", "key": "u-a", "restore": true}]})).await;
    assert_eq!(r["renamed"][0]["key"], "u-d", "старший відновлений запис повертає собі ID: {r}");
    // зміна, що нічого не міняє, не створює дублів і нової зміни
    let (_, r) = s.put(&c, "study", "u-a", 0, json!({"patientName": "Барсік"})).await;
    assert!(r.get("renamed").is_none());

    // база не дозволить двох однакових ID навіть в обхід сервера
    let dup = sqlx::query("INSERT INTO records(kind, key, data, rev, updated_at, deleted) VALUES ('study', 'u-zz', '{\"id\":\"CT-1\"}', 1, 'x', 0)").execute(&s.st.db.write).await;
    assert!(dup.is_err(), "унікальний індекс");
    // пошук за датою й типом іде по індексу
    let plan: Vec<(i64, i64, i64, String)> =
        sqlx::query_as("EXPLAIN QUERY PLAN SELECT key FROM records WHERE kind = 'study' AND modality = 'ct' AND study_date >= '2026-01-01'").fetch_all(&s.st.db.read).await.unwrap();
    assert!(plan.iter().any(|p| p.3.contains("USING INDEX records_study_modality_date")), "{plan:?}");
    let plan: Vec<(i64, i64, i64, String)> = sqlx::query_as("EXPLAIN QUERY PLAN SELECT key FROM records WHERE kind = 'study' AND owner = 'x'").fetch_all(&s.st.db.read).await.unwrap();
    assert!(plan.iter().any(|p| p.3.contains("records_study_owner")), "{plan:?}");
}

#[tokio::test]
async fn existing_duplicates_resolved_on_start() {
    let dir = tempfile::tempdir().unwrap();
    {
        let st = app::AppState::new(app::Config { data: dir.path().to_path_buf(), ..Default::default() }).await.unwrap();
        // база зі старої версії: індексу ще не було, дублі є
        sqlx::query("DROP INDEX records_study_id_uniq").execute(&st.db.write).await.unwrap();
        for (k, id, m) in [("u-2", "0123", ""), ("id:0123", "0123", ""), ("u-1", "0123 ", "ct"), ("u-3", "0123", "xray"), ("u-4", "0123", "")] {
            sqlx::query("INSERT INTO records(kind, key, data, rev, updated_at, deleted) VALUES ('study', ?, ?, 1, 'x', ?)")
                .bind(k)
                .bind(json!({"id": id, "modality": m}).to_string())
                .bind(k == "u-4")
                .execute(&st.db.write)
                .await
                .unwrap();
        }
    }
    let st = app::AppState::new(app::Config { data: dir.path().to_path_buf(), ..Default::default() }).await.unwrap();
    let ids: Vec<(String, String)> = sqlx::query_as("SELECT key, study_id FROM records ORDER BY key").fetch_all(&st.db.read).await.unwrap();
    assert_eq!(
        ids,
        vec![
            ("id:0123".into(), "0123".into()), // найстаріший лишає ID
            ("u-1".into(), "0123-дубль".into()),
            ("u-2".into(), "0123-дубль2".into()),
            ("u-3".into(), "0123".into()),     // рентген — інший тип
            ("u-4".into(), "0123".into()),     // у кошику — не рахується
        ]
    );
    let idx: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name = 'records_study_id_uniq'").fetch_one(&st.db.read).await.unwrap();
    assert_eq!(idx, 1);
    let log: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM changes WHERE user_id IS NULL").fetch_one(&st.db.read).await.unwrap();
    assert_eq!(log, 2, "перейменування — в журналі змін (дійдуть до браузерів)");
}

/// Браузер, що читає зміни під час чужих записів, отримує всі: номер у відповіді не «перестрибує» запис,
/// збережений між вибіркою і відповіддю (інакше він губився для цього браузера назавжди).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn changes_not_lost_under_concurrent_writes() {
    let s = std::sync::Arc::new(start().await);
    let w = s.login("doc", "doctor-pass-1").await;
    let r = s.login("doc", "doctor-pass-1").await;
    let writers: Vec<_> = (0..4)
        .map(|t| {
            let (s, w) = (s.clone(), w.clone());
            tokio::spawn(async move {
                for i in 0..60 {
                    let (st, _) = s.put(&w, "study", &format!("R-{t}-{i}"), 0, json!({"n": i})).await;
                    assert_eq!(st, StatusCode::OK);
                }
            })
        })
        .collect();
    let (mut rev, mut seen) = (0i64, std::collections::HashSet::new());
    let read = async |rev: &mut i64, seen: &mut std::collections::HashSet<String>| {
        let (_, ch) = s.get(&r, &format!("/api/changes?since={rev}")).await;
        for it in ch["items"].as_array().unwrap() {
            seen.insert(it["key"].as_str().unwrap().to_string());
        }
        *rev = ch["rev"].as_i64().unwrap();
    };
    while !writers.iter().all(|h| h.is_finished()) {
        read(&mut rev, &mut seen).await;
    }
    for h in writers {
        h.await.unwrap();
    }
    read(&mut rev, &mut seen).await;
    assert_eq!(seen.len(), 240, "браузер пропустив {} змін", 240 - seen.len());
}

/// Пароль на видалення зберігає й перевіряє сервер: без нього дослідження не видалити навіть прямим запитом.
#[tokio::test]
async fn delete_needs_server_side_password() {
    let s = start().await;
    let doc = s.login("doc", "doctor-pass-1").await;
    let adm = s.login("admin", "admin-pass-1").await;
    s.put(&doc, "study", "d-1", 0, json!({"id": "CT-77", "patientName": "Тест"})).await;

    // прямий запит на видалення без пароля — не прийнято, запис лишився
    let (st, r) = s.post(&doc, "/api/changes", json!({"ops": [{"kind": "study", "key": "d-1", "delete": true}]})).await;
    assert_eq!(st, StatusCode::OK);
    assert!(r["results"][0]["denied"].is_string(), "{r}");
    let del: bool = sqlx::query_scalar("SELECT deleted FROM records WHERE key = 'd-1'").fetch_one(&s.st.db.read).await.unwrap();
    assert!(!del, "без пароля не видалено");

    // невірний пароль; дозвіл лише на свої ключі й лише один раз
    let (st, _) = s.post(&doc, "/api/delete-password/check", json!({"password": "wrong", "keys": ["d-1"]})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    s.allow_delete(&doc, &["d-1"]).await;
    let (_, r) = s.post(&doc, "/api/changes", json!({"ops": [{"kind": "study", "key": "d-1", "delete": true}]})).await;
    assert!(r["results"][0].get("denied").is_none(), "з паролем видалено: {r}");
    s.post(&doc, "/api/changes", json!({"ops": [{"kind": "study", "key": "d-1", "restore": true}]})).await;
    let (_, r) = s.post(&doc, "/api/changes", json!({"ops": [{"kind": "study", "key": "d-1", "delete": true}]})).await;
    assert!(r["results"][0]["denied"].is_string(), "дозвіл одноразовий: {r}");

    // старий «спільний пароль» браузерів більше не приймається
    let (_, r) = s.put(&doc, "shared", "password", 0, json!({"h": "x", "s": "y", "at": "2099-01-01T00:00:00.000Z"})).await;
    assert!(r["results"][0]["denied"].is_string(), "{r}");

    // змінює лише адміністратор; ключ назовні не віддається
    assert_eq!(s.post(&doc, "/api/admin/delete-password", json!({})).await.0, StatusCode::METHOD_NOT_ALLOWED);
    let r = doc.put(s.url("/api/admin/delete-password")).header("x-ct", "1").json(&json!({"password": "new-delete-77"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = adm.put(s.url("/api/admin/delete-password")).header("x-ct", "1").json(&json!({"password": "short"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST, "слабкий пароль");
    let r = adm.put(s.url("/api/admin/delete-password")).header("x-ct", "1").json(&json!({"password": "new-delete-77"})).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let (_, v) = s.get(&adm, "/api/admin/delete-password").await;
    assert_eq!(v, json!({"set": true}));
    let (st, _) = s.post(&doc, "/api/delete-password/check", json!({"password": "delete-pass-1", "keys": []})).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "старий пароль більше не діє");
    let (st, _) = s.post(&doc, "/api/delete-password/check", json!({"password": "new-delete-77", "keys": []})).await;
    assert_eq!(st, StatusCode::OK);

    // підбір: після 10 невдалих спроб — пауза навіть для правильного
    for _ in 0..10 {
        s.post(&doc, "/api/delete-password/check", json!({"password": "nope", "keys": []})).await;
    }
    let (st, _) = s.post(&doc, "/api/delete-password/check", json!({"password": "new-delete-77", "keys": []})).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
}
