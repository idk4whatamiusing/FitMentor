//! User + profile endpoints.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::dynamo::DynamoStore;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::models::{ProfileRow, UserRow};

fn dynamo_store(state: &AppState) -> Result<&DynamoStore, ApiError> {
    state
        .dynamo
        .as_deref()
        .ok_or_else(|| ApiError::Internal("DynamoDB is not configured".into()))
}

fn account_error() -> ApiError {
    ApiError::Internal("account storage failed".into())
}

async fn upsert_user(pool: &PgPool, cf_sub: &str, email: &str) -> ApiResult<UserRow> {
    let new_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO users (id, cf_access_sub, email) VALUES ($1, $2, $3)
         ON CONFLICT (cf_access_sub) DO UPDATE SET email = excluded.email, updated_at = now()::text",
    )
    .bind(&new_id)
    .bind(cf_sub)
    .bind(email)
    .execute(pool)
    .await?;

    sqlx::query_as::<_, UserRow>(
        "SELECT id, cf_access_sub, email, name, created_at FROM users WHERE cf_access_sub = $1",
    )
    .bind(cf_sub)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::Internal("user not found after upsert".into()))
}

async fn fetch_user(pool: &PgPool, cf_sub: &str) -> ApiResult<UserRow> {
    sqlx::query_as::<_, UserRow>(
        "SELECT id, cf_access_sub, email, name, created_at FROM users WHERE cf_access_sub = $1",
    )
    .bind(cf_sub)
    .fetch_optional(pool)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn fetch_profile(pool: &PgPool, user_id: &str) -> ApiResult<Option<ProfileRow>> {
    Ok(sqlx::query_as::<_, ProfileRow>(
        "SELECT id, user_id, name, age, gender, height_cm, weight_kg, goal, place, experience,
                diet, days_per_week, budget_per_day, health_conditions, custom_protein_g,
                created_at, updated_at
         FROM profiles WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?)
}

async fn ensure_profile(pool: &PgPool, user_id: &str) -> ApiResult<()> {
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO profiles (id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING",
    )
    .bind(&id)
    .bind(user_id)
    .execute(pool)
    .await?;
    Ok(())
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
    if state.config.database_backend == "dynamodb" {
        let store = dynamo_store(&state)?;
        let user = dynamo_user::upsert_user(store, &auth_user.user_id, &auth_user.email, None)
            .await
            .map_err(|_| account_error())?;
        let profile = dynamo_user::ensure_profile(store, &user.id)
            .await
            .map_err(|_| account_error())?;
        return Ok(Json(user_profile_payload(&user, Some(&profile))));
    }
    let user = upsert_user(&state.pool, &auth_user.user_id, &auth_user.email).await?;
    ensure_profile(&state.pool, &user.id).await?;
    let profile = fetch_profile(&state.pool, &user.id).await?;
    Ok(Json(user_profile_payload(&user, profile.as_ref())))
}

pub async fn exists(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    if state.config.database_backend == "dynamodb" {
        let exists = dynamo_user::find_user(dynamo_store(&state)?, &auth_user.user_id)
            .await
            .map_err(|_| account_error())?
            .is_some();
        return Ok(Json(json!({ "exists": exists })));
    }
    let exists = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM users WHERE cf_access_sub = $1)",
    )
    .bind(&auth_user.user_id)
    .fetch_one(&state.pool)
    .await
    .map_err(|_| {
        tracing::warn!("account lookup failed");
        ApiError::Internal("account lookup failed".into())
    })?;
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

    if state.config.database_backend == "dynamodb" {
        let store = dynamo_store(&state)?;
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
        return Ok(Json(user_profile_payload(&user, Some(&profile))));
    }

    let user = fetch_user(&state.pool, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("user not found".into()))?;
    ensure_profile(&state.pool, &user.id).await?;

    let name = body.get("name").and_then(Value::as_str);
    if let Some(name) = name {
        let _ = sqlx::query("UPDATE users SET name = $1, updated_at = now()::text WHERE id = $2")
            .bind(name)
            .bind(&user.id)
            .execute(&state.pool)
            .await;
    }

    let text = |key: &str| body.get(key).and_then(Value::as_str);
    let number = |key: &str| body.get(key).and_then(Value::as_i64);
    let health = body
        .get("healthConditions")
        .map(serde_json::Value::to_string);

    sqlx::query(
        "UPDATE profiles SET
            name = COALESCE($1, name),
            age = COALESCE($2, age),
            gender = COALESCE($3, gender),
            height_cm = COALESCE($4, height_cm),
            weight_kg = COALESCE($5, weight_kg),
            goal = COALESCE($6, goal),
            place = COALESCE($7, place),
            experience = COALESCE($8, experience),
            diet = COALESCE($9, diet),
            days_per_week = COALESCE($10, days_per_week),
            budget_per_day = COALESCE($11, budget_per_day),
            health_conditions = COALESCE($12, health_conditions),
            updated_at = now()::text
         WHERE user_id = $13",
    )
    .bind(text("name"))
    .bind(number("age"))
    .bind(text("gender"))
    .bind(number("heightCm"))
    .bind(number("weightKg"))
    .bind(text("goal"))
    .bind(text("place"))
    .bind(text("experience"))
    .bind(text("diet"))
    .bind(number("daysPerWeek"))
    .bind(number("budgetPerDay"))
    .bind(health)
    .bind(&user.id)
    .execute(&state.pool)
    .await?;

    let profile = fetch_profile(&state.pool, &user.id).await.ok().flatten();
    let user = fetch_user(&state.pool, &auth_user.user_id)
        .await
        .unwrap_or(user);
    Ok(Json(user_profile_payload(&user, profile.as_ref())))
}

pub async fn update_protein_target(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    if state.config.database_backend == "dynamodb" {
        let store = dynamo_store(&state)?;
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
        return Ok(Json(json!({ "data": { "user": user.to_json() } })));
    }
    let user = fetch_user(&state.pool, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("user not found".into()))?;

    let protein = body.get("proteinG").and_then(Value::as_i64);
    sqlx::query(
        "UPDATE profiles SET custom_protein_g = $1, updated_at = now()::text WHERE user_id = $2",
    )
    .bind(protein)
    .bind(&user.id)
    .execute(&state.pool)
    .await?;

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

    if state.config.database_backend == "dynamodb" {
        let user = dynamo_user::upsert_user(dynamo_store(&state)?, cf_sub, email, Some(name))
            .await
            .map_err(|_| account_error())?;
        return Ok(Json(json!({
            "ok": true,
            "session_id": Uuid::new_v4().to_string(),
            "user": { "id": user.id, "cf_sub": user.cf_access_sub, "email": user.email }
        })));
    }

    let new_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO users (id, cf_access_sub, email, name) VALUES ($1, $2, $3, $4)
         ON CONFLICT (cf_access_sub) DO UPDATE SET email = excluded.email,
         name = CASE WHEN excluded.name = '' THEN users.name ELSE excluded.name END,
         updated_at = now()::text",
    )
    .bind(&new_id)
    .bind(cf_sub)
    .bind(email)
    .bind(name)
    .execute(&state.pool)
    .await?;

    let user = fetch_user(&state.pool, cf_sub).await?;
    // Sessions live in Cloudflare KV and are issued by the Pages server; this
    // id is returned only for response-shape compatibility.
    let session_id = Uuid::new_v4().to_string();

    Ok(Json(json!({
        "ok": true,
        "session_id": session_id,
        "user": { "id": user.id, "cf_sub": user.cf_access_sub, "email": user.email }
    })))
}
