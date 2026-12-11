//! Резервна копія на окремий диск — ОДНА копія, що щоразу лише поповнюється свіжими даними.
//!
//! ct-backup/
//!   files/ab/<sha256>.<розширення> — протоколи: кожен файл один раз. Копіюються лише ті, яких у копії ще немає,
//!                                   і кожен новий одразу перевіряється за SHA-256 (ім'я файлу і є його хеш).
//!                                   Нічого не перезаписується й не видаляється (сервер файли теж не видаляє).
//!   db/<дата час (вид)>.db          — знімки бази, зроблені без зупинки сервера.
//!   system/                         — налаштування Pi (служби, fstab) — для відновлення після заміни SD-карти.
//!   status.json                     — звіт останньої копії.
//! Папки «Дослідження/» і «_кошик/» не копіюються: це жорсткі посилання на ті самі файли,
//! після відновлення їх відтворює `ct-server folders` з бази.
//!
//! Знімки бази: денні — 2 доби; нічні — 30 днів, далі перший у місяці — 24 місяці, перший у році — назавжди
//! (nightly_to_prune); ручні — завжди. Час у назвах — UTC.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

pub const ROOT_DIR: &str = "ct-backup";
const FILES: &str = "files";
const DBS: &str = "db";
const STATUS: &str = "status.json";
/// Тимчасове розширення під час копіювання (copy_file); залишки обірваної копії прибираються наступного разу.
const TMP_EXT: &str = "ct-part";
const DAY_KEEP_SECS: u64 = 48 * 3600;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Daily,
    Day,
    Manual,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Kind::Daily => "ніч",
            Kind::Day => "день",
            Kind::Manual => "вручну",
        }
    }
    pub fn parse(s: &str) -> Option<Kind> {
        match s {
            "daily" => Some(Kind::Daily),
            "day" => Some(Kind::Day),
            "manual" => Some(Kind::Manual),
            _ => None,
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Report {
    /// Назва знімка бази в db/.
    pub snapshot: String,
    pub kind: Option<Kind>,
    /// Файлів протоколів у копії після цього запуску.
    pub files_total: u64,
    pub files_new: u64,
    /// Уже були в копії — не копіювались.
    pub files_linked: u64,
    pub bytes_new: u64,
    #[serde(default)]
    pub db_bytes: u64,
    pub verified: u64,
    pub pruned: Vec<String>,
    /// Чому нічні знімки цього разу не прибирались (годинник не звірено з інтернетом).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prune_note: Option<String>,
    pub seconds: f64,
    #[serde(default)]
    pub finished_at: String,
}

fn sha256_file(p: &Path) -> std::io::Result<String> {
    let mut f = fs::File::open(p)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

/// SHA-256 з назви файлу сховища («<sha>.docx» → «<sha>»).
fn sha_of_name(p: &Path) -> Option<String> {
    p.file_stem().map(|s| s.to_string_lossy().to_string()).filter(|s| crate::util::is_sha256_hex(s))
}

/// Копія через тимчасовий файл і перейменування: обрив посередині не лишає «половинку» під справжньою назвою.
fn copy_file(src: &Path, dst: &Path) -> std::io::Result<u64> {
    let tmp = dst.with_extension(TMP_EXT);
    let n = {
        let mut i = fs::File::open(src)?;
        let mut o = fs::File::create(&tmp)?;
        let n = std::io::copy(&mut i, &mut o)?;
        o.sync_all()?;
        n
    };
    fs::rename(&tmp, dst)?;
    Ok(n)
}

/// Усі файли під текою (відносні шляхи), без тимчасових.
fn walk_files(base: &Path) -> Vec<(PathBuf, u64)> {
    fn go(base: &Path, p: &Path, out: &mut Vec<(PathBuf, u64)>) {
        for e in fs::read_dir(p).into_iter().flatten().flatten() {
            let path = e.path();
            match e.file_type() {
                Ok(t) if t.is_dir() => go(base, &path, out),
                Ok(t) if t.is_file() => {
                    let n = e.file_name().to_string_lossy().to_string();
                    // незавершені вивантаження на сервері (.part) і обірвані копії (.ct-part)
                    if n.ends_with(".part") || n.ends_with(&format!(".{TMP_EXT}")) {
                        continue;
                    }
                    let len = e.metadata().map(|m| m.len()).unwrap_or(0);
                    out.push((path.strip_prefix(base).unwrap_or(&path).to_path_buf(), len));
                }
                _ => {}
            }
        }
    }
    let mut out = vec![];
    go(base, base, &mut out);
    out.sort();
    out
}

/// Залишки обірваної минулої копії.
fn remove_tmp(p: &Path) {
    for e in fs::read_dir(p).into_iter().flatten().flatten() {
        let path = e.path();
        if path.is_dir() {
            remove_tmp(&path);
        } else if path.extension().is_some_and(|x| x == TMP_EXT) {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Знімки бази в копії, від найновішого: за назвою (дата й час), а в межах однієї секунди — за часом запису.
pub fn list(root: &Path) -> Vec<String> {
    let mut v: Vec<(String, Option<SystemTime>)> = fs::read_dir(root.join(DBS))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| (e.file_name().to_string_lossy().to_string(), e.metadata().and_then(|m| m.modified()).ok()))
        .filter(|(n, _)| n.ends_with(".db"))
        .collect();
    v.sort_by(|a, b| (b.0.get(..19), b.1).cmp(&(a.0.get(..19), a.1)).then(b.0.cmp(&a.0)));
    v.into_iter().map(|(n, _)| n).collect()
}

/// Найновіший знімок бази.
pub fn latest(root: &Path) -> Option<PathBuf> {
    list(root).first().map(|n| root.join(DBS).join(n))
}

/// Звіт останньої копії.
pub fn status(root: &Path) -> Option<Report> {
    serde_json::from_slice(&fs::read(root.join(STATUS)).ok()?).ok()
}

/// «2026-12-10 02-30-05» — назви знімків сортуються за часом.
fn stamp_now() -> String {
    let n = crate::util::now();
    format!("{} {}", &n[..10], n[11..19].replace(':', "-"))
}

/// Запас місця, який лишаємо на диску копій.
const MARGIN: u64 = 256 * 1024 * 1024;

/// Поповнює копію: `data` — тека даних сервера, `db_snapshot` — уже знятий знімок бази, `dest` — корінь диска копій,
/// `system` — файли налаштувань системи, що кладуться в `system/`.
pub fn snapshot(data: &Path, db_snapshot: &Path, dest: &Path, kind: Kind, system: &[PathBuf]) -> anyhow::Result<Report> {
    let started = std::time::Instant::now();
    let root = dest.join(ROOT_DIR);
    let (files_dir, db_dir) = (root.join(FILES), root.join(DBS));
    fs::create_dir_all(&files_dir)?;
    fs::create_dir_all(&db_dir)?;
    remove_tmp(&root);

    // що з протоколів у копії ще немає (ім'я = хеш, тож «є файл з такою назвою» = «є той самий файл»)
    let src_files = data.join(FILES);
    let all = walk_files(&src_files);
    let todo: Vec<&(PathBuf, u64)> = all.iter().filter(|(rel, _)| !files_dir.join(rel).exists()).collect();
    let need = fs::metadata(db_snapshot)?.len() + todo.iter().map(|t| t.1).sum::<u64>();
    if let (Some(free), _) = crate::helper::fs_free(&root)
        && need + MARGIN > free
    {
        anyhow::bail!(
            "на диску копій бракує місця: потрібно {}, вільно {}. Підключіть більший диск або звільніть місце",
            human(need + MARGIN),
            human(free)
        );
    }

    let mut rep = Report { kind: Some(kind), files_linked: (all.len() - todo.len()) as u64, ..Default::default() };
    // спершу файли, потім база: знімок бази в копії не посилається на файл, якого в копії ще немає
    for (rel, _) in &todo {
        let dst = files_dir.join(rel);
        let parent = dst.parent().unwrap_or(&files_dir).to_path_buf();
        fs::create_dir_all(&parent)?;
        rep.bytes_new += copy_file(&src_files.join(rel), &dst)?;
        if let Some(want) = sha_of_name(&dst) {
            if sha256_file(&dst)? != want {
                let _ = fs::remove_file(&dst);
                anyhow::bail!("файл {} у копії не збігся за контрольною сумою (диск копій чи сам файл пошкоджено)", rel.display());
            }
            rep.verified += 1;
        }
        crate::util::fsync_dir(&parent);
        rep.files_new += 1;
    }
    rep.files_total = all.len() as u64;

    // знімок бази
    let mut name = format!("{} ({}).db", stamp_now(), kind.label());
    let mut n = 2;
    while db_dir.join(&name).exists() {
        name = format!("{} ({}) {n}.db", stamp_now(), kind.label());
        n += 1;
    }
    rep.db_bytes = copy_file(db_snapshot, &db_dir.join(&name))?;
    crate::util::fsync_dir(&db_dir);
    rep.snapshot = name.clone();

    // налаштування системи — перезаписуються свіжими
    for f in system.iter().filter(|f| f.is_file()) {
        let to = root.join("system").join(f.strip_prefix("/").unwrap_or(f));
        if let Some(p) = to.parent() {
            let _ = fs::create_dir_all(p);
        }
        let _ = copy_file(f, &to);
    }

    (rep.pruned, rep.prune_note) = prune(&db_dir, &name);
    rep.seconds = (started.elapsed().as_secs_f64() * 10.0).round() / 10.0;
    rep.finished_at = crate::util::now();
    let tmp = root.join(format!("status.{TMP_EXT}"));
    let mut f = fs::File::create(&tmp)?;
    f.write_all(&serde_json::to_vec_pretty(&rep)?)?;
    f.sync_all()?;
    fs::rename(&tmp, root.join(STATUS))?;
    crate::util::fsync_dir(&root);
    Ok(rep)
}

pub fn human(b: u64) -> String {
    if b >= 1 << 30 {
        format!("{:.1} ГБ", b as f64 / (1u64 << 30) as f64)
    } else {
        format!("{} МБ", (b >> 20).max(1))
    }
}

#[derive(Debug, Serialize)]
pub struct RestoreReport {
    pub snapshot: String,
    pub files: u64,
    pub bytes: u64,
    pub verified: u64,
}

/// Відновлення: копія `root` (ct-backup на диску копій) + знімок бази `db_name` → порожня тека даних `data`.
/// Спершу перевіряє копію (кожен файл за SHA-256); у теку, де вже є база, не пише — щоб нічого не перезаписати.
/// Цілісність самої бази перевіряє викликач (admin::check_db). Папки досліджень потім відтворює `folders::sync_all`.
pub fn restore(root: &Path, db_name: &str, data: &Path) -> anyhow::Result<RestoreReport> {
    let db = root.join(DBS).join(db_name);
    if db_name.contains('/') || !db.is_file() {
        anyhow::bail!("знімка бази «{db_name}» у копії немає");
    }
    if data.join("journal.db").exists() {
        anyhow::bail!("у теці {} уже є база — перенесіть її в інше місце, щоб нічого не перезаписати", data.display());
    }
    let (verified, bad) = verify(root)?;
    if !bad.is_empty() {
        anyhow::bail!("копію пошкоджено ({} файлів): {}", bad.len(), bad.iter().take(5).cloned().collect::<Vec<_>>().join(", "));
    }
    let mut rep = RestoreReport { snapshot: db_name.to_string(), files: 0, bytes: 0, verified };
    for (rel, _) in walk_files(&root.join(FILES)) {
        let dst = data.join(FILES).join(&rel);
        let parent = dst.parent().unwrap_or(data).to_path_buf();
        fs::create_dir_all(&parent)?;
        rep.bytes += copy_file(&root.join(FILES).join(&rel), &dst)?;
        rep.files += 1;
    }
    copy_file(&db, &data.join("journal.db"))?;
    crate::util::fsync_dir(data);
    Ok(rep)
}

/// Прибирання знімків бази: денні старші за 2 доби; нічні — за схемою nightly_to_prune. Ручні — ніколи.
fn prune(db_dir: &Path, keep: &str) -> (Vec<String>, Option<String>) {
    let mut gone = vec![];
    let now = SystemTime::now();
    let mut nightly = vec![];
    for e in fs::read_dir(db_dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !name.ends_with(".db") || name == keep {
            continue;
        }
        if name.contains("(ніч)") {
            nightly.push(name.clone());
        }
        if !name.contains("(день)") {
            continue;
        }
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).is_some_and(|d| d.as_secs() > DAY_KEEP_SECS);
        if old && fs::remove_file(e.path()).is_ok() {
            gone.push(name);
        }
    }
    // нічні прибираємо за датою — лише коли годинник звірено з інтернетом, інакше можна стерти не те
    let note = clock_check(Path::new(TIME_SYNC_FLAG));
    if note.is_none() {
        for name in nightly_to_prune(&nightly, &crate::util::now()[..10]) {
            if fs::remove_file(db_dir.join(&name)).is_ok() {
                gone.push(name);
            }
        }
    }
    (gone, note)
}

/// Позначка systemd-timesyncd: з'являється після звірки годинника з сервером часу в інтернеті
/// і зникає з перезавантаженням (/run). Саме після перезавантаження без інтернету годинник Pi без батарейки бреше.
pub const TIME_SYNC_FLAG: &str = "/run/systemd/timesync/synchronized";

/// None — годинник звірено; інакше пояснення, чому нічні копії не прибираються.
pub fn clock_check(flag: &Path) -> Option<String> {
    (!flag.exists()).then(|| "нічні копії не прибирались: годинник Pi ще не звірено з інтернетом (systemd-timesyncd)".to_string())
}

/// Скільки тримати нічні копії (назва починається з дати «РРРР-ММ-ДД»):
/// 30 останніх днів; далі перша копія кожного місяця — 24 місяці; перша копія кожного року — назавжди.
/// Ще 30 найновіших не прибираються ніколи: якщо годинник Pi стрибне вперед, копії не зникнуть разом.
/// Повертає назви, які можна прибрати. `today` — «РРРР-ММ-ДД» (UTC).
pub fn nightly_to_prune(names: &[String], today: &str) -> Vec<String> {
    const KEEP_DAYS: i64 = 30;
    const KEEP_MONTHS: i64 = 24;
    const KEEP_NEWEST: usize = 30;
    // (рік, місяць, день у «днях від епохи»)
    fn parse(s: &str) -> Option<(i64, i64, i64)> {
        let d = time::Date::parse(s.get(..10)?, time::macros::format_description!("[year]-[month]-[day]")).ok()?;
        Some((d.year() as i64, d.month() as i64, d.to_julian_day() as i64))
    }
    let Some((ty, tm, tday)) = parse(today) else { return vec![] };
    let mut sorted: Vec<&String> = names.iter().filter(|n| parse(n).is_some()).collect(); // незрозумілі назви не чіпаємо
    sorted.sort();
    let newest: std::collections::HashSet<&String> = sorted.iter().rev().take(KEEP_NEWEST).copied().collect();
    let (mut first_month, mut first_year) = (std::collections::HashSet::new(), std::collections::HashSet::new());
    let mut out = vec![];
    for n in sorted {
        let Some((y, m, day)) = parse(n) else { continue };
        let is_first_month = first_month.insert((y, m));
        let is_first_year = first_year.insert(y);
        let keep = newest.contains(n)
            || tday - day <= KEEP_DAYS
            || (is_first_month && (ty * 12 + tm) - (y * 12 + m) < KEEP_MONTHS)
            || is_first_year;
        if !keep {
            out.push(n.clone());
        }
    }
    out
}

/// Повна перевірка копії: кожен файл протоколу — за SHA-256, і є хоча б один знімок бази. → (файлів перевірено, помилки)
pub fn verify(root: &Path) -> anyhow::Result<(u64, Vec<String>)> {
    let mut bad = vec![];
    let mut n = 0;
    for (rel, _) in walk_files(&root.join(FILES)) {
        let p = root.join(FILES).join(&rel);
        let Some(want) = sha_of_name(&p) else { continue };
        n += 1;
        if sha256_file(&p)? != want {
            bad.push(rel.display().to_string());
        }
    }
    if list(root).is_empty() {
        bad.push("знімків бази в копії немає".into());
    }
    Ok((n, bad))
}
