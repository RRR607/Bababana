//! Файли сайту вбудовані в програму. Під час запуску один раз стискаються (brotli і gzip),
//! далі віддаються готовими — процесор на стиснення не витрачається.
//! Кеш: файли, запитані з `?v=…` (так їх підключає index.html), — назавжди; решта — з перевіркою ETag.

use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use rust_embed::RustEmbed;
use std::{collections::HashMap, io::Write, sync::Arc};

#[derive(RustEmbed)]
#[folder = "../"]
#[include = "index.html"]
#[include = "manifest.webmanifest"]
#[include = "version.json"]
#[include = "js/**/*.js"]
#[include = "css/**/*.css"]
#[include = "icons/**/*"]
struct Site;

pub struct Asset {
    raw: Bytes,
    br: Option<Bytes>,
    gz: Option<Bytes>,
    etag: HeaderValue,
    mime: HeaderValue,
}

#[derive(Clone)]
pub struct Assets(Arc<HashMap<String, Asset>>);

fn compressible(mime: &str) -> bool {
    mime.starts_with("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg") || mime.contains("manifest")
}

impl Assets {
    pub fn load() -> Assets {
        let mut map = HashMap::new();
        for path in Site::iter() {
            let file = Site::get(&path).expect("вбудований файл");
            let raw = file.data.into_owned();
            // сайт, відкритий з сервера, працює з сервером, а не з Google (js/backend.js на GitHub — 'google')
            let raw = if path == "js/backend.js" { b"window.CT_BACKEND = 'server';\n".to_vec() } else { raw };
            let mime = if path.ends_with(".webmanifest") {
                "application/manifest+json".to_string()
            } else {
                let m = mime_guess::from_path(path.as_ref()).first_or_octet_stream().to_string();
                if m.starts_with("text/") || m.contains("javascript") { format!("{m}; charset=utf-8") } else { m }
            };
            let (br, gz) = if compressible(&mime) && raw.len() > 512 {
                let mut br = Vec::new();
                brotli::BrotliCompress(&mut &raw[..], &mut br, &brotli::enc::BrotliEncoderParams { quality: 9, lgwin: 22, ..Default::default() })
                    .expect("brotli");
                let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
                gz.write_all(&raw).expect("gzip");
                let gz = gz.finish().expect("gzip");
                (Some(Bytes::from(br)).filter(|b| b.len() < raw.len()), Some(Bytes::from(gz)).filter(|g| g.len() < raw.len()))
            } else {
                (None, None)
            };
            let etag = HeaderValue::from_str(&format!("\"{}\"", &hex::encode(file.metadata.sha256_hash())[..20])).unwrap();
            map.insert(path.to_string(), Asset { raw: Bytes::from(raw), br, gz, etag, mime: HeaderValue::from_str(&mime).unwrap() });
        }
        Assets(Arc::new(map))
    }

    pub fn count(&self) -> usize {
        self.0.len()
    }

    pub fn total_bytes(&self) -> (usize, usize) {
        self.0.values().fold((0, 0), |(r, c), a| (r + a.raw.len(), c + a.br.as_ref().map_or(a.raw.len(), Bytes::len)))
    }

    pub fn serve(&self, method: &Method, uri: &Uri, headers: &HeaderMap) -> Response {
        if method != Method::GET && method != Method::HEAD {
            return StatusCode::METHOD_NOT_ALLOWED.into_response();
        }
        let path = uri.path().trim_start_matches('/');
        let path = if path.is_empty() { "index.html" } else { path };
        let Some(a) = self.0.get(path) else {
            return (StatusCode::NOT_FOUND, "Не знайдено").into_response();
        };
        let versioned = uri.query().is_some_and(|q| q.split('&').any(|kv| kv.starts_with("v=")));
        let cache = if versioned { "public, max-age=31536000, immutable" } else { "no-cache" };
        if headers.get(header::IF_NONE_MATCH).is_some_and(|v| v == a.etag) {
            return Response::builder()
                .status(StatusCode::NOT_MODIFIED)
                .header(header::ETAG, a.etag.clone())
                .header(header::CACHE_CONTROL, cache)
                .body(Body::empty())
                .unwrap();
        }
        let accept = headers.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).unwrap_or("");
        let accepts = |enc: &str| accept.split(',').any(|p| p.split(';').next().unwrap_or("").trim() == enc);
        let (body, enc): (&Bytes, Option<&str>) = match (&a.br, &a.gz) {
            (Some(b), _) if accepts("br") => (b, Some("br")),
            (_, Some(g)) if accepts("gzip") => (g, Some("gzip")),
            _ => (&a.raw, None),
        };
        let mut r = Response::builder()
            .header(header::CONTENT_TYPE, a.mime.clone())
            .header(header::ETAG, a.etag.clone())
            .header(header::CACHE_CONTROL, cache)
            .header(header::VARY, "Accept-Encoding")
            .header(header::CONTENT_LENGTH, body.len());
        if let Some(e) = enc {
            r = r.header(header::CONTENT_ENCODING, e);
        }
        let body = if method == Method::HEAD { Body::empty() } else { Body::from(body.clone()) }; // Bytes — без копіювання
        r.body(body).unwrap()
    }
}
