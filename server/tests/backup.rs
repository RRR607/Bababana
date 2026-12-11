//! Резервні копії: одна копія, що поповнюється, перевірка, відновлення, розпізнавання дисків, панель адміністратора.
//! Дані — синтетичні.

use ct_server::{app, auth, backup, helper, util};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::MetadataExt, path::Path, time::Duration};

fn put(p: &Path, b: &[u8]) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, b).unwrap();
}

fn store(data: &Path, body: &[u8], ext: &str) -> String {
    let sha = util::sha256_hex(body);
    put(&data.join(format!("files/{}/{sha}.{ext}", &sha[..2])), body);
    sha
}

/// Одна копія, що лише поповнюється: щоразу — новий знімок бази й тільки ті файли, яких у копії ще немає.
#[test]
fn backup_adds_only_new_files() {
    let data = tempfile::tempdir().unwrap();
    let disk = tempfile::tempdir().unwrap();
    let d = data.path();
    let sha1 = store(d, b"PK\x03\x04 protocol one", "docx");
    store(d, b"%PDF-1.4 one", "pdf");
    put(&d.join("Дослідження/КТ/2026/CT-0001 Барсік/CT-0001 Барсік.docx"), b"PK\x03\x04 protocol one");
    put(&d.join("files/ab/x.part"), b"half"); // незавершене вивантаження — не копіюється
    let db = d.join("tmp/snap.db");
    put(&db, b"SQLite format 3\0 synthetic");
    let root = disk.path().join(backup::ROOT_DIR);

    let r1 = backup::snapshot(d, &db, disk.path(), backup::Kind::Daily, &[]).unwrap();
    assert_eq!((r1.files_total, r1.files_new, r1.files_linked, r1.verified), (2, 2, 0, 2), "{r1:?}");
    assert!(root.join("db").join(&r1.snapshot).exists() && root.join("status.json").exists());
    assert!(!root.join("files/ab/x.part").exists());
    assert!(!root.join("Дослідження").exists(), "папки досліджень у копію не входять");
    let rel1 = format!("files/{}/{sha1}.docx", &sha1[..2]);
    let ino1 = fs::metadata(root.join(&rel1)).unwrap().ino();

    // другий раз: копіюється лише новий файл, наявний не чіпається, база — новим знімком поруч
    let sha2 = store(d, b"PK\x03\x04 protocol two", "docx");
    let r2 = backup::snapshot(d, &db, disk.path(), backup::Kind::Day, &[]).unwrap();
    assert_eq!((r2.files_total, r2.files_new, r2.files_linked), (3, 1, 2), "{r2:?}");
    assert_eq!(fs::metadata(root.join(&rel1)).unwrap().ino(), ino1, "наявний файл не переписувався");
    assert!(root.join(format!("files/{}/{sha2}.docx", &sha2[..2])).exists());
    assert_eq!(backup::list(&root).len(), 2);
    assert_eq!(backup::list(&root)[0], r2.snapshot, "найновіший знімок перший");
    assert_eq!(backup::status(&root).unwrap().snapshot, r2.snapshot);

    // нічого нового — лише знімок бази
    let r3 = backup::snapshot(d, &db, disk.path(), backup::Kind::Manual, &[]).unwrap();
    assert_eq!((r3.files_new, r3.bytes_new), (0, 0));

    // повна перевірка: усе ціле; пошкоджений файл — видно
    let (n, bad) = backup::verify(&root).unwrap();
    assert_eq!((n, bad.len()), (3, 0));
    let victim = root.join(format!("files/{}/{sha2}.docx", &sha2[..2]));
    fs::write(&victim, b"broken").unwrap();
    let (_, bad) = backup::verify(&root).unwrap();
    assert_eq!(bad.len(), 1, "{bad:?}");

    // залишки обірваної копії прибираються
    let junk = root.join(format!("files/{}/zzz.ct-part", &sha1[..2]));
    fs::write(&junk, b"half").unwrap();
    backup::snapshot(d, &db, disk.path(), backup::Kind::Manual, &[]).unwrap();
    assert!(!junk.exists());
}

