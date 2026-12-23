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
use crate::error::{ApiError, ApiResult};
use crate::media;

pub async fn cleanup(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    auth::require_api_key(&headers, &state.config)?;
    let report = if let Some(store) = &state.dynamo {
        media::cleanup_dynamo(store, &state.config)
            .await
            .map_err(|error| {
                tracing::error!(%error, "DynamoDB media cleanup failed");
                ApiError::Internal("Media cleanup failed".into())
            })?
    } else {
        media::cleanup(&state.pool, &state.config).await?
    };
    Ok(Json(json!({ "data": report })))
}
