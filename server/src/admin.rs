//! Панель «⚙️ Сервер» (лише адміністратор): налаштування й запуск резервних копій, диски.
//!
//! GET  /api/admin/backup              налаштування, чи йде копія зараз, журнал останніх копій
//! PUT  /api/admin/backup              змінити налаштування (диск, час нічної копії, денні копії)
//! POST /api/admin/backup/run          зробити копію зараз
//! POST /api/admin/backup/verify       повна перевірка останньої копії на диску
//! GET  /api/admin/backup/snapshots    копії на диску
//! GET  /api/admin/disks               диски Pi (основний, системний, вільні) з місцем
//! POST /api/admin/disks/format        підготувати новий диск для копій (з підтвердженням назвою)
//! GET  /api/admin/disks/smart?path=   здоров'я диска
//!
//! Дії з дисками робить служба ct-helper (src/helper.rs); для перевірки без неї — `--backup-dir` (копії в теку).

use crate::{
    app::AppState,
    auth::Admin,
    backup::{self, Kind},
    error::ApiError,
    helper::{self, Req},
    util,
};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BackupSettings {
    /// UUID розділу диска копій (порожньо — ще не вибрано).
    #[serde(default)]
    pub disk_uuid: String,
    /// Як показувати диск у панелі (модель і розмір на момент вибору).
    #[serde(default)]
    pub disk_label: String,
    /// Час нічної копії за годинником Pi, «HH:MM».
    pub daily_at: String,
    /// Денні копії: кожні N годин (0 — вимкнено) у проміжку [day_from, day_to).
    pub day_every_h: u32,
    pub day_from: String,
    pub day_to: String,
}

impl Default for BackupSettings {
    fn default() -> Self {
        BackupSettings { disk_uuid: String::new(), disk_label: String::new(), daily_at: "02:30".into(), day_every_h: 2, day_from: "08:00".into(), day_to: "20:00".into() }
    }
}

fn valid_hm(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 5 && b[2] == b':' && s[..2].parse::<u32>().is_ok_and(|h| h < 24) && s[3..].parse::<u32>().is_ok_and(|m| m < 60)
}

pub async fn get_setting<T: for<'de> Deserialize<'de> + Default>(st: &AppState, key: &str) -> anyhow::Result<T> {
    let v: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?").bind(key).fetch_optional(&st.db.read).await?;
    Ok(v.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
}

pub async fn put_setting<T: Serialize>(st: &AppState, key: &str, v: &T, by: Option<i64>) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO settings(key, value, secret, updated_at, updated_by) VALUES (?,?,0,?,?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    )
    .bind(key)
    .bind(serde_json::to_string(v)?)
    .bind(util::now())
    .bind(by)
    .execute(&st.db.write)
    .await?;
    Ok(())
}

/// Місцевий час Pi «YYYY-MM-DD HH:MM» (розклад копій — за годинником Pi, а не UTC).
pub fn local_now() -> String {
    std::process::Command::new("date")
        .arg("+%Y-%m-%d %H:%M")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() == 16)
        .unwrap_or_else(|| {
            let n = util::now();
            format!("{} {}", &n[..10], &n[11..16])
        })
}

fn helper_socket(st: &AppState) -> PathBuf {
    st.cfg.helper_socket.clone().unwrap_or_else(|| PathBuf::from(helper::SOCKET))
}

/// Зробити копію (за розкладом чи вручну). Помилки записуються в журнал копій.
pub async fn run_backup(st: &AppState, kind: Kind) -> anyhow::Result<backup::Report> {
    let Ok(_g) = st.backup_lock.try_lock() else { anyhow::bail!("копія вже робиться") };
    let id = sqlx::query("INSERT INTO backup_runs(kind, started_at, started_local) VALUES (?,?,?)")
        .bind(serde_json::to_value(kind)?.as_str().unwrap_or("manual"))
        .bind(util::now())
        .bind(local_now())
        .execute(&st.db.write)
        .await?
        .last_insert_rowid();
    let res = do_backup(st, kind).await;
    let (ok, report, err) = match &res {
        Ok(r) => (true, serde_json::to_string(r).ok(), None),
        Err(e) => (false, None, Some(format!("{e:#}"))),
    };
    if let Some(e) = &err {
        tracing::warn!("резервна копія не вдалася: {e}");
    } else if let Ok(r) = &res {
        tracing::info!("резервна копія «{}»: нових файлів {}, без змін {}, {} с", r.snapshot, r.files_new, r.files_linked, r.seconds);
    }
    sqlx::query("UPDATE backup_runs SET finished_at = ?, ok = ?, report = ?, error = ? WHERE id = ?")
        .bind(util::now())
        .bind(ok)
        .bind(report)
        .bind(err)
        .bind(id)
        .execute(&st.db.write)
        .await?;
    res
}

