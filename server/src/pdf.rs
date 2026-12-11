//! DOCX → PDF через LibreOffice: одна черга, по одному файлу за раз (Pi має обмежену пам'ять).
//! Вивантажений DOCX отримує pdf_status = 'queued'; робітник бере найстаріший, перетворює і кладе PDF
//! поруч, як звичайний файл (за SHA-256). Оригінал не змінюється й лишається для завантаження.
//!
//! GET  /api/files/{sha}/pdf — PDF для перегляду у вкладці браузера (для PDF-файлу — він сам);
//!                             поки готується — сторінка «Готую PDF…», що сама оновлюється.
//! POST /api/files/{sha}/pdf — поставити в чергу знову (якщо минулого разу не вдалося).

use crate::{app::AppState, auth::User, error::ApiError, files, util};
use axum::{
    extract::{Path, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    Json,
};
use std::{path::PathBuf, time::Duration};

/// Скільки чекати на один файл. Звичайний протокол на Pi 5 — кілька секунд.
pub const CONVERT_TIMEOUT: Duration = Duration::from_secs(120);

/// Після перезапуску сервера незавершені перетворення повертаються в чергу.
pub async fn reset_stuck(st: &AppState) -> anyhow::Result<()> {
    sqlx::query("UPDATE files SET pdf_status = 'queued' WHERE pdf_status = 'processing'").execute(&st.db.write).await?;
    Ok(())
}

/// Запускає робітника черги. Без LibreOffice (cfg.soffice = None) файли просто лишаються в черзі.
pub fn spawn_worker(st: AppState) {
    let Some(soffice) = st.cfg.soffice.clone() else {
        tracing::warn!("перетворення DOCX→PDF вимкнено (немає --soffice)");
        return;
    };
    tokio::spawn(async move {
        if let Err(e) = reset_stuck(&st).await {
            tracing::warn!("черга PDF: {e:#}");
        }
        loop {
            match next_job(&st).await {
                Ok(Some((sha, rel))) => {
                    let started = std::time::Instant::now();
                    match convert(&st, &soffice, &rel).await {
                        Ok(pdf) => match store_pdf(&st, &sha, &pdf).await {
                            Ok(_) => tracing::info!("PDF готовий за {} мс", started.elapsed().as_millis()),
                            Err(e) => fail(&st, &sha, &format!("{e:#}")).await,
                        },
                        Err(e) => fail(&st, &sha, &format!("{e:#}")).await,
                    }
                }
                Ok(None) => {
                    // чекаємо на новий файл, але й раз на хвилину перевіряємо базу (про всяк випадок)
                    let _ = tokio::time::timeout(Duration::from_secs(60), st.pdf_wake.notified()).await;
                }
                Err(e) => {
                    tracing::warn!("черга PDF: {e:#}");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        }
    });
}

async fn next_job(st: &AppState) -> anyhow::Result<Option<(String, String)>> {
    let row: Option<(String, String)> = sqlx::query_as(
        "UPDATE files SET pdf_status = 'processing', pdf_error = NULL
         WHERE sha256 = (SELECT sha256 FROM files WHERE pdf_status = 'queued' ORDER BY created_at LIMIT 1)
         RETURNING sha256, path",
    )
    .fetch_optional(&st.db.write)
    .await?;
    Ok(row)
}

async fn fail(st: &AppState, sha: &str, err: &str) {
    tracing::warn!("PDF не вдався: {err}");
    let msg: String = err.chars().take(500).collect();
    let _ = sqlx::query("UPDATE files SET pdf_status = 'failed', pdf_error = ? WHERE sha256 = ?").bind(msg).bind(sha).execute(&st.db.write).await;
}

/// Запускає LibreOffice у тимчасовій теці й повертає байти PDF.
/// LibreOffice бачить лише копію одного файлу: оригінал копіюється в окрему теку, де й лежить результат.
async fn convert(st: &AppState, soffice: &str, rel: &str) -> anyhow::Result<Vec<u8>> {
    let src = st.cfg.data.join(rel);
    let work = st.cfg.data.join("tmp").join(format!("pdf-{}", util::random_hex::<8>()));
    tokio::fs::create_dir_all(&work).await?;
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("docx");
    let input = work.join(format!("in.{ext}"));
    let res = async {
        tokio::fs::copy(&src, &input).await?;
        run_soffice(st, soffice, &input, &work).await
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&work).await;
    res
}

/// Ізоляція LibreOffice (протоколи — чужі файли, а LibreOffice — велика програма з історією вразливостей):
/// окремий простір імен Linux без мережі, а на місце теки даних журналу в ньому змонтовано тимчасову теку з одним файлом —
/// решти журналу LibreOffice не бачить. Профіль LibreOffice щоразу новий (зламаний файл не лишить «сюрпризів» наступним).
/// Без root: простір користувача (`unshare --user`). Якщо ядро цього не дозволяє — без ізоляції, з помилкою в журналі.
const SANDBOX: &str = r#"set -e
d="$1"; w="$2"; so="$3"; f="$4"
mount --bind "$w" "$d"
mkdir -p "$d/home"
cd "$d"
HOME="$d/home" exec "$so" --headless --norestore --nolockcheck --nodefault --nologo "-env:UserInstallation=file://$d/home/profile" --convert-to pdf:writer_pdf_Export --outdir "$d" "$d/$f""#;

fn sandbox_cmd(data: &std::path::Path, work: &std::path::Path, soffice: &str, file: &str) -> Vec<String> {
    let mut v: Vec<String> = ["unshare", "--user", "--map-root-user", "--net", "--mount", "--", "sh", "-c", SANDBOX, "sh"].iter().map(|s| s.to_string()).collect();
    v.extend([data.display().to_string(), work.display().to_string(), soffice.to_string(), file.to_string()]);
    v
}

/// Чи працює ізоляція на цьому Pi (перевіряється один раз: та сама команда з `true` замість LibreOffice).
fn sandbox_ok(data: &std::path::Path) -> bool {
    static OK: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *OK.get_or_init(|| {
        let probe = data.join("tmp").join(format!("probe-{}", util::random_hex::<4>()));
        let _ = std::fs::create_dir_all(&probe);
        let cmd = sandbox_cmd(data, &probe, "true", "x");
        let ok = std::process::Command::new(&cmd[0]).args(&cmd[1..]).stdin(std::process::Stdio::null()).output().is_ok_and(|o| o.status.success());
        let _ = std::fs::remove_dir_all(&probe);
        if ok {
            tracing::info!("LibreOffice працює ізольовано: без мережі й без доступу до даних журналу");
        } else {
            tracing::error!("LibreOffice працює БЕЗ ізоляції: ядро не дозволяє простори імен користувача (unshare --user). Перевірте: unshare --user --map-root-user --net --mount true");
        }
        ok
    })
}

async fn run_soffice(st: &AppState, soffice: &str, input: &std::path::Path, work: &std::path::Path) -> anyhow::Result<Vec<u8>> {
    let file = input.file_name().unwrap_or_default().to_string_lossy().to_string();
    // `timeout` зупиняє LibreOffice, якщо файл «завис»
    let mut cmd = tokio::process::Command::new("timeout");
    cmd.arg("-k").arg("5").arg(CONVERT_TIMEOUT.as_secs().to_string());
    if sandbox_ok(&st.cfg.data) {
        cmd.args(sandbox_cmd(&st.cfg.data, work, soffice, &file));
    } else {
        // запасний шлях: окремий профіль у тимчасовій теці (служба не має домашньої теки)
        let home = work.join("home");
        tokio::fs::create_dir_all(&home).await?;
        cmd.arg(soffice)
            .args(["--headless", "--norestore", "--nolockcheck", "--nodefault", "--nologo"])
            .arg(format!("-env:UserInstallation=file://{}", home.join("profile").display()))
            .args(["--convert-to", "pdf:writer_pdf_Export", "--outdir"])
            .arg(work)
            .arg(input)
            .env("HOME", &home);
    }
    let out = cmd.stdin(std::process::Stdio::null()).kill_on_drop(true).output().await?;
    if out.status.code() == Some(124) || out.status.code() == Some(137) {
        anyhow::bail!("LibreOffice не встиг за {} с", CONVERT_TIMEOUT.as_secs());
    }
    let pdf_path: PathBuf = work.join(input.with_extension("pdf").file_name().unwrap_or_default());
    match tokio::fs::read(&pdf_path).await {
        Ok(b) if b.starts_with(b"%PDF-") => Ok(b),
        Ok(_) => anyhow::bail!("LibreOffice створив не PDF"),
        Err(_) => {
            let why = String::from_utf8_lossy(&out.stderr);
            let why = why.trim();
            anyhow::bail!("LibreOffice не створив PDF (код {:?}){}", out.status.code(), if why.is_empty() { String::new() } else { format!(": {why}") })
        }
    }
}

/// Скільки сторінок у PDF (приблизно, за словником /Type /Page). Не вдалося — None.
pub fn count_pages(pdf: &[u8]) -> Option<i64> {
    let mut n = 0i64;
    for pat in [&b"/Type /Page"[..], &b"/Type/Page"[..]] {
        let mut i = 0;
        while let Some(p) = pdf[i..].windows(pat.len()).position(|w| w == pat) {
            let after = pdf.get(i + p + pat.len()).copied().unwrap_or(b' ');
            if after != b's' {
                n += 1;
            }
            i += p + pat.len();
        }
    }
    (n > 0).then_some(n)
}

async fn store_pdf(st: &AppState, sha: &str, pdf: &[u8]) -> anyhow::Result<()> {
    let pdf_sha = util::sha256_hex(pdf);
    let rel = format!("files/{}/{}.pdf", &pdf_sha[..2], pdf_sha);
    let dest = st.cfg.data.join(&rel);
    tokio::fs::create_dir_all(dest.parent().unwrap()).await?;
    if tokio::fs::metadata(&dest).await.is_err() {
        let tmp = st.cfg.data.join("tmp").join(format!("{}.part", util::random_hex::<8>()));
        tokio::fs::write(&tmp, pdf).await?;
        tokio::fs::File::open(&tmp).await?.sync_all().await?;
        tokio::fs::rename(&tmp, &dest).await?;
        util::fsync_dir(dest.parent().unwrap());
    }
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM files WHERE sha256 = ?").bind(sha).fetch_optional(&st.db.read).await?;
    let pdf_name = pdf_name_of(name.as_deref().unwrap_or("протокол.docx"));
    let created_by: Option<i64> = sqlx::query_scalar("SELECT created_by FROM files WHERE sha256 = ?").bind(sha).fetch_optional(&st.db.read).await?.flatten();
    let mut tx = st.db.write.begin().await?;
    sqlx::query(
        "INSERT INTO files(sha256, name, mime, size, path, created_at, created_by) VALUES (?,?,'application/pdf',?,?,?,?)
         ON CONFLICT(sha256) DO NOTHING",
    )
    .bind(&pdf_sha)
    .bind(&pdf_name)
    .bind(pdf.len() as i64)
    .bind(&rel)
    .bind(util::now())
    .bind(created_by)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE files SET pdf_status = 'ready', pdf_sha256 = ?, pdf_pages = ?, pdf_error = NULL WHERE sha256 = ?")
        .bind(&pdf_sha)
        .bind(count_pages(pdf))
        .bind(sha)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    // PDF готовий — покласти його в папки досліджень з цим протоколом
    let keys = crate::folders::keys_with_file(st, sha).await?;
    crate::folders::sync_later(st, keys);
    Ok(())
}

pub fn pdf_name_of(name: &str) -> String {
    let base = name.rsplit_once('.').map(|(b, _)| b).unwrap_or(name);
    format!("{base}.pdf")
}

fn wants_html(h: &HeaderMap) -> bool {
    h.get(header::ACCEPT).and_then(|v| v.to_str().ok()).is_some_and(|a| a.contains("text/html"))
}

/// Проста сторінка для вкладки браузера, поки PDF не готовий (без скриптів — CSP їх і не дозволить).
fn page(title: &str, body: &str, refresh: bool) -> Response {
    let meta = if refresh { r#"<meta http-equiv="refresh" content="2">"# } else { "" };
    let html = format!(
        r#"<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">{meta}<title>{t}</title>
<style>body{{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem;color:#222}}@media(prefers-color-scheme:dark){{body{{background:#16181d;color:#e6e6e6}}a{{color:#8ab4ff}}}}</style></head>
<body><h1 style="font-size:1.3rem">{t}</h1>{body}</body></html>"#,
        t = util::escape_html(title),
    );
    (StatusCode::ACCEPTED, Html(html)).into_response()
}

#[derive(sqlx::FromRow)]
struct Row {
    name: String,
    mime: String,
    path: String,
    pdf_status: Option<String>,
    pdf_sha256: Option<String>,
    pdf_error: Option<String>,
}

pub async fn get_pdf(State(st): State<AppState>, _u: User, Path(sha): Path<String>, req: Request) -> Result<Response, ApiError> {
    if !util::is_sha256_hex(&sha) {
        return Err(ApiError::bad("Неправильний SHA-256."));
    }
    let row: Option<Row> = sqlx::query_as("SELECT name, mime, path, pdf_status, pdf_sha256, pdf_error FROM files WHERE sha256 = ?")
        .bind(&sha)
        .fetch_optional(&st.db.read)
        .await?;
    let Some(r) = row else { return Err(ApiError::not_found()) };
    if r.mime == "application/pdf" {
        return files::serve_stored(&st, &r.path, &r.mime, &r.name, false, req).await;
    }
    let html = wants_html(req.headers());
    let download = format!(r#"<p><a href="/api/files/{sha}?download=1">Завантажити DOCX</a></p>"#);
    match (r.pdf_status.as_deref(), r.pdf_sha256) {
        (Some("ready"), Some(pdf_sha)) => {
            let rel: Option<String> = sqlx::query_scalar("SELECT path FROM files WHERE sha256 = ?").bind(&pdf_sha).fetch_optional(&st.db.read).await?;
            let Some(rel) = rel else { return Err(ApiError::not_found()) };
            files::serve_stored(&st, &rel, "application/pdf", &pdf_name_of(&r.name), false, req).await
        }
        (Some("failed"), _) => {
            let err = r.pdf_error.unwrap_or_default();
            if html {
                let body = format!(
                    "<p>Не вдалося перетворити «{}» на PDF.</p><p style=\"opacity:.7\">{}</p>{download}",
                    util::escape_html(&r.name),
                    util::escape_html(&err)
                );
                let mut resp = page("PDF не створено", &body, false);
                *resp.status_mut() = StatusCode::UNPROCESSABLE_ENTITY;
                return Ok(resp);
            }
            Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, format!("Не вдалося перетворити на PDF: {err}")))
        }
        (status, _) => {
            if status.is_none() {
                // старий DOCX без черги — ставимо
                requeue(&st, &sha).await?;
            }
            let ahead: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM files WHERE pdf_status IN ('queued','processing') AND created_at < (SELECT created_at FROM files WHERE sha256 = ?)",
            )
            .bind(&sha)
            .fetch_one(&st.db.read)
            .await?;
            if html {
                let wait = if ahead > 0 { format!("<p>Перед ним у черзі: {ahead}.</p>") } else { String::new() };
                let body = format!("<p>Готую PDF з «{}». Сторінка оновиться сама.</p>{wait}{download}", util::escape_html(&r.name));
                return Ok(page("Готую PDF…", &body, true));
            }
            Ok((StatusCode::ACCEPTED, Json(serde_json::json!({"status": status.unwrap_or("queued"), "ahead": ahead}))).into_response())
        }
    }
}

async fn requeue(st: &AppState, sha: &str) -> Result<(), ApiError> {
    sqlx::query("UPDATE files SET pdf_status = 'queued', pdf_error = NULL WHERE sha256 = ? AND mime <> 'application/pdf' AND (pdf_status IS NULL OR pdf_status = 'failed')")
        .bind(sha)
        .execute(&st.db.write)
        .await?;
    st.pdf_wake.notify_one();
    Ok(())
}

pub async fn retry_pdf(State(st): State<AppState>, _u: User, Path(sha): Path<String>) -> Result<Json<files::FileMeta>, ApiError> {
    if !util::is_sha256_hex(&sha) {
        return Err(ApiError::bad("Неправильний SHA-256."));
    }
    requeue(&st, &sha).await?;
    files::meta(&st, &sha).await?.map(Json).ok_or_else(ApiError::not_found)
}

/// Заголовки для самих файлів: власна сторінка-політика, бо загальна CSP сайту заважає вбудованому переглядачу PDF.
pub fn file_csp() -> HeaderValue {
    HeaderValue::from_static("frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
}
