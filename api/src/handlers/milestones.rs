//! Milestone awards earned from daily logs.

use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::json;
use sqlx::PgPool;

use crate::app::AppState;
use crate::auth;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::milestones;

async fn user_id_for(pool: &PgPool, cf_sub: &str) -> ApiResult<String> {
    sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE cf_access_sub = $1")
        .bind(cf_sub)
        .fetch_optional(pool)
        .await?
        .ok_or(ApiError::Unauthorized)
}

pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    if state.config.database_backend == "dynamodb" {
        let store = state
            .dynamo
            .as_deref()
            .ok_or_else(|| ApiError::Internal("DynamoDB is not configured".into()))?;
        let uid = dynamo_user::find_user(store, &auth_user.user_id)
            .await
            .map_err(|_| ApiError::Internal("account lookup failed".into()))?
            .map(|(user, _)| user.id)
            .ok_or(ApiError::Unauthorized)?;
        milestones::award_dynamo(store, &uid)
            .await
            .map_err(|_| ApiError::Internal("milestone update failed".into()))?;
        let stats = milestones::stats_dynamo(store, &uid)
            .await
            .map_err(|_| ApiError::Internal("milestone lookup failed".into()))?;
        let rows = milestones::list_dynamo(store, &uid)
            .await
            .map_err(|_| ApiError::Internal("milestone lookup failed".into()))?;
        return Ok(Json(json!({
            "data": {
                "milestones": rows.iter().map(|row| json!({
                    "kind": row.kind,
                    "threshold": row.threshold,
                    "awarded_at": row.awarded_at,
                })).collect::<Vec<_>>(),
                "stats": {
                    "streak": stats.streak,
                    "workouts": stats.workouts,
                    "loggedDays": stats.logged_days,
                }
            }
        })));
    }
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;

    // Backfill awards for users whose logs predate this table. Awarding is
    // idempotent, so a read can safely repair a missing row.
    milestones::award(&state.pool, &uid).await?;
    let stats = milestones::stats(&state.pool, &uid).await?;
    let rows = milestones::list(&state.pool, &uid).await?;

    Ok(Json(json!({
        "data": {
            "milestones": rows.iter().map(|row| json!({
                "kind": row.kind,
                "threshold": row.threshold,
                "awarded_at": row.awarded_at,
            })).collect::<Vec<_>>(),
            "stats": {
                "streak": stats.streak,
                "workouts": stats.workouts,
                "loggedDays": stats.logged_days,
            }
        }
    })))
}
