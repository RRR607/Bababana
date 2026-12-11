//! Telegram на сервері: налаштування (лише адмін), черга, надсилання PDF через підставний Bot API.
//! Дані — синтетичні.

use axum::{extract::State, routing::any, Router};
use ct_server::{app, auth, util};
use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Підставний Telegram: запам'ятовує виклики; `mode` — як відповідати на sendDocument.
#[derive(Clone, Default)]
struct Tg {
    calls: Arc<Mutex<Vec<(String, String)>>>,
    mode: Arc<Mutex<&'static str>>,
}

async fn tg_handler(State(tg): State<Tg>, uri: axum::http::Uri, body: axum::body::Bytes) -> (StatusCode, String) {
    let path = uri.path().to_string();
    let method = path.rsplit('/').next().unwrap_or("").to_string();
    tg.calls.lock().unwrap().push((path.clone(), String::from_utf8_lossy(&body).to_string()));
    if !path.starts_with("/botGOOD:TOKEN/") {
        return (StatusCode::UNAUTHORIZED, json!({"ok": false, "description": "Unauthorized"}).to_string());
    }
    let mode = *tg.mode.lock().unwrap();
    match (method.as_str(), mode) {
        ("sendDocument", "down") => (StatusCode::BAD_GATEWAY, json!({"ok": false, "description": "Bad Gateway"}).to_string()),
        ("sendDocument", "nochat") => (StatusCode::BAD_REQUEST, json!({"ok": false, "description": "Bad Request: chat not found"}).to_string()),
        ("getMe", _) => (StatusCode::OK, json!({"ok": true, "result": {"username": "ct_test_bot"}}).to_string()),
        ("getUpdates", _) => (StatusCode::OK, json!({"ok": true, "result": [{"message": {"chat": {"id": -100123, "title": "Клініка", "type": "supergroup"}}}]}).to_string()),
        _ => (StatusCode::OK, json!({"ok": true, "result": {"message_id": 77}}).to_string()),
    }
}

struct Srv {
    base: String,
    st: app::AppState,
    tg: Tg,
    _dir: tempfile::TempDir,
}

async fn start() -> Srv {
    let tg = Tg::default();
    *tg.mode.lock().unwrap() = "ok";
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_url = format!("http://{}", l.local_addr().unwrap());
    let r = Router::new().route("/{*p}", any(tg_handler)).with_state(tg.clone());
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });

    let dir = tempfile::tempdir().unwrap();
    let cfg = app::Config { data: dir.path().to_path_buf(), insecure_cookie: true, telegram_api: Some(tg_url), ..Default::default() };
    let st = app::AppState::new(cfg).await.unwrap();
    auth::create_user_db(&st.db, "admin", "Адмін Тестовий", "admin", "admin-pass-1").await.unwrap();
    auth::create_user_db(&st.db, "doc", "Лікар Тестовий", "doctor", "doctor-pass-1").await.unwrap();
    ct_server::telegram::spawn_worker(st.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let router = app::router(st.clone());
    tokio::spawn(async move { axum::serve(l, router).await.unwrap() });
    Srv { base, st, tg, _dir: dir }
}

