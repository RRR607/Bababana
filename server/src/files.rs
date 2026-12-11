//! Файли протоколів.
//! PUT /api/files/{sha256}?name=… — вивантаження; сервер сам рахує SHA-256 і відмовляє, якщо не збігся.
//! GET /api/files/{sha256}          — завантаження потоком, з докачуванням (Range) і кешем назавжди.
//! На диску: files/ab/<sha256>.<розширення> — однаковий файл зберігається один раз, ім'я не розкриває клички.

use crate::{app::AppState, auth::User, error::ApiError, util};
use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;

pub const MAX_FILE: usize = 50 * 1024 * 1024;
const ALLOWED: &[(&str, &str)] = &[
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("pdf", "application/pdf"),
];

#[derive(Deserialize)]
pub struct PutQ {
    pub name: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct FileMeta {
    pub sha256: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub created_at: String,
    pub pdf_status: Option<String>,
    pub pdf_sha256: Option<String>,
}

fn ext_of(name: &str) -> Option<(&'static str, &'static str)> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    ALLOWED.iter().find(|(e, _)| *e == ext).copied()
}

pub async fn put_file(
    State(st): State<AppState>,
    user: User,
    Path(sha): Path<String>,
    Query(q): Query<PutQ>,
    req: Request,
) -> Result<Response, ApiError> {
    if !util::is_sha256_hex(&sha) {
        return Err(ApiError::bad("Неправильний SHA-256."));
    }
    let name: String = q.name.trim().chars().filter(|c| !c.is_control() && *c != '/' && *c != '\\').take(200).collect();
    let Some((ext, mime)) = ext_of(&name) else {
        return Err(ApiError::bad("Підтримуються лише файли DOCX і PDF."));
    };
    if let Some(m) = meta(&st, &sha).await? {
        return Ok((StatusCode::OK, Json(m)).into_response()); // уже є — повторно не пишемо
    }
    let tmp_dir = st.cfg.data.join("tmp");
    tokio::fs::create_dir_all(&tmp_dir).await?;
    let tmp = tmp_dir.join(format!("{}.part", util::random_hex::<8>()));
    let mut f = tokio::fs::File::create(&tmp).await?;
    let mut hasher = Sha256::new();
    let mut size = 0usize;
    let mut stream = req.into_body().into_data_stream();
    let res: Result<(), ApiError> = async {
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ApiError::bad("Зв'язок обірвався під час вивантаження."))?;
            size += chunk.len();
            if size > MAX_FILE {
                return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Файл завеликий (до 50 МБ)."));
            }
            hasher.update(&chunk);
            f.write_all(&chunk).await?;
        }
        f.sync_all().await?;
        Ok(())
    }
    .await;
    drop(f);
    if let Err(e) = res {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    // вміст має відповідати розширенню: DOCX — ZIP-архів (PK), PDF — «%PDF-»
    let mut head = [0u8; 5];
    let n = {
        use tokio::io::AsyncReadExt;
        let mut rf = tokio::fs::File::open(&tmp).await?;
        rf.read(&mut head).await?
    };
    let looks_ok = match ext {
        "docx" => n >= 4 && head[..4] == *b"PK\x03\x04",
        "pdf" => n >= 5 && head == *b"%PDF-",
        _ => false,
    };
    if !looks_ok {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(ApiError::bad(format!("Файл «{name}» — не справжній {}. Збережіть його у Word/PDF і спробуйте ще раз.", ext.to_uppercase())));
    }
    let got = hex::encode(hasher.finalize());
    if got != sha {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(ApiError::bad("Файл пошкоджено під час передачі (SHA-256 не збігся). Спробуйте ще раз."));
    }
    let rel = format!("files/{}/{}.{}", &sha[..2], sha, ext);
    let dest = st.cfg.data.join(&rel);
    tokio::fs::create_dir_all(dest.parent().unwrap()).await?;
    tokio::fs::rename(&tmp, &dest).await?;
    util::fsync_dir(dest.parent().unwrap());
    let pdf_status = if ext == "docx" { Some("queued") } else { None };
    sqlx::query(
        "INSERT INTO files(sha256, name, mime, size, path, created_at, created_by, pdf_status) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(sha256) DO NOTHING",
    )
    .bind(&sha)
    .bind(&name)
    .bind(mime)
    .bind(size as i64)
    .bind(&rel)
    .bind(util::now())
    .bind(user.id)
    .bind(pdf_status)
    .execute(&st.db.write)
    .await?;
    if pdf_status.is_some() {
        st.pdf_wake.notify_one();
    }
    // запис дослідження з цим протоколом міг прийти раніше за сам файл — покласти файл у його папку
    if let Ok(keys) = crate::folders::keys_with_file(&st, &sha).await {
        crate::folders::sync_later(&st, keys);
    }
    let m = meta(&st, &sha).await?.ok_or_else(ApiError::not_found)?;
    Ok((StatusCode::CREATED, Json(m)).into_response())
}

