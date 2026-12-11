//! Вхід, сесії, ролі.
//! Паролі — Argon2id; сесійний токен лише в cookie (HttpOnly), у базі — його SHA-256.
//! Захист від підбору:
//!  • з однієї адреси — 10 невдалих спроб → пауза 15 хвилин;
//!  • для одного логіна — після 5 невдалих спроб кожна наступна чекає 1, 2, 4… до 30 с (без повного блокування,
//!    щоб бот не міг навмисно заблокувати лікаря);
//!  • одночасно перевіряється не більше 2 паролів (Argon2 вимогливий до пам'яті — Pi не «ляже» від перебору);
//!  • кожна спроба — у журналі входів (адмін бачить, хто, коли й звідки).

use crate::{app::AppState, error::ApiError, util};
use argon2::{Algorithm, Argon2, Params, Version};
use axum::{
    extract::{FromRequestParts, State},
    http::{header, request::Parts, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

pub const COOKIE: &str = "ct_session";
pub const SESSION_DAYS: i64 = 30;
const IP_MAX_FAILS: u32 = 10;
const LOGIN_SLOW_AFTER: u32 = 5;
const LOGIN_MAX_DELAY: Duration = Duration::from_secs(30);
const LOCK_FOR: Duration = Duration::from_secs(15 * 60);
pub const MIN_PASSWORD: usize = 8;
/// Скільки паролів перевіряється одночасно.
pub const PASSWORD_CHECKS_AT_ONCE: usize = 2;

/// Найпоширеніші паролі — їх підбирають першими. Порівняння без регістру.
const COMMON_PASSWORDS: &[&str] = &[
    "12345678", "123456789", "1234567890", "12341234", "11111111", "00000000", "87654321", "123123123", "qwertyui", "qwerty123",
    "qwertyuiop", "password", "password1", "password123", "passw0rd", "iloveyou", "sunshine", "princess", "football", "baseball",
    "welcome1", "admin123", "administrator", "letmein1", "abc12345", "abcd1234", "1q2w3e4r", "1q2w3e4r5t", "zaq12wsx", "asdfghjk",
    "asdfghjkl", "zxcvbnm1", "superman", "michael1", "monkey123", "dragon123", "trustno1", "1qaz2wsx", "q1w2e3r4", "qazwsxedc",
    "йцукенгш", "пароль123", "паролі12", "україна1", "ukraine1", "kyiv2024", "kyiv2025", "kyiv2026", "vetclinic", "ветклініка",
    "ветеринар", "veterinar", "клініка1", "doctor123", "likar123", "лікар123", "genesis1", "genesis123", "journal1", "ctjournal",
];

// Параметри Argon2id за рекомендацією OWASP: 19 МиБ пам'яті, 2 проходи. На Pi 5 — десятки мілісекунд.
const M_COST: u32 = 19 * 1024;
const T_COST: u32 = 2;
const P_COST: u32 = 1;

fn argon(m: u32, t: u32, p: u32) -> Argon2<'static> {
    Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::new(m, t, p, Some(32)).expect("параметри Argon2"))
}

/// Формат: argon2id$m$t$p$сіль_hex$хеш_hex
pub fn hash_password(pw: &str) -> String {
    let salt = util::random_bytes::<16>();
    let mut out = [0u8; 32];
    argon(M_COST, T_COST, P_COST).hash_password_into(pw.as_bytes(), &salt, &mut out).expect("Argon2");
    format!("argon2id${M_COST}${T_COST}${P_COST}${}${}", hex::encode(salt), hex::encode(out))
}

pub fn verify_password(pw: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 6 || parts[0] != "argon2id" {
        return false;
    }
    let (Ok(m), Ok(t), Ok(p)) = (parts[1].parse(), parts[2].parse(), parts[3].parse()) else { return false };
    let (Ok(salt), Ok(want)) = (hex::decode(parts[4]), hex::decode(parts[5])) else { return false };
    let mut out = vec![0u8; want.len()];
    if argon(m, t, p).hash_password_into(pw.as_bytes(), &salt, &mut out).is_err() {
        return false;
    }
    util::ct_eq(&out, &want)
}

