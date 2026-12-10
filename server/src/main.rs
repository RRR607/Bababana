//! ct-server — сервер журналу КТ для Raspberry Pi.
//! Одна програма: роздає сайт, обслуговує API, тримає базу й файли протоколів.

use clap::{Parser, Subcommand};
use std::{io::Write, net::SocketAddr, path::PathBuf};

use ct_server::{app, auth, db};

#[derive(Parser)]
#[command(name = "ct-server", version, about = "Сервер журналу КТ")]
struct Cli {
    /// Тека даних (база, протоколи, копії)
    #[arg(long, env = "CT_DATA", default_value = "/var/lib/ct-server", global = true)]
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
    },
    /// Користувачі
    #[command(subcommand)]
    User(UserCmd),
    /// Стан: кількість досліджень, файлів, місце на диску
    Status,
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
    let default = Cmd::Serve { listen: "127.0.0.1:8080".parse()?, insecure_cookie: false, allow_public: false, allow_ts_users: vec![], soffice: "soffice".into() };
    match cli.cmd.unwrap_or(default) {
        Cmd::Serve { listen, insecure_cookie, allow_public, allow_ts_users, soffice } => {
            let allow_ts_users: Vec<String> = allow_ts_users.iter().map(|u| u.trim().to_lowercase()).filter(|u| !u.is_empty()).collect();
            if allow_public {
                tracing::warn!("увімкнено доступ не лише з мережі Tailscale (--allow-public)");
            } else {
                tracing::info!("доступ лише з мережі Tailscale{}", if allow_ts_users.is_empty() { String::new() } else { format!(" для: {}", allow_ts_users.join(", ")) });
            }
            let soffice = Some(soffice.trim().to_string()).filter(|s| !s.is_empty());
            let st = state(app::Config { data: cli.data, insecure_cookie, allow_public, allow_ts_users, soffice }).await?;
            ct_server::pdf::spawn_worker(st.clone());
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
        Cmd::Backup { dest } => {
            let db = db_only(&cli.data).await?;
            db.backup_to(&dest).await?;
            println!("Копію бази збережено: {}", dest.display());
        }
    }
    std::io::stdout().flush().ok();
    Ok(())
}

async fn shutdown() {
    let ctrl_c = tokio::signal::ctrl_c();
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM");
    tokio::select! { _ = ctrl_c => {}, _ = term.recv() => {} }
    tracing::info!("зупиняюсь…");
}
