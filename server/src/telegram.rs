//! Telegram: сервер сам надсилає PDF протоколу в один чат клініки.
//! Ключ бота й чат — у налаштуваннях сервера (лише адмін; ключ у браузер не віддається).
//! Браузер лише просить «надіслати дослідження X» → рядок у telegram_queue; робітник бере його,
//! чекає, поки на сервері будуть запис і PDF, надсилає, пише в telegram_log і ставить досліджению tgSent
//! (звичайною зміною — вона синхронізується на всі комп'ютери).
//! Без інтернету чи при збоях Telegram — повторює зі зростаючою паузою; помилки налаштування — одразу «не надіслано».
//!
//! GET  /api/telegram              — чи налаштовано, назва чату, черга (для значків у журналі)
//! POST /api/telegram/send {key, sha256} — поставити в чергу
//! GET/PUT /api/admin/telegram     — налаштування (ключ лише записується)
//! POST /api/admin/telegram/find   — знайти чати, куди писали боту
//! POST /api/admin/telegram/test   — тестове повідомлення

use crate::{
    admin::{get_setting, put_setting},
    app::AppState,
    auth::{Admin, User},
    error::ApiError,
    util,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::time::Duration;

const KEY: &str = "telegram";
/// Обмеження Telegram для ботів.
const MAX_DOC: u64 = 50 * 1024 * 1024;
/// Скільки чекати, поки браузер довантажить запис і файл, перш ніж здатися.
const WAIT_FOR_UPLOAD_H: i64 = 24;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Settings {
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub chat_id: String,
    #[serde(default)]
    pub chat_title: String,
    /// Після «Додати дослідження» питати, чи надіслати.
    #[serde(default = "yes")]
    pub auto: bool,
}
fn yes() -> bool {
    true
}
impl Default for Settings {
    fn default() -> Self {
        Settings { token: String::new(), chat_id: String::new(), chat_title: String::new(), auto: true }
    }
}
impl Settings {
    fn ready(&self) -> bool {
        !self.token.is_empty() && !self.chat_id.is_empty()
    }
}

fn api_base(st: &AppState) -> String {
    st.cfg.telegram_api.clone().unwrap_or_else(|| "https://api.telegram.org".into())
}

/// Криптографія для HTTPS-клієнта (ring). Викликати перед створенням reqwest::Client; повтор нічого не робить.
pub fn tls_init() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// Помилка Telegram: `retry` — тимчасова (немає зв'язку, збій Telegram, забагато запитів).
#[derive(Debug)]
pub struct TgError {
    pub msg: String,
    pub retry: bool,
}

/// Виклик Bot API з перекладом типових помилок людською мовою (як було в js/telegram.js).
async fn call(st: &AppState, token: &str, method: &str, form: Option<reqwest::multipart::Form>) -> Result<Value, TgError> {
    let url = format!("{}/bot{}/{}", api_base(st), token.trim(), method);
    tls_init();
    let client = reqwest::Client::builder().timeout(Duration::from_secs(120)).build().map_err(|e| TgError { msg: e.to_string(), retry: true })?;
    let req = match form {
        Some(f) => client.post(&url).multipart(f),
        None => client.get(&url),
    };
    let r = req.send().await.map_err(|_| TgError { msg: "немає зв'язку з Telegram".into(), retry: true })?;
    let status = r.status().as_u16();
    let j: Value = r.json().await.unwrap_or(Value::Null);
    if j["ok"] == true {
        return Ok(j["result"].clone());
    }
    let d = j["description"].as_str().unwrap_or("").to_string();
    let low = d.to_lowercase();
    let msg = if status == 401 || status == 404 {
        "невірний ключ бота (перевірте, що скопійовано весь токен від @BotFather)".to_string()
    } else if low.contains("chat not found") {
        "чат не знайдено — перевірте ID чату (для груп він починається з «-», часто «-100…») і що бот доданий у чат".into()
    } else if ["bot was kicked", "not a member", "have no rights", "not enough rights"].iter().any(|s| low.contains(s)) {
        "бота немає в чаті або він не має права писати".into()
    } else if status == 409 {
        "у бота ввімкнено webhook — «Знайти чат» не працює; вкажіть ID чату вручну або вимкніть webhook".into()
    } else if d.is_empty() {
        format!("Telegram відповів {status}")
    } else {
        d
    };
    Err(TgError { msg, retry: status >= 500 || status == 429 })
}

/// ID чату: прибрати пробіли; t.me/назва → @назва.
fn norm_chat(v: &str) -> String {
    let v: String = v.chars().filter(|c| !c.is_whitespace()).collect();
    let tail = v.trim_start_matches("https://").trim_start_matches("http://");
    for p in ["t.me/", "telegram.me/"] {
        if let Some(n) = tail.strip_prefix(p) {
            let n = n.trim_end_matches('/');
            if n.len() >= 4 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return format!("@{n}");
            }
        }
    }
    v
}

