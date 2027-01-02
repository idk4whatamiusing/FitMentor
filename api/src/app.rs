//! Shared application state and the Axum router.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::config::Config;
use crate::handlers::{
    admin, auth_api, coach, community, logs, meals, media, milestones, payments, planner, plans,
    quota, user, vision, workout,
};

#[derive(Clone)]
pub struct AppState {
    pub dynamo: crate::dynamo::DynamoStore,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
}

impl AppState {
    pub async fn from_env() -> Result<Self, String> {
        let config = Config::from_env()?;
        if config.dynamodb_table.is_empty() {
            return Err("DYNAMODB_TABLE is not set".into());
        }
        if config.api_shared_secret.is_empty() {
            return Err("API_SHARED_SECRET is not set".into());
        }
        if config.jwt_secret.is_empty() {
            return Err("JWT_SECRET is not set".into());
        }
        if config.jwt_secret.len() < 32 {
            return Err("JWT_SECRET must be at least 32 characters".into());
        }
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .map_err(|error| format!("http client failed: {error}"))?;
        let sdk_config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
        let client = aws_sdk_dynamodb::Client::new(&sdk_config);
        let dynamo = crate::dynamo::DynamoStore::new(client, config.dynamodb_table.clone());
        Ok(Self {
            dynamo,
            config: Arc::new(config),
            http,
        })
    }
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "version": "1.0.0" }))
}

/// Readiness: process is up **and** DynamoDB answers. No data is exposed.
async fn readiness(State(state): State<AppState>) -> (axum::http::StatusCode, Json<Value>) {
    match tokio::time::timeout(std::time::Duration::from_secs(3), state.dynamo.ping()).await {
        Ok(Ok(())) => (
            axum::http::StatusCode::OK,
            Json(json!({ "status": "ready", "dynamodb": "ok" })),
        ),
        Ok(Err(error)) => {
            tracing::error!(%error, "readiness check failed");
            (
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "status": "not_ready", "dynamodb": "error" })),
            )
        }
        Err(_) => (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "not_ready", "dynamodb": "timeout" })),
        ),
    }
}

/// Hard cap on request bodies. Multipart media goes straight to S3 via
/// presigned PUTs, so JSON API payloads are small.
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;

/// Native builds talk to the Function URL directly (web goes through the
/// Pages server), so CORS is limited to the app origin and Capacitor shells.
/// No cookies are accepted, and server-only headers (`x-api-key`, `x-user-id`)
/// are deliberately not exposed to browser callers.
fn cors_origins(app_url: &str) -> Vec<HeaderValue> {
    let app_url = app_url.trim_end_matches('/');
    let mut origins = vec![
        app_url.to_string(),
        "https://localhost".to_string(),
        "capacitor://localhost".to_string(),
    ];
    // Vite dev-server origins are only trusted when the API itself is
    // configured for a local app URL — never in production.
    if app_url.contains("localhost") || app_url.contains("127.0.0.1") {
        origins.push("http://localhost:5173".to_string());
        origins.push("http://localhost:4173".to_string());
    }
    origins
        .into_iter()
        .filter(|origin| !origin.is_empty())
        .filter_map(|origin| HeaderValue::from_str(&origin).ok())
        .collect()
}

fn cors_layer(app_url: &str) -> CorsLayer {
    let allow = cors_origins(app_url);
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(allow))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            HeaderName::from_static("x-platform"),
            HeaderName::from_static("x-admin-token"),
        ])
        .max_age(Duration::from_secs(3600))
}

fn apply_security_headers(headers: &mut HeaderMap) {
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::STRICT_TRANSPORT_SECURITY,
        HeaderValue::from_static("max-age=31536000; includeSubDomains"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
}

async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    apply_security_headers(response.headers_mut());
    response
}

