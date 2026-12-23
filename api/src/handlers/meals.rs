//! Account-owned meal entries with private R2 photos.

use aws_sdk_dynamodb::types::{AttributeValue, Delete, Put, TransactWriteItem, Update};
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use base64::Engine as _;
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::db;
use crate::dynamo::{DynamoRow, DynamoStore};
use crate::error::{ApiError, ApiResult};
use crate::{dynamo_logs, dynamo_user};

#[derive(Deserialize)]
pub struct DateQuery {
    date: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MealInput {
    id: String,
    date: String,
    name: String,
    calories: i64,
    protein: i64,
    carbs: i64,
    fat: i64,
    photo_thumbnail: Option<String>,
    #[serde(default)]
    imported: bool,
}

#[derive(Deserialize, sqlx::FromRow)]
struct MealRow {
    id: String,
    date: String,
    name: String,
    calories: i64,
    protein_g: i64,
    carbs_g: i64,
    fat_g: i64,
    photo_thumbnail: Option<String>,
}

fn storage_error() -> ApiError {
    ApiError::Internal("meal storage failed".into())
}

async fn dynamo_user_id(store: &DynamoStore, subject: &str) -> Result<String, ApiError> {
    dynamo_user::find_user(store, subject)
        .await
        .map_err(|_| storage_error())?
        .map(|(user, _)| user.id)
        .ok_or(ApiError::Unauthorized)
}

fn conditional_put(
    store: &DynamoStore,
    table: &str,
    key: &str,
    payload: &Value,
    old: Option<&str>,
) -> Result<TransactWriteItem, String> {
    let mut put = Put::builder()
        .table_name(store.table_name())
        .item("pk", AttributeValue::S(format!("TABLE#{table}")))
        .item("sk", AttributeValue::S(key.into()))
        .item("payload", AttributeValue::S(payload.to_string()));
    put = match old {
        Some(value) => put
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(value.into())),
        None => put.condition_expression("attribute_not_exists(pk)"),
    };
    Ok(TransactWriteItem::builder()
        .put(put.build().map_err(|error| error.to_string())?)
        .build())
}

fn meal_counter(
    store: &DynamoStore,
    user_id: &str,
    date: &str,
    increment: bool,
) -> Result<TransactWriteItem, String> {
    let mut update = Update::builder()
        .table_name(store.table_name())
        .key(
            "pk",
            AttributeValue::S(format!("COUNTER#MEAL#{user_id}#{date}")),
        )
        .key("sk", AttributeValue::S("COUNTER".into()))
        .expression_attribute_names("#used", "used")
        .expression_attribute_values(":one", AttributeValue::N("1".into()));
    update = if increment {
        update
            .update_expression("ADD #used :one")
            .condition_expression("attribute_not_exists(#used) OR #used < :limit")
            .expression_attribute_values(":limit", AttributeValue::N("12".into()))
    } else {
        update
            .update_expression("ADD #used :minus")
            .condition_expression("#used >= :one")
            .expression_attribute_values(":minus", AttributeValue::N("-1".into()))
    };
    Ok(TransactWriteItem::builder()
        .update(update.build().map_err(|error| error.to_string())?)
        .build())
}

fn meal_from_row(row: &DynamoRow) -> Result<MealRow, String> {
    serde_json::from_value(row.payload.clone()).map_err(|error| error.to_string())
}

async fn dynamo_meals(
    store: &DynamoStore,
    user_id: &str,
    date: &str,
) -> Result<Vec<DynamoRow>, String> {
    let mut rows: Vec<DynamoRow> = store
        .list("meal_entries")
        .await?
        .into_iter()
        .filter(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("date").and_then(Value::as_str) == Some(date)
        })
        .collect();
    rows.sort_by(|a, b| {
        a.payload["created_at"]
            .as_str()
            .cmp(&b.payload["created_at"].as_str())
            .then(a.payload["id"].as_str().cmp(&b.payload["id"].as_str()))
    });
    Ok(rows)
}

