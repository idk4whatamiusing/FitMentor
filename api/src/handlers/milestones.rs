//! Milestone awards earned from daily logs.

use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::json;

use crate::app::AppState;
use crate::auth;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::milestones;

pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let uid = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .map(|(user, _)| user.id)
        .ok_or(ApiError::Unauthorized)?;
    milestones::award_dynamo(&state.dynamo, &uid)
        .await
        .map_err(|_| ApiError::Internal("milestone update failed".into()))?;
    let stats = milestones::stats_dynamo(&state.dynamo, &uid)
        .await
        .map_err(|_| ApiError::Internal("milestone lookup failed".into()))?;
    let rows = milestones::list_dynamo(&state.dynamo, &uid)
        .await
        .map_err(|_| ApiError::Internal("milestone lookup failed".into()))?;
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