// ── налаштування (адмін) ─────────────────────────────────────────────

#[derive(Serialize)]
pub struct SettingsView {
    token_set: bool,
    chat_id: String,
    chat_title: String,
    auto: bool,
}

pub async fn get_settings(State(st): State<AppState>, _a: Admin) -> Result<Json<SettingsView>, ApiError> {
    let s: Settings = get_setting(&st, KEY).await?;
    Ok(Json(SettingsView { token_set: !s.token.is_empty(), chat_id: s.chat_id, chat_title: s.chat_title, auto: s.auto }))
}

#[derive(Deserialize)]
pub struct PutSettings {
    /// Порожньо — лишити збережений ключ.
    #[serde(default)]
    token: String,
    #[serde(default)]
    chat_id: String,
    #[serde(default)]
    chat_title: String,
    #[serde(default = "yes")]
    auto: bool,
    /// Вимкнути Telegram: стерти ключ і чат.
    #[serde(default)]
    clear: bool,
}

pub async fn put_settings(State(st): State<AppState>, Admin(a): Admin, Json(p): Json<PutSettings>) -> Result<Json<SettingsView>, ApiError> {
    let old: Settings = get_setting(&st, KEY).await?;
    let s = if p.clear {
        Settings::default()
    } else {
        let token = if p.token.trim().is_empty() { old.token } else { p.token.trim().to_string() };
        let chat_id = norm_chat(&p.chat_id);
        if token.is_empty() || chat_id.is_empty() {
            return Err(ApiError::bad("Вкажіть ключ бота і ID чату."));
        }
        if token.len() > 200 || chat_id.len() > 100 || p.chat_title.len() > 200 {
            return Err(ApiError::bad("Задовге значення."));
        }
        Settings { token, chat_id, chat_title: p.chat_title, auto: p.auto }
    };
    put_setting(&st, KEY, &s, Some(a.id)).await?;
    sqlx::query("UPDATE settings SET secret = 1 WHERE key = ?").bind(KEY).execute(&st.db.write).await?;
    st.tg_wake.notify_one(); // черга, що чекала на налаштування
    Ok(Json(SettingsView { token_set: !s.token.is_empty(), chat_id: s.chat_id, chat_title: s.chat_title, auto: s.auto }))
}

#[derive(Deserialize)]
pub struct TokenReq {
    #[serde(default)]
    token: String,
    #[serde(default)]
    chat_id: String,
}

/// Ключ із запиту, а якщо порожньо — збережений.
async fn token_of(st: &AppState, t: &str) -> Result<String, ApiError> {
    if !t.trim().is_empty() {
        return Ok(t.trim().to_string());
    }
    let s: Settings = get_setting(st, KEY).await?;
    if s.token.is_empty() {
        return Err(ApiError::bad("Спершу вставте ключ бота."));
    }
    Ok(s.token)
}

pub async fn find_chats(State(st): State<AppState>, _a: Admin, Json(p): Json<TokenReq>) -> Result<Json<Value>, ApiError> {
    let token = token_of(&st, &p.token).await?;
    let err = |e: TgError| ApiError::bad(format!("Помилка: {}", e.msg));
    let me = call(&st, &token, "getMe", None).await.map_err(err)?;
    let ups = call(&st, &token, "getUpdates", None).await.map_err(err)?;
    let mut chats: Vec<Value> = vec![];
    for u in ups.as_array().into_iter().flatten() {
        let m = ["message", "channel_post", "edited_message", "my_chat_member", "edited_channel_post"].iter().map(|k| &u[*k]).find(|v| v.is_object());
        let Some(ch) = m.map(|m| &m["chat"]).filter(|c| c.is_object()) else { continue };
        let id = ch["id"].to_string();
        if chats.iter().any(|c| c["id"] == id) {
            continue;
        }
        let name = [ch["first_name"].as_str(), ch["last_name"].as_str()].into_iter().flatten().collect::<Vec<_>>().join(" ");
        let title = ch["title"].as_str().map(String::from).filter(|s| !s.is_empty()).or(Some(name).filter(|s| !s.is_empty())).or(ch["username"].as_str().map(String::from)).unwrap_or(id.clone());
        chats.push(json!({"id": id, "title": title, "type": ch["type"]}));
    }
    Ok(Json(json!({"bot": me["username"], "chats": chats})))
}