impl Srv {
    async fn login(&self, login: &str, pw: &str) -> Client {
        ct_server::telegram::tls_init();
        let c = Client::builder().cookie_store(true).build().unwrap();
        let r = c.post(format!("{}/api/login", self.base)).header("x-ct", "1").json(&json!({"login": login, "password": pw})).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::OK);
        c
    }
    async fn req(&self, c: &Client, m: &str, p: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut r = c.request(m.parse().unwrap(), format!("{}{}", self.base, p)).header("x-ct", "1");
        if let Some(b) = body {
            r = r.json(&b);
        }
        let r = r.send().await.unwrap();
        let s = r.status();
        (s, r.json().await.unwrap_or(Value::Null))
    }
    fn sent(&self) -> Vec<String> {
        self.tg.calls.lock().unwrap().iter().filter(|(p, _)| p.ends_with("/sendDocument")).map(|(_, b)| b.clone()).collect()
    }
    /// Чекає, поки дослідження зникне з черги «queued/sending».
    async fn settle(&self, c: &Client, key: &str) -> Value {
        for _ in 0..200 {
            let (_, s) = self.req(c, "GET", "/api/telegram", None).await;
            let q = s["queue"].as_array().unwrap().iter().find(|x| x["key"] == key).cloned();
            if !q.as_ref().is_some_and(|x| x["status"] == "queued" || x["status"] == "sending") {
                return q.unwrap_or(Value::Null);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let (_, q) = self.req(c, "GET", "/api/telegram", None).await;
        let nt: Vec<(String, String)> = sqlx::query_as("SELECT next_try_at, status FROM telegram_queue").fetch_all(&self.st.db.read).await.unwrap();
        panic!("черга Telegram не дійшла до кінця для {key}: {q} {nt:?} now={}", util::now());
    }
}

#[tokio::test]
async fn telegram_on_server() {
    let s = start().await;
    let admin = s.login("admin", "admin-pass-1").await;
    let doc = s.login("doc", "doctor-pass-1").await;

    // налаштовує лише адмін; ключ назад не віддається
    assert_eq!(s.req(&doc, "GET", "/api/admin/telegram", None).await.0, StatusCode::FORBIDDEN);
    assert_eq!(s.req(&doc, "PUT", "/api/admin/telegram", Some(json!({"token": "X", "chat_id": "1"}))).await.0, StatusCode::FORBIDDEN);
    let (_, st0) = s.req(&doc, "GET", "/api/telegram", None).await;
    assert_eq!(st0["configured"], false);
    let (code, _) = s.req(&doc, "POST", "/api/telegram/send", Some(json!({"key": "u-1", "sha256": "0".repeat(64)}))).await;
    assert_eq!(code, StatusCode::BAD_REQUEST, "без налаштувань у чергу не ставимо");

    let (code, e) = s.req(&admin, "POST", "/api/admin/telegram/find", Some(json!({"token": "BAD"}))).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    assert!(e["error"].as_str().unwrap_or("").contains("невірний ключ"), "{e}");
    let (_, f) = s.req(&admin, "POST", "/api/admin/telegram/find", Some(json!({"token": "GOOD:TOKEN"}))).await;
    assert_eq!(f["bot"], "ct_test_bot");
    assert_eq!(f["chats"][0]["id"], "-100123");
    let (code, v) = s.req(&admin, "PUT", "/api/admin/telegram", Some(json!({"token": "GOOD:TOKEN", "chat_id": " -100123 ", "chat_title": "Клініка"}))).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(v["token_set"], true);
    assert_eq!(v["chat_id"], "-100123");
    assert!(v.get("token").is_none(), "ключ у відповідь не потрапляє");
    // зміна чату без повторного введення ключа
    let (_, v) = s.req(&admin, "PUT", "/api/admin/telegram", Some(json!({"chat_id": "-100123", "chat_title": "Клініка", "auto": true}))).await;
    assert_eq!(v["token_set"], true);
    let secret: i64 = sqlx::query_scalar("SELECT secret FROM settings WHERE key = 'telegram'").fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(secret, 1);
    assert_eq!(s.req(&admin, "POST", "/api/admin/telegram/test", Some(json!({"chat_id": "-100123"}))).await.0, StatusCode::OK);

    // лікар просить надіслати ще до того, як запис і файл дійшли до сервера — чекає, потім надсилає
    let pdf = b"%PDF-1.4 synthetic tg".to_vec();
    let sha = util::sha256_hex(&pdf);
    let (code, _) = s.req(&doc, "POST", "/api/telegram/send", Some(json!({"key": "u-1", "sha256": sha}))).await;
    assert_eq!(code, StatusCode::OK);
    s.req(&doc, "POST", "/api/telegram/send", Some(json!({"key": "u-1", "sha256": sha}))).await; // повтор не дублює
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, q) = s.req(&doc, "GET", "/api/telegram", None).await;
    assert_eq!(q["queue"].as_array().unwrap().len(), 1);
    assert!(q["queue"][0]["last_error"].as_str().unwrap_or("").contains("ще не збережене"), "{q}");
    assert!(s.sent().is_empty());

    doc.put(format!("{}/api/files/{sha}?name=protocol.pdf", s.base)).header("x-ct", "1").body(pdf).send().await.unwrap();
    let study = json!({"id": "0001", "patientName": "Барсік", "owner": "Іваненко І.", "date": "2026-03-05", "protocolFile": {"name": "protocol.pdf", "sha256": sha}});
    let (code, r) = s.req(&doc, "POST", "/api/changes", Some(json!({"ops": [{"kind": "study", "key": "u-1", "patch": study}]}))).await;
    assert_eq!(code, StatusCode::OK, "{r}");
    s.st.tg_wake.notify_one();
    let done = s.settle(&doc, "u-1").await;
    assert!(done.is_null(), "надіслане не показується в черзі: {done}");
    let sent = s.sent();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].contains("Кличка: Барсік") && sent[0].contains("Власник: Іваненко І.") && sent[0].contains("%PDF-1.4 synthetic tg"));
    assert!(sent[0].contains("-100123"));
    // позначка «надіслано» прийшла в дослідження звичайною зміною
    let (_, ch) = s.req(&doc, "GET", "/api/changes?since=0", None).await;
    let rec = ch["items"].as_array().unwrap().iter().find(|i| i["key"] == "u-1").unwrap().clone();
    assert_eq!(rec["data"]["tgSent"]["n"], 1);
    assert_eq!(rec["data"]["tgSent"]["file"], "protocol.pdf");
    let logged: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM telegram_log WHERE study_key = 'u-1' AND message_id = 77").fetch_one(&s.st.db.read).await.unwrap();
    assert_eq!(logged, 1);

    // вдруге — лічильник 2
    s.req(&doc, "POST", "/api/telegram/send", Some(json!({"key": "u-1", "sha256": sha}))).await;
    s.settle(&doc, "u-1").await;
    let (_, ch) = s.req(&doc, "GET", "/api/changes?since=0", None).await;
    let rec = ch["items"].as_array().unwrap().iter().find(|i| i["key"] == "u-1").unwrap().clone();
    assert_eq!(rec["data"]["tgSent"]["n"], 2);

    // Telegram недоступний — лишається в черзі з поясненням (повтор пізніше)
    *s.tg.mode.lock().unwrap() = "down";
    s.req(&doc, "POST", "/api/telegram/send", Some(json!({"key": "u-1", "sha256": sha}))).await;
    let mut retried = false;
    for _ in 0..100 {
        let (_, q) = s.req(&doc, "GET", "/api/telegram", None).await;
        if q["queue"][0]["attempts"].as_i64().unwrap_or(0) >= 1 {
            assert_eq!(q["queue"][0]["status"], "queued", "{q}");
            assert!(q["queue"][0]["last_error"].as_str().unwrap_or("").contains("Bad Gateway"), "{q}");
            retried = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(retried, "збій Telegram має лишити протокол у черзі на повтор");
    sqlx::query("DELETE FROM telegram_queue").execute(&s.st.db.write).await.unwrap();

    // помилка налаштування (чат не знайдено) — одразу «не надіслано» з людським поясненням
    *s.tg.mode.lock().unwrap() = "nochat";
    s.req(&doc, "POST", "/api/telegram/send", Some(json!({"key": "u-1", "sha256": sha}))).await;
    let failed = s.settle(&doc, "u-1").await;
    assert_eq!(failed["status"], "failed");
    assert!(failed["last_error"].as_str().unwrap().contains("чат не знайдено"), "{failed}");
}