pub fn router(state: AppState) -> Router {
    let cors = cors_layer(&state.config.app_url);
    Router::new()
        .route("/v1/health", get(health))
        .route("/v1/health/ready", get(readiness))
        // mobile auth
        .route("/v1/auth/google", post(auth_api::google))
        .route("/v1/auth/google/web", post(auth_api::google_web))
        .route("/v1/auth/google/device", post(auth_api::google_device))
        .route("/v1/auth/google/start", post(auth_api::google_start))
        .route("/v1/auth/google/callback", get(auth_api::google_callback))
        .route("/v1/auth/google/poll", post(auth_api::google_poll))
        .route("/v1/auth/me", get(auth_api::me))
        .route("/v1/auth/logout", post(auth_api::logout))
        // email + password auth
        .route("/v1/auth/email/signup", post(auth_api::email_signup))
        .route("/v1/auth/email/login", post(auth_api::email_login))
        .route("/v1/auth/email/verify", post(auth_api::email_verify))
        .route(
            "/v1/auth/email/resend-verification",
            post(auth_api::email_resend_verification),
        )
        .route(
            "/v1/auth/email/request-reset",
            post(auth_api::email_request_reset),
        )
        .route("/v1/auth/email/reset", post(auth_api::email_reset))
        .route(
            "/v1/auth/email/verify-totp",
            post(auth_api::totp_login_verify),
        )
        .route("/v1/user/2fa/setup", post(auth_api::totp_setup))
        .route("/v1/user/2fa/enable", post(auth_api::totp_enable))
        .route("/v1/user/2fa/disable", post(auth_api::totp_disable))
        .route("/v1/user/passkeys", get(auth_api::passkey_list))
        .route("/v1/user/passkeys/{id}", delete(auth_api::passkey_delete))
        .route(
            "/v1/user/passkeys/register/begin",
            post(auth_api::passkey_register_begin),
        )
        .route(
            "/v1/user/passkeys/register/finish",
            post(auth_api::passkey_register_finish),
        )
        .route(
            "/v1/auth/passkey/begin",
            post(auth_api::passkey_login_begin),
        )
        .route(
            "/v1/auth/passkey/finish",
            post(auth_api::passkey_login_finish),
        )
        .route("/v1/user/password", put(auth_api::set_password))
        .route("/v1/me/ban-status", get(auth_api::ban_status))
        .route("/v1/me/appeal", post(auth_api::appeal))
        .route("/v1/me/attribution", post(auth_api::attribution))
        .route("/v1/analytics/landing-visit", post(auth_api::landing_visit))
        // user
        .route("/v1/user/me", get(user::get_me))
        .route("/v1/user/export", get(user::export_data))
        .route("/v1/user", delete(user::delete_account))
        .route("/v1/user/profile", put(user::update_profile))
        .route(
            "/v1/user/profile/protein-target",
            put(user::update_protein_target),
        )
        .route(
            "/v1/user/avatar/upload-url",
            post(user::request_avatar_upload),
        )
        .route(
            "/v1/user/avatar",
            post(user::set_avatar).delete(user::delete_avatar),
        )
        // payments
        .route("/v1/subscriptions/checkout", post(payments::checkout))
        .route(
            "/v1/subscriptions/portal-session",
            post(payments::portal_session),
        )
        .route("/v1/user/subscription", get(payments::get_subscription))
        .route("/v1/webhooks/polar", post(payments::webhook))
        // logs
        .route("/v1/logs/today", get(logs::get_today))
        .route("/v1/logs/today", put(logs::upsert_today))
        .route("/v1/logs/streak", get(logs::streak))
        .route("/v1/logs", get(logs::range))
        .route("/v1/logs/sync", post(logs::sync))
        .route("/v1/meals", get(meals::list).post(meals::create))
        .route("/v1/meals/{id}", delete(meals::delete))
        .route("/v1/milestones", get(milestones::list))
        // coach
        .route("/v1/coach/sessions", get(coach::list))
        .route("/v1/coach/sessions", post(coach::create))
        .route("/v1/coach/sessions/{id}", get(coach::get))
        .route("/v1/coach/sessions/{id}", delete(coach::delete))
        .route("/v1/coach/sessions/{id}", patch(coach::rename))
        .route("/v1/coach/log", post(coach::log))
        .route("/v1/coach/context", post(coach::context))
        .route("/v1/coach/chat", post(coach::chat))
        .route("/v1/coach/quota", get(quota::peek))
        // admin (all data endpoints: owner allowlist or unlocked admin token)
        .route("/v1/admin/unlock", post(admin::admin_unlock))
        .route("/v1/admin/unlock/verify", post(admin::admin_unlock_verify))
        .route("/v1/admin/unlock/status", post(admin::admin_unlock_status))
        .route("/v1/admin/overview", get(admin::overview))
        .route("/v1/admin/users", get(admin::users))
        .route(
            "/v1/admin/users/{id}",
            get(admin::user_detail).delete(admin::delete_user),
        )
        .route("/v1/admin/users/{id}/ban", post(admin::ban_user))
        .route("/v1/admin/users/{id}/unban", post(admin::unban_user))
        .route("/v1/admin/users/{id}/reset-quota", post(admin::reset_quota))
        .route("/v1/admin/users/{id}/grant-quota", post(admin::grant_quota))
        .route("/v1/admin/users/{id}/comp-plan", post(admin::comp_plan))
        .route("/v1/admin/users/{id}/preview", post(admin::preview_user))
        .route("/v1/admin/users/{id}/export", get(admin::export_user))
        .route("/v1/admin/audit", get(admin::audit_list))
        .route(
            "/v1/admin/broadcasts",
            get(admin::list_broadcasts).post(admin::create_broadcast),
        )
        .route(
            "/v1/admin/broadcasts/{id}/cancel",
            post(admin::cancel_broadcast),
        )
        .route("/v1/broadcasts/latest", get(admin::latest_broadcast))
        .route(
            "/v1/admin/flags",
            get(admin::get_flags).put(admin::update_flags),
        )
        .route(
            "/v1/admin/cleanup-test-data",
            post(admin::cleanup_test_data),
        )
        // community
        .route("/v1/community/graphql", post(community::graphql))
        .route("/v1/internal/media/cleanup", post(media::cleanup))
        .route(
            "/v1/ai/uploads",
            post(vision::request_upload).delete(vision::delete_upload),
        )
        .route("/v1/vision/review", post(vision::analyze))
        // plans / advice
        .route("/v1/meal/today", get(meal_get))
        .route("/v1/meal/today", put(meal_upsert))
        .route("/v1/workout/today", get(workout_plan_get))
        .route("/v1/workout/today", put(workout_plan_upsert))
        .route("/v1/tools/bmi-advice", get(bmi_get))
        .route("/v1/tools/bmi-advice", put(bmi_upsert))
        .route("/v1/tools/sleep-advice", get(sleep_get))
        .route("/v1/tools/sleep-advice", put(sleep_upsert))
        .route("/v1/tools/injury-advice", get(injury_get))
        .route("/v1/tools/injury-advice", put(injury_upsert))
        .route("/v1/tools/form-advice", get(form_get))
        .route("/v1/tools/form-advice", put(form_upsert))
        // workouts
        .route("/v1/workout/complete", post(workout::complete))
        .route("/v1/workout/completions", get(workout::completions))
        // internal quota
        .route(
            "/v1/internal/quota/check-and-consume",
            post(quota::check_and_consume),
        )
        // manual planner trigger (key protected)
        .route("/v1/planner/generate", post(generate_plans))
        .with_state(state)
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(security_headers))
        .layer(cors)
}