async fn do_backup(st: &AppState, kind: Kind) -> anyhow::Result<backup::Report> {
    let tmp = st.cfg.data.join("tmp");
    tokio::fs::create_dir_all(&tmp).await?;
    let db = tmp.join(format!("backup-{}.db", util::random_hex::<6>()));
    st.db.backup_to(&db).await?;
    let res = async {
        check_db(&db).await?;
        if let Some(dir) = st.cfg.backup_dir.clone() {
            let data = st.cfg.data.clone();
            let db2 = db.clone();
            return tokio::task::spawn_blocking(move || backup::snapshot(&data, &db2, &dir, kind, &[])).await?;
        }
        let set: BackupSettings = get_setting(st, "backup").await?;
        if set.disk_uuid.is_empty() {
            anyhow::bail!("диск для копій не вибрано (⚙️ Сервер → Резервні копії)");
        }
        let v = helper::call(&helper_socket(st), &Req::Backup { uuid: set.disk_uuid, db: db.display().to_string(), kind }, Duration::from_secs(12 * 3600)).await?;
        Ok(serde_json::from_value(v["report"].clone())?)
    }
    .await;
    let _ = tokio::fs::remove_file(&db).await;
    res
}

/// Знімок бази відкривається й проходить перевірку цілісності SQLite.
pub async fn check_db(p: &std::path::Path) -> anyhow::Result<()> {
    use sqlx::sqlite::SqliteConnectOptions;
    use std::str::FromStr;
    let opts = SqliteConnectOptions::from_str(&format!("sqlite://{}", p.display()))?.read_only(true);
    let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect_with(opts).await?;
    let r: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool).await?;
    pool.close().await;
    if r != "ok" {
        anyhow::bail!("знімок бази пошкоджено: {r}");
    }
    Ok(())
}

/// Що робити зараз за розкладом (чиста логіка — тестується окремо).
/// `now` — «YYYY-MM-DD HH:MM» за годинником Pi; `last_daily` — дата останньої нічної копії (успішної чи ні);
/// `last_any_ok` — коли востаннє була будь-яка успішна копія.
pub fn due(set: &BackupSettings, now: &str, last_daily: Option<&str>, last_any_ok: Option<&str>) -> Option<Kind> {
    let (date, hm) = (&now[..10], &now[11..16]);
    if hm >= set.daily_at.as_str() && last_daily.is_none_or(|d| &d[..10] < date) {
        return Some(Kind::Daily);
    }
    if set.day_every_h > 0 && hm >= set.day_from.as_str() && hm < set.day_to.as_str() {
        let mins = |s: &str| -> i64 {
            // хвилини від початку «епохи» за датою й часом (досить для порівняння в межах днів)
            let d: i64 = s[..4].parse::<i64>().unwrap_or(0) * 372 + s[5..7].parse::<i64>().unwrap_or(0) * 31 + s[8..10].parse::<i64>().unwrap_or(0);
            d * 1440 + s[11..13].parse::<i64>().unwrap_or(0) * 60 + s[14..16].parse::<i64>().unwrap_or(0)
        };
        let gap = last_any_ok.map(|l| mins(now) - mins(l)).unwrap_or(i64::MAX);
        if gap >= set.day_every_h as i64 * 60 {
            return Some(Kind::Day);
        }
    }
    None
}

