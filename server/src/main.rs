//! ct-server — сервер журналу КТ для Raspberry Pi.
//! Одна програма: роздає сайт, обслуговує API, тримає базу й файли протоколів.

use clap::{Parser, Subcommand};
use std::{io::Write, net::SocketAddr, path::PathBuf};

use ct_server::{app, auth, db};

#[derive(Parser)]
#[command(name = "ct-server", version, about = "Сервер журналу КТ")]
struct Cli {
    /// Тека даних (база, протоколи) — на SSD
    #[arg(long, env = "CT_DATA", default_value = "/srv/ct/data", global = true)]
    data: PathBuf,
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(Subcommand)]
enum Cmd {
    /// Запустити сервер (типово)
    Serve {
        /// Адреса й порт. Ззовні сервер доступний лише через тунель (Tailscale / Cloudflare).
        #[arg(long, env = "CT_LISTEN", default_value = "127.0.0.1:8080")]
        listen: SocketAddr,
        /// Лише для перевірки по http без HTTPS
        #[arg(long)]
        insecure_cookie: bool,
        /// Пускати й не з мережі Tailscale (Funnel тощо). Типово вимкнено: доступ лише з пристроїв у Tailscale.
        #[arg(long, env = "CT_ALLOW_PUBLIC")]
        allow_public: bool,
        /// Лише ці облікові записи Tailscale, через кому: a@gmail.com,b@gmail.com
        #[arg(long, env = "CT_ALLOW_TS_USERS", value_delimiter = ',')]
        allow_ts_users: Vec<String>,
        /// LibreOffice для перетворення протоколів DOCX на PDF. Порожньо — вимкнути.
        #[arg(long, env = "CT_SOFFICE", default_value = "soffice")]
        soffice: String,
        /// Сокет служби ct-helper (дії з дисками й резервні копії)
        #[arg(long, env = "CT_HELPER_SOCKET")]
        helper_socket: Option<PathBuf>,
        /// Лише для перевірки: робити резервні копії в цю теку, без ct-helper і дисків
        #[arg(long, env = "CT_BACKUP_DIR")]
        backup_dir: Option<PathBuf>,
    },
    /// Службова програма з правами системи: диски й резервні копії (запускає служба ct-helper від root)
    Helper {
        #[arg(long, default_value = ct_server::helper::SOCKET)]
        socket: PathBuf,
        /// Група, якій дозволено звертатися до служби (користувач сервера журналу)
        #[arg(long, default_value = "ct")]
        group: String,
    },
    /// Користувачі
    #[command(subcommand)]
    User(UserCmd),
    /// Стан: кількість досліджень, файлів, місце на диску
    Status,
    /// Позначити теку як теку даних журналу (робить install.sh). Без позначки сервер не запуститься —
    /// захист від роботи з порожньою текою на SD-карті, коли SSD не змонтовано
    InitData {
        /// Дозволити теку даних на системному диску (лише для перевірки)
        #[arg(long)]
        allow_root_disk: bool,
    },
    /// Відновити дані з резервної копії в порожню теку даних (напр. на новому SSD). Запускати від root.
    Restore {
        /// Диск копій (UUID розділу) — його буде змонтовано на час відновлення
        #[arg(long)]
        uuid: Option<String>,
        /// Або тека, де лежить ct-backup (диск копій, змонтований вручну)
        #[arg(long)]
        from: Option<PathBuf>,
        /// Знімок бази з db/ (типово — останній)
        #[arg(long)]
        snapshot: Option<String>,
        /// Лише показати знімки бази в копії
        #[arg(long)]
        list: bool,
        /// Власник відновлених файлів (користувач служби)
        #[arg(long, default_value = "ct")]
        owner: String,
        #[arg(long)]
        allow_root_disk: bool,
    },
    /// Перевірити й відновити папки досліджень (Дослідження/<Тип>/<Рік>/<ID кличка>/)
    Folders,
    /// Резервна копія бази в файл (без зупинки сервера)
    Backup { dest: PathBuf },
}

#[derive(Subcommand)]
enum UserCmd {
    /// Додати користувача (пароль буде запитано)
    Add {
        login: String,
        #[arg(long)]
        name: String,
        #[arg(long, default_value = "doctor", value_parser = ["admin", "doctor"])]
        role: String,
    },
    /// Задати новий пароль (якщо адмін забув свій)
    ResetPassword { login: String },
    /// Список користувачів
    List,
}

fn ask_password() -> anyhow::Result<String> {
    if let Ok(p) = std::env::var("CT_PASSWORD") {
        return Ok(p); // для скриптів і тестів
    }
    let a = rpassword::prompt_password("Пароль: ")?;
    let b = rpassword::prompt_password("Ще раз: ")?;
    if a != b {
        anyhow::bail!("паролі не збігаються");
    }
    Ok(a)
}

