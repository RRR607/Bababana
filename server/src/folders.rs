//! Папки досліджень на диску — щоб протоколи можна було знайти очима і в резервній копії:
//!
//!   Дослідження/КТ/2026/CT-0123 Барсік/CT-0123 Барсік.docx
//!                                      CT-0123 Барсік.pdf
//!                                      _попередні/2026-12-10 14-03 CT-0123 Барсік.docx
//!   _кошик/КТ/2026/CT-0099 Тайсон/…     (видалені дослідження)
//!
//! Джерело правди — база (записи досліджень і сховище files/ за SHA-256). Папки — їхнє «дзеркало»:
//! файли в них — жорсткі посилання на файли сховища, тож місце на диску не дублюється.
//! Після кожної зміни дослідження (ID, кличка, дата, тип, протокол, кошик) сервер приводить його папку
//! у відповідність: перейменовує, переносить, кладе нову версію, стару — в _попередні/.
//! Папки лише для читання: правки — через журнал.

use crate::{app::AppState, util};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const ROOT: &str = "Дослідження";
pub const TRASH: &str = "_кошик";
pub const PREV: &str = "_попередні";

/// Тип дослідження (поле modality) → назва папки. КТ історично зберігається як '' або без поля.
fn type_dir(modality: &str) -> String {
    match modality {
        "" | "ct" => "КТ".into(),
        "xray" => "Рентген".into(),
        "dysplasia" => "Дисплазія".into(),
        other => clean(other, 40),
    }
}

fn prefix(modality: &str) -> &'static str {
    match modality {
        "" | "ct" => "CT-",
        "xray" => "RG-",
        "dysplasia" => "DYS-",
        _ => "",
    }
}

/// Безпечна частина шляху: без / \ : * ? " < > | і керівних символів, без крапок і пробілів на краях.
pub fn clean(s: &str, max: usize) -> String {
    let t: String = s
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let t: String = t.chars().take(max).collect();
    t.trim_matches(|c: char| c == '.' || c == ' ').to_string()
}

/// Назва папки дослідження: «CT-0123 Барсік». ID вже з приставкою — не дублюємо.
pub fn study_name(d: &Value, key: &str) -> String {
    let s = |k: &str| d.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let modality = s("modality");
    let id = s("id");
    let p = prefix(&modality);
    let id = if id.is_empty() { key.chars().take(12).collect() } else if !p.is_empty() && id.to_uppercase().starts_with(p) { id } else { format!("{p}{id}") };
    let name = clean(&format!("{id} {}", s("patientName")), 80);
    if name.is_empty() { "без назви".into() } else { name }
}

fn year_of(d: &Value) -> String {
    let date = d.get("date").and_then(Value::as_str).unwrap_or("");
    match date.get(..4) {
        Some(y) if y.chars().all(|c| c.is_ascii_digit()) && date.as_bytes().get(4) == Some(&b'-') => y.to_string(),
        _ => "Без дати".into(),
    }
}

/// Куди має лежати папка дослідження (відносно теки даних), без урахування збігу імен.
pub fn wanted_dir(d: &Value, key: &str, deleted: bool) -> String {
    let modality = d.get("modality").and_then(Value::as_str).unwrap_or("");
    let root = if deleted { TRASH } else { ROOT };
    format!("{root}/{}/{}/{}", type_dir(modality), year_of(d), study_name(d, key))
}

fn leaf(dir: &str) -> &str {
    dir.rsplit('/').next().unwrap_or(dir)
}

fn ext_of(path: &str) -> &str {
    path.rsplit_once('.').map(|(_, e)| e).unwrap_or("bin")
}

/// Мітка часу для _попередні/: «2026-12-10 14-03» (UTC, як і решта часу на сервері).
fn stamp() -> String {
    let n = util::now();
    format!("{} {}", &n[..10], n[11..16].replace(':', "-"))
}

/// Прибирає порожні теки вгору від `dir` до кореня Дослідження/ чи _кошик/ (самі корені лишаються).
fn prune_empty(data: &Path, dir: &str) {
    let mut cur = PathBuf::from(dir);
    while let Some(parent) = cur.parent().map(Path::to_path_buf) {
        if cur.as_os_str().is_empty() || cur == Path::new(ROOT) || cur == Path::new(TRASH) {
            break;
        }
        let full = data.join(&cur);
        if full.exists() && std::fs::remove_dir(&full).is_err() {
            break; // не порожня
        }
        cur = parent;
    }
}