async fn generate_plans(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> crate::error::ApiResult {
    crate::auth::require_api_key(&headers, &state.config)?;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    match parsed.get("user_id").and_then(Value::as_str) {
        Some(user_id) if !user_id.is_empty() => {
            // On-demand generation counts as one AI action for this user.
            // (Hourly batch generation below is background work and is not
            // charged to individual users.)
            crate::handlers::admin::ensure_not_banned(&state.dynamo, user_id).await?;
            // On-demand personalized regeneration is a Plus+ feature (the
            // scheduled batch below only generates for paid tiers).
            quota::require_tier_at_least(
                &state.dynamo,
                user_id,
                "pro",
                "Personalized plan regeneration",
            )
            .await?;
            let tier = quota::tier_for_user(&state.dynamo, user_id)
                .await
                .unwrap_or_else(|_| "free".to_string());
            let quota_result =
                quota::check_and_consume_dynamo(&state.dynamo, user_id, &tier, "planner")
                    .await
                    .map_err(|_| {
                        crate::error::ApiError::Internal("AI quota update failed".into())
                    })?;
            if !quota_result.allowed {
                return Err(crate::error::ApiError::BadRequest(
                    quota::quota_error_message(&quota_result),
                ));
            }
            planner::run_for_user(&state, user_id).await;
            Ok(Json(json!({ "ok": true, "user_id": user_id })))
        }
        _ => {
            planner::run_batch(&state).await;
            Ok(Json(json!({ "ok": true, "mode": "batch" })))
        }
    }
}

// ---------------------------------------------------------------------------
// Thin wrappers for endpoints that share a handler with a fixed table name.
// ---------------------------------------------------------------------------

macro_rules! plan_routes {
    ($get_fn:ident, $put_fn:ident, $table:literal) => {
        async fn $get_fn(
            State(state): State<AppState>,
            headers: HeaderMap,
        ) -> crate::error::ApiResult {
            plans::get(&state, &headers, $table).await
        }

        async fn $put_fn(
            State(state): State<AppState>,
            headers: HeaderMap,
            body: axum::body::Bytes,
        ) -> crate::error::ApiResult {
            plans::upsert(&state, &headers, $table, &body).await
        }
    };
}

plan_routes!(meal_get, meal_upsert, "meal_plans");
plan_routes!(workout_plan_get, workout_plan_upsert, "workout_plans");
plan_routes!(bmi_get, bmi_upsert, "bmi_advice");
plan_routes!(sleep_get, sleep_upsert, "sleep_advice");
plan_routes!(injury_get, injury_upsert, "injury_advice");
plan_routes!(form_get, form_upsert, "form_advice");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn security_headers_are_applied() {
        let mut headers = HeaderMap::new();
        headers.insert(header::SERVER, HeaderValue::from_static("test"));
        apply_security_headers(&mut headers);
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(headers[header::X_FRAME_OPTIONS], "DENY");
        assert_eq!(headers[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert!(headers[header::STRICT_TRANSPORT_SECURITY]
            .to_str()
            .unwrap()
            .contains("max-age=31536000"));
        // Existing headers are preserved.
        assert_eq!(headers[header::SERVER], "test");
    }

    #[test]
    fn cors_accepts_only_app_and_capacitor_origins() {
        let origins = cors_origins("https://app.fitmentor.test/");
        let origins: Vec<&str> = origins.iter().map(|v| v.to_str().unwrap()).collect();
        assert!(origins.contains(&"https://app.fitmentor.test"));
        assert!(origins.contains(&"capacitor://localhost"));
        assert!(origins.contains(&"https://localhost"));
        assert!(!origins
            .iter()
            .any(|origin| origin.contains("evil") || origin.contains('*')));
        // Dev-server origins must not be trusted for a production app URL.
        assert!(!origins.iter().any(|origin| origin.contains(":5173")));
    }

    #[test]
    fn cors_includes_dev_origins_only_for_local_app_urls() {
        let origins = cors_origins("http://localhost:3000");
        let origins: Vec<&str> = origins.iter().map(|v| v.to_str().unwrap()).collect();
        assert!(origins.contains(&"http://localhost:5173"));
        assert!(origins.contains(&"http://localhost:4173"));
    }
}