async fn create_dynamo(
    store: &DynamoStore,
    user_id: &str,
    input: &MealInput,
) -> Result<Option<MealRow>, String> {
    for _ in 0..5 {
        let meals = dynamo_meals(store, user_id, &input.date).await?;
        if let Some(row) = meals
            .iter()
            .find(|row| row.payload["id"].as_str() == Some(&input.id))
        {
            return meal_from_row(row).map(Some);
        }
        if meals.len() >= 12 {
            return Ok(None);
        }
        let key = DynamoStore::key_for_id(&input.id);
        let payload = json!({
            "id": input.id,
            "user_id": user_id,
            "date": input.date,
            "name": input.name.trim(),
            "calories": input.calories,
            "protein_g": input.protein,
            "carbs_g": input.carbs,
            "fat_g": input.fat,
            "photo_thumbnail": input.photo_thumbnail,
            "imported": input.imported,
            "created_at": db::now_text(),
        });
        let mut actions = vec![
            conditional_put(store, "meal_entries", &key, &payload, None)?,
            meal_counter(store, user_id, &input.date, true)?,
        ];
        if !input.imported {
            let old = dynamo_logs::find(store, user_id, &input.date).await?;
            let mut log = old
                .as_ref()
                .map(|(_, row)| row.payload.clone())
                .unwrap_or_else(|| dynamo_logs::blank_log(user_id, &input.date));
            let current = log["protein_g"].as_i64().unwrap_or(0);
            log["protein_g"] = json!(current + input.protein);
            log["updated_at"] = json!(db::now_text());
            let log_key = old
                .as_ref()
                .map(|(_, row)| row.key.clone())
                .unwrap_or_else(|| DynamoStore::key_for_id(log["id"].as_str().unwrap_or_default()));
            actions.push(conditional_put(
                store,
                "daily_logs",
                &log_key,
                &log,
                old.as_ref().map(|(_, row)| row.raw_payload.as_str()),
            )?);
        }
        if store.transact(actions).await.is_ok() {
            return meal_from_row(&DynamoRow {
                key,
                payload: payload.clone(),
                raw_payload: payload.to_string(),
            })
            .map(Some);
        }
    }
    Err("meal transaction failed".into())
}

async fn delete_dynamo(store: &DynamoStore, user_id: &str, id: &str) -> Result<bool, String> {
    for _ in 0..5 {
        let Some(meal) = store.list("meal_entries").await?.into_iter().find(|row| {
            row.payload["id"].as_str() == Some(id)
                && row.payload["user_id"].as_str() == Some(user_id)
        }) else {
            return Ok(false);
        };
        let date = meal.payload["date"].as_str().ok_or("meal date missing")?;
        let protein = meal.payload["protein_g"].as_i64().unwrap_or(0);
        let delete = Delete::builder()
            .table_name(store.table_name())
            .key("pk", AttributeValue::S("TABLE#meal_entries".into()))
            .key("sk", AttributeValue::S(meal.key.clone()))
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(meal.raw_payload.clone()))
            .build()
            .map_err(|error| error.to_string())?;
        let mut actions = vec![
            TransactWriteItem::builder().delete(delete).build(),
            meal_counter(store, user_id, date, false)?,
        ];
        if !meal.payload["imported"].as_bool().unwrap_or(false) {
            if let Some((_, old)) = dynamo_logs::find(store, user_id, date).await? {
                let mut log = old.payload.clone();
                log["protein_g"] = json!((log["protein_g"].as_i64().unwrap_or(0) - protein).max(0));
                log["updated_at"] = json!(db::now_text());
                actions.push(conditional_put(
                    store,
                    "daily_logs",
                    &old.key,
                    &log,
                    Some(&old.raw_payload),
                )?);
            }
        }
        if store.transact(actions).await.is_ok() {
            return Ok(true);
        }
    }
    Err("meal delete transaction failed".into())
}