pub fn check_new_password(pw: &str) -> Result<(), ApiError> {
    if pw.chars().count() < MIN_PASSWORD {
        return Err(ApiError::bad(format!("Пароль має бути щонайменше {MIN_PASSWORD} символів.")));
    }
    let low = pw.to_lowercase();
    let first = low.chars().next();
    if COMMON_PASSWORDS.contains(&low.as_str()) || low.chars().all(|c| Some(c) == first) {
        return Err(ApiError::bad("Цей пароль надто поширений — його підбирають першим. Оберіть інший (наприклад, кілька слів)."));
    }
    Ok(())
}

/// Пароль не повинен бути логіном із цифрами («ivanenko2026»).
pub fn check_password_for(login: &str, pw: &str) -> Result<(), ApiError> {
    check_new_password(pw)?;
    let letters = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphabetic()).collect::<String>();
    let l = letters(login);
    if !l.is_empty() && letters(pw) == l {
        return Err(ApiError::bad("Пароль не повинен бути логіном із цифрами."));
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct User {
    pub id: i64,
    pub login: String,
    pub name: String,
    pub role: String,
}

impl User {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

/// Лише для адміна: `async fn h(Admin(user): Admin)`.
pub struct Admin(pub User);

/// Лічильник невдалих входів у пам'яті (після перезапуску скидається — це прийнятно).
#[derive(Default)]
pub struct Throttle {
    fails: Mutex<HashMap<String, (u32, Instant)>>,
}

impl Throttle {
    fn count(&self, key: &str) -> u32 {
        let m = self.fails.lock().unwrap();
        m.get(key).filter(|(_, at)| at.elapsed() < LOCK_FOR).map(|(n, _)| *n).unwrap_or(0)
    }
    /// Адреса заблокована на 15 хв після 10 невдалих спроб.
    fn ip_locked(&self, key: &str) -> Option<Duration> {
        let m = self.fails.lock().unwrap();
        m.get(key).filter(|(n, at)| *n >= IP_MAX_FAILS && at.elapsed() < LOCK_FOR).map(|(_, at)| LOCK_FOR - at.elapsed())
    }
    /// Затримка для логіна: після 5 невдалих — 1, 2, 4… до 30 с. Вхід не блокується.
    pub fn login_delay(&self, key: &str) -> Duration {
        let n = self.count(key);
        if n < LOGIN_SLOW_AFTER {
            return Duration::ZERO;
        }
        let secs = 1u64 << (n - LOGIN_SLOW_AFTER).min(5);
        Duration::from_secs(secs).min(LOGIN_MAX_DELAY)
    }
    fn fail(&self, keys: &[String]) {
        let mut m = self.fails.lock().unwrap();
        for k in keys {
            let e = m.entry(k.clone()).or_insert((0, Instant::now()));
            if e.1.elapsed() >= LOCK_FOR {
                *e = (0, Instant::now());
            }
            e.0 += 1;
            e.1 = Instant::now();
        }
        if m.len() > 10_000 {
            m.retain(|_, (_, at)| at.elapsed() < LOCK_FOR);
        }
    }
    fn ok(&self, keys: &[String]) {
        let mut m = self.fails.lock().unwrap();
        for k in keys {
            m.remove(k);
        }
    }
}

/// Адреса клієнта. Сервер слухає лише 127.0.0.1, тож запити приходять тільки через `tailscale serve`,
/// який дописує справжню адресу в КІНЕЦЬ X-Forwarded-For. Перші значення клієнт може підставити сам — їм не віримо.
/// Без заголовка — запит із самого Pi («local»).
pub fn client_ip(h: &HeaderMap) -> String {
    let ip = h.get("x-forwarded-for").and_then(|v| v.to_str().ok()).and_then(|v| v.rsplit(',').next()).map(str::trim).unwrap_or("");
    if ip.is_empty() { "local".into() } else { ip.to_string() }
}

/// Адреса з приватної мережі Tailscale (100.64.0.0/10, fd7a:115c:a1e0::/48) або з самого Pi.
pub fn is_tailnet_ip(ip: &str) -> bool {
    if ip == "local" {
        return true;
    }
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v)) => {
            let o = v.octets();
            v.is_loopback() || (o[0] == 100 && (o[1] & 0xC0) == 64)
        }
        Ok(std::net::IpAddr::V6(v)) => {
            let s = v.segments();
            v.is_loopback() || (s[0] == 0xfd7a && s[1] == 0x115c && s[2] == 0xa1e0)
        }
        Err(_) => false,
    }
}