/// Кладе файл зі сховища в папку: жорстке посилання (без копії), а якщо інший диск — копія.
fn place(data: &Path, store_rel: &str, dest_rel: &str) -> std::io::Result<()> {
    let dest = data.join(dest_rel);
    if let Some(p) = dest.parent() {
        std::fs::create_dir_all(p)?;
    }
    let _ = std::fs::remove_file(&dest);
    match std::fs::hard_link(data.join(store_rel), &dest) {
        Ok(()) => Ok(()),
        Err(_) => std::fs::copy(data.join(store_rel), &dest).map(|_| ()),
    }
}

fn move_file(data: &Path, from: &str, to: &str) -> std::io::Result<()> {
    let dest = data.join(to);
    if let Some(p) = dest.parent() {
        std::fs::create_dir_all(p)?;
    }
    std::fs::rename(data.join(from), dest)
}

/// Вільне ім'я файлу в межах папки (якщо вже зайняте — « (2)», « (3)»…).
fn free_path(data: &Path, base: &str, ext: &str, taken: &[String]) -> String {
    let mut n = 1;
    loop {
        let p = if n == 1 { format!("{base}.{ext}") } else { format!("{base} ({n}).{ext}") };
        if !taken.contains(&p) && !data.join(&p).exists() {
            return p;
        }
        n += 1;
    }
}

struct Want {
    sha: String,
    store: String, // шлях у сховищі
    ext: String,
}

