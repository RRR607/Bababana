//! Збирає сервер: стан, маршрути, захисні заголовки.

use crate::{admin, assets::Assets, auth, db::Db, error::ApiError, files, pdf, sync, telegram, util};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderName, HeaderValue, Method},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Json, Router,
};
use serde::Serialize;
use std::{path::PathBuf, sync::Arc, time::Instant};
use tokio::sync::watch;
use tower_http::{
    compression::{
        predicate::{NotForContentType, Predicate, SizeAbove},
        CompressionLayer,
    },
    set_header::SetResponseHeaderLayer,
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Debug, Default)]
pub struct Config {
    /// Тека даних: база, файли протоколів, тимчасові файли, копії.
    pub data: PathBuf,
    /// Для перевірки локально по http (без HTTPS): cookie без прапорця Secure.
    pub insecure_cookie: bool,
    /// Дозволити запити не з мережі Tailscale (Funnel, інший тунель). Типово — ні: лише пристрої з Tailscale.
    pub allow_public: bool,
    /// Якщо не порожньо — пускати лише ці облікові записи Tailscale (заголовок Tailscale-User-Login від `tailscale serve`).
    pub allow_ts_users: Vec<String>,
    /// Програма LibreOffice для DOCX→PDF (зазвичай «soffice»). None — перетворення вимкнено.
    pub soffice: Option<String>,
    /// Сокет служби ct-helper (дії з дисками). None — типовий /run/ct-helper/helper.sock.
    pub helper_socket: Option<PathBuf>,
    /// Для перевірки без дисків: робити копії просто в цю теку (без ct-helper).
    pub backup_dir: Option<PathBuf>,
    /// Адреса Telegram Bot API (None — https://api.telegram.org). Інша — лише для тестів.
    pub telegram_api: Option<String>,
}

#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<Config>,
    pub db: Db,
    pub throttle: Arc<auth::Throttle>,
    /// Скільки паролів перевіряється одночасно (Argon2 вимогливий до пам'яті).
    pub pw_checks: Arc<tokio::sync::Semaphore>,
    /// Хеш «пустушки» для однакового часу відповіді на неіснуючий логін.
    pub dummy_hash: String,
    pub rev_tx: Arc<watch::Sender<i64>>,
    /// Будить робітника черги PDF, коли з'явився новий DOCX.
    pub pdf_wake: Arc<tokio::sync::Notify>,
    /// Дозволи на видалення: ключ дослідження → коли перевірено пароль на видалення (auth::check_delete_password).
    pub del_permits: Arc<std::sync::Mutex<std::collections::HashMap<String, Instant>>>,
    /// Будить робітника черги Telegram.
    pub tg_wake: Arc<tokio::sync::Notify>,
    /// Папки досліджень оновлюються по одній (перейменування не мають перетинатися).
    pub folders_lock: Arc<tokio::sync::Mutex<()>>,
    /// Одна резервна копія за раз.
    pub backup_lock: Arc<tokio::sync::Mutex<()>>,
    pub assets: Assets,
    pub started: Instant,
}

impl AppState {
    pub async fn new(cfg: Config) -> anyhow::Result<AppState> {
        tokio::fs::create_dir_all(&cfg.data).await?;
        let db = Db::open(&cfg.data.join("journal.db")).await?;
        // однакові ID, що вже є в базі, → «-дубль»; далі унікальність гарантує індекс
        crate::ids::ensure_unique(&db).await?;
        let rev = db.current_rev().await?;
        Ok(AppState {
            cfg: Arc::new(cfg),
            db,
            throttle: Arc::new(auth::Throttle::default()),
            pw_checks: Arc::new(tokio::sync::Semaphore::new(auth::PASSWORD_CHECKS_AT_ONCE)),
            dummy_hash: tokio::task::spawn_blocking(|| auth::hash_password(&util::random_hex::<16>())).await?,
            rev_tx: Arc::new(watch::channel(rev).0),
            pdf_wake: Arc::new(tokio::sync::Notify::new()),
            tg_wake: Arc::new(tokio::sync::Notify::new()),
            del_permits: Default::default(),
            folders_lock: Arc::new(tokio::sync::Mutex::new(())),
            backup_lock: Arc::new(tokio::sync::Mutex::new(())),
            assets: Assets::load(),
            started: Instant::now(),
        })
    }
}

/// Захист від підробки запитів з чужих сайтів: кожен запит, що змінює дані, має нести заголовок X-CT.
/// Чужий сайт не може його додати без дозволу CORS, а CORS сервер не дозволяє. Плюс cookie SameSite=Strict.
async fn csrf_guard(req: Request, next: Next) -> Response {
    let m = req.method();
    let safe = m == Method::GET || m == Method::HEAD || m == Method::OPTIONS;
    if !safe && req.uri().path().starts_with("/api/") && req.headers().get("x-ct").is_none() {
        return ApiError::forbidden().into_response();
    }
    next.run(req).await
}

