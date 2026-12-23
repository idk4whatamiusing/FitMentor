//! User + profile endpoints.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::models::{ProfileRow, UserRow};

fn account_error() -> ApiError {
    ApiError::Internal("account storage failed".into())
}

fn user_profile_payload(user: &UserRow, profile: Option<&ProfileRow>) -> Value {
    json!({
        "data": {
            "user": user.to_json(),
            "profile": profile.map(|p| p.to_json()),
        }
    })
}

pub async fn get_me(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let user = dynamo_user::upsert_user(store, &auth_user.user_id, &auth_user.email, None)
        .await
        .map_err(|_| account_error())?;
    let profile = dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    Ok(Json(user_profile_payload(&user, Some(&profile))))
}

pub async fn exists(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let exists = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .is_some();
    Ok(Json(json!({ "exists": exists })))
}

pub async fn update_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let store = &state.dynamo;
    let (mut user, _) = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or_else(account_error)?;
    dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    if let Some(name) = body.get("name").and_then(Value::as_str) {
        user = dynamo_user::upsert_user(store, &auth_user.user_id, &user.email, Some(name))
            .await
            .map_err(|_| account_error())?;
    }
    let fields = [
        ("name", "name"),
        ("age", "age"),
        ("gender", "gender"),
        ("heightCm", "height_cm"),
        ("weightKg", "weight_kg"),
        ("goal", "goal"),
        ("place", "place"),
        ("experience", "experience"),
        ("diet", "diet"),
        ("daysPerWeek", "days_per_week"),
        ("budgetPerDay", "budget_per_day"),
    ];
    let mut changes: Vec<(String, Value)> = fields
        .iter()
        .filter_map(|(input, column)| {
            body.get(*input)
                .filter(|value| !value.is_null())
                .map(|value| ((*column).to_string(), value.clone()))
        })
        .collect();
    if let Some(health) = body.get("healthConditions") {
        changes.push((
            "health_conditions".into(),
            Value::String(health.to_string()),
        ));
    }
    let profile = dynamo_user::update_profile(store, &user.id, &changes)
        .await
        .map_err(|_| account_error())?;
    Ok(Json(user_profile_payload(&user, Some(&profile))))
}

pub async fn update_protein_target(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let store = &state.dynamo;
    let (user, _) = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or_else(account_error)?;
    let protein = body.get("proteinG").and_then(Value::as_i64);
    dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    dynamo_user::update_profile(
        store,
        &user.id,
        &[("custom_protein_g".into(), json!(protein))],
    )
    .await
    .map_err(|_| account_error())?;
    Ok(Json(json!({ "data": { "user": user.to_json() } })))
}

/// POST /v1/user/sync — server-to-server, own x-api-key check.
pub async fn sync(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    auth::require_api_key(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let cf_sub = body.get("cf_sub").and_then(Value::as_str).unwrap_or("");
    let email = body.get("email").and_then(Value::as_str).unwrap_or("");
    let name = body.get("name").and_then(Value::as_str).unwrap_or("");
    if cf_sub.is_empty() || email.is_empty() {
        return Err(ApiError::BadRequest("missing cf_sub or email".into()));
    }

    let user = dynamo_user::upsert_user(&state.dynamo, cf_sub, email, Some(name))
        .await
        .map_err(|_| account_error())?;
    Ok(Json(json!({
        "ok": true,
        "session_id": Uuid::new_v4().to_string(),
        "user": { "id": user.id, "cf_sub": user.cf_access_sub, "email": user.email }
    })))
}