impl MealRow {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "date": self.date,
            "name": self.name,
            "calories": self.calories,
            "protein": self.protein_g,
            "carbs": self.carbs_g,
            "fat": self.fat_g,
            "photoUrl": self.photo_thumbnail,
        })
    }
}

async fn user_id_for(pool: &PgPool, cf_sub: &str) -> ApiResult<String> {
    sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE cf_access_sub = $1")
        .bind(cf_sub)
        .fetch_optional(pool)
        .await?
        .ok_or(ApiError::Unauthorized)
}

fn valid_date(value: &str) -> ApiResult<()> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| ApiError::BadRequest("invalid meal date".into()))?;
    if (date - Utc::now().date_naive()).num_days().abs() > 1 {
        return Err(ApiError::BadRequest("meal date is outside today".into()));
    }
    Ok(())
}

fn valid_preview(photo: &str) -> bool {
    let Some(payload) = photo.strip_prefix("data:image/jpeg;base64,") else {
        return false;
    };
    if photo.len() > 100_000 || payload.is_empty() {
        return false;
    }
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(payload) else {
        return false;
    };
    bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9])
}

const COLUMNS: &str = "id, date, name, calories, protein_g, carbs_g, fat_g, photo_thumbnail";

pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<DateQuery>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let date = query
        .date
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    valid_date(&date)?;
    if state.config.database_backend == "dynamodb" {
        let store = state.dynamo.as_deref().ok_or_else(storage_error)?;
        let uid = dynamo_user_id(store, &auth_user.user_id).await?;
        let rows = dynamo_meals(store, &uid, &date)
            .await
            .map_err(|_| storage_error())?;
        let meals = rows
            .iter()
            .take(12)
            .map(|row| meal_from_row(row).map(|meal| meal.to_json()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| storage_error())?;
        return Ok(Json(json!({ "data": { "meals": meals } })));
    }
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;
    let rows = sqlx::query_as::<_, MealRow>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM meal_entries WHERE user_id = $1 AND date = $2 ORDER BY created_at, id LIMIT 12"
    )))
    .bind(&uid)
    .bind(&date)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(
        json!({ "data": { "meals": rows.iter().map(MealRow::to_json).collect::<Vec<_>>() } }),
    ))
}

