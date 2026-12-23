//! Workout completions.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::{user_date_partition, DynamoStore};
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};

fn today() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

pub async fn complete(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let day_index = body.get("day_index").and_then(Value::as_i64).unwrap_or(-1);
    if day_index < 0 {
        return Err(ApiError::BadRequest("missing day_index".into()));
    }
    let title = body.get("title").and_then(Value::as_str).unwrap_or("");

    let store = &state.dynamo;
    let uid = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .map(|(user, _)| user.id)
        .ok_or(ApiError::Unauthorized)?;
    let date = today();
    let partition = user_date_partition("workout_completions", &uid, &date);
    let existing = store
        .query(&partition)
        .await
        .map_err(|_| ApiError::Internal("workout lookup failed".into()))?;
    if existing.iter().any(|row| {
        row.payload.get("user_id").and_then(Value::as_str) == Some(&uid)
            && row.payload.get("date").and_then(Value::as_str) == Some(date.as_str())
            && row.payload.get("day_index").and_then(Value::as_i64) == Some(day_index)
    }) {
        return Ok(Json(json!({ "ok": true })));
    }
    let id = format!("{uid}:{date}:{day_index}");
    let key = DynamoStore::key_for_id(&id);
    let payload = json!({
        "id": id,
        "user_id": uid,
        "date": date,
        "day_index": day_index,
        "title": title,
        "completed_at": crate::db::now_text(),
    });
    if store.put(&partition, &key, &payload, None).await.is_err()
        && store
            .get(&partition, &key)
            .await
            .map_err(|_| ApiError::Internal("workout update failed".into()))?
            .is_none()
    {
        return Err(ApiError::Internal("workout update failed".into()));
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn completions(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let uid = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .map(|(user, _)| user.id)
        .ok_or(ApiError::Unauthorized)?;
    let date = today();
    let rows = store
        .query(&user_date_partition("workout_completions", &uid, &date))
        .await
        .map_err(|_| ApiError::Internal("workout lookup failed".into()))?;
    let completions: Vec<Value> = rows
        .iter()
        .filter(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(&uid)
                && row.payload.get("date").and_then(Value::as_str) == Some(date.as_str())
        })
        .map(|row| {
            json!({
                "day_index": row.payload["day_index"],
                "title": row.payload["title"],
            })
        })
        .collect();
    Ok(Json(json!({ "data": { "completions": completions } })))
}
