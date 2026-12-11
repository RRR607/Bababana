//! Синхронізація з браузерами.
//! GET  /api/changes?since=N — усе, що змінилося після зміни N (лише нове, не весь журнал).
//! POST /api/changes          — пачка змін із черги браузера, одна транзакція.
//! GET  /api/events           — постійний канал (SSE): сервер повідомляє номер останньої зміни.
//!
//! Злиття: браузер надсилає лише змінені поля (patch). Сервер накладає їх на поточний запис,
//! тож одночасні правки різних полів з двох ПК не губляться. Якщо два ПК змінили одне поле —
//! лишається пізніша зміна, попереднє значення зберігається в журналі `changes` (його можна повернути).
//! Журнал `changes` зберігає лише змінені поля: before — старі значення, after — нові.

use crate::{app::AppState, auth::User, error::ApiError, util};
use axum::{
    extract::{Query, State},
    response::sse::{Event, KeepAlive, Sse},
    Json,
};
use futures_util::stream::Stream;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{convert::Infallible, time::Duration};
use tokio_stream::{wrappers::WatchStream, StreamExt};

/// Які види записів синхронізуються. Секретні налаштування сервера сюди не входять ніколи.
pub const KINDS: &[&str] = &["study", "dict", "shared", "gemini_cache", "learning", "prompt_test"];
const MAX_OPS: usize = 1000;
const MAX_RECORD_BYTES: usize = 512 * 1024;
const PAGE: i64 = 2000;