async fn state(cfg: app::Config) -> anyhow::Result<app::AppState> {
    app::AppState::new(cfg).await
}

/// Для команд, яким потрібна лише база (без вбудованого сайту) — швидший старт.
async fn db_only(data: &std::path::Path) -> anyhow::Result<db::Db> {
    std::fs::create_dir_all(data)?;
    db::Db::open(&data.join("journal.db")).await
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_max_level(tracing::Level::INFO).with_target(false).init();
    let cli = Cli::parse();
    let default = Cmd::Serve { listen: "127.0.0.1:8080".parse()?, insecure_cookie: false, allow_public: false, allow_ts_users: vec![], soffice: "soffice".into(), helper_socket: None, backup_dir: None };
    let cmd = cli.cmd.unwrap_or(default);
    // будь-яка робота з даними — лише в справжній теці даних (з позначкою), а не в порожній теці на SD-карті
    if !matches!(cmd, Cmd::InitData { .. } | Cmd::Restore { .. } | Cmd::Helper { .. }) {
        ct_server::datadir::check(&cli.data)?;
    }
    match cmd {
        Cmd::Serve { listen, insecure_cookie, allow_public, allow_ts_users, soffice, helper_socket, backup_dir } => {
            let allow_ts_users: Vec<String> = allow_ts_users.iter().map(|u| u.trim().to_lowercase()).filter(|u| !u.is_empty()).collect();
            if allow_public {
                tracing::warn!("увімкнено доступ не лише з мережі Tailscale (--allow-public)");
            } else {
                tracing::info!("доступ лише з мережі Tailscale{}", if allow_ts_users.is_empty() { String::new() } else { format!(" для: {}", allow_ts_users.join(", ")) });
            }
            let soffice = Some(soffice.trim().to_string()).filter(|s| !s.is_empty());
            let st = state(app::Config { data: cli.data, insecure_cookie, allow_public, allow_ts_users, soffice, helper_socket, backup_dir, telegram_api: None }).await?;
            ct_server::pdf::spawn_worker(st.clone());
            ct_server::telegram::spawn_worker(st.clone());
            ct_server::admin::spawn_scheduler(st.clone());
            // папки досліджень: звірити з базою після запуску (напр., після оновлення чи відновлення копії)
            let st2 = st.clone();
            tokio::spawn(async move {
                match ct_server::folders::sync_all(&st2).await {
                    Ok(n) => tracing::info!("папки досліджень перевірено: {n}"),
                    Err(e) => tracing::warn!("папки досліджень: {e:#}"),
                }
            });
            let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(&st.db.read).await?;
            if users == 0 {
                tracing::warn!("користувачів ще немає — створіть адміна: ct-server user add <логін> --name \"Ім'я\" --role admin");
            }
            let (raw, packed) = st.assets.total_bytes();
            tracing::info!("сайт: {} файлів, {} КБ → {} КБ стиснуто", st.assets.count(), raw / 1024, packed / 1024);
            // щотижневе обслуговування бази
            let db = st.db.clone();
            tokio::spawn(async move {
                let mut t = tokio::time::interval(std::time::Duration::from_secs(7 * 86400));
                loop {
                    t.tick().await;
                    if let Err(e) = db.optimize().await {
                        tracing::warn!("обслуговування бази: {e:#}");
                    }
                }
            });
            let listener = tokio::net::TcpListener::bind(listen).await?;
            tracing::info!("ct-server {} слухає http://{listen}", app::VERSION);
            axum::serve(listener, app::router(st)).with_graceful_shutdown(shutdown()).await?;
        }
        Cmd::User(UserCmd::Add { login, name, role }) => {
            let db = db_only(&cli.data).await?;
            let pw = ask_password()?;
            let id = auth::create_user_db(&db, &login, &name, &role, &pw).await.map_err(|e| anyhow::anyhow!(e.msg))?;
            println!("Додано користувача {login} ({role}), id {id}.");
        }
        Cmd::User(UserCmd::ResetPassword { login }) => {
            let db = db_only(&cli.data).await?;
            let pw = ask_password()?;
            auth::check_new_password(&pw).map_err(|e| anyhow::anyhow!(e.msg))?;
            let h = auth::hash_password(&pw);
            let r = sqlx::query("UPDATE users SET pw_hash = ?, disabled = 0 WHERE login = ?").bind(h).bind(login.to_lowercase()).execute(&db.write).await?;
            if r.rows_affected() == 0 {
                anyhow::bail!("користувача {login} немає");
            }
            sqlx::query("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE login = ?)").bind(login.to_lowercase()).execute(&db.write).await?;
            println!("Пароль для {login} змінено, усі його сесії завершено.");
        }
        Cmd::User(UserCmd::List) => {
            let db = db_only(&cli.data).await?;
            let rows: Vec<(String, String, String, bool, Option<String>)> =
                sqlx::query_as("SELECT login, name, role, disabled, last_login_at FROM users ORDER BY login").fetch_all(&db.read).await?;
            for (l, n, r, d, last) in rows {
                println!("{l:<16} {r:<7} {}{n}  (останній вхід: {})", if d { "[вимкнено] " } else { "" }, last.unwrap_or_else(|| "—".into()));
            }
        }
        Cmd::Status => {
            let st = state(app::Config { data: cli.data, ..Default::default() }).await?;
            let s = app::status_of(&st).await?;
            println!("{}", serde_json::to_string_pretty(&s)?);
        }
        Cmd::Helper { socket, group } => {
            ct_server::helper::serve(&socket, cli.data, &group).await?;
        }
        Cmd::InitData { allow_root_disk } => {
            if ct_server::datadir::init(&cli.data, allow_root_disk)? {
                println!("Теку {} позначено як теку даних журналу.", cli.data.display());
            } else {
                println!("Тека {} уже позначена.", cli.data.display());
            }
        }
        Cmd::Restore { uuid, from, snapshot, list, owner, allow_root_disk } => {
            restore(&cli.data, uuid, from, snapshot, list, &owner, allow_root_disk)?;
        }
        Cmd::Folders => {
            let st = state(app::Config { data: cli.data, ..Default::default() }).await?;
            let n = ct_server::folders::sync_all(&st).await?;
            println!("Папки досліджень перевірено: {n}.");
        }
        Cmd::Backup { dest } => {
            let db = db_only(&cli.data).await?;
            db.backup_to(&dest).await?;
            println!("Копію бази збережено: {}", dest.display());
        }
    }
    std::io::stdout().flush().ok();
    Ok(())
}