async fn create_once(
    state: &AppState,
    uid: &str,
    input: &MealInput,
) -> Result<Option<MealRow>, sqlx::Error> {
    let dsql = db::is_dsql(&state.config.database_url);
    let mut tx = state.pool.begin().await?;
    if !dsql {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("meal:{uid}:{}", input.date))
            .execute(&mut *tx)
            .await?;
    }
    let existing = sqlx::query_as::<_, MealRow>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM meal_entries WHERE id = $1 AND user_id = $2"
    )))
    .bind(&input.id)
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(row) = existing {
        return Ok(Some(row));
    }
    if dsql {
        sqlx::query(
            "INSERT INTO meal_log_days (user_id, date, used) VALUES ($1, $2, 0)
             ON CONFLICT (user_id, date) DO NOTHING",
        )
        .bind(uid)
        .bind(&input.date)
        .execute(&mut *tx)
        .await?;
        // FOR UPDATE makes the read conflict with another writer under DSQL
        // OCC. The connector retries the complete transaction on OC000.
        let used: i64 = sqlx::query_scalar(
            "SELECT used FROM meal_log_days WHERE user_id = $1 AND date = $2 FOR UPDATE",
        )
        .bind(uid)
        .bind(&input.date)
        .fetch_one(&mut *tx)
        .await?;
        if used >= 12 {
            return Ok(None);
        }
        sqlx::query("UPDATE meal_log_days SET used = used + 1 WHERE user_id = $1 AND date = $2")
            .bind(uid)
            .bind(&input.date)
            .execute(&mut *tx)
            .await?;
    } else {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM meal_entries WHERE user_id = $1 AND date = $2",
        )
        .bind(uid)
        .bind(&input.date)
        .fetch_one(&mut *tx)
        .await?;
        if count >= 12 {
            return Ok(None);
        }
    }
    sqlx::query(
        "INSERT INTO meal_entries (id, user_id, date, name, calories, protein_g, carbs_g, fat_g, photo_thumbnail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(&input.id)
    .bind(uid)
    .bind(&input.date)
    .bind(input.name.trim())
    .bind(input.calories)
    .bind(input.protein)
    .bind(input.carbs)
    .bind(input.fat)
    .bind(&input.photo_thumbnail)
    .execute(&mut *tx)
    .await?;
    if !input.imported {
        sqlx::query(
            "INSERT INTO daily_logs (id, user_id, date, protein_g) VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, date) DO UPDATE SET protein_g = daily_logs.protein_g + EXCLUDED.protein_g, updated_at = now()::text",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(uid)
        .bind(&input.date)
        .bind(input.protein)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Some(MealRow {
        id: input.id.clone(),
        date: input.date.clone(),
        name: input.name.trim().to_string(),
        calories: input.calories,
        protein_g: input.protein,
        carbs_g: input.carbs,
        fat_g: input.fat,
        photo_thumbnail: input.photo_thumbnail.clone(),
    }))
}

pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let input: MealInput =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid meal".into()))?;
    valid_date(&input.date)?;
    if Uuid::parse_str(&input.id).is_err()
        || input.name.trim().is_empty()
        || input.name.chars().count() > 120
        || !(1..=6000).contains(&input.calories)
        || !(0..=400).contains(&input.protein)
        || !(0..=900).contains(&input.carbs)
        || !(0..=500).contains(&input.fat)
        || input
            .photo_thumbnail
            .as_ref()
            .is_some_and(|photo| !valid_preview(photo))
    {
        return Err(ApiError::BadRequest("invalid meal amounts".into()));
    }

    if state.config.database_backend == "dynamodb" {
        let store = state.dynamo.as_deref().ok_or_else(storage_error)?;
        let uid = dynamo_user_id(store, &auth_user.user_id).await?;
        let row = create_dynamo(store, &uid, &input)
            .await
            .map_err(|_| storage_error())?
            .ok_or_else(|| ApiError::BadRequest("today's meal log is full".into()))?;
        return Ok(Json(json!({ "data": { "meal": row.to_json() } })));
    }
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;

    let row = if db::is_dsql(&state.config.database_url) {
        aurora_dsql_sqlx_connector::retry_on_occ(
            &aurora_dsql_sqlx_connector::OCCRetryConfig::default(),
            || create_once(&state, &uid, &input),
        )
        .await
        .map_err(|error| {
            tracing::error!(%error, "meal save failed");
            ApiError::Internal("Could not save meal".into())
        })?
    } else {
        create_once(&state, &uid, &input).await?
    };
    let row = row.ok_or_else(|| ApiError::BadRequest("today's meal log is full".into()))?;
    Ok(Json(json!({ "data": { "meal": row.to_json() } })))
}