/// Обліковий запис Tailscale, з якого прийшов запит (заголовок від `tailscale serve`).
pub fn tailscale_login(h: &HeaderMap) -> String {
    h.get("tailscale-user-login").and_then(|v| v.to_str().ok()).unwrap_or("").trim().to_lowercase()
}

fn session_token(h: &HeaderMap) -> Option<String> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE)
        .map(|(_, v)| v.to_string())
        .filter(|v| v.len() == 64)
}

pub async fn user_from_headers(st: &AppState, h: &HeaderMap) -> Result<Option<User>, ApiError> {
    let Some(token) = session_token(h) else { return Ok(None) };
    let th = util::sha256_hex(token.as_bytes());
    let now = util::now();
    let row: Option<(i64, String, String, String, String)> = sqlx::query_as(
        "SELECT u.id, u.login, u.name, u.role, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0",
    )
    .bind(&th)
    .bind(&now)
    .fetch_optional(&st.db.read)
    .await?;
    let Some((id, login, name, role, last_seen)) = row else { return Ok(None) };
    // Ковзний термін: продовжуємо сесію, але пишемо в базу не частіше разу на годину.
    if last_seen < util::now_plus(time::Duration::hours(-1)) {
        sqlx::query("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?")
            .bind(&now)
            .bind(util::now_plus(time::Duration::days(SESSION_DAYS)))
            .bind(&th)
            .execute(&st.db.write)
            .await?;
    }
    Ok(Some(User { id, login, name, role }))
}

impl FromRequestParts<AppState> for User {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        user_from_headers(st, &parts.headers).await?.ok_or_else(ApiError::unauthorized)
    }
}

impl FromRequestParts<AppState> for Admin {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        let u = User::from_request_parts(parts, st).await?;
        if !u.is_admin() {
            return Err(ApiError::forbidden());
        }
        Ok(Admin(u))
    }
}

fn session_cookie(st: &AppState, token: &str, max_age: i64) -> HeaderValue {
    let secure = if st.cfg.insecure_cookie { "" } else { "; Secure" };
    HeaderValue::from_str(&format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"))
        .expect("cookie")
}

#[derive(Deserialize)]
pub struct LoginReq {
    pub login: String,
    pub password: String,
}

pub async fn login(State(st): State<AppState>, headers: HeaderMap, Json(req): Json<LoginReq>) -> Result<Response, ApiError> {
    let login: String = req.login.trim().to_lowercase().chars().take(64).collect();
    let ip = client_ip(&headers);
    let ua: String = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("").chars().take(200).collect();
    let ts = tailscale_login(&headers);
    let (ukey, ikey) = (format!("u:{login}"), format!("ip:{ip}"));
    if let Some(left) = st.throttle.ip_locked(&ikey) {
        log_login(&st, &login, &ip, false, "throttled", &ua, &ts).await;
        let min = left.as_secs().div_ceil(60);
        return Err(ApiError::too_many(format!("Забагато невдалих спроб. Спробуйте через {min} хв.")));
    }
    let delay = st.throttle.login_delay(&ukey);
    if !delay.is_zero() {
        tokio::time::sleep(delay).await;
    }
    let row: Option<(i64, String, String, String, String)> =
        sqlx::query_as("SELECT id, login, name, role, pw_hash FROM users WHERE login = ? AND disabled = 0")
            .bind(&login)
            .fetch_optional(&st.db.read)
            .await?;
    // Перевіряємо хеш і для неіснуючого логіна, щоб за часом відповіді не можна було вгадати логіни.
    let stored = row.as_ref().map(|r| r.4.clone()).unwrap_or_else(|| st.dummy_hash.clone());
    let pw: String = req.password.chars().take(256).collect();
    let ok = check_password_limited(&st, pw, stored).await;
    let Some((id, login, name, role, _)) = row.filter(|_| ok) else {
        st.throttle.fail(&[ukey, ikey]);
        log_login(&st, &login, &ip, false, "bad-password", &ua, &ts).await;
        return Err(ApiError::unauthorized_msg("Невірний логін або пароль."));
    };
    st.throttle.ok(&[ukey, ikey]);
    log_login(&st, &login, &ip, true, "", &ua, &ts).await;

    let token = util::random_hex::<32>();
    let now = util::now();
    sqlx::query("INSERT INTO sessions(token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?,?,?,?,?,?)")
        .bind(util::sha256_hex(token.as_bytes()))
        .bind(id)
        .bind(&now)
        .bind(util::now_plus(time::Duration::days(SESSION_DAYS)))
        .bind(&now)
        .bind(ua)
        .execute(&st.db.write)
        .await?;
    sqlx::query("UPDATE users SET last_login_at = ? WHERE id = ?").bind(&now).bind(id).execute(&st.db.write).await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at < ?").bind(&now).execute(&st.db.write).await?;

    let user = User { id, login, name, role };
    let mut resp = Json(user).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&st, &token, SESSION_DAYS * 86400));
    Ok(resp)
}