#[derive(Deserialize)]
pub struct SinceQ {
    #[serde(default)]
    pub since: i64,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Item {
    pub kind: String,
    pub key: String,
    pub rev: i64,
    pub deleted: bool,
    #[sqlx(json)]
    pub data: Value,
    pub updated_at: String,
    pub updated_by: Option<i64>,
}

#[derive(Serialize)]
pub struct ChangesResp {
    /// Номер, з якого просити наступного разу.
    pub rev: i64,
    pub items: Vec<Item>,
    /// true — є ще сторінки, треба запитати ще раз із since = rev.
    pub more: bool,
}

pub async fn get_changes(State(st): State<AppState>, _u: User, Query(q): Query<SinceQ>) -> Result<Json<ChangesResp>, ApiError> {
    // Номер беремо ДО вибірки і віддаємо лише записи до нього: зміна, збережена між двома запитами,
    // інакше потрапила б під уже відданий rev і браузер її ніколи б не отримав.
    let cur = st.db.current_rev().await?;
    let items: Vec<Item> = sqlx::query_as(
        "SELECT kind, key, rev, deleted, data, updated_at, updated_by FROM records WHERE rev > ? AND rev <= ? ORDER BY rev LIMIT ?",
    )
    .bind(q.since)
    .bind(cur)
    .bind(PAGE + 1)
    .fetch_all(&st.db.read)
    .await?;
    let more = items.len() as i64 > PAGE;
    let items: Vec<Item> = items.into_iter().take(PAGE as usize).collect();
    let rev = if more { items.last().map(|i| i.rev).unwrap_or(q.since) } else { cur.max(q.since) };
    Ok(Json(ChangesResp { rev, items, more }))
}

#[derive(Deserialize)]
pub struct Op {
    pub kind: String,
    pub key: String,
    /// Номер зміни, яку бачив браузер для цього запису (0 — новий). Потрібен, щоб повідомити про перекриття.
    #[serde(default)]
    pub base_rev: i64,
    /// Змінені поля; значення null — видалити поле.
    #[serde(default)]
    pub patch: Option<Map<String, Value>>,
    #[serde(default)]
    pub delete: bool,
    #[serde(default)]
    pub restore: bool,
}

#[derive(Deserialize)]
pub struct PostReq {
    pub ops: Vec<Op>,
}

#[derive(Serialize)]
pub struct OpResult {
    pub kind: String,
    pub key: String,
    pub rev: i64,
    /// Поля, які хтось інший змінив після base_rev, а ця зміна їх переписала (для попередження в інтерфейсі).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub overlap: Vec<String>,
    /// Зміну не прийнято (запис лишився як був): чому — для повідомлення в браузері.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub denied: Option<String>,
}

#[derive(Serialize)]
pub struct PostResp {
    pub rev: i64,
    pub results: Vec<OpResult>,
    /// Дослідження, які отримали «-дубль», бо їхній ID уже був в іншого (src/ids.rs).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub renamed: Vec<crate::ids::Renamed>,
}

fn validate(op: &Op) -> Result<(), ApiError> {
    if !KINDS.contains(&op.kind.as_str()) {
        return Err(ApiError::bad(format!("Невідомий вид запису «{}».", op.kind)));
    }
    if op.key.is_empty() || op.key.len() > 200 || op.key.chars().any(char::is_control) {
        return Err(ApiError::bad("Неправильний ключ запису."));
    }
    let n = [op.patch.is_some(), op.delete, op.restore].iter().filter(|b| **b).count();
    if n != 1 {
        return Err(ApiError::bad("Кожна зміна має містити рівно одне: patch, delete або restore."));
    }
    Ok(())
}

/// Поля, змінені в журналі для запису після base_rev (порівнюємо верхній рівень JSON до/після).
async fn changed_fields_since(tx: &mut sqlx::SqliteConnection, kind: &str, key: &str, base_rev: i64) -> Result<Vec<String>, ApiError> {
    let rows: Vec<(Option<String>, Option<String>)> =
        sqlx::query_as("SELECT before, after FROM changes WHERE kind = ? AND key = ? AND rev > ?")
            .bind(kind)
            .bind(key)
            .bind(base_rev)
            .fetch_all(&mut *tx)
            .await?;
    let mut out = Vec::new();
    for (b, a) in rows {
        let b: Map<String, Value> = b.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let a: Map<String, Value> = a.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        for k in b.keys().chain(a.keys()) {
            if b.get(k) != a.get(k) && !out.contains(k) {
                out.push(k.clone());
            }
        }
    }
    Ok(out)
}

pub async fn post_changes(State(st): State<AppState>, user: User, Json(req): Json<PostReq>) -> Result<Json<PostResp>, ApiError> {
    if req.ops.is_empty() {
        return Ok(Json(PostResp { rev: st.db.current_rev().await?, results: vec![], renamed: vec![] }));
    }
    if req.ops.len() > MAX_OPS {
        return Err(ApiError::bad(format!("Забагато змін в одному запиті (до {MAX_OPS}).")));
    }
    for op in &req.ops {
        validate(op)?;
    }
    let now = util::now();
    let mut tx = st.db.write.begin().await?;
    let mut results = Vec::with_capacity(req.ops.len());
    let mut renamed: Vec<crate::ids::Renamed> = vec![];
    let mut others: Vec<crate::ids::Renamed> = vec![];
    for op in &req.ops {
        let cur: Option<(String, i64, bool)> =
            sqlx::query_as("SELECT data, rev, deleted FROM records WHERE kind = ? AND key = ?")
                .bind(&op.kind)
                .bind(&op.key)
                .fetch_optional(&mut *tx)
                .await?;
        // видалити дослідження — лише з дозволом від перевірки пароля на видалення (auth::check_delete_password);
        // старий спільний пароль браузерів більше не синхронізується — його зберігає сервер
        let already_deleted = cur.as_ref().is_some_and(|c| c.2);
        let deny = if op.kind == "study" && op.delete && !already_deleted && !crate::auth::take_delete_permit(&st, &op.key) {
            Some("видалення без пароля на видалення не прийнято")
        } else if op.kind == "shared" && op.key == "password" {
            Some("пароль на видалення зберігає сервер")
        } else {
            None
        };
        if let Some(why) = deny {
            results.push(OpResult { kind: op.kind.clone(), key: op.key.clone(), rev: cur.as_ref().map(|c| c.1).unwrap_or(0), overlap: vec![], denied: Some(why.into()) });
            continue;
        }
        let before: Option<Map<String, Value>> = cur.as_ref().and_then(|c| serde_json::from_str(&c.0).ok());
        let (opname, mut after, deleted) = if let Some(patch) = &op.patch {
            let mut data = before.clone().unwrap_or_default();
            for (k, v) in patch {
                if v.is_null() {
                    data.remove(k);
                } else {
                    data.insert(k.clone(), v.clone());
                }
            }
            ("put", data, cur.as_ref().is_some_and(|c| c.2))
        } else if op.delete {
            let Some(b) = before.clone() else { return Err(ApiError::bad(format!("Запису {} немає.", op.key))) };
            ("delete", b, true)
        } else {
            let Some(b) = before.clone() else { return Err(ApiError::bad(format!("Запису {} немає.", op.key))) };
            ("restore", b, false)
        };
        // однаковий ID з іншим невидаленим дослідженням того ж типу — хтось стає «-дублем» (src/ids.rs)
        let mut extra_keys: Vec<String> = vec![];
        if op.kind == "study"
            && !deleted
            && let Some((_, a, ren)) = crate::ids::resolve(&mut tx, &op.key, &mut after, &mut others).await?
        {
            extra_keys = a.keys().cloned().collect();
            renamed.push(ren);
        }
        let after_s = serde_json::to_string(&after).map_err(anyhow::Error::from)?;
        if after_s.len() > MAX_RECORD_BYTES {
            return Err(ApiError::bad(format!("Запис {} завеликий.", op.key)));
        }
        let overlap = match (&cur, &op.patch) {
            (Some((_, rev, _)), Some(patch)) if op.base_rev < *rev => {
                let changed = changed_fields_since(&mut tx, &op.kind, &op.key, op.base_rev).await?;
                changed.into_iter().filter(|f| patch.contains_key(f)).collect()
            }
            _ => vec![],
        };
        // У журнал пишемо лише змінені поля (до і після), а не весь запис: журнал не роздувається,
        // а будь-яке попереднє значення можна повернути.
        // У журнал пишемо лише змінені поля (до і після), а не весь запис: журнал не роздувається,
        // а будь-яке попереднє значення можна повернути. Поля, які змінив сам сервер (ID-дубль), — теж.
        let mut keys: Vec<String> = op.patch.as_ref().map(|p| p.keys().cloned().collect()).unwrap_or_default();
        for k in extra_keys {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        let (log_before, log_after) = if keys.is_empty() {
            (None, "{}".to_string())
        } else {
            let old = before.clone().unwrap_or_default();
            let b: Map<String, Value> = keys.iter().filter_map(|k| old.get(k).map(|v| (k.clone(), v.clone()))).collect();
            let a: Map<String, Value> = keys.iter().filter_map(|k| after.get(k).map(|v| (k.clone(), v.clone()))).collect();
            if op.patch.is_some()
                && let Some((_, cur_rev, _)) = &cur
                && b == a
            {
                // нічого не змінилося — нову зміну не створюємо
                results.push(OpResult { kind: op.kind.clone(), key: op.key.clone(), rev: *cur_rev, overlap, denied: None });
                continue;
            }
            (cur.as_ref().map(|_| Value::Object(b).to_string()), Value::Object(a).to_string())
        };
        let rev = sqlx::query("INSERT INTO changes(kind, key, op, before, after, user_id, at) VALUES (?,?,?,?,?,?,?)")
            .bind(&op.kind)
            .bind(&op.key)
            .bind(opname)
            .bind(log_before)
            .bind(log_after)
            .bind(user.id)
            .bind(&now)
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
        sqlx::query(
            "INSERT INTO records(kind, key, data, rev, updated_at, updated_by, deleted) VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(kind, key) DO UPDATE SET data = excluded.data, rev = excluded.rev,
               updated_at = excluded.updated_at, updated_by = excluded.updated_by, deleted = excluded.deleted",
        )
        .bind(&op.kind)
        .bind(&op.key)
        .bind(&after_s)
        .bind(rev)
        .bind(&now)
        .bind(user.id)
        .bind(deleted)
        .execute(&mut *tx)
        .await
        .map_err(|e| match &e {
            // остання гарантія: унікальний індекс (сюди не доходить — дублі вирішує ids::resolve вище)
            sqlx::Error::Database(d) if d.is_unique_violation() => ApiError::new(axum::http::StatusCode::CONFLICT, format!("ID дослідження {} уже зайнятий.", op.key)),
            _ => ApiError::from(e),
        })?;
        results.push(OpResult { kind: op.kind.clone(), key: op.key.clone(), rev, overlap, denied: None });
    }
    tx.commit().await?;
    renamed.extend(others);
    let mut study_keys: Vec<String> = results.iter().filter(|r| r.kind == "study").map(|r| r.key.clone()).chain(renamed.iter().map(|r| r.key.clone())).collect();
    study_keys.sort();
    study_keys.dedup();
    crate::folders::sync_later(&st, study_keys);
    let rev = st.db.current_rev().await?;
    if rev != *st.rev_tx.borrow() {
        st.rev_tx.send_replace(rev);
    }
    Ok(Json(PostResp { rev, results, renamed }))
}

/// Постійний канал: одразу надсилає поточний номер зміни, далі — кожен новий.
pub async fn events(State(st): State<AppState>, _u: User) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let stream = WatchStream::new(st.rev_tx.subscribe()).map(|rev| Ok(Event::default().event("rev").data(rev.to_string())));
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(25)))
}