async fn delete_once(state: &AppState, uid: &str, id: &str) -> Result<bool, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    let removed = sqlx::query_as::<_, (String, i64)>(
        "DELETE FROM meal_entries WHERE id = $1 AND user_id = $2 RETURNING date, protein_g",
    )
    .bind(id)
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(removed) = removed else {
        return Ok(false);
    };
    if db::is_dsql(&state.config.database_url) {
        sqlx::query("SELECT used FROM meal_log_days WHERE user_id = $1 AND date = $2 FOR UPDATE")
            .bind(uid)
            .bind(&removed.0)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE meal_log_days SET used = used - 1 WHERE user_id = $1 AND date = $2 AND used > 0")
            .bind(uid)
            .bind(&removed.0)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE daily_logs SET protein_g = GREATEST(0, protein_g - $1), updated_at = now()::text WHERE user_id = $2 AND date = $3")
        .bind(removed.1)
        .bind(uid)
        .bind(&removed.0)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

pub async fn delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    if state.config.database_backend == "dynamodb" {
        let store = state.dynamo.as_deref().ok_or_else(storage_error)?;
        let uid = dynamo_user_id(store, &auth_user.user_id).await?;
        if !delete_dynamo(store, &uid, &id)
            .await
            .map_err(|_| storage_error())?
        {
            return Err(ApiError::NotFound);
        }
        return Ok(Json(json!({ "ok": true })));
    }
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;
    let deleted = if db::is_dsql(&state.config.database_url) {
        aurora_dsql_sqlx_connector::retry_on_occ(
            &aurora_dsql_sqlx_connector::OCCRetryConfig::default(),
            || delete_once(&state, &uid, &id),
        )
        .await
        .map_err(|error| {
            tracing::error!(%error, "meal delete failed");
            ApiError::Internal("Could not delete meal".into())
        })?
    } else {
        delete_once(&state, &uid, &id).await?
    };
    if !deleted {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::valid_preview;
    use super::{create_dynamo, delete_dynamo, dynamo_meals, MealInput};
    use crate::dynamo::DynamoStore;
    use aws_sdk_dynamodb::types::AttributeValue;
    use chrono::Utc;
    use uuid::Uuid;

    #[test]
    fn meal_preview_accepts_only_small_jpegs() {
        assert!(valid_preview("data:image/jpeg;base64,/9j/2Q=="));
        assert!(!valid_preview("data:image/png;base64,/9j/2Q=="));
        assert!(!valid_preview("data:image/jpeg;base64,AAAA"));
        assert!(!valid_preview(&format!(
            "data:image/jpeg;base64,{}",
            "A".repeat(100_000)
        )));
    }

    #[tokio::test]
    #[ignore = "requires staged AWS table; creates and removes synthetic rows"]
    async fn dynamo_meal_transaction_is_idempotent_and_updates_protein() {
        let table = std::env::var("FITMENTOR_DYNAMO_TABLE").expect("FITMENTOR_DYNAMO_TABLE");
        let config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
        let client = aws_sdk_dynamodb::Client::new(&config);
        let store = DynamoStore::new(client.clone(), table.clone());
        let user_id = format!("test:{}", Uuid::new_v4());
        let date = Utc::now().format("%Y-%m-%d").to_string();
        let input = MealInput {
            id: Uuid::new_v4().to_string(),
            date: date.clone(),
            name: "Test meal".into(),
            calories: 250,
            protein: 20,
            carbs: 30,
            fat: 5,
            photo_thumbnail: None,
            imported: false,
        };
        let result = create_dynamo(&store, &user_id, &input)
            .await
            .expect("create")
            .expect("meal");
        assert_eq!(result.protein_g, 20);
        create_dynamo(&store, &user_id, &input)
            .await
            .expect("repeat create");
        assert_eq!(
            dynamo_meals(&store, &user_id, &date)
                .await
                .expect("list")
                .len(),
            1
        );
        assert!(delete_dynamo(&store, &user_id, &input.id)
            .await
            .expect("delete"));
        assert!(dynamo_meals(&store, &user_id, &date)
            .await
            .expect("list")
            .is_empty());

        for (pk, sk) in [
            (
                "TABLE#daily_logs".to_string(),
                DynamoStore::key_for_id(&format!("{user_id}:{date}")),
            ),
            (
                format!("COUNTER#MEAL#{user_id}#{date}"),
                "COUNTER".to_string(),
            ),
        ] {
            client
                .delete_item()
                .table_name(&table)
                .key("pk", AttributeValue::S(pk))
                .key("sk", AttributeValue::S(sk))
                .send()
                .await
                .expect("cleanup");
        }
    }
}