/// Перевірка пароля з обмеженням одночасних перевірок (захист Pi від перевантаження перебором).
pub async fn check_password_limited(st: &AppState, pw: String, stored: String) -> bool {
    let Ok(_permit) = st.pw_checks.clone().acquire_owned().await else { return false };
    tokio::task::spawn_blocking(move || verify_password(&pw, &stored)).await.unwrap_or(false)
}

async fn log_login(st: &AppState, login: &str, ip: &str, ok: bool, reason: &str, ua: &str, ts: &str) {
    let now = util::now();
    let r = sqlx::query("INSERT INTO login_events(at, login, ip, ok, reason, user_agent, ts_login) VALUES (?,?,?,?,?,?,?)")
        .bind(&now)
        .bind(login)
        .bind(ip)
        .bind(ok)
        .bind(reason)
        .bind(ua)
        .bind(ts)
        .execute(&st.db.write)
        .await;
    if let Err(e) = r {
        tracing::warn!("журнал входів: {e}");
    }
    if !ok {
        tracing::warn!("невдалий вхід: логін «{login}», адреса {ip}{}", if ts.is_empty() { String::new() } else { format!(", Tailscale {ts}") });
    }
    let _ = sqlx::query("DELETE FROM login_events WHERE at < ?").bind(util::now_plus(time::Duration::days(-180))).execute(&st.db.write).await;
}

#[derive(Serialize, sqlx::FromRow)]
pub struct LoginEvent {
    at: String,
    login: String,
    ip: String,
    ok: bool,
    reason: String,
    user_agent: String,
    ts_login: String,
}

/// Адмін: останні спроби входу.
pub async fn list_logins(State(st): State<AppState>, _a: Admin) -> Result<Json<Vec<LoginEvent>>, ApiError> {
    let rows = sqlx::query_as("SELECT at, login, ip, ok, reason, user_agent, ts_login FROM login_events ORDER BY id DESC LIMIT 300")
        .fetch_all(&st.db.read)
        .await?;
    Ok(Json(rows))
}

pub async fn logout(State(st): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Some(t) = session_token(&headers) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?").bind(util::sha256_hex(t.as_bytes())).execute(&st.db.write).await?;
    }
    let mut resp = Json(serde_json::json!({"ok": true})).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&st, "", 0));
    Ok(resp)
}

/// «Вийти на всіх пристроях».
pub async fn logout_all(State(st): State<AppState>, user: User) -> Result<Response, ApiError> {
    sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(user.id).execute(&st.db.write).await?;
    let mut resp = Json(serde_json::json!({"ok": true})).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&st, "", 0));
    Ok(resp)
}

