//! База SQLite: два пули з'єднань — один записувач (щоб не було «база зайнята») і кілька читачів.
//! Режим WAL: читання не чекає на запис.

use anyhow::Context;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};
use std::{path::Path, str::FromStr, time::Duration};

#[derive(Clone)]
pub struct Db {
    pub read: SqlitePool,
    pub write: SqlitePool,
}

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

impl Db {
    pub async fn open(path: &Path) -> anyhow::Result<Db> {
        let opts = SqliteConnectOptions::from_str(&format!("sqlite://{}", path.display()))?
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            // FULL: після відповіді «збережено» зміна гарантовано на диску, навіть якщо за мить зникне світло.
            // Записів у журналі небагато — сповільнення не помітне.
            .synchronous(SqliteSynchronous::Full)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(10))
            .pragma("temp_store", "memory")
            .pragma("cache_size", "-16000") // ~16 МБ кешу сторінок
            .pragma("journal_size_limit", "67108864"); // файл WAL після стиснення не більший за 64 МБ
        let write = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opts.clone())
            .await
            .with_context(|| format!("не вдалося відкрити базу {}", path.display()))?;
        MIGRATOR.run(&write).await.context("міграції бази")?;
        let read = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(opts.read_only(true))
            .await?;
        Ok(Db { read, write })
    }

    /// Номер останньої зміни (0, якщо змін ще не було).
    pub async fn current_rev(&self) -> anyhow::Result<i64> {
        let r: Option<i64> = sqlx::query_scalar("SELECT MAX(rev) FROM changes").fetch_one(&self.read).await?;
        Ok(r.unwrap_or(0))
    }

    /// Резервна копія «на льоту», без зупинки сервера.
    pub async fn backup_to(&self, dest: &Path) -> anyhow::Result<()> {
        if dest.exists() {
            anyhow::bail!("файл {} уже існує", dest.display());
        }
        sqlx::query("VACUUM INTO ?").bind(dest.to_string_lossy().to_string()).execute(&self.write).await?;
        Ok(())
    }

    /// Щотижневе обслуговування: оновити статистику планувальника запитів.
    pub async fn optimize(&self) -> anyhow::Result<()> {
        sqlx::query("PRAGMA optimize").execute(&self.write).await?;
        Ok(())
    }
}