#[test]
fn old_day_db_snapshots_pruned_daily_kept() {
    let data = tempfile::tempdir().unwrap();
    let disk = tempfile::tempdir().unwrap();
    let db = data.path().join("db");
    put(&db, b"x");
    let dbs = disk.path().join(backup::ROOT_DIR).join("db");
    let old = |name: &str| {
        put(&dbs.join(name), b"old");
        fs::File::options().write(true).open(dbs.join(name)).unwrap().set_modified(std::time::SystemTime::now() - Duration::from_secs(3 * 86400)).unwrap();
    };
    old("2026-12-01 10-00-00 (день).db");
    old("2026-12-01 02-30-00 (ніч).db");
    old("2026-12-01 15-00-00 (вручну).db");
    let r = backup::snapshot(data.path(), &db, disk.path(), backup::Kind::Day, &[]).unwrap();
    assert_eq!(r.pruned, vec!["2026-12-01 10-00-00 (день).db".to_string()]);
    assert_eq!(fs::read_dir(&dbs).unwrap().count(), 3, "нічний, ручний і новий денний лишились");
}

#[test]
fn disks_are_classified() {
    // як на Pi: SD-карта — система, NVMe — основний (дані журналу), USB-диск — вільний (exFAT, без посилань)
    let j = json!({"blockdevices": [
        {"name": "mmcblk0", "path": "/dev/mmcblk0", "size": 64_000_000_000u64, "model": null, "tran": null, "rm": false, "type": "disk", "fstype": null,
         "children": [
            {"name": "mmcblk0p1", "path": "/dev/mmcblk0p1", "size": 512_000_000u64, "fstype": "vfat", "uuid": "AAAA-BBBB", "label": "bootfs", "mountpoints": ["/boot/firmware"], "type": "part"},
            {"name": "mmcblk0p2", "path": "/dev/mmcblk0p2", "size": 63_000_000_000u64, "fstype": "ext4", "uuid": "1111", "label": "rootfs", "mountpoints": ["/"], "type": "part"}]},
        {"name": "nvme0n1", "path": "/dev/nvme0n1", "size": 4_000_000_000_000u64, "model": "Samsung 990", "tran": "nvme", "rm": false, "type": "disk",
         "children": [{"name": "nvme0n1p1", "path": "/dev/nvme0n1p1", "size": 4_000_000_000_000u64, "fstype": "btrfs", "uuid": "2222", "label": "DATA", "mountpoints": ["/srv/data"], "type": "part"}]},
        {"name": "sda", "path": "/dev/sda", "size": 8_000_000_000_000u64, "model": "WD Elements", "tran": "usb", "rm": false, "type": "disk",
         "children": [{"name": "sda1", "path": "/dev/sda1", "size": 8_000_000_000_000u64, "fstype": "exfat", "uuid": "3333-4444", "label": "BACKUP", "mountpoints": [null], "type": "part"}]},
        {"name": "zram0", "path": "/dev/zram0", "size": 0, "type": "disk", "mountpoints": ["[SWAP]"]}
    ]});
    let d = helper::parse_lsblk(&j, Path::new("/srv/data/ct-server"));
    let role: Vec<(&str, &str)> = d.iter().map(|x| (x.name.as_str(), x.role.as_str())).collect();
    assert_eq!(role, vec![("mmcblk0", "system"), ("nvme0n1", "main"), ("sda", "free")]);
    assert!(!d[2].parts[0].hardlinks, "exFAT — без економних копій");
    assert!(d[1].parts[0].hardlinks);
    // дані в /var/lib (на системному диску) — тоді основний і системний той самий диск
    let d = helper::parse_lsblk(&j, Path::new("/var/lib/ct-server"));
    assert_eq!(d[0].role, "system");
    assert_eq!(d[1].role, "free", "/srv/data не містить /var/lib/ct-server");
}

