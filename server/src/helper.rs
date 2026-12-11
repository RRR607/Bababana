//! Службова програма з правами системи (`ct-server helper`, служба ct-helper).
//!
//! Сервер журналу працює без прав адміністратора системи й не може монтувати чи форматувати диски.
//! Ці дії робить окрема маленька служба від root, яка вміє ЛИШЕ:
//!   disks              — список дисків (lsblk), який основний (з даними журналу), які зовнішні;
//!   backup {uuid,…}    — змонтувати диск копій, зробити копію, перевірити, відмонтувати;
//!   verify {uuid}      — повна перевірка останньої копії;
//!   list {uuid}        — список копій на диску;
//!   format {path,…}    — підготувати новий диск для копій (лише не системний; з підтвердженням назвою);
//!   smart {path}       — здоров'я диска (якщо встановлено smartmontools).
//! Зв'язок — Unix-сокет, доступний лише групі ct: один рядок JSON-запиту → один рядок JSON-відповіді.
//! Диск копій змонтований лише на час копіювання — у решту часу він недоступний ні серверу, ні випадковим діям.

use crate::backup::{self, Kind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub const SOCKET: &str = "/run/ct-helper/helper.sock";
pub const MOUNT_AT: &str = "/mnt/ct-backup";

#[derive(Deserialize, Serialize, Debug)]
#[serde(tag = "cmd", rename_all = "lowercase")]
pub enum Req {
    Ping,
    Disks,
    Backup { uuid: String, db: String, kind: Kind },
    Verify { uuid: String },
    List { uuid: String },
    Format { path: String, fs: String, confirm: String },
    Smart { path: String },
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct Disk {
    pub path: String,
    pub name: String,
    pub model: String,
    pub size: u64,
    pub tran: String,
    pub removable: bool,
    /// Що на диску: системний (Pi завантажується з нього), основний (тут дані журналу), вільний.
    pub role: String,
    pub parts: Vec<Part>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct Part {
    pub path: String,
    pub fstype: String,
    pub uuid: String,
    pub label: String,
    pub size: u64,
    pub mountpoints: Vec<String>,
    /// Чи вміє файлова система жорсткі посилання (економні копії).
    pub hardlinks: bool,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string()
}

pub fn fs_hardlinks(fstype: &str) -> bool {
    matches!(fstype, "ext4" | "ext3" | "btrfs" | "xfs" | "f2fs" | "apfs" | "hfsplus")
}

/// Розбір `lsblk -J -b -o …`: диски з розділами, позначені за роллю. `data` — тека даних журналу.
pub fn parse_lsblk(j: &Value, data: &Path) -> Vec<Disk> {
    let data = data.to_string_lossy().to_string();
    let mut out = vec![];
    for d in j["blockdevices"].as_array().into_iter().flatten() {
        if s(d, "type") != "disk" || s(d, "name").starts_with("zram") || s(d, "name").starts_with("loop") || s(d, "name").starts_with("mmcblk0boot") {
            continue;
        }
        let mut parts = vec![];
        let mut items: Vec<&Value> = d["children"].as_array().map(|c| c.iter().collect()).unwrap_or_default();
        if items.is_empty() && !s(d, "fstype").is_empty() {
            items.push(d); // файлова система на весь диск без розділів
        }
        for p in items {
            let mps: Vec<String> = p["mountpoints"].as_array().into_iter().flatten().filter_map(|m| m.as_str().map(str::to_string)).collect();
            let fstype = s(p, "fstype");
            parts.push(Part {
                path: s(p, "path"),
                hardlinks: fs_hardlinks(&fstype),
                fstype,
                uuid: s(p, "uuid"),
                label: s(p, "label"),
                size: p["size"].as_u64().unwrap_or(0),
                mountpoints: mps,
            });
        }
        let has = |f: &dyn Fn(&str) -> bool| parts.iter().any(|p| p.mountpoints.iter().any(|m| f(m)));
        let system = has(&|m| m == "/" || m == "/boot" || m == "/boot/firmware");
        let main = has(&|m| m != "/" && data.starts_with(m) && (data.len() == m.len() || data.as_bytes().get(m.len()) == Some(&b'/')));
        out.push(Disk {
            path: s(d, "path"),
            name: s(d, "name"),
            model: s(d, "model"),
            size: d["size"].as_u64().unwrap_or(0),
            tran: s(d, "tran"),
            removable: d["rm"].as_bool().unwrap_or(false),
            role: if main { "main".into() } else if system { "system".into() } else { "free".into() },
            parts,
        });
    }
    out
}

fn lsblk(data: &Path) -> anyhow::Result<Vec<Disk>> {
    let o = Command::new("lsblk").args(["-J", "-b", "-o", "NAME,PATH,SIZE,MODEL,TRAN,FSTYPE,UUID,LABEL,MOUNTPOINTS,RM,TYPE"]).output()?;
    if !o.status.success() {
        anyhow::bail!("lsblk: {}", String::from_utf8_lossy(&o.stderr));
    }
    let mut j: Value = serde_json::from_slice(&o.stdout)?;
    // лише для перевірки на «віртуальному диску» з файлу (losetup); на Pi не вмикається
    if std::env::var("CT_HELPER_ALLOW_LOOP").as_deref() == Ok("1") {
        for d in j["blockdevices"].as_array_mut().into_iter().flatten() {
            if d["type"] == "loop" && d["size"].as_u64().unwrap_or(0) > 0 {
                d["type"] = "disk".into();
                d["name"] = format!("v{}", d["name"].as_str().unwrap_or("")).into();
            }
        }
    }
    let mut disks = parse_lsblk(&j, data);
    // lsblk бере відомості з udev — одразу після форматування (чи без udev) їх може ще не бути: питаємо blkid
    for d in disks.iter_mut() {
        if let Some(p) = blkid(&d.path).filter(|_| d.parts.is_empty()) {
            d.parts.push(Part { path: d.path.clone(), size: d.size, ..p });
        }
        for p in d.parts.iter_mut().filter(|p| p.uuid.is_empty()) {
            if let Some(b) = blkid(&p.path) {
                p.uuid = b.uuid;
                p.label = b.label;
                p.hardlinks = fs_hardlinks(&b.fstype);
                p.fstype = b.fstype;
            }
        }
    }
    Ok(disks)
}

fn blkid(path: &str) -> Option<Part> {
    let o = Command::new("blkid").args(["-o", "export", path]).output().ok()?;
    let txt = String::from_utf8_lossy(&o.stdout);
    let get = |k: &str| txt.lines().find_map(|l| l.strip_prefix(&format!("{k}="))).unwrap_or("").to_string();
    let fstype = get("TYPE");
    if fstype.is_empty() {
        return None;
    }
    Some(Part { path: path.into(), hardlinks: fs_hardlinks(&fstype), fstype, uuid: get("UUID"), label: get("LABEL"), size: 0, mountpoints: vec![] })
}

fn run(cmd: &str, args: &[&str]) -> anyhow::Result<String> {
    let o = Command::new(cmd).args(args).output()?;
    if !o.status.success() {
        anyhow::bail!("{cmd}: {}", String::from_utf8_lossy(&o.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&o.stdout).to_string())
}

/// Диск копій змонтований на час дії `f`, потім відмонтований (навіть якщо дія не вдалася).
pub fn with_mounted<T>(data: &Path, uuid: &str, f: impl FnOnce(&Path) -> anyhow::Result<T>) -> anyhow::Result<T> {
    if uuid.is_empty() || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        anyhow::bail!("неправильний ідентифікатор диска");
    }
    let disks = lsblk(data)?;
    let (disk, part) = disks
        .iter()
        .find_map(|d| d.parts.iter().find(|p| p.uuid == uuid).map(|p| (d, p)))
        .ok_or_else(|| anyhow::anyhow!("диск копій не підключено"))?;
    if disk.role != "free" {
        anyhow::bail!("це системний або основний диск — копії на нього робити не можна");
    }
    let at = PathBuf::from(MOUNT_AT);
    std::fs::create_dir_all(&at)?;
    let already = part.mountpoints.iter().any(|m| Path::new(m) == at);
    if !already {
        run("mount", &["-o", "noatime,nodev,nosuid,noexec", &format!("UUID={uuid}"), MOUNT_AT])?;
    }
    let r = f(&at);
    let _ = Command::new("sync").status();
    if !already {
        let _ = run("umount", &[MOUNT_AT]);
    }
    r
}

async fn handle(req: Req, data: &Path) -> anyhow::Result<Value> {
    Ok(match req {
        Req::Ping => json!({"ok": true}),
        Req::Disks => json!({"disks": lsblk(data)?}),
        Req::List { uuid } => with_mounted(data, &uuid, |m| {
            let free = fs_free(m);
            let root = m.join(backup::ROOT_DIR);
            Ok(json!({"snapshots": backup::list(&root), "status": backup::status(&root), "free": free.0, "total": free.1}))
        })?,
        Req::Backup { uuid, db, kind } => {
            crate::datadir::check(data)?; // SSD не змонтовано — не копіюємо порожню теку з SD-карти
            let db = PathBuf::from(db);
            // «..» дозволив би вийти за теку даних (/srv/ct/data/../../etc/shadow теж «починається» з неї)
            if !db.starts_with(data) || db.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
                anyhow::bail!("знімок бази має бути в теці даних");
            }
            let data2 = data.to_path_buf();
            let sys = system_files();
            let rep = tokio::task::spawn_blocking(move || with_mounted(&data2, &uuid, |m| backup::snapshot(&data2, &db, m, kind, &sys).map(|r| (r, fs_free(m))))).await??;
            json!({"report": rep.0, "free": rep.1 .0, "total": rep.1 .1})
        }
        Req::Verify { uuid } => {
            let data2 = data.to_path_buf();
            tokio::task::spawn_blocking(move || {
                with_mounted(&data2, &uuid, |m| {
                    let root = m.join(backup::ROOT_DIR);
                    let (n, bad) = backup::verify(&root)?;
                    Ok(json!({"snapshot": backup::list(&root).first(), "files": n, "bad": bad}))
                })
            })
            .await??
        }
        Req::Format { path, fs, confirm } => {
            let disks = lsblk(data)?;
            let d = disks.iter().find(|d| d.path == path).ok_or_else(|| anyhow::anyhow!("такого диска немає"))?;
            if d.role != "free" {
                anyhow::bail!("системний чи основний диск форматувати не можна");
            }
            if d.parts.iter().any(|p| !p.mountpoints.is_empty()) {
                anyhow::bail!("диск зараз використовується (змонтований) — від'єднайте його в системі");
            }
            let want = if d.model.is_empty() { d.name.clone() } else { d.model.clone() };
            if confirm.trim() != want {
                anyhow::bail!("для підтвердження введіть назву диска: {want}");
            }
            let fs = match fs.as_str() {
                "btrfs" => "btrfs",
                _ => "ext4",
            };
            run("wipefs", &["-a", &path])?;
            let mut child = Command::new("sfdisk").args(["--quiet", &path]).stdin(std::process::Stdio::piped()).spawn()?;
            child.stdin.take().unwrap().write_all_sync(b"label: gpt\ntype=linux\n")?;
            if !child.wait()?.success() {
                anyhow::bail!("не вдалося розмітити диск");
            }
            let _ = run("udevadm", &["settle"]);
            let part = lsblk(data)?.into_iter().find(|x| x.path == path).and_then(|x| x.parts.first().map(|p| p.path.clone())).ok_or_else(|| anyhow::anyhow!("розділ не з'явився"))?;
            if fs == "btrfs" {
                run("mkfs.btrfs", &["-f", "-L", "CT-BACKUP", &part])?;
            } else {
                run("mkfs.ext4", &["-F", "-q", "-L", "CT-BACKUP", "-m", "0", &part])?;
            }
            let _ = run("udevadm", &["settle"]);
            let uuid = lsblk(data)?.into_iter().flat_map(|x| x.parts).find(|p| p.path == part).map(|p| p.uuid).unwrap_or_default();
            json!({"ok": true, "part": part, "uuid": uuid, "fstype": fs})
        }
        Req::Smart { path } => {
            if !path.starts_with("/dev/") || path.contains("..") {
                anyhow::bail!("неправильний шлях диска");
            }
            match Command::new("smartctl").args(["-H", "-A", "-j", &path]).output() {
                Ok(o) => serde_json::from_slice::<Value>(&o.stdout).map(|v| json!({"passed": v.pointer("/smart_status/passed"), "temp": v.pointer("/temperature/current"), "hours": v.pointer("/power_on_time/hours")})).unwrap_or(json!({"passed": null})),
                Err(_) => json!({"passed": null, "note": "smartmontools не встановлено"}),
            }
        }
    })
}

/// Налаштування системи, потрібні після заміни SD-карти: служби журналу (з доповненнями) і fstab (монтування SSD).
pub fn system_files() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from("/etc/fstab"), PathBuf::from("/etc/hostname")];
    for e in std::fs::read_dir("/etc/systemd/system").into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().to_string();
        if n.starts_with("ct-") && n.ends_with(".service") {
            v.push(e.path());
        }
        if n.starts_with("ct-") && n.ends_with(".service.d") {
            v.extend(std::fs::read_dir(e.path()).into_iter().flatten().flatten().map(|x| x.path()));
        }
    }
    v
}

