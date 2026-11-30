//! Internal media maintenance.
//!
//! The daily planner invocation runs the same cleanup; this endpoint exists so
//! an operator can trigger a pass without waiting for the schedule.

use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::json;

use crate::app::AppState;
use crate::auth;
use crate::error::ApiResult;
use crate::media;

pub async fn cleanup(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    auth::require_api_key(&headers, &state.config)?;
    let report = media::cleanup(&state.pool, &state.config).await?;
    Ok(Json(json!({ "data": report })))
}
