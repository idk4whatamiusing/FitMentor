//! Daily logs + streak.

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::DynamoStore;
use crate::error::{ApiError, ApiResult};
use crate::{dynamo_logs, dynamo_user};

async fn dynamo_uid(store: &DynamoStore, subject: &str) -> Result<String, ApiError> {
    dynamo_user::find_user(store, subject)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .map(|(user, _)| user.id)
        .ok_or(ApiError::Unauthorized)
}

fn log_error() -> ApiError {
    ApiError::Internal("daily log storage failed".into())
}

fn today() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

pub async fn get_today(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let uid = dynamo_uid(store, &auth_user.user_id).await?;
    let row = dynamo_logs::find(store, &uid, &today())
        .await
        .map_err(|_| log_error())?;
    Ok(Json(
        json!({ "data": { "log": row.map(|(log, _)| log.to_json()) } }),
    ))
}

pub async fn upsert_today(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let store = &state.dynamo;
    let uid = dynamo_uid(store, &auth_user.user_id).await?;
    let log = dynamo_logs::upsert_partial(store, &uid, &today(), &body)
        .await
        .map_err(|_| log_error())?;
    let awarded = crate::milestones::award_dynamo(store, &uid)
        .await
        .map_err(|_| log_error())?;
    Ok(Json(
        json!({ "data": { "log": log.to_json(), "awarded": awarded } }),
    ))
}

#[derive(Deserialize)]
pub struct SyncRequest {
    logs: Vec<Value>,
}

pub async fn sync(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SyncRequest>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let uid = dynamo_uid(store, &auth_user.user_id).await?;
    let mut inserted = 0_i64;
    for item in body.logs.iter().take(400) {
        let Some(date) = item.get("date").and_then(Value::as_str) else {
            continue;
        };
        if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err() {
            continue;
        }
        if dynamo_logs::sync_one(store, &uid, date, item)
            .await
            .map_err(|_| log_error())?
        {
            inserted += 1;
        }
    }
    let awarded = crate::milestones::award_dynamo(store, &uid)
        .await
        .map_err(|_| log_error())?;
    Ok(Json(
        json!({ "data": { "inserted": inserted, "awarded": awarded } }),
    ))
}

#[derive(Deserialize)]
pub struct RangeQuery {
    from: Option<String>,
    to: Option<String>,
}

pub async fn range(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<RangeQuery>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let (from, to) = match (query.from, query.to) {
        (Some(from), Some(to)) if !from.is_empty() && !to.is_empty() => (from, to),
        _ => return Err(ApiError::BadRequest("missing from/to".into())),
    };
    let store = &state.dynamo;
    let uid = dynamo_uid(store, &auth_user.user_id).await?;
    let rows = dynamo_logs::range(store, &uid, &from, &to)
        .await
        .map_err(|_| log_error())?;
    Ok(Json(json!({
        "data": { "logs": rows.iter().map(|row| row.to_json()).collect::<Vec<_>>() }
    })))
}

pub async fn streak(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let uid = dynamo_uid(store, &auth_user.user_id).await?;
    let stats = crate::milestones::stats_dynamo(store, &uid)
        .await
        .map_err(|_| log_error())?;
    Ok(Json(json!({ "data": { "streak": stats.streak } })))
}