/// Розклад: раз на півхвилини перевіряє, чи не час робити копію.
pub fn spawn_scheduler(st: AppState) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let set: BackupSettings = match get_setting(&st, "backup").await {
                Ok(s) => s,
                Err(_) => continue,
            };
            if set.disk_uuid.is_empty() && st.cfg.backup_dir.is_none() {
                continue; // диск ще не вибрано — нічого не робимо (панель про це скаже)
            }
            let last_daily: Option<String> = sqlx::query_scalar("SELECT MAX(started_local) FROM backup_runs WHERE kind = 'daily'").fetch_one(&st.db.read).await.ok().flatten();
            let last_ok: Option<String> = sqlx::query_scalar("SELECT MAX(started_local) FROM backup_runs WHERE ok = 1").fetch_one(&st.db.read).await.ok().flatten();
            if let Some(kind) = due(&set, &local_now(), last_daily.as_deref(), last_ok.as_deref()) {
                let _ = run_backup(&st, kind).await;
            }
        }
    });
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Run {
    id: i64,
    kind: String,
    started_at: String,
    started_local: String,
    finished_at: Option<String>,
    ok: Option<bool>,
    #[sqlx(json(nullable))]
    report: Option<Value>,
    error: Option<String>,
}

pub async fn get_backup(State(st): State<AppState>, _a: Admin) -> Result<Json<Value>, ApiError> {
    let set: BackupSettings = get_setting(&st, "backup").await?;
    let runs: Vec<Run> = sqlx::query_as("SELECT id, kind, started_at, started_local, finished_at, ok, report, error FROM backup_runs ORDER BY id DESC LIMIT 30")
        .fetch_all(&st.db.read)
        .await?;
    let last_ok: Option<String> = sqlx::query_scalar("SELECT MAX(started_at) FROM backup_runs WHERE ok = 1").fetch_one(&st.db.read).await?;
    Ok(Json(json!({
        "settings": set,
        "running": st.backup_lock.try_lock().is_err(),
        "last_ok_at": last_ok,
        "runs": runs,
        "now_local": local_now(),
        "target": if st.cfg.backup_dir.is_some() { "dir" } else { "disk" },
    })))
}

pub async fn put_backup(State(st): State<AppState>, a: Admin, Json(set): Json<BackupSettings>) -> Result<Json<Value>, ApiError> {
    if !valid_hm(&set.daily_at) || !valid_hm(&set.day_from) || !valid_hm(&set.day_to) {
        return Err(ApiError::bad("Час — у форматі ГГ:ХХ, напр. 02:30."));
    }
    if set.day_every_h > 12 {
        return Err(ApiError::bad("Денні копії — не рідше ніж раз на 12 годин (або 0 — вимкнено)."));
    }
    if set.day_every_h > 0 && set.day_from >= set.day_to {
        return Err(ApiError::bad("Початок дня має бути раніше за кінець."));
    }
    if !set.disk_uuid.is_empty() && !set.disk_uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err(ApiError::bad("Неправильний диск."));
    }
    put_setting(&st, "backup", &set, Some(a.0.id)).await?;
    Ok(Json(json!({"ok": true, "settings": set})))
}

pub async fn run_now(State(st): State<AppState>, _a: Admin) -> Result<(StatusCode, Json<Value>), ApiError> {
    if st.backup_lock.try_lock().is_err() {
        return Err(ApiError::new(StatusCode::CONFLICT, "Копія вже робиться."));
    }
    let st2 = st.clone();
    tokio::spawn(async move {
        let _ = run_backup(&st2, Kind::Manual).await;
    });
    Ok((StatusCode::ACCEPTED, Json(json!({"started": true}))))
}

pub async fn verify_now(State(st): State<AppState>, _a: Admin) -> Result<Json<Value>, ApiError> {
    if let Some(dir) = st.cfg.backup_dir.clone() {
        let r = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
            let root = dir.join(backup::ROOT_DIR);
            let (n, bad) = backup::verify(&root)?;
            Ok(json!({"snapshot": backup::list(&root).first(), "files": n, "bad": bad}))
        })
        .await
        .map_err(anyhow::Error::from)??;
        return Ok(Json(r));
    }
    let set: BackupSettings = get_setting(&st, "backup").await?;
    Ok(Json(helper::call(&helper_socket(&st), &Req::Verify { uuid: set.disk_uuid }, Duration::from_secs(6 * 3600)).await?))
}

