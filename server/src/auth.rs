//! Вхід, сесії, ролі.
//! Паролі — Argon2id; сесійний токен лише в cookie (HttpOnly), у базі — його SHA-256.
//! Захист від підбору: 5 невдалих спроб для логіна або адреси → пауза 15 хвилин.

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
const MAX_FAILS: u32 = 5;
const LOCK_FOR: Duration = Duration::from_secs(15 * 60);
pub const MIN_PASSWORD: usize = 8;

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
    fn locked(&self, keys: &[String]) -> Option<Duration> {
        let m = self.fails.lock().unwrap();
        keys.iter()
            .filter_map(|k| m.get(k))
            .filter(|(n, at)| *n >= MAX_FAILS && at.elapsed() < LOCK_FOR)
            .map(|(_, at)| LOCK_FOR - at.elapsed())
            .max()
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

/// Адреса клієнта: за Tailscale Funnel / Cloudflare вона приходить у заголовку від тунелю.
pub fn client_ip(h: &HeaderMap) -> String {
    for name in ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"] {
        let ip = h.get(name).and_then(|v| v.to_str().ok()).and_then(|v| v.split(',').next()).map(str::trim).unwrap_or("");
        if !ip.is_empty() {
            return ip.to_string();
        }
    }
    "local".into()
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
    let login = req.login.trim().to_lowercase();
    let keys = [format!("u:{login}"), format!("ip:{}", client_ip(&headers))];
    if let Some(left) = st.throttle.locked(&keys) {
        let min = left.as_secs().div_ceil(60);
        return Err(ApiError::too_many(format!("Забагато невдалих спроб. Спробуйте через {min} хв.")));
    }
    let row: Option<(i64, String, String, String, String)> =
        sqlx::query_as("SELECT id, login, name, role, pw_hash FROM users WHERE login = ? AND disabled = 0")
            .bind(&login)
            .fetch_optional(&st.db.read)
            .await?;
    // Перевіряємо хеш і для неіснуючого логіна, щоб за часом відповіді не можна було вгадати логіни.
    let stored = row.as_ref().map(|r| r.4.clone()).unwrap_or_else(|| st.dummy_hash.clone());
    let pw = req.password.clone();
    let ok = tokio::task::spawn_blocking(move || verify_password(&pw, &stored)).await.unwrap_or(false);
    let Some((id, login, name, role, _)) = row.filter(|_| ok) else {
        st.throttle.fail(&keys);
        return Err(ApiError::unauthorized_msg("Невірний логін або пароль."));
    };
    st.throttle.ok(&keys);

    let token = util::random_hex::<32>();
    let now = util::now();
    let ua: String = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("").chars().take(200).collect();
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
    check_new_password(&req.new)?;
    let stored: String = sqlx::query_scalar("SELECT pw_hash FROM users WHERE id = ?").bind(user.id).fetch_one(&st.db.read).await?;
    let old = req.old.clone();
    if !tokio::task::spawn_blocking(move || verify_password(&old, &stored)).await.unwrap_or(false) {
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
    check_new_password(password)?;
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
        check_new_password(pw)?;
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
}