pub async fn me(user: User) -> Json<User> {
    Json(user)
}

#[derive(Deserialize)]
pub struct ChangePw {
    pub old: String,
    pub new: String,
}

pub async fn change_password(State(st): State<AppState>, headers: HeaderMap, user: User, Json(req): Json<ChangePw>) -> Result<Json<serde_json::Value>, ApiError> {
    check_password_for(&user.login, &req.new)?;
    let stored: String = sqlx::query_scalar("SELECT pw_hash FROM users WHERE id = ?").bind(user.id).fetch_one(&st.db.read).await?;
    if !check_password_limited(&st, req.old.clone(), stored).await {
        return Err(ApiError::bad("Поточний пароль невірний."));
    }
    let new = req.new.clone();
    let h = tokio::task::spawn_blocking(move || hash_password(&new)).await.map_err(anyhow::Error::from)?;
    sqlx::query("UPDATE users SET pw_hash = ? WHERE id = ?").bind(h).bind(user.id).execute(&st.db.write).await?;
    // інші пристрої виходять, поточна сесія лишається
    let cur = session_token(&headers).map(|t| util::sha256_hex(t.as_bytes())).unwrap_or_default();
    sqlx::query("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").bind(user.id).bind(cur).execute(&st.db.write).await?;
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── Адмін: користувачі ──

#[derive(Serialize, sqlx::FromRow)]
pub struct UserRow {
    id: i64,
    login: String,
    name: String,
    role: String,
    disabled: bool,
    created_at: String,
    last_login_at: Option<String>,
}

pub async fn list_users(State(st): State<AppState>, _a: Admin) -> Result<Json<Vec<UserRow>>, ApiError> {
    let rows = sqlx::query_as("SELECT id, login, name, role, disabled, created_at, last_login_at FROM users ORDER BY name")
        .fetch_all(&st.db.read)
        .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct NewUser {
    pub login: String,
    pub name: String,
    pub role: String,
    pub password: String,
}

pub fn check_role(role: &str) -> Result<(), ApiError> {
    if role != "admin" && role != "doctor" {
        return Err(ApiError::bad("Роль може бути лише «admin» або «doctor»."));
    }
    Ok(())
}

pub fn check_login(login: &str) -> Result<(), ApiError> {
    let ok = (2..=32).contains(&login.chars().count())
        && login.chars().all(|c| c.is_alphanumeric() || c == '.' || c == '_' || c == '-');
    if !ok {
        return Err(ApiError::bad("Логін: 2–32 символи, літери, цифри, «.», «_» або «-»."));
    }
    Ok(())
}

pub async fn create_user_db(db: &crate::db::Db, login: &str, name: &str, role: &str, password: &str) -> Result<i64, ApiError> {
    let login = login.trim().to_lowercase();
    check_login(&login)?;
    check_role(role)?;
    check_password_for(&login, password)?;
    if name.trim().is_empty() {
        return Err(ApiError::bad("Вкажіть ім'я."));
    }
    let pw = password.to_string();
    let h = tokio::task::spawn_blocking(move || hash_password(&pw)).await.map_err(anyhow::Error::from)?;
    let r = sqlx::query("INSERT INTO users(login, name, role, pw_hash, created_at) VALUES (?,?,?,?,?)")
        .bind(&login)
        .bind(name.trim())
        .bind(role)
        .bind(h)
        .bind(util::now())
        .execute(&db.write)
        .await;
    match r {
        Ok(r) => Ok(r.last_insert_rowid()),
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => Err(ApiError::conflict("Такий логін уже є.")),
        Err(e) => Err(e.into()),
    }
}

pub async fn create_user(State(st): State<AppState>, _a: Admin, Json(req): Json<NewUser>) -> Result<Json<serde_json::Value>, ApiError> {
    let id = create_user_db(&st.db, &req.login, &req.name, &req.role, &req.password).await?;
    Ok(Json(serde_json::json!({"id": id})))
}

#[derive(Deserialize)]
pub struct PatchUser {
    pub name: Option<String>,
    pub role: Option<String>,
    pub disabled: Option<bool>,
    pub password: Option<String>,
}

pub async fn patch_user(
    State(st): State<AppState>,
    Admin(me): Admin,
    axum::extract::Path(id): axum::extract::Path<i64>,
    Json(req): Json<PatchUser>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE id = ?").bind(id).fetch_optional(&st.db.read).await?;
    if exists.is_none() {
        return Err(ApiError::not_found());
    }
    if id == me.id && (req.disabled == Some(true) || req.role.as_deref().is_some_and(|r| r != "admin")) {
        return Err(ApiError::bad("Не можна вимкнути себе або зняти з себе роль адміна."));
    }
    let mut kick = false;
    if let Some(n) = req.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        sqlx::query("UPDATE users SET name = ? WHERE id = ?").bind(n).bind(id).execute(&st.db.write).await?;
    }
    if let Some(r) = &req.role {
        check_role(r)?;
        sqlx::query("UPDATE users SET role = ? WHERE id = ?").bind(r).bind(id).execute(&st.db.write).await?;
    }
    if let Some(d) = req.disabled {
        sqlx::query("UPDATE users SET disabled = ? WHERE id = ?").bind(d).bind(id).execute(&st.db.write).await?;
        kick |= d;
    }
    if let Some(pw) = &req.password {
        let login: String = sqlx::query_scalar("SELECT login FROM users WHERE id = ?").bind(id).fetch_one(&st.db.read).await?;
        check_password_for(&login, pw)?;
        let pw = pw.clone();
        let h = tokio::task::spawn_blocking(move || hash_password(&pw)).await.map_err(anyhow::Error::from)?;
        sqlx::query("UPDATE users SET pw_hash = ? WHERE id = ?").bind(h).bind(id).execute(&st.db.write).await?;
        kick = true;
    }
    if kick {
        sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(id).execute(&st.db.write).await?;
    }
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── Пароль на видалення: знає лише адміністратор, зберігає й перевіряє сервер ──
// Видалити дослідження (у кошик) можна, лише ввівши його: браузер спершу просить сервер перевірити пароль
// для конкретних досліджень і отримує дозвіл; без дозволу сервер видалення не приймає (sync::post_changes).

const DELETE_PW: &str = "delete_password";
/// Скільки діє дозвіл: зазвичай видалення доходить за секунди, запас — на перебої зв'язку.
const PERMIT_TTL: Duration = Duration::from_secs(24 * 3600);

#[derive(Serialize, Deserialize, Default)]
struct DeletePw {
    #[serde(default)]
    hash: String,
}

pub async fn get_delete_password(State(st): State<AppState>, _a: Admin) -> Result<Json<serde_json::Value>, ApiError> {
    let s: DeletePw = crate::admin::get_setting(&st, DELETE_PW).await?;
    Ok(Json(serde_json::json!({"set": !s.hash.is_empty()})))
}

#[derive(Deserialize)]
pub struct SetDeletePw {
    pub password: String,
}

pub async fn put_delete_password(State(st): State<AppState>, Admin(a): Admin, Json(req): Json<SetDeletePw>) -> Result<Json<serde_json::Value>, ApiError> {
    check_new_password(&req.password)?;
    let pw = req.password.clone();
    let hash = tokio::task::spawn_blocking(move || hash_password(&pw)).await.map_err(anyhow::Error::from)?;
    crate::admin::put_setting(&st, DELETE_PW, &DeletePw { hash }, Some(a.id)).await?;
    sqlx::query("UPDATE settings SET secret = 1 WHERE key = ?").bind(DELETE_PW).execute(&st.db.write).await?;
    Ok(Json(serde_json::json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct CheckDeletePw {
    pub password: String,
    /// Дослідження, які збираються видалити (ключі записів); порожньо — лише перевірка (напр. видалення діагнозу).
    #[serde(default)]
    pub keys: Vec<String>,
}

pub async fn check_delete_password(State(st): State<AppState>, user: User, Json(req): Json<CheckDeletePw>) -> Result<Json<serde_json::Value>, ApiError> {
    if req.keys.len() > 1000 || req.keys.iter().any(|k| k.is_empty() || k.len() > 200) {
        return Err(ApiError::bad("Неправильний список досліджень."));
    }
    let s: DeletePw = crate::admin::get_setting(&st, DELETE_PW).await?;
    if s.hash.is_empty() {
        return Err(ApiError::conflict("Пароль на видалення ще не задано: адміністратор задає його в ☰ → «🔑 Пароль на видалення»."));
    }
    // підбір: як і для входу — після 10 невдалих спроб пауза 15 хв (для цього користувача)
    let key = format!("del:{}", user.id);
    if let Some(left) = st.throttle.ip_locked(&key) {
        return Err(ApiError::too_many(format!("Забагато невдалих спроб. Спробуйте через {} хв.", left.as_secs().div_ceil(60))));
    }
    let pw: String = req.password.chars().take(256).collect();
    if !check_password_limited(&st, pw, s.hash).await {
        st.throttle.fail(std::slice::from_ref(&key));
        tracing::warn!("невірний пароль на видалення: користувач «{}»", user.login);
        return Err(ApiError::bad("Невірний пароль."));
    }
    st.throttle.ok(std::slice::from_ref(&key));
    let mut p = st.del_permits.lock().unwrap();
    p.retain(|_, at| at.elapsed() < PERMIT_TTL);
    for k in req.keys {
        p.insert(k, Instant::now());
    }
    Ok(Json(serde_json::json!({"ok": true})))
}

/// Чи є чинний дозвіл на видалення цього дослідження (і забрати його).
pub fn take_delete_permit(st: &AppState, key: &str) -> bool {
    st.del_permits.lock().unwrap().remove(key).is_some_and(|at| at.elapsed() < PERMIT_TTL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip() {
        let h = hash_password("правильний пароль");
        assert!(h.starts_with("argon2id$"));
        assert!(verify_password("правильний пароль", &h));
        assert!(!verify_password("неправильний", &h));
        assert!(!verify_password("x", "сміття"));
        assert_ne!(hash_password("a"), hash_password("a"), "сіль різна");
    }

    #[test]
    fn weak_passwords_rejected() {
        assert!(check_new_password("password123").is_err());
        assert!(check_new_password("QWERTY123").is_err());
        assert!(check_new_password("aaaaaaaaaa").is_err());
        assert!(check_new_password("короткий").is_ok());
        assert!(check_password_for("ivanenko", "ivanenko2026").is_err());
        assert!(check_password_for("ivanenko", "зелений кіт стрибає").is_ok());
    }

    #[test]
    fn client_ip_trusts_only_last_hop() {
        let mut h = HeaderMap::new();
        assert_eq!(client_ip(&h), "local");
        h.insert("x-forwarded-for", HeaderValue::from_static("1.2.3.4, 100.101.102.103"));
        assert_eq!(client_ip(&h), "100.101.102.103", "підставлене клієнтом перше значення ігнорується");
        h.insert("cf-connecting-ip", HeaderValue::from_static("9.9.9.9"));
        assert_eq!(client_ip(&h), "100.101.102.103");
    }

    #[test]
    fn tailnet_addresses() {
        for ip in ["100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1", "127.0.0.1", "::1", "local"] {
            assert!(is_tailnet_ip(ip), "{ip}");
        }
        for ip in ["100.63.0.1", "100.128.0.1", "8.8.8.8", "192.168.1.5", "2001:db8::1", "сміття", ""] {
            assert!(!is_tailnet_ip(ip), "{ip}");
        }
    }

    #[test]
    fn login_delay_grows_without_lock() {
        let t = Throttle::default();
        let k = "u:doc".to_string();
        for _ in 0..5 {
            t.fail(std::slice::from_ref(&k));
        }
        assert_eq!(t.login_delay(&k), Duration::from_secs(1));
        for _ in 0..10 {
            t.fail(std::slice::from_ref(&k));
        }
        assert_eq!(t.login_delay(&k), Duration::from_secs(30), "не більше 30 с");
        t.ok(std::slice::from_ref(&k));
        assert_eq!(t.login_delay(&k), Duration::ZERO);
    }
}