/// Відновлення з копії (див. Cmd::Restore).
fn restore(data: &std::path::Path, uuid: Option<String>, from: Option<PathBuf>, snapshot: Option<String>, list: bool, owner: &str, allow_root: bool) -> anyhow::Result<()> {
    use ct_server::backup;
    let run = |disk: &std::path::Path| -> anyhow::Result<()> {
        let root = disk.join(backup::ROOT_DIR);
        let snaps = backup::list(&root);
        if list {
            for n in &snaps {
                println!("{n}");
            }
            if snaps.is_empty() {
                println!("Знімків бази в копії немає.");
            }
            return Ok(());
        }
        let name = match &snapshot {
            Some(n) => n.clone(),
            None => snaps.first().cloned().ok_or_else(|| anyhow::anyhow!("знімків бази в копії немає"))?,
        };
        restore_from(&root, &name, data, owner, allow_root)
    };
    match (uuid, from) {
        (Some(u), None) => ct_server::helper::with_mounted(data, &u, |m| run(m)),
        (None, Some(f)) => run(&f),
        _ => anyhow::bail!("вкажіть або --uuid <диск копій>, або --from <тека, де лежить ct-backup>"),
    }
}

fn restore_from(root: &std::path::Path, name: &str, data: &std::path::Path, owner: &str, allow_root: bool) -> anyhow::Result<()> {
    if ct_server::datadir::on_root_disk(data) && !allow_root {
        anyhow::bail!("тека {} на системному диску (SD-карті). Спершу змонтуйте новий SSD і вкажіть теку на ньому", data.display());
    }
    println!("Перевіряю копію: знімок бази «{name}» і всі файли протоколів…");
    let block = |f: std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<()>> + '_>>| tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(f));
    // база в копії має відкриватися й проходити перевірку цілісності
    block(Box::pin(ct_server::admin::check_db(&root.join("db").join(name))))?;
    let r = ct_server::backup::restore(root, name, data)?;
    ct_server::datadir::init(data, true)?;
    // папки «Дослідження/» і «_кошик/» у копію не входять — відтворюємо з бази
    block(Box::pin(async {
        let st = state(app::Config { data: data.to_path_buf(), ..Default::default() }).await?;
        let n = ct_server::folders::sync_all(&st).await?;
        println!("Папки досліджень відтворено: {n}.");
        Ok(())
    }))?;
    let ok = std::process::Command::new("chown").args(["-R", &format!("{owner}:{owner}")]).arg(data).status().map(|s| s.success()).unwrap_or(false);
    if !ok {
        eprintln!("Увага: не вдалося передати файли користувачу «{owner}» (запустіть від root або: sudo chown -R {owner}:{owner} {})", data.display());
    }
    println!(
        "Відновлено зі знімка «{}»: {} файлів ({}), перевірено за SHA-256: {}. Запустіть службу: sudo systemctl start ct-server",
        r.snapshot,
        r.files,
        ct_server::backup::human(r.bytes),
        r.verified
    );
    Ok(())
}

async fn shutdown() {
    let ctrl_c = tokio::signal::ctrl_c();
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM");
    tokio::select! { _ = ctrl_c => {}, _ = term.recv() => {} }
    tracing::info!("зупиняюсь…");
}