pub async fn snapshots(State(st): State<AppState>, _a: Admin) -> Result<Json<Value>, ApiError> {
    if let Some(dir) = st.cfg.backup_dir.clone() {
        let (free, total) = helper::fs_free(&dir);
        let root = dir.join(backup::ROOT_DIR);
        return Ok(Json(json!({"snapshots": backup::list(&root), "status": backup::status(&root), "free": free, "total": total})));
    }
    let set: BackupSettings = get_setting(&st, "backup").await?;
    if set.disk_uuid.is_empty() {
        return Ok(Json(json!({"snapshots": [], "free": null, "total": null})));
    }
    Ok(Json(helper::call(&helper_socket(&st), &Req::List { uuid: set.disk_uuid }, Duration::from_secs(120)).await?))
}

pub async fn disks(State(st): State<AppState>, _a: Admin) -> Result<Json<Value>, ApiError> {
    let (free, total) = helper::fs_free(&st.cfg.data);
    let data = json!({"path": st.cfg.data.display().to_string(), "free": free, "total": total});
    if st.cfg.backup_dir.is_some() {
        return Ok(Json(json!({"data": data, "disks": [], "helper": false, "note": "копії йдуть у теку (режим перевірки)"})));
    }
    match helper::call(&helper_socket(&st), &Req::Disks, Duration::from_secs(20)).await {
        Ok(v) => Ok(Json(json!({"data": data, "disks": v["disks"], "helper": true}))),
        Err(e) => Ok(Json(json!({"data": data, "disks": [], "helper": false, "note": format!("{e:#}")}))),
    }
}

#[derive(Deserialize)]
pub struct FormatReq {
    pub path: String,
    #[serde(default)]
    pub fs: String,
    pub confirm: String,
}

pub async fn format_disk(State(st): State<AppState>, a: Admin, Json(r): Json<FormatReq>) -> Result<Json<Value>, ApiError> {
    if st.backup_lock.try_lock().is_err() {
        return Err(ApiError::new(StatusCode::CONFLICT, "Зараз робиться копія — спробуйте пізніше."));
    }
    tracing::warn!("{} готує диск {} ({})", a.0.login, r.path, r.fs);
    let v = helper::call(&helper_socket(&st), &Req::Format { path: r.path, fs: r.fs, confirm: r.confirm }, Duration::from_secs(600)).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct SmartQ {
    pub path: String,
}

pub async fn smart(State(st): State<AppState>, _a: Admin, Query(q): Query<SmartQ>) -> Result<Json<Value>, ApiError> {
    Ok(Json(helper::call(&helper_socket(&st), &Req::Smart { path: q.path }, Duration::from_secs(30)).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule() {
        let s = BackupSettings::default(); // ніч 02:30, вдень кожні 2 год 08:00–20:00
        assert_eq!(due(&s, "2026-12-10 02:29", Some("2026-12-09 02:30"), None), None);
        assert_eq!(due(&s, "2026-12-10 02:30", Some("2026-12-09 02:30"), None), Some(Kind::Daily));
        assert_eq!(due(&s, "2026-12-10 03:10", Some("2026-12-10 02:30"), Some("2026-12-10 02:30")), None, "нічна вже була");
        assert_eq!(due(&s, "2026-12-10 09:00", Some("2026-12-10 02:30"), Some("2026-12-10 02:30")), Some(Kind::Day));
        assert_eq!(due(&s, "2026-12-10 10:30", Some("2026-12-10 02:30"), Some("2026-12-10 09:00")), None, "ще не минуло 2 год");
        assert_eq!(due(&s, "2026-12-10 11:00", Some("2026-12-10 02:30"), Some("2026-12-10 09:00")), Some(Kind::Day));
        assert_eq!(due(&s, "2026-12-10 21:00", Some("2026-12-10 02:30"), Some("2026-12-10 09:00")), None, "поза робочим днем");
        // Pi був вимкнений уночі — нічна робиться, щойно увімкнули
        assert_eq!(due(&s, "2026-12-10 08:05", Some("2026-12-08 02:30"), Some("2026-12-08 02:30")), Some(Kind::Daily));
        let off = BackupSettings { day_every_h: 0, ..s };
        assert_eq!(due(&off, "2026-12-10 11:00", Some("2026-12-10 02:30"), Some("2026-12-10 02:30")), None);
        assert!(valid_hm("02:30") && valid_hm("23:59") && !valid_hm("24:00") && !valid_hm("2:30"));
    }
}
