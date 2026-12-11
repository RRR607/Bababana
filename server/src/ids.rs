//! Унікальність ID досліджень на рівні бази.
//!
//! Правило (однакове з сайтом, js/model/ids.js → resolveIdClashes): серед НЕвидалених досліджень одного типу
//! ID не повторюється (без різниці великих/малих латинських літер і пробілів по краях). Якщо два дослідження
//! мають той самий ID (напр., внесені на двох комп'ютерах без мережі), ID лишається за тим, у кого менший
//! постійний ключ uid (старі записи 'id:…' завжди раніше нових 'u-…'), інше отримує «<ID>-дубль»
//! («-дубль2»…) і позначку idClash = { was, at } — на сайті з'являється червона смуга, ID можна виправити.
//! Нічого не відхиляється й не губиться. Правило не залежить від того, хто першим відправив зміну,
//! тож сервер і всі комп'ютери завжди приходять до того самого результату.
//! Гарантія — унікальний індекс records_study_id_uniq; його створює ensure_unique() після прибирання дублів.

use crate::util;
use serde_json::{json, Map, Value};
use sqlx::SqliteConnection;

pub const UNIQUE_INDEX: &str = "CREATE UNIQUE INDEX IF NOT EXISTS records_study_id_uniq ON records(modality, study_id_norm)
     WHERE kind = 'study' AND deleted = 0 AND study_id_norm <> ''";

/// Так само, як стовпець study_id_norm: upper(trim(id)) — trim лише пробілів, upper лише латиниці.
pub fn norm(id: &str) -> String {
    id.trim_matches(' ').to_ascii_uppercase()
}

pub fn modality(d: &Map<String, Value>) -> String {
    match d.get("modality").and_then(Value::as_str).unwrap_or("") {
        "" | "ct" => "ct".into(),
        m => m.into(),
    }
}