/// Лише мережа Tailscale: запит, що прийшов не з адреси Tailscale (напр. через увімкнений помилково Funnel),
/// отримує 403 — ще до сторінки входу. Додатково — список дозволених облікових записів Tailscale.
async fn tailnet_guard(State(st): State<AppState>, req: Request, next: Next) -> Response {
    if !st.cfg.allow_public {
        let ip = auth::client_ip(req.headers());
        let funnel = req.headers().contains_key("tailscale-funnel-request");
        if funnel || !auth::is_tailnet_ip(&ip) {
            tracing::warn!("відхилено запит не з мережі Tailscale: {ip}{}", if funnel { " (Funnel)" } else { "" });
            return ApiError::new(axum::http::StatusCode::FORBIDDEN, "Доступ лише з пристроїв у мережі Tailscale.").into_response();
        }
        if !st.cfg.allow_ts_users.is_empty() && ip != "local" {
            let who = auth::tailscale_login(req.headers());
            if !st.cfg.allow_ts_users.contains(&who) {
                tracing::warn!("відхилено обліковий запис Tailscale «{who}» ({ip})");
                return ApiError::new(axum::http::StatusCode::FORBIDDEN, "Цей обліковий запис Tailscale не має доступу до журналу.").into_response();
            }
        }
    }
    next.run(req).await
}

/// Політика вмісту: скрипти лише з самого сервера (і бібліотеки з cdnjs), без вбудованих скриптів у сторінці;
/// запити — лише до сервера й потрібних сервісів (Gemini, графік). Telegram — з сервера, не з браузера. Доповнює екранування html`…` на сайті.
const CSP: &str = "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com https://accounts.google.com; \
    style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; \
    connect-src 'self' https://generativelanguage.googleapis.com https://gbal7848.github.io https://cdnjs.cloudflare.com \
    https://www.googleapis.com https://sheets.googleapis.com https://oauth2.googleapis.com; worker-src 'self' blob: https://cdnjs.cloudflare.com; \
    frame-src https://accounts.google.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

async fn site(State(st): State<AppState>, req: Request) -> Response {
    if req.uri().path().starts_with("/api/") {
        return ApiError::not_found().into_response();
    }
    st.assets.serve(req.method(), req.uri(), req.headers())
}

async fn healthz(State(st): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    st.db.current_rev().await?; // база відповідає
    Ok(Json(serde_json::json!({"ok": true, "version": VERSION})))
}

#[derive(Serialize)]
pub struct Status {
    version: &'static str,
    uptime_s: u64,
    rev: i64,
    studies: i64,
    studies_deleted: i64,
    files: i64,
    files_bytes: i64,
    pdf_queue: i64,
    users: i64,
    db_bytes: u64,
    disk_free_bytes: Option<u64>,
    disk_total_bytes: Option<u64>,
    temp_c: Option<f64>,
    assets: usize,
}

pub async fn status_of(st: &AppState) -> anyhow::Result<Status> {
    let q = |sql: &'static str| sqlx::query_scalar::<_, i64>(sql).fetch_one(&st.db.read);
    let db_bytes = ["journal.db", "journal.db-wal"]
        .iter()
        .filter_map(|f| std::fs::metadata(st.cfg.data.join(f)).ok())
        .map(|m| m.len())
        .sum();
    let (free, total) = disk_space(&st.cfg.data);
    let temp_c = std::fs::read_to_string("/sys/class/thermal/thermal_zone0/temp")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|m| (m / 100.0).round() / 10.0);
    Ok(Status {
        version: VERSION,
        uptime_s: st.started.elapsed().as_secs(),
        rev: st.db.current_rev().await?,
        studies: q("SELECT COUNT(*) FROM records WHERE kind = 'study' AND deleted = 0").await?,
        studies_deleted: q("SELECT COUNT(*) FROM records WHERE kind = 'study' AND deleted = 1").await?,
        files: q("SELECT COUNT(*) FROM files").await?,
        files_bytes: q("SELECT COALESCE(SUM(size), 0) FROM files").await?,
        pdf_queue: q("SELECT COUNT(*) FROM files WHERE pdf_status IN ('queued', 'processing')").await?,
        users: q("SELECT COUNT(*) FROM users WHERE disabled = 0").await?,
        db_bytes,
        disk_free_bytes: free,
        disk_total_bytes: total,
        temp_c,
        assets: st.assets.count(),
    })
}