pub async fn meta(st: &AppState, sha: &str) -> Result<Option<FileMeta>, ApiError> {
    Ok(sqlx::query_as("SELECT sha256, name, mime, size, created_at, pdf_status, pdf_sha256 FROM files WHERE sha256 = ?")
        .bind(sha)
        .fetch_optional(&st.db.read)
        .await?)
}

pub async fn file_meta(State(st): State<AppState>, _u: User, Path(sha): Path<String>) -> Result<Json<FileMeta>, ApiError> {
    if !util::is_sha256_hex(&sha) {
        return Err(ApiError::bad("Неправильний SHA-256."));
    }
    meta(&st, &sha).await?.map(Json).ok_or_else(ApiError::not_found)
}

#[derive(Deserialize)]
pub struct GetQ {
    /// «1» або «true» — завантажити файлом, інакше показати в браузері.
    #[serde(default)]
    pub download: Option<String>,
}

impl GetQ {
    fn download(&self) -> bool {
        matches!(self.download.as_deref(), Some("1" | "true" | "yes"))
    }
}

/// Ім'я для заголовка Content-Disposition (RFC 5987, щоб кирилиця не ламалась).
fn disposition(name: &str, download: bool) -> HeaderValue {
    let ascii: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_ ".contains(c) { c } else { '_' }).collect();
    let enc: String = name
        .bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect();
    let kind = if download { "attachment" } else { "inline" };
    HeaderValue::from_str(&format!("{kind}; filename=\"{ascii}\"; filename*=UTF-8''{enc}")).unwrap_or(HeaderValue::from_static("inline"))
}

pub async fn get_file(
    State(st): State<AppState>,
    _u: User,
    Path(sha): Path<String>,
    Query(q): Query<GetQ>,
    req: Request,
) -> Result<Response, ApiError> {
    if !util::is_sha256_hex(&sha) {
        return Err(ApiError::bad("Неправильний SHA-256."));
    }
    let row: Option<(String, String, String)> = sqlx::query_as("SELECT name, mime, path FROM files WHERE sha256 = ?")
        .bind(&sha)
        .fetch_optional(&st.db.read)
        .await?;
    let Some((name, mime, rel)) = row else { return Err(ApiError::not_found()) };
    serve_stored(&st, &rel, &mime, &name, q.download(), req).await
}

/// Віддає збережений файл потоком (з докачуванням) під іменем `name`.
pub async fn serve_stored(st: &AppState, rel: &str, mime: &str, name: &str, download: bool, req: Request) -> Result<Response, ApiError> {
    let path = st.cfg.data.join(rel);
    let mut resp = ServeFile::new_with_mime(&path, &mime.parse().unwrap_or(mime_guess::mime::APPLICATION_OCTET_STREAM))
        .oneshot(req)
        .await
        .map_err(|e| ApiError::from(anyhow::anyhow!("файл: {e}")))?
        .map(Body::new);
    if resp.status().is_success() || resp.status() == StatusCode::PARTIAL_CONTENT {
        let h = resp.headers_mut();
        h.insert(header::CONTENT_DISPOSITION, disposition(name, download));
        // Вміст за цією адресою ніколи не змінюється (адреса = хеш), тож кешуємо назавжди, але лише в браузері.
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=31536000, immutable"));
        h.insert(header::CONTENT_SECURITY_POLICY, crate::pdf::file_csp());
    }
    Ok(resp)
}