#[tokio::test]
async fn helper_socket_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let sock = dir.path().join("h.sock");
    let data = dir.path().join("data");
    let s2 = sock.clone();
    tokio::spawn(async move { helper::serve(&s2, data, "root").await.unwrap() });
    for _ in 0..50 {
        if sock.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let v = helper::call(&sock, &helper::Req::Ping, Duration::from_secs(5)).await.unwrap();
    assert_eq!(v["ok"], true);
    let v = helper::call(&sock, &helper::Req::Disks, Duration::from_secs(5)).await.unwrap();
    assert!(v["disks"].is_array());
    // небезпечні запити відхиляються з поясненням
    let e = helper::call(&sock, &helper::Req::Format { path: "/dev/nonexistent".into(), fs: "ext4".into(), confirm: "x".into() }, Duration::from_secs(5)).await.unwrap_err();
    assert!(e.to_string().contains("такого диска немає"), "{e}");
    let e = helper::call(&sock, &helper::Req::Verify { uuid: "../../etc".into() }, Duration::from_secs(5)).await.unwrap_err();
    assert!(e.to_string().contains("неправильний ідентифікатор"), "{e}");
    let e = helper::call(&sock, &helper::Req::Smart { path: "/etc/passwd".into() }, Duration::from_secs(5)).await.unwrap_err();
    assert!(e.to_string().contains("неправильний шлях"), "{e}");
    // служби немає — зрозуміла помилка
    let e = helper::call(&dir.path().join("none.sock"), &helper::Req::Ping, Duration::from_secs(2)).await.unwrap_err();
    assert!(e.to_string().contains("ct-helper не запущено"), "{e}");
}

#[tokio::test]
async fn admin_backup_api() {
    let dir = tempfile::tempdir().unwrap();
    let bdir = tempfile::tempdir().unwrap();
    let cfg = app::Config { data: dir.path().to_path_buf(), insecure_cookie: true, backup_dir: Some(bdir.path().to_path_buf()), ..Default::default() };
    let st = app::AppState::new(cfg).await.unwrap();
    auth::create_user_db(&st.db, "admin", "Адмін", "admin", "admin-pass-1").await.unwrap();
    auth::create_user_db(&st.db, "doc", "Лікар", "doctor", "doctor-pass-1").await.unwrap();
    store(dir.path(), b"PK\x03\x04 synthetic", "docx");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(axum::serve(listener, app::router(st.clone())).into_future());
    let login = |l: &'static str, p: &'static str| {
        let base = base.clone();
        async move {
            ct_server::telegram::tls_init();
            let c = reqwest::Client::builder().cookie_store(true).build().unwrap();
            c.post(format!("{base}/api/login")).header("x-ct", "1").json(&json!({"login": l, "password": p})).send().await.unwrap();
            c
        }
    };
    let adm = login("admin", "admin-pass-1").await;
    let doc = login("doc", "doctor-pass-1").await;
    let url = |p: &str| format!("{base}{p}");

    assert_eq!(doc.get(url("/api/admin/backup")).send().await.unwrap().status(), StatusCode::FORBIDDEN, "лікар панелі не бачить");
    assert_eq!(doc.post(url("/api/admin/backup/run")).header("x-ct", "1").send().await.unwrap().status(), StatusCode::FORBIDDEN);
    let v: Value = adm.get(url("/api/admin/backup")).send().await.unwrap().json().await.unwrap();
    assert_eq!(v["settings"]["daily_at"], "02:30");
    assert_eq!(v["runs"].as_array().unwrap().len(), 0);

    // налаштування: перевірка значень
    let bad = adm.put(url("/api/admin/backup")).header("x-ct", "1").json(&json!({"daily_at": "25:00", "day_every_h": 2, "day_from": "08:00", "day_to": "20:00"})).send().await.unwrap();
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    let bad = adm.put(url("/api/admin/backup")).header("x-ct", "1").json(&json!({"daily_at": "02:00", "day_every_h": 2, "day_from": "20:00", "day_to": "08:00"})).send().await.unwrap();
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    let ok = adm.put(url("/api/admin/backup")).header("x-ct", "1").json(&json!({"daily_at": "03:15", "day_every_h": 3, "day_from": "09:00", "day_to": "19:00"})).send().await.unwrap();
    assert_eq!(ok.status(), StatusCode::OK);
    let v: Value = adm.get(url("/api/admin/backup")).send().await.unwrap().json().await.unwrap();
    assert_eq!(v["settings"]["daily_at"], "03:15");

    // копія зараз
    let r = adm.post(url("/api/admin/backup/run")).header("x-ct", "1").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::ACCEPTED);
    let mut v = Value::Null;
    for _ in 0..100 {
        v = adm.get(url("/api/admin/backup")).send().await.unwrap().json().await.unwrap();
        if v["runs"][0]["ok"].is_boolean() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(v["runs"][0]["ok"], true, "{v}");
    assert_eq!(v["runs"][0]["kind"], "manual");
    assert_eq!(v["runs"][0]["report"]["files_new"], 1);
    assert!(v["last_ok_at"].is_string());
    // копія бази справжня й відкривається
    let snaps: Value = adm.get(url("/api/admin/backup/snapshots")).send().await.unwrap().json().await.unwrap();
    let name = snaps["snapshots"][0].as_str().unwrap().to_string();
    assert_eq!(snaps["status"]["snapshot"], name.as_str());
    let snap_db = bdir.path().join(backup::ROOT_DIR).join("db").join(&name);
    ct_server::admin::check_db(&snap_db).await.unwrap();
    let users: i64 = {
        let p = sqlx::SqlitePool::connect(&format!("sqlite://{}?mode=ro", snap_db.display())).await.unwrap();
        sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(&p).await.unwrap()
    };
    assert_eq!(users, 2, "у копії — уся база");
    let v: Value = adm.post(url("/api/admin/backup/verify")).header("x-ct", "1").send().await.unwrap().json().await.unwrap();
    assert_eq!((v["files"].as_u64(), v["bad"].as_array().map(Vec::len)), (Some(1), Some(0)), "{v}");
    // тимчасовий знімок бази прибрано
    assert!(fs::read_dir(dir.path().join("tmp")).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().starts_with("backup-")));
    let v: Value = adm.get(url("/api/admin/disks")).send().await.unwrap().json().await.unwrap();
    assert!(v["data"]["free"].is_number());
}