/// Вільне й загальне місце на диску з даними (через `df`, щоб не тягнути залежностей).
fn disk_space(p: &std::path::Path) -> (Option<u64>, Option<u64>) {
    let out = std::process::Command::new("df").arg("-Pk").arg(p).output().ok();
    let line = out.as_ref().and_then(|o| std::str::from_utf8(&o.stdout).ok()).and_then(|s| s.lines().nth(1).map(str::to_string));
    let cols: Vec<u64> = line.map(|l| l.split_whitespace().skip(1).take(3).filter_map(|c| c.parse().ok()).collect()).unwrap_or_default();
    match cols.as_slice() {
        [total, _used, avail] => (Some(avail * 1024), Some(total * 1024)),
        _ => (None, None),
    }
}

async fn admin_status(State(st): State<AppState>, _a: auth::Admin) -> Result<Json<Status>, ApiError> {
    Ok(Json(status_of(&st).await?))
}

pub fn router(st: AppState) -> Router {
    let api = Router::new()
        .route("/api/login", post(auth::login))
        .route("/api/logout", post(auth::logout))
        .route("/api/logout-all", post(auth::logout_all))
        .route("/api/me", get(auth::me))
        .route("/api/me/password", post(auth::change_password))
        .route("/api/changes", get(sync::get_changes).post(sync::post_changes))
        .route("/api/events", get(sync::events))
        .route("/api/files/{sha}/meta", get(files::file_meta))
        .route("/api/files/{sha}/pdf", get(pdf::get_pdf).post(pdf::retry_pdf))
        .route(
            "/api/files/{sha}",
            get(files::get_file).put(files::put_file).layer(DefaultBodyLimit::max(files::MAX_FILE + 1024)),
        )
        .route("/api/admin/status", get(admin_status))
        .route("/api/admin/users", get(auth::list_users).post(auth::create_user))
        .route("/api/admin/users/{id}", patch(auth::patch_user))
        .route("/api/admin/logins", get(auth::list_logins))
        .route("/api/admin/backup", get(admin::get_backup).put(admin::put_backup))
        .route("/api/admin/backup/run", post(admin::run_now))
        .route("/api/admin/backup/verify", post(admin::verify_now))
        .route("/api/admin/backup/snapshots", get(admin::snapshots))
        .route("/api/admin/disks", get(admin::disks))
        .route("/api/admin/disks/format", post(admin::format_disk))
        .route("/api/admin/disks/smart", get(admin::smart))
        .route("/api/delete-password/check", post(auth::check_delete_password))
        .route("/api/admin/delete-password", get(auth::get_delete_password).put(auth::put_delete_password))
        .route("/api/telegram", get(telegram::status))
        .route("/api/telegram/send", post(telegram::send))
        .route("/api/admin/telegram", get(telegram::get_settings).put(telegram::put_settings))
        .route("/api/admin/telegram/find", post(telegram::find_chats))
        .route("/api/admin/telegram/test", post(telegram::test_message))
        .route("/healthz", get(healthz))
        .layer(DefaultBodyLimit::max(8 * 1024 * 1024))
        // Стиснення відповідей API (JSON синхронізації). Файли сайту вже стиснуті заздалегідь,
        // PDF/DOCX і так стиснуті, SSE стискати не можна — їх пропускаємо.
        .layer(
            CompressionLayer::new().compress_when(
                SizeAbove::new(1024)
                    .and(NotForContentType::GRPC)
                    .and(NotForContentType::IMAGES)
                    .and(NotForContentType::SSE)
                    .and(NotForContentType::const_new("application/pdf"))
                    .and(NotForContentType::const_new("application/vnd.openxmlformats")),
            ),
        );

    let h = |name: &'static str, v: &'static str| SetResponseHeaderLayer::if_not_present(HeaderName::from_static(name), HeaderValue::from_static(v));
    api.fallback(site)
        .layer(middleware::from_fn(csrf_guard))
        .layer(middleware::from_fn_with_state(st.clone(), tailnet_guard))
        .layer(h("strict-transport-security", "max-age=31536000"))
        .layer(h("content-security-policy", CSP))
        .layer(h("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()"))
        // allow-popups: вікно входу Google (перенесення протоколів з Диска) має повернути відповідь сторінці
        .layer(h("cross-origin-opener-policy", "same-origin-allow-popups"))
        .layer(h("x-content-type-options", "nosniff"))
        .layer(h("referrer-policy", "same-origin"))
        .layer(h("x-frame-options", "DENY"))
        .layer(SetResponseHeaderLayer::if_not_present(header::CACHE_CONTROL, HeaderValue::from_static("no-store")))
        .with_state(st)
}