trait WriteAllSync {
    fn write_all_sync(self, b: &[u8]) -> std::io::Result<()>;
}
impl WriteAllSync for std::process::ChildStdin {
    fn write_all_sync(mut self, b: &[u8]) -> std::io::Result<()> {
        std::io::Write::write_all(&mut self, b)
    }
}

/// Вільне й загальне місце (df).
pub fn fs_free(p: &Path) -> (Option<u64>, Option<u64>) {
    let out = Command::new("df").arg("-Pk").arg(p).output().ok();
    let line = out.as_ref().and_then(|o| std::str::from_utf8(&o.stdout).ok()).and_then(|s| s.lines().nth(1).map(str::to_string));
    let cols: Vec<u64> = line.map(|l| l.split_whitespace().skip(1).take(3).filter_map(|c| c.parse().ok()).collect()).unwrap_or_default();
    match cols.as_slice() {
        [total, _used, avail] => (Some(avail * 1024), Some(total * 1024)),
        _ => (None, None),
    }
}

/// Запуск служби: сокет для групи `group`, по одному запиту на з'єднання.
pub async fn serve(socket: &Path, data: PathBuf, group: &str) -> anyhow::Result<()> {
    if let Some(dir) = socket.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let _ = std::fs::remove_file(socket);
    let listener = tokio::net::UnixListener::bind(socket)?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o660))?;
    let _ = Command::new("chgrp").arg(group).arg(socket).status();
    tracing::info!("ct-helper слухає {}", socket.display());
    // дії по одній: дві копії чи копія з форматуванням одночасно не йдуть
    let lock = std::sync::Arc::new(tokio::sync::Mutex::new(()));
    loop {
        let (stream, _) = listener.accept().await?;
        let data = data.clone();
        let lock = lock.clone();
        tokio::spawn(async move {
            let (r, mut w) = stream.into_split();
            let mut line = String::new();
            let mut rd = BufReader::new(r).take(64 * 1024);
            if rd.read_line(&mut line).await.is_err() {
                return;
            }
            let resp = match serde_json::from_str::<Req>(&line) {
                Ok(req) => {
                    tracing::info!("ct-helper: {}", serde_json::to_value(&req).ok().and_then(|v| v.get("cmd").cloned()).unwrap_or_default());
                    let _g = lock.lock().await;
                    match handle(req, &data).await {
                        Ok(v) => v,
                        Err(e) => json!({"error": format!("{e:#}")}),
                    }
                }
                Err(e) => json!({"error": format!("невідома команда: {e}")}),
            };
            let _ = w.write_all(format!("{resp}\n").as_bytes()).await;
        });
    }
}

/// Клієнт: надіслати запит службі й дочекатися відповіді.
pub async fn call(socket: &Path, req: &Req, timeout: std::time::Duration) -> anyhow::Result<Value> {
    let fut = async {
        let mut s = tokio::net::UnixStream::connect(socket)
            .await
            .map_err(|_| anyhow::anyhow!("службу ct-helper не запущено (дії з дисками недоступні)"))?;
        s.write_all(format!("{}\n", serde_json::to_string(req)?).as_bytes()).await?;
        let mut line = String::new();
        BufReader::new(s).read_line(&mut line).await?;
        let v: Value = serde_json::from_str(&line)?;
        if let Some(e) = v.get("error").and_then(Value::as_str) {
            anyhow::bail!("{e}");
        }
        Ok(v)
    };
    tokio::time::timeout(timeout, fut).await.map_err(|_| anyhow::anyhow!("ct-helper не відповів вчасно"))?
}