pub async fn test_message(State(st): State<AppState>, _a: Admin, Json(p): Json<TokenReq>) -> Result<Json<Value>, ApiError> {
    let token = token_of(&st, &p.token).await?;
    let chat = norm_chat(&p.chat_id);
    if chat.is_empty() {
        return Err(ApiError::bad("Вкажіть ID чату."));
    }
    let form = reqwest::multipart::Form::new().text("chat_id", chat).text("text", "✅ Журнал КТ підключено: сюди надходитимуть файли протоколів.");
    call(&st, &token, "sendMessage", Some(form)).await.map_err(|e| ApiError::bad(format!("Помилка: {}", e.msg)))?;
    Ok(Json(json!({"ok": true})))
}

// ── черга (лікарі) ──────────────────────────────────────────────────

#[derive(Serialize, sqlx::FromRow)]
pub struct QueueItem {
    key: String,
    status: String,
    attempts: i64,
    last_error: Option<String>,
    created_at: String,
}

/// Стан для журналу: налаштовано чи ні + дослідження в черзі й ті, що не вдалося надіслати (за 7 днів).
pub async fn status(State(st): State<AppState>, _u: User) -> Result<Json<Value>, ApiError> {
    let s: Settings = get_setting(&st, KEY).await?;
    let q: Vec<QueueItem> = sqlx::query_as(
        "SELECT study_key AS key, status, attempts, last_error, created_at FROM telegram_queue
         WHERE status IN ('queued','sending') OR (status = 'failed' AND created_at > ?) ORDER BY id",
    )
    .bind(util::now_plus(time::Duration::days(-7)))
    .fetch_all(&st.db.read)
    .await?;
    Ok(Json(json!({"configured": s.ready(), "chat_title": s.chat_title, "auto": s.auto, "queue": q})))
}

#[derive(Deserialize)]
pub struct SendReq {
    key: String,
    sha256: String,
}

pub async fn send(State(st): State<AppState>, user: User, Json(p): Json<SendReq>) -> Result<Json<Value>, ApiError> {
    if p.key.is_empty() || p.key.len() > 200 || p.key.chars().any(char::is_control) || !util::is_sha256_hex(&p.sha256) {
        return Err(ApiError::bad("Неправильне дослідження чи файл."));
    }
    let s: Settings = get_setting(&st, KEY).await?;
    if !s.ready() {
        return Err(ApiError::bad("Telegram не налаштовано (адміністратор: ☰ → 📨 Telegram)."));
    }
    // уже чекає в черзі — не дублюємо; попередні невдалі — прибираємо з показу
    let busy: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM telegram_queue WHERE study_key = ? AND status IN ('queued','sending'))")
        .bind(&p.key)
        .fetch_one(&st.db.read)
        .await?;
    if !busy {
        let now = util::now();
        let mut tx = st.db.write.begin().await?;
        sqlx::query("DELETE FROM telegram_queue WHERE study_key = ? AND status = 'failed'").bind(&p.key).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO telegram_queue(study_key, file_sha256, status, next_try_at, created_at, created_by) VALUES (?,?,'queued',?,?,?)")
            .bind(&p.key)
            .bind(&p.sha256)
            .bind(&now)
            .bind(&now)
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        st.tg_wake.notify_one();
    }
    Ok(Json(json!({"ok": true})))
}

// ── робітник ─────────────────────────────────────────────────────────

struct Job {
    id: i64,
    study_key: String,
    file_sha256: String,
    attempts: i64,
    created_at: String,
    created_by: Option<i64>,
}

/// Що робити з завданням після спроби.
enum Outcome {
    Sent { message_id: Option<i64>, file: String },
    /// Ще рано (немає запису/файлу/PDF) або тимчасовий збій — спробувати через `after`.
    Later { after: Duration, why: String, count: bool },
    Failed(String),
}

