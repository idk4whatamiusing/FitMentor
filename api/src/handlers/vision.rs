//! Image review endpoint.
//!
//! Vision analysis is intentionally disabled: FitMentor no longer sends meal,
//! exercise or prescription images to any third-party AI provider.

use axum::extract::State;
use axum::http::HeaderMap;

use crate::app::AppState;
use crate::auth;
use crate::error::{ApiError, ApiResult};

pub async fn analyze(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    auth::require_user(&headers, &state.config)?;
    Err(ApiError::ServiceUnavailable(
        "Image analysis is unavailable.".into(),
    ))
}