#[test]
fn data_dir_marker() {
    use ct_server::datadir;
    let d = tempfile::tempdir().unwrap();
    let data = d.path().join("data");
    let e = datadir::check(&data).unwrap_err().to_string();
    assert!(e.contains("змонтований"), "{e}");
    fs::create_dir_all(&data).unwrap(); // порожня тека — як точка монтування на SD-карті без SSD
    let e = datadir::check(&data).unwrap_err().to_string();
    assert!(e.contains("немає позначки"), "{e}");
    // тимчасова тека тут — на тому ж диску, що й система: без явного дозволу не позначається
    assert!(datadir::on_root_disk(&data));
    assert!(datadir::init(&data, false).unwrap_err().to_string().contains("SD-карта"));
    assert!(datadir::init(&data, true).unwrap());
    assert!(!datadir::init(&data, true).unwrap(), "повторно нічого не робить");
    datadir::check(&data).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn restore_from_snapshot() {
    let data = tempfile::tempdir().unwrap();
    let disk = tempfile::tempdir().unwrap();
    let d = data.path();
    let sha = store(d, b"PK\x03\x04 protocol", "docx");
    // справжній знімок бази
    let st = app::AppState::new(app::Config { data: d.to_path_buf(), ..Default::default() }).await.unwrap();
    auth::create_user_db(&st.db, "admin", "Адмін", "admin", "admin-pass-1").await.unwrap();
    let db = d.join("tmp/snap.db");
    fs::create_dir_all(d.join("tmp")).unwrap();
    st.db.backup_to(&db).await.unwrap();
    let sysf = d.join("fake-etc/ct-server.service");
    put(&sysf, b"[Service]\nEnvironment=CT_DATA=/srv/ct/data\n");
    let r = backup::snapshot(d, &db, disk.path(), backup::Kind::Daily, std::slice::from_ref(&sysf)).unwrap();
    let root = disk.path().join(backup::ROOT_DIR);
    assert!(root.join("system").join(sysf.strip_prefix("/").unwrap()).exists(), "налаштування системи — в копії");

    // відновлення на «новий SSD»
    let new = tempfile::tempdir().unwrap();
    let target = new.path().join("data");
    ct_server::admin::check_db(&root.join("db").join(&r.snapshot)).await.unwrap();
    let rep = backup::restore(&root, &r.snapshot, &target).unwrap();
    assert_eq!((rep.files, rep.verified), (1, 1), "{rep:?}");
    assert_eq!(fs::read(target.join(format!("files/{}/{sha}.docx", &sha[..2]))).unwrap(), b"PK\x03\x04 protocol");
    assert!(!target.join("system").exists(), "налаштування системи не потрапляють у теку даних");
    let st2 = app::AppState::new(app::Config { data: target.clone(), ..Default::default() }).await.unwrap();
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(&st2.db.read).await.unwrap();
    assert_eq!(n, 1, "база з копії працює");

    // у теку з базою не пише; неіснуючий знімок — відмова
    assert!(backup::restore(&root, &r.snapshot, &target).unwrap_err().to_string().contains("уже є база"));
    assert!(backup::restore(&root, "../../etc.db", &new.path().join("x")).unwrap_err().to_string().contains("немає"));
    // пошкоджена копія — відмова ще до копіювання
    fs::write(root.join(format!("files/{}/{sha}.docx", &sha[..2])), b"broken").unwrap();
    let other = new.path().join("data2");
    let e = backup::restore(&root, &r.snapshot, &other).unwrap_err().to_string();
    assert!(e.contains("пошкоджено"), "{e}");
    assert!(!other.join("journal.db").exists());
}

/// Схема зберігання нічних копій: 30 днів, перша в місяці — 24 місяці, перша в році — назавжди.
#[test]
fn nightly_retention_scheme() {
    // щоночі з 2023-01-01 по 2026-12-11 (майже 4 роки)
    let mut names = vec![];
    let mut d = time::macros::date!(2023 - 01 - 01);
    while d <= time::macros::date!(2026 - 12 - 11) {
        names.push(format!("{d} 02-30-00 (ніч)"));
        d = d.next_day().unwrap();
    }
    names.push("щось незрозуміле (ніч)".into());
    let gone: std::collections::HashSet<String> = backup::nightly_to_prune(&names, "2026-12-11").into_iter().collect();
    let kept: Vec<&String> = names.iter().filter(|n| !gone.contains(*n)).collect();
    let has = |n: &str| kept.iter().any(|k| k.starts_with(n));
    // останні 30 днів — усі
    assert!(has("2026-12-11") && has("2026-11-11") && !has("2026-11-10"));
    // перші в місяці за 24 місяці: з 2025-01 по 2026-12
    assert!(has("2025-01-01") && has("2025-06-01") && has("2026-11-01"));
    assert!(!has("2025-06-02"), "решта днів старого місяця прибрані");
    // старші за 24 місяці — лише перша в році
    assert!(has("2023-01-01") && has("2024-01-01"));
    assert!(!has("2024-12-01") && !has("2023-07-01"));
    assert!(has("щось незрозуміле"), "незрозумілі назви не чіпаємо");
    // 31 день (11.11–11.12) + 23 місяці (2025-01..2026-11) + 2 роки (2023, 2024) + незрозуміла
    assert_eq!(kept.len(), 31 + 23 + 2 + 1, "{kept:?}");

    // годинник стрибнув на 10 років уперед — 30 найновіших лишаються
    let gone = backup::nightly_to_prune(&names, "2036-12-11");
    for n in names.iter().rev().skip(1).take(30) {
        assert!(!gone.contains(n), "{n} не мав зникнути");
    }
    // повторне прибирання нічого нового не прибирає (схема стабільна)
    let kept2: Vec<String> = kept.iter().map(|s| s.to_string()).collect();
    assert!(backup::nightly_to_prune(&kept2, "2026-12-11").is_empty());
}

/// Нічні копії прибираються лише після звірки годинника з інтернетом (позначка systemd-timesyncd).
#[test]
fn nightly_prune_waits_for_time_sync() {
    let dir = tempfile::tempdir().unwrap();
    let flag = dir.path().join("synchronized");
    assert!(backup::clock_check(&flag).is_some_and(|n| n.contains("не звірено")), "без позначки — не прибирати");
    fs::write(&flag, b"").unwrap();
    assert_eq!(backup::clock_check(&flag), None, "з позначкою — можна");
}

/// ct-helper (root) не бере «знімок бази» поза текою даних — і через «..» теж.
#[tokio::test]
async fn helper_rejects_db_path_outside_data() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    fs::create_dir_all(&data).unwrap();
    ct_server::datadir::init(&data, true).unwrap();
    let sock = dir.path().join("h.sock");
    let (s2, d2) = (sock.clone(), data.clone());
    tokio::spawn(async move { helper::serve(&s2, d2, "root").await.unwrap() });
    for _ in 0..50 {
        if sock.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    for db in ["/etc/hosts".to_string(), format!("{}/../../../../etc/hosts", data.display()), format!("{}/tmp/../../x.db", data.display())] {
        let e = helper::call(&sock, &helper::Req::Backup { uuid: "1234-ABCD".into(), db: db.clone(), kind: backup::Kind::Manual }, Duration::from_secs(5)).await.unwrap_err();
        assert!(e.to_string().contains("має бути в теці даних"), "{db}: {e}");
    }
}