pub fn spawn_worker(st: AppState) {
    tokio::spawn(async move {
        // після перезапуску «надсилається» → знову в чергу
        let _ = sqlx::query("UPDATE telegram_queue SET status = 'queued' WHERE status = 'sending'").execute(&st.db.write).await;
        loop {
            match next_job(&st).await {
                Ok(Some(job)) => {
                    let out = process(&st, &job).await;
                    if let Err(e) = finish(&st, &job, out).await {
                        tracing::warn!("Telegram: {e:#}");
                    }
                }
                Ok(None) => {
                    // спимо до найближчої запланованої спроби (не довше 15 с) або доки не розбудять
                    let _ = tokio::time::timeout(idle_wait(&st).await, st.tg_wake.notified()).await;
                }
                Err(e) => {
                    tracing::warn!("черга Telegram: {e:#}");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        }
    });
}

async fn next_job(st: &AppState) -> anyhow::Result<Option<Job>> {
    let row: Option<(i64, String, String, i64, String, Option<i64>)> = sqlx::query_as(
        "UPDATE telegram_queue SET status = 'sending'
         WHERE id = (SELECT id FROM telegram_queue WHERE status = 'queued' AND next_try_at <= ? ORDER BY next_try_at, id LIMIT 1)
         RETURNING id, study_key, file_sha256, attempts, created_at, created_by",
    )
    .bind(util::now())
    .fetch_optional(&st.db.write)
    .await?;
    Ok(row.map(|(id, study_key, file_sha256, attempts, created_at, created_by)| Job { id, study_key, file_sha256, attempts, created_at, created_by }))
}

async fn idle_wait(st: &AppState) -> Duration {
    let next: Option<String> = sqlx::query_scalar("SELECT MIN(next_try_at) FROM telegram_queue WHERE status = 'queued'").fetch_one(&st.db.read).await.ok().flatten();
    let ms = next
        .and_then(|n| time::OffsetDateTime::parse(&n, &time::format_description::well_known::Rfc3339).ok())
        .map(|t| (t - time::OffsetDateTime::now_utc()).whole_milliseconds())
        .unwrap_or(15_000);
    Duration::from_millis(ms.clamp(200, 15_000) as u64)
}

/// Пауза перед повтором після тимчасового збою: 30 с, 1 хв, 2 хв… але не більше 30 хв.
fn backoff(attempts: i64) -> Duration {
    Duration::from_secs((30u64 << attempts.clamp(0, 6) as u64).min(1800))
}

async fn process(st: &AppState, job: &Job) -> Outcome {
    match try_send(st, job).await {
        Ok(o) => o,
        Err(e) => Outcome::Later { after: Duration::from_secs(60), why: format!("{e:#}"), count: true },
    }
}

#[derive(sqlx::FromRow)]
struct FileRow {
    name: String,
    mime: String,
    path: String,
    pdf_status: Option<String>,
    pdf_sha256: Option<String>,
    pdf_error: Option<String>,
}

async fn try_send(st: &AppState, job: &Job) -> anyhow::Result<Outcome> {
    let s: Settings = get_setting(st, KEY).await?;
    if !s.ready() {
        return Ok(Outcome::Later { after: Duration::from_secs(300), why: "Telegram не налаштовано".into(), count: false });
    }
    let too_long = job.created_at < util::now_plus(time::Duration::hours(-WAIT_FOR_UPLOAD_H));
    let wait = |why: &str| {
        if too_long {
            Outcome::Failed(format!("{why} — минула доба, надсилання скасовано"))
        } else {
            Outcome::Later { after: Duration::from_secs(5), why: why.into(), count: false }
        }
    };
    // запис дослідження (для підпису) — браузер міг ще не відправити його на сервер
    let rec: Option<(String, bool)> = sqlx::query_as("SELECT data, deleted FROM records WHERE kind = 'study' AND key = ?").bind(&job.study_key).fetch_optional(&st.db.read).await?;
    let Some((data, deleted)) = rec else { return Ok(wait("дослідження ще не збережене на сервері")) };
    if deleted {
        return Ok(Outcome::Failed("дослідження в кошику".into()));
    }
    let d: Map<String, Value> = serde_json::from_str(&data).unwrap_or_default();
    // файл: PDF як є; DOCX — готовий PDF від LibreOffice
    let f: Option<FileRow> =
        sqlx::query_as("SELECT name, mime, path, pdf_status, pdf_sha256, pdf_error FROM files WHERE sha256 = ?").bind(&job.file_sha256).fetch_optional(&st.db.read).await?;
    let Some(FileRow { name, mime, path, pdf_status, pdf_sha256: pdf_sha, pdf_error: pdf_err }) = f else { return Ok(wait("файл протоколу ще вивантажується")) };
    let (rel, fname) = if mime == "application/pdf" {
        (path, name)
    } else {
        match (pdf_status.as_deref(), pdf_sha) {
            (Some("ready"), Some(ps)) => {
                let p: Option<String> = sqlx::query_scalar("SELECT path FROM files WHERE sha256 = ?").bind(&ps).fetch_optional(&st.db.read).await?;
                let Some(p) = p else { return Ok(Outcome::Failed("PDF протоколу не знайдено".into())) };
                (p, crate::pdf::pdf_name_of(&name))
            }
            (Some("failed"), _) => return Ok(Outcome::Failed(format!("не вдалося зробити PDF: {}", pdf_err.unwrap_or_default()))),
            (Some("queued" | "processing"), _) => return Ok(Outcome::Later { after: Duration::from_secs(5), why: "PDF ще готується".into(), count: false }),
            _ => return Ok(Outcome::Failed("для цього файлу PDF не робиться (немає LibreOffice?)".into())),
        }
    };
    let bytes = tokio::fs::read(st.cfg.data.join(&rel)).await?;
    if bytes.len() as u64 > MAX_DOC {
        return Ok(Outcome::Failed("файл більший за 50 МБ — Telegram-бот такий не надішле".into()));
    }
    // у підписі — лише кличка й ПІБ власника (решта — у самому протоколі)
    let cap: Vec<String> = [("Кличка", "patientName"), ("Власник", "owner")]
        .iter()
        .filter_map(|(l, k)| d.get(*k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(|v| format!("{l}: {v}")))
        .collect();
    let caption: String = cap.join("\n").chars().take(1000).collect();
    let part = reqwest::multipart::Part::bytes(bytes).file_name(fname.clone()).mime_str("application/pdf")?;
    let form = reqwest::multipart::Form::new().text("chat_id", s.chat_id.clone()).text("caption", caption).part("document", part);
    Ok(match call(st, &s.token, "sendDocument", Some(form)).await {
        Ok(r) => Outcome::Sent { message_id: r["message_id"].as_i64(), file: fname },
        Err(e) if e.retry => Outcome::Later { after: backoff(job.attempts), why: e.msg, count: true },
        Err(e) => Outcome::Failed(e.msg),
    })
}

async fn finish(st: &AppState, job: &Job, out: Outcome) -> anyhow::Result<()> {
    match out {
        Outcome::Later { after, why, count } => {
            let next = util::now_plus(time::Duration::try_from(after)?);
            sqlx::query("UPDATE telegram_queue SET status = 'queued', next_try_at = ?, last_error = ?, attempts = attempts + ? WHERE id = ?")
                .bind(next)
                .bind(why)
                .bind(count as i64)
                .bind(job.id)
                .execute(&st.db.write)
                .await?;
        }
        Outcome::Failed(why) => {
            tracing::warn!("Telegram: не надіслано {}: {why}", job.study_key);
            sqlx::query("UPDATE telegram_queue SET status = 'failed', last_error = ? WHERE id = ?").bind(why).bind(job.id).execute(&st.db.write).await?;
        }
        Outcome::Sent { message_id, file } => {
            let now = util::now();
            sqlx::query("UPDATE telegram_queue SET status = 'sent', last_error = NULL WHERE id = ?").bind(job.id).execute(&st.db.write).await?;
            sqlx::query("INSERT INTO telegram_log(study_key, file_sha256, message_id, sent_at, sent_by) VALUES (?,?,?,?,?)")
                .bind(&job.study_key)
                .bind(&job.file_sha256)
                .bind(message_id)
                .bind(&now)
                .bind(job.created_by)
                .execute(&st.db.write)
                .await?;
            mark_sent(st, job, &file, &now).await?;
        }
    }
    Ok(())
}

/// tgSent у досліджені — звичайною зміною від імені того, хто просив надіслати (так вона дійде до всіх браузерів).
async fn mark_sent(st: &AppState, job: &Job, file: &str, at: &str) -> anyhow::Result<()> {
    let user: Option<User> = sqlx::query_as("SELECT id, login, name, role FROM users WHERE id = ?").bind(job.created_by).fetch_optional(&st.db.read).await?;
    let Some(user) = user else { return Ok(()) };
    let data: Option<String> = sqlx::query_scalar("SELECT data FROM records WHERE kind = 'study' AND key = ?").bind(&job.study_key).fetch_optional(&st.db.read).await?;
    let n = data.and_then(|d| serde_json::from_str::<Value>(&d).ok()).and_then(|d| d["tgSent"].as_object().map(|t| t.get("n").and_then(Value::as_i64).unwrap_or(1))).unwrap_or(0);
    let mut patch = Map::new();
    patch.insert("tgSent".into(), json!({"at": at, "file": file, "n": n + 1}));
    let op = crate::sync::Op { kind: "study".into(), key: job.study_key.clone(), base_rev: 0, patch: Some(patch), delete: false, restore: false };
    let _ = crate::sync::post_changes(State(st.clone()), user, Json(crate::sync::PostReq { ops: vec![op] })).await.map_err(|e| anyhow::anyhow!("{e:?}"))?;
    Ok(())
}
