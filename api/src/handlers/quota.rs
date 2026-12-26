//! AI quota — 10,000 unit pool split fairly across active users, weighted by
//! tier (free 1.0x, pro 1.4x, premium 2.0x).

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::{day_partition, user_day_partition, user_partition, DynamoStore};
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

fn limit_for(active_users: usize, tier: &str) -> i64 {
    let weighted = active_users.max(1) as f64 * multiplier(tier);
    (TOTAL_POOL * multiplier(tier) / weighted).floor().max(1.0) as i64
}

/// Latest active subscription tier for a signed-in user (`free` when none),
/// plus their internal user id.
pub(crate) async fn user_and_tier(
    store: &DynamoStore,
    auth_user_id: &str,
) -> Result<(String, String), ApiError> {
    let (user, _) = crate::dynamo_user::find_user(store, auth_user_id)
        .await
        .map_err(|_| ApiError::Internal("coach storage failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let mut subscriptions = store
        .query(&user_partition("subscriptions", &user.id))
        .await
        .map_err(|_| ApiError::Internal("coach storage failed".into()))?
        .into_iter()
        .filter(|row| {
            row.payload["user_id"].as_str() == Some(&user.id)
                && matches!(row.payload["status"].as_str(), Some("active" | "past_due"))
        })
        .collect::<Vec<_>>();
    subscriptions.sort_by(|a, b| {
        b.payload["updated_at"]
            .as_str()
            .cmp(&a.payload["updated_at"].as_str())
    });
    let tier = subscriptions
        .first()
        .and_then(|row| row.payload["tier"].as_str())
        .unwrap_or("free")
        .to_string();
    Ok((user.id, tier))
}

pub(crate) async fn tier_for_user(
    store: &DynamoStore,
    auth_user_id: &str,
) -> Result<String, ApiError> {
    Ok(user_and_tier(store, auth_user_id).await?.1)
}

/// Read today's usage without consuming quota or registering the user as
/// seen (the limit mirrors what their next consuming call would compute).
pub async fn peek_dynamo(
    store: &DynamoStore,
    user_id: &str,
    tier: &str,
) -> Result<QuotaResult, String> {
    let day = Utc::now().format("%Y-%m-%d").to_string();
    let seen = store.query(&day_partition("ai_quota_seen", &day)).await?;
    let mut active = 0usize;
    let mut is_seen = false;
    for row in &seen {
        if row.payload.get("day").and_then(Value::as_str) == Some(day.as_str()) {
            active += 1;
            if row.payload.get("user_id").and_then(Value::as_str) == Some(user_id) {
                is_seen = true;
            }
        }
    }
    if !is_seen {
        active += 1;
    }
    let quotas = store
        .query(&user_day_partition("ai_quota", user_id, &day))
        .await?;
    let used = quotas
        .iter()
        .find(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("day").and_then(Value::as_str) == Some(day.as_str())
        })
        .and_then(|row| row.payload.get("used"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    Ok(QuotaResult {
        allowed: used < limit_for(active, tier),
        limit: limit_for(active, tier),
        used,
    })
}

/// GET /v1/coach/quota — today's used/limit/tier for display (no consumption).
pub async fn peek(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let tier = tier_for_user(&state.dynamo, &auth_user.user_id).await?;
    let result = peek_dynamo(&state.dynamo, &auth_user.user_id, &tier)
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    Ok(Json(json!({
        "used": result.used,
        "limit": result.limit,
        "tier": tier,
    })))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct QuotaResult {
    pub allowed: bool,
    pub limit: i64,
    pub used: i64,
}

pub async fn check_and_consume_dynamo(
    store: &DynamoStore,
    user_id: &str,
    tier: &str,
) -> Result<QuotaResult, String> {
    let day = Utc::now().format("%Y-%m-%d").to_string();
    let key = DynamoStore::key_for_pair(user_id, &day);
    let seen_partition = day_partition("ai_quota_seen", &day);
    let seen = store.query(&seen_partition).await?;
    if !seen.iter().any(|row| {
        row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
            && row.payload.get("day").and_then(Value::as_str) == Some(day.as_str())
    }) && store
        .put(
            &seen_partition,
            &key,
            &json!({ "user_id": user_id, "day": day }),
            None,
        )
        .await
        .is_err()
        && store.get(&seen_partition, &key).await?.is_none()
    {
        return Err("AI quota tracking failed".into());
    }
    let active = store
        .query(&seen_partition)
        .await?
        .iter()
        .filter(|row| row.payload.get("day").and_then(Value::as_str) == Some(day.as_str()))
        .count();
    let limit = limit_for(active, tier);
    let quota_partition = user_day_partition("ai_quota", user_id, &day);
    for _ in 0..5 {
        let quotas = store.query(&quota_partition).await?;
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
                &quota_partition,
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

    let result = check_and_consume_dynamo(&state.dynamo, &auth_user.user_id, tier)
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    Ok(Json(json!({
        "allowed": result.allowed,
        "limit": result.limit,
        "used": result.used,
    })))
}

#[cfg(test)]
mod tests {
    use super::limit_for;

    #[test]
    fn limit_splits_the_pool_across_active_users() {
        assert_eq!(limit_for(1, "free"), 10_000);
        assert_eq!(limit_for(1, "premium"), 10_000);
        assert_eq!(limit_for(2, "free"), 5_000);
        assert_eq!(limit_for(3, "pro"), 3_333);
        assert_eq!(limit_for(0, "free"), 10_000);
    }
}
