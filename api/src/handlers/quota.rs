//! AI quota — 10,000 unit pool split fairly across active users, weighted by
//! tier (free 1.0x, pro 1.4x, premium 2.0x).

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};
use sqlx::PgPool;

use crate::app::AppState;
use crate::auth;
use crate::dynamo::DynamoStore;
use crate::error::{ApiError, ApiResult};

const TOTAL_POOL: f64 = 10_000.0;

fn multiplier(tier: &str) -> f64 {
    match tier {
        "pro" => 1.4,
        "premium" => 2.0,
        _ => 1.0,
    }
}

fn tier_key(tier: &str) -> &'static str {
    match tier {
        "pro" => "pro",
        "premium" => "premium",
        _ => "free",
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct QuotaResult {
    pub allowed: bool,
    pub limit: i64,
    pub used: i64,
}

pub async fn check_and_consume_inner(
    pool: &PgPool,
    user_id: &str,
    tier: &str,
) -> Result<QuotaResult, sqlx::Error> {
    let day = Utc::now().format("%Y-%m-%d").to_string();

    let _ = sqlx::query(
        "INSERT INTO ai_quota_seen (user_id, day) VALUES ($1, $2)
         ON CONFLICT (user_id, day) DO NOTHING",
    )
    .bind(user_id)
    .bind(&day)
    .execute(pool)
    .await;

    let active = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM ai_quota_seen WHERE day = $1")
        .bind(&day)
        .fetch_one(pool)
        .await?
        .max(1);

    let weighted = active as f64 * multiplier(tier);
    let limit = if weighted > 0.0 {
        (TOTAL_POOL * multiplier(tier) / weighted).floor() as i64
    } else {
        TOTAL_POOL as i64
    }
    .max(1);

    let _ = sqlx::query(
        "INSERT INTO ai_quota (user_id, day, used) VALUES ($1, $2, 0)
         ON CONFLICT (user_id, day) DO NOTHING",
    )
    .bind(user_id)
    .bind(&day)
    .execute(pool)
    .await;

    let used =
        sqlx::query_scalar::<_, i64>("SELECT used FROM ai_quota WHERE user_id = $1 AND day = $2")
            .bind(user_id)
            .bind(&day)
            .fetch_optional(pool)
            .await?
            .unwrap_or(0);

    if used >= limit {
        return Ok(QuotaResult {
            allowed: false,
            limit,
            used,
        });
    }

    sqlx::query("UPDATE ai_quota SET used = used + 1 WHERE user_id = $1 AND day = $2")
        .bind(user_id)
        .bind(&day)
        .execute(pool)
        .await?;

    Ok(QuotaResult {
        allowed: true,
        limit,
        used: used + 1,
    })
}

pub async fn check_and_consume_dynamo(
    store: &DynamoStore,
    user_id: &str,
    tier: &str,
) -> Result<QuotaResult, String> {
    let day = Utc::now().format("%Y-%m-%d").to_string();
    let key = DynamoStore::key_for_pair(user_id, &day);
    let seen = store.list("ai_quota_seen").await?;
    if !seen.iter().any(|row| {
        row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
            && row.payload.get("day").and_then(Value::as_str) == Some(day.as_str())
    }) && store
        .put(
            "ai_quota_seen",
            &key,
            &json!({ "user_id": user_id, "day": day }),
            None,
        )
        .await
        .is_err()
        && store.get("TABLE#ai_quota_seen", &key).await?.is_none()
    {
        return Err("AI quota tracking failed".into());
    }
    let active = store
        .list("ai_quota_seen")
        .await?
        .iter()
        .filter(|row| row.payload.get("day").and_then(Value::as_str) == Some(day.as_str()))
        .count()
        .max(1);
    let weighted = active as f64 * multiplier(tier);
    let limit = (TOTAL_POOL * multiplier(tier) / weighted).floor().max(1.0) as i64;
    for _ in 0..5 {
        let quotas = store.list("ai_quota").await?;
        let old = quotas.iter().find(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("day").and_then(Value::as_str) == Some(day.as_str())
        });
        let used = old
            .and_then(|row| row.payload.get("used"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        if used >= limit {
            return Ok(QuotaResult {
                allowed: false,
                limit,
                used,
            });
        }
        let payload = json!({ "user_id": user_id, "day": day, "used": used + 1 });
        if store
            .put(
                "ai_quota",
                old.map(|row| row.key.as_str()).unwrap_or(&key),
                &payload,
                old.map(|row| row.raw_payload.as_str()),
            )
            .await
            .is_ok()
        {
            return Ok(QuotaResult {
                allowed: true,
                limit,
                used: used + 1,
            });
        }
    }
    Err("AI quota update failed".into())
}

pub async fn check_and_consume(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let tier = tier_key(body.get("tier").and_then(Value::as_str).unwrap_or("free"));

    let result = if state.config.database_backend == "dynamodb" {
        check_and_consume_dynamo(
            state
                .dynamo
                .as_deref()
                .ok_or_else(|| ApiError::Internal("DynamoDB is not configured".into()))?,
            &auth_user.user_id,
            tier,
        )
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?
    } else {
        check_and_consume_inner(&state.pool, &auth_user.user_id, tier).await?
    };
    Ok(Json(json!({
        "allowed": result.allowed,
        "limit": result.limit,
        "used": result.used,
    })))
}