/// Приводить папку одного дослідження у відповідність до запису. Безпечно викликати скільки завгодно разів.
pub async fn sync_study(st: &AppState, key: &str) -> anyhow::Result<()> {
    let _g = st.folders_lock.lock().await;
    let data = st.cfg.data.clone();
    let rec: Option<(String, bool)> = sqlx::query_as("SELECT data, deleted FROM records WHERE kind = 'study' AND key = ?")
        .bind(key)
        .fetch_optional(&st.db.read)
        .await?;
    let Some((json, deleted)) = rec else { return Ok(()) };
    let d: Value = serde_json::from_str(&json).unwrap_or(Value::Null);

    // 1. Папка: де є → де має бути
    let old_dir: Option<String> = sqlx::query_scalar("SELECT dir FROM study_dirs WHERE key = ?").bind(key).fetch_optional(&st.db.read).await?;
    let base = wanted_dir(&d, key, deleted);
    let mut dir = base.clone();
    let mut n = 2;
    loop {
        let owner: Option<String> = sqlx::query_scalar("SELECT key FROM study_dirs WHERE dir = ?").bind(&dir).fetch_optional(&st.db.read).await?;
        let foreign_on_disk = owner.is_none() && old_dir.as_deref() != Some(dir.as_str()) && data.join(&dir).exists();
        if (owner.is_none() || owner.as_deref() == Some(key)) && !foreign_on_disk {
            break;
        }
        dir = format!("{base} ({n})"); // однакові ID і кличка у двох досліджень
        n += 1;
    }

    // 2. Які файли мають лежати в папці зараз: протокол і PDF з нього
    let mut want: Vec<Want> = Vec::new();
    if let Some(sha) = d.pointer("/protocolFile/sha256").and_then(Value::as_str).filter(|s| util::is_sha256_hex(s)) {
        let f: Option<(String, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT path, pdf_status, pdf_sha256 FROM files WHERE sha256 = ?").bind(sha).fetch_optional(&st.db.read).await?;
        if let Some((path, pdf_status, pdf_sha)) = f {
            want.push(Want { sha: sha.into(), ext: ext_of(&path).into(), store: path });
            if let (Some("ready"), Some(ps)) = (pdf_status.as_deref(), pdf_sha) {
                let pp: Option<String> = sqlx::query_scalar("SELECT path FROM files WHERE sha256 = ?").bind(&ps).fetch_optional(&st.db.read).await?;
                if let Some(pp) = pp {
                    want.push(Want { sha: ps, ext: "pdf".into(), store: pp });
                }
            }
        }
    }

    let have: Vec<(String, String, bool)> =
        sqlx::query_as("SELECT path, sha256, current FROM study_files WHERE key = ?").bind(key).fetch_all(&st.db.read).await?;
    let mut tx = st.db.write.begin().await?;

    // 3. Перенести / перейменувати папку разом з усім вмістом
    let mut have = have;
    match &old_dir {
        Some(old) if *old != dir => {
            if data.join(old).exists() {
                if let Some(p) = data.join(&dir).parent() {
                    std::fs::create_dir_all(p)?;
                }
                std::fs::rename(data.join(old), data.join(&dir))?;
                prune_empty(&data, old);
            }
            for h in have.iter_mut() {
                if let Some(rest) = h.0.strip_prefix(old.as_str()) {
                    let np = format!("{dir}{rest}");
                    sqlx::query("UPDATE study_files SET path = ? WHERE key = ? AND path = ?").bind(&np).bind(key).bind(&h.0).execute(&mut *tx).await?;
                    h.0 = np;
                }
            }
            sqlx::query("UPDATE study_dirs SET dir = ? WHERE key = ?").bind(&dir).bind(key).execute(&mut *tx).await?;
        }
        Some(_) => {}
        None => {
            sqlx::query("INSERT INTO study_dirs(key, dir) VALUES (?, ?)").bind(key).bind(&dir).execute(&mut *tx).await?;
        }
    }
    std::fs::create_dir_all(data.join(&dir))?;

    // 4. Поточні файли, яких більше не має бути, — у _попередні/ (нічого не видаляємо)
    let name = leaf(&dir).to_string();
    let mut taken: Vec<String> = have.iter().map(|h| h.0.clone()).collect();
    let st_mp = stamp();
    for h in have.iter().filter(|h| h.2) {
        if !want.iter().any(|w| w.sha == h.1) {
            let to = free_path(&data, &format!("{dir}/{PREV}/{st_mp} {name}"), ext_of(&h.0), &taken);
            if data.join(&h.0).exists() {
                move_file(&data, &h.0, &to)?;
            }
            sqlx::query("UPDATE study_files SET path = ?, current = 0 WHERE key = ? AND path = ?").bind(&to).bind(key).bind(&h.0).execute(&mut *tx).await?;
            taken.retain(|t| *t != h.0);
            taken.push(to);
        }
    }

    // 5. Поточні файли під іменем папки: перейменувати, якщо змінились ID чи кличка; покласти відсутні
    for w in &want {
        let target = format!("{dir}/{name}.{}", w.ext);
        let existing = have.iter().find(|h| h.2 && h.1 == w.sha).map(|h| h.0.clone());
        match existing {
            Some(p) if p == target && data.join(&p).exists() => {}
            Some(p) => {
                if data.join(&p).exists() {
                    move_file(&data, &p, &target)?;
                } else {
                    place(&data, &w.store, &target)?;
                }
                sqlx::query("UPDATE study_files SET path = ? WHERE key = ? AND path = ?").bind(&target).bind(key).bind(&p).execute(&mut *tx).await?;
            }
            None => {
                place(&data, &w.store, &target)?;
                sqlx::query("INSERT INTO study_files(key, path, sha256, current) VALUES (?,?,?,1) ON CONFLICT(key, path) DO UPDATE SET sha256 = excluded.sha256, current = 1")
                    .bind(key)
                    .bind(&target)
                    .bind(&w.sha)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

/// Після зміни записів — оновити папки (у фоні, щоб не затримувати відповідь).
pub fn sync_later(st: &AppState, keys: Vec<String>) {
    if keys.is_empty() {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        for k in keys {
            if let Err(e) = sync_study(&st, &k).await {
                tracing::warn!("папка дослідження: {e:#}");
            }
        }
    });
}

/// Дослідження, що посилаються на цей протокол (щоб покласти PDF, щойно він готовий).
pub async fn keys_with_file(st: &AppState, sha: &str) -> anyhow::Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT key FROM records WHERE kind = 'study' AND json_extract(data, '$.protocolFile.sha256') = ?")
        .bind(sha)
        .fetch_all(&st.db.read)
        .await?)
}

/// Перевірити й відновити всі папки (під час запуску і командою `ct-server folders`). Повертає кількість досліджень.
pub async fn sync_all(st: &AppState) -> anyhow::Result<usize> {
    let keys: Vec<String> = sqlx::query_scalar("SELECT key FROM records WHERE kind = 'study'").fetch_all(&st.db.read).await?;
    let mut errs = 0;
    for k in &keys {
        if let Err(e) = sync_study(st, k).await {
            errs += 1;
            tracing::warn!("папка дослідження: {e:#}");
        }
    }
    if errs > 0 {
        anyhow::bail!("{errs} папок не вдалося оновити");
    }
    Ok(keys.len())
}
