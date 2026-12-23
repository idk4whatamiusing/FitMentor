//! Daily AI plans/advice: one row per (user, date).
//!
//! `table` is always a compile-time constant from `app.rs` (never user input).

use axum::body::Bytes;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{Datelike, Duration, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::error::{ApiError, ApiResult};

fn today() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

fn plan_date(table: &str) -> String {
    if table == "meal_plans" {
        let date = Utc::now().date_naive();
        return (date - Duration::days(date.weekday().num_days_from_monday() as i64))
            .format("%Y-%m-%d")
            .to_string();
    }
    today()
}

pub async fn get(state: &AppState, headers: &HeaderMap, table: &str) -> ApiResult {
    let auth_user = auth::require_user(headers, &state.config)?;
    if state.config.database_backend == "dynamodb" {
        let store = state
            .dynamo
            .as_ref()
            .ok_or_else(|| ApiError::Internal("DynamoDB is not configured".into()))?;
        let rows = store
            .list(table)
            .await
            .map_err(|_| ApiError::Internal("plan lookup failed".into()))?;
        let primary_date = plan_date(table);
        let find_plan = |date: &str| {
            rows.iter().find(|row| {
                row.payload.get("user_id").and_then(Value::as_str) == Some(&auth_user.user_id)
                    && row.payload.get("date").and_then(Value::as_str) == Some(date)
            })
        };
        let row = find_plan(&primary_date).or_else(|| {
            if table == "meal_plans" {
                find_plan(&today())
            } else {
                None
            }
        });
        return match row {
            Some(row) => {
                let plan = row
                    .payload
                    .get("plan")
                    .and_then(Value::as_str)
                    .and_then(|value| serde_json::from_str::<Value>(value).ok())
                    .unwrap_or(Value::Null);
                Ok(Json(json!({ "data": { "plan": plan } })))
            }
            None => Err(ApiError::NotFound),
        };
    }
    let sql = format!("SELECT plan FROM {table} WHERE user_id = $1 AND date = $2");
    let mut plan = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql))
        .bind(&auth_user.user_id)
        .bind(plan_date(table))
        .fetch_optional(&state.pool)
        .await?;
    if plan.is_none() && table == "meal_plans" {
        plan = sqlx::query_scalar::<_, String>(
            "SELECT plan FROM meal_plans WHERE user_id = $1 AND date = $2",
        )
        .bind(&auth_user.user_id)
        .bind(today())
        .fetch_optional(&state.pool)
        .await?;
    }

    match plan {
        Some(plan) => {
            let plan: Value = serde_json::from_str(&plan).unwrap_or(Value::Null);
            Ok(Json(json!({ "data": { "plan": plan } })))
        }
        None => Err(ApiError::NotFound),
    }
}

pub async fn upsert(state: &AppState, headers: &HeaderMap, table: &str, body: &Bytes) -> ApiResult {
    let auth_user = auth::require_user(headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let plan = match body.get("plan") {
        Some(plan) => plan.to_string(),
        None => return Err(ApiError::BadRequest("missing plan".into())),
    };

    if state.config.database_backend == "dynamodb" {
        let store = state
            .dynamo
            .as_ref()
            .ok_or_else(|| ApiError::Internal("DynamoDB is not configured".into()))?;
        let date = plan_date(table);
        for _ in 0..3 {
            let rows = store
                .list(table)
                .await
                .map_err(|_| ApiError::Internal("plan lookup failed".into()))?;
            let existing = rows.iter().find(|row| {
                row.payload.get("user_id").and_then(Value::as_str) == Some(&auth_user.user_id)
                    && row.payload.get("date").and_then(Value::as_str) == Some(date.as_str())
            });
            let now = crate::db::now_text();
            let (key, payload, old) = match existing {
                Some(row) => {
                    let mut payload = row.payload.clone();
                    payload["plan"] = Value::String(plan.clone());
                    payload["updated_at"] = Value::String(now);
                    (row.key.clone(), payload, Some(row.raw_payload.as_str()))
                }
                None => {
                    let id = format!("{}:{date}", auth_user.user_id);
                    let key = crate::dynamo::DynamoStore::key_for_id(&id);
                    let payload = json!({
                        "id": id,
                        "user_id": auth_user.user_id,
                        "date": date,
                        "plan": plan,
                        "created_at": now,
                        "updated_at": now,
                    });
                    (key, payload, None)
                }
            };
            if store.put(table, &key, &payload, old).await.is_ok() {
                let plan_value = serde_json::from_str::<Value>(&plan).unwrap_or(Value::Null);
                return Ok(Json(json!({ "data": { "plan": plan_value } })));
            }
        }
        return Err(ApiError::Internal("plan update failed".into()));
    }

    let id = Uuid::new_v4().to_string();
    let sql = format!(
        "INSERT INTO {table} (id, user_id, date, plan) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, date) DO UPDATE SET plan = excluded.plan, updated_at = now()::text"
    );
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(&id)
        .bind(&auth_user.user_id)
        .bind(plan_date(table))
        .bind(&plan)
        .execute(&state.pool)
        .await?;

    let plan_value: Value = serde_json::from_str(&plan).unwrap_or(Value::Null);
    Ok(Json(json!({ "data": { "plan": plan_value } })))
}