fn id_of(d: &Map<String, Value>) -> Option<String> {
    match d.get("id")? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// Перше вільне «<ID>-дубль», «<ID>-дубль2»… серед невидалених досліджень цього типу.
async fn free_name(c: &mut SqliteConnection, modality: &str, id: &str, also_taken: &[String]) -> anyhow::Result<String> {
    let mut n = 1;
    loop {
        let cand = format!("{id}-дубль{}", if n > 1 { n.to_string() } else { String::new() });
        let busy: Option<String> = sqlx::query_scalar("SELECT key FROM records WHERE kind = 'study' AND deleted = 0 AND modality = ? AND study_id_norm = ?")
            .bind(modality)
            .bind(norm(&cand))
            .fetch_optional(&mut *c)
            .await?;
        if busy.is_none() && !also_taken.iter().any(|t| norm(t) == norm(&cand)) {
            return Ok(cand);
        }
        n += 1;
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Renamed {
    pub key: String,
    pub was: String,
    pub id: String,
}

/// Перейменовує запис у дубль: повертає (поля до, поля після) для журналу змін.
fn mark(d: &mut Map<String, Value>, new_id: &str, was: &str) -> (Map<String, Value>, Map<String, Value>) {
    let before: Map<String, Value> = ["id", "idClash"].iter().filter_map(|k| d.get(*k).map(|v| (k.to_string(), v.clone()))).collect();
    d.insert("id".into(), json!(new_id));
    d.insert("idClash".into(), json!({"was": was, "at": util::now()}));
    let after: Map<String, Value> = ["id", "idClash"].iter().filter_map(|k| d.get(*k).map(|v| (k.to_string(), v.clone()))).collect();
    (before, after)
}

/// Записати зміну іншого запису від імені сервера (user_id NULL) — браузери отримають її як звичайну.
async fn write_system_change(c: &mut SqliteConnection, key: &str, data: &Map<String, Value>, before: Map<String, Value>, after: Map<String, Value>) -> anyhow::Result<i64> {
    let now = util::now();
    let rev = sqlx::query("INSERT INTO changes(kind, key, op, before, after, user_id, at) VALUES ('study', ?, 'put', ?, ?, NULL, ?)")
        .bind(key)
        .bind(Value::Object(before).to_string())
        .bind(Value::Object(after).to_string())
        .bind(&now)
        .execute(&mut *c)
        .await?
        .last_insert_rowid();
    sqlx::query("UPDATE records SET data = ?, rev = ?, updated_at = ?, updated_by = NULL WHERE kind = 'study' AND key = ?")
        .bind(Value::Object(data.clone()).to_string())
        .bind(rev)
        .bind(&now)
        .bind(key)
        .execute(&mut *c)
        .await?;
    Ok(rev)
}

/// Перед записом невидаленого дослідження `key` з даними `after`: якщо його ID уже зайнятий іншим невидаленим
/// дослідженням того ж типу — хтось із двох стає дублем (за правилом вище). Якщо дублем стає цей запис,
/// `after` змінюється тут і повертається Some(перейменування) — його поля треба додати в журнал змін.
/// Якщо дублем стає інший — він перейменовується тут же окремою зміною й потрапляє в `others`.
pub async fn resolve(c: &mut SqliteConnection, key: &str, after: &mut Map<String, Value>, others: &mut Vec<Renamed>) -> anyhow::Result<Option<(Map<String, Value>, Map<String, Value>, Renamed)>> {
    let Some(id) = id_of(after) else { return Ok(None) };
    if norm(&id).is_empty() {
        return Ok(None);
    }
    let m = modality(after);
    let holder: Option<(String, String)> = sqlx::query_as("SELECT key, data FROM records WHERE kind = 'study' AND deleted = 0 AND modality = ? AND study_id_norm = ? AND key <> ?")
        .bind(&m)
        .bind(norm(&id))
        .bind(key)
        .fetch_optional(&mut *c)
        .await?;
    let Some((hkey, hdata)) = holder else { return Ok(None) };
    let mut hd: Map<String, Value> = serde_json::from_str(&hdata)?;
    let hid = id_of(&hd).unwrap_or_default();
    if key < hkey.as_str() {
        // цей запис старший — дублем стає той, що вже в базі; основа назви — ID переможця, як на сайті
        let new_id = free_name(c, &m, id.trim_matches(' '), &[]).await?;
        let (b, a) = mark(&mut hd, &new_id, &hid);
        write_system_change(c, &hkey, &hd, b, a).await?;
        others.push(Renamed { key: hkey, was: hid, id: new_id });
        Ok(None)
    } else {
        let new_id = free_name(c, &m, hid.trim_matches(' '), &[]).await?;
        let (b, a) = mark(after, &new_id, &id);
        Ok(Some((b, a, Renamed { key: key.into(), was: id, id: new_id })))
    }
}

/// Під час запуску: прибрати дублі, що вже є в базі, й увімкнути унікальний індекс. Повертає перейменування.
pub async fn ensure_unique(db: &crate::db::Db) -> anyhow::Result<Vec<Renamed>> {
    let mut tx = db.write.begin().await?;
    let dups: Vec<(String, String)> = sqlx::query_as(
        "SELECT modality, study_id_norm FROM records WHERE kind = 'study' AND deleted = 0 AND study_id_norm <> ''
         GROUP BY modality, study_id_norm HAVING COUNT(*) > 1",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut out = vec![];
    for (m, idn) in dups {
        let rows: Vec<(String, String)> = sqlx::query_as("SELECT key, data FROM records WHERE kind = 'study' AND deleted = 0 AND modality = ? AND study_id_norm = ? ORDER BY key")
            .bind(&m)
            .bind(&idn)
            .fetch_all(&mut *tx)
            .await?;
        for (key, data) in rows.into_iter().skip(1) {
            let mut d: Map<String, Value> = serde_json::from_str(&data)?;
            let id = id_of(&d).unwrap_or_default();
            let new_id = free_name(&mut tx, &m, id.trim_matches(' '), &[]).await?;
            let (b, a) = mark(&mut d, &new_id, &id);
            write_system_change(&mut tx, &key, &d, b, a).await?;
            out.push(Renamed { key, was: id, id: new_id });
        }
    }
    sqlx::query(UNIQUE_INDEX).execute(&mut *tx).await?;
    tx.commit().await?;
    for r in &out {
        tracing::warn!("однакові ID: {} → {} (дослідження {})", r.was, r.id, r.key);
    }
    Ok(out)
}
