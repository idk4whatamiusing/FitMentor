//! Google ID token exchange for the native mobile app.

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Html;
use axum::Json;
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::dynamo::entity_partition;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::models::UserRow;

#[derive(Deserialize)]
struct GoogleLoginRequest {
    id_token: String,
}

#[derive(Deserialize)]
struct DevicePollRequest {
    device_code: String,
}

#[derive(Deserialize)]
struct GoogleClaims {
    sub: String,
    email: Option<String>,
    name: Option<String>,
    aud: Option<String>,
    iss: Option<String>,
    exp: Option<Value>,
}

struct GoogleIdentity {
    sub: String,
    email: String,
    name: String,
}

async fn verify_google_id_token(
    state: &AppState,
    id_token: &str,
) -> Result<GoogleIdentity, ApiError> {
    let response = state
        .http
        .get(&state.config.google_tokeninfo_url)
        .query(&[("id_token", id_token)])
        .send()
        .await
        .map_err(|error| ApiError::Internal(format!("Google tokeninfo failed: {error}")))?;

    if !response.status().is_success() {
        return Err(ApiError::Unauthorized);
    }

    let claims: GoogleClaims = response.json().await.map_err(|_| ApiError::Unauthorized)?;

    let issuer = claims.iss.as_deref().unwrap_or("");
    if issuer != "accounts.google.com" && issuer != "https://accounts.google.com" {
        return Err(ApiError::Unauthorized);
    }
    let audience = claims.aud.unwrap_or_default();
    if !state
        .config
        .google_client_ids
        .iter()
        .any(|client_id| client_id == &audience)
    {
        return Err(ApiError::Unauthorized);
    }
    let expires: i64 = claims
        .exp
        .as_ref()
        .and_then(|value| {
            value
                .as_i64()
                .or_else(|| value.as_str().and_then(|text| text.parse().ok()))
        })
        .unwrap_or(0);
    if expires <= Utc::now().timestamp() || claims.sub.is_empty() {
        return Err(ApiError::Unauthorized);
    }

    let email = claims
        .email
        .unwrap_or_else(|| format!("{}@google", claims.sub));
    let name = claims.name.unwrap_or_else(|| email.clone());
    Ok(GoogleIdentity {
        sub: claims.sub,
        email,
        name,
    })
}

async fn issue_for_identity(
    state: &AppState,
    identity: &GoogleIdentity,
) -> Result<(String, UserRow), ApiError> {
    let cf_sub = format!("google:{}", identity.sub);
    let user = dynamo_user::upsert_user(
        &state.dynamo,
        &cf_sub,
        &identity.email,
        Some(&identity.name),
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    let token = auth::issue_token(&state.config, &cf_sub, &identity.email)?;
    Ok((token, user))
}

// ---------------------------------------------------------------------------
// Email + password auth (alongside Google). Passwords are Argon2id-hashed
// and never returned by any endpoint. Verification/reset tokens are stored
// SHA-256-hashed with TTLs and are single-use.

#[derive(Deserialize)]
struct EmailSignupRequest {
    email: String,
    password: String,
    name: Option<String>,
}

#[derive(Deserialize)]
struct EmailLoginRequest {
    email: String,
    password: String,
}

#[derive(Deserialize)]
struct TokenRequest {
    token: String,
}

#[derive(Deserialize)]
struct ResetPasswordRequest {
    token: String,
    #[serde(rename = "newPassword")]
    new_password: String,
}

#[derive(Deserialize)]
struct SetPasswordRequest {
    #[serde(rename = "currentPassword")]
    current_password: Option<String>,
    #[serde(rename = "newPassword")]
    new_password: String,
}

fn normalize_email(raw: &str) -> String {
    raw.trim().to_lowercase()
}

fn valid_email(email: &str) -> bool {
    if email.len() < 3 || email.len() > 254 || email.chars().any(char::is_whitespace) {
        return false;
    }
    let mut parts = email.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    !local.is_empty()
        && local.len() <= 64
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}

fn valid_password(password: &str) -> bool {
    let count = password.chars().count();
    (10..=128).contains(&count)
}

fn random_salt() -> argon2::password_hash::SaltString {
    // UUIDv4 bytes carry 122 random bits — plenty for a per-password salt and
    // avoids pulling an OS-RNG dependency into the Lambda.
    argon2::password_hash::SaltString::encode_b64(&Uuid::new_v4().into_bytes())
        .expect("16-byte salt always encodes")
}

pub(crate) fn hash_password_value(password: &str) -> Result<String, ApiError> {
    use argon2::password_hash::PasswordHasher;
    argon2::Argon2::default()
        .hash_password(password.as_bytes(), &random_salt())
        .map(|hash| hash.to_string())
        .map_err(|_| ApiError::Internal("password hashing failed".into()))
}

fn verify_password_value(password: &str, stored: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    PasswordHash::new(stored)
        .map(|hash| {
            argon2::Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
        .unwrap_or(false)
}

fn dummy_hash_work(password: &str) {
    use argon2::password_hash::PasswordHasher;
    let _ = argon2::Argon2::default().hash_password(password.as_bytes(), &random_salt());
}

fn hour_bucket(now: chrono::DateTime<Utc>) -> String {
    now.format("%Y%m%d%H").to_string()
}

async fn attempt_count(store: &crate::dynamo::DynamoStore, email: &str) -> i64 {
    let pk = entity_partition("auth_attempts", "HOUR", &hour_bucket(Utc::now()));
    match store
        .get(&pk, &crate::dynamo::DynamoStore::key_for_id(email))
        .await
    {
        Ok(Some(row)) => row
            .payload
            .get("fails")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        _ => 0,
    }
}

async fn bump_attempts(store: &crate::dynamo::DynamoStore, email: &str) {
    let now = Utc::now();
    let pk = entity_partition("auth_attempts", "HOUR", &hour_bucket(now));
    let sk = crate::dynamo::DynamoStore::key_for_id(email);
    let expires = now.timestamp() + 7200;
    for _ in 0..3 {
        let old = store.get(&pk, &sk).await.ok().flatten();
        let fails = old
            .as_ref()
            .and_then(|row| row.payload.get("fails"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let payload = json!({ "email": email, "fails": fails + 1, "expires_at": expires });
        if store
            .put(
                &pk,
                &sk,
                &payload,
                old.as_ref().map(|row| row.raw_payload.as_str()),
            )
            .await
            .is_ok()
        {
            return;
        }
    }
}

async fn clear_attempts(store: &crate::dynamo::DynamoStore, email: &str) {
    let pk = entity_partition("auth_attempts", "HOUR", &hour_bucket(Utc::now()));
    let sk = crate::dynamo::DynamoStore::key_for_id(email);
    if let Ok(Some(row)) = store.get(&pk, &sk).await {
        let _ = store
            .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
            .await;
    }
}

fn token_hash(raw: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(raw.as_bytes()))
}

async fn store_token(
    store: &crate::dynamo::DynamoStore,
    purpose: &str,
    email: &str,
    sub: &str,
    ttl_secs: i64,
) -> Result<String, ApiError> {
    let raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let expires = Utc::now().timestamp() + ttl_secs;
    store
        .put_with_ttl(
            &entity_partition("auth_tokens", "TOKEN", &token_hash(&raw)),
            "RECORD",
            &json!({ "email": email, "sub": sub, "purpose": purpose, "expires_at": expires }),
            None,
            Some(expires),
        )
        .await
        .map_err(|_| ApiError::Internal("token storage failed".into()))?;
    Ok(raw)
}

async fn take_token(
    store: &crate::dynamo::DynamoStore,
    raw: &str,
    purpose: &str,
) -> Option<(String, String)> {
    let pk = entity_partition("auth_tokens", "TOKEN", &token_hash(raw));
    let row = store.get(&pk, "RECORD").await.ok()??;
    let expires = row
        .payload
        .get("expires_at")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let payload_purpose = row
        .payload
        .get("purpose")
        .and_then(Value::as_str)
        .unwrap_or("");
    // Wrong-purpose tokens must survive: the caller may have pasted a link
    // into the wrong form, and deleting it would burn the real one.
    if payload_purpose != purpose {
        return None;
    }
    let _ = store
        .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
        .await;
    if expires <= Utc::now().timestamp() {
        return None;
    }
    let email = row
        .payload
        .get("email")
        .and_then(Value::as_str)?
        .to_string();
    let sub = row.payload.get("sub").and_then(Value::as_str)?.to_string();
    Some((email, sub))
}

async fn send_email(state: &AppState, to: &str, subject: &str, html: &str) -> bool {
    if state.config.resend_api_key.is_empty() {
        tracing::warn!("RESEND_API_KEY not configured; email to {to} not sent");
        return false;
    }
    let response = state
        .http
        .post("https://api.resend.com/emails")
        .bearer_auth(&state.config.resend_api_key)
        .json(&json!({
            "from": state.config.email_from,
            "to": [to],
            "subject": subject,
            "html": html,
        }))
        .send()
        .await;
    match response {
        Ok(resp) if resp.status().is_success() => true,
        Ok(resp) => {
            tracing::warn!(status = %resp.status(), "email send rejected");
            false
        }
        Err(error) => {
            tracing::warn!(%error, "email send failed");
            false
        }
    }
}

fn auth_page_link(state: &AppState, path: &str, query: &str) -> String {
    format!(
        "{}{}?{}",
        state.config.app_url.trim_end_matches('/'),
        path,
        query
    )
}

async fn send_verification_email(state: &AppState, email: &str, sub: &str) -> bool {
    let raw = match store_token(&state.dynamo, "verify", email, sub, 86_400).await {
        Ok(raw) => raw,
        Err(_) => return false,
    };
    let link = auth_page_link(state, "/auth/verify", &format!("token={raw}"));
    let html = format!(
        "<p>Welcome to FitMentor. Verify your email to unlock the AI coach and community:</p><p><a href=\"{link}\">Verify your email</a></p><p>This link expires in 24 hours. If you did not create this account, ignore this email.</p>"
    );
    send_email(state, email, "Verify your FitMentor email", &html).await
}

async fn send_reset_email(state: &AppState, email: &str, sub: &str) -> bool {
    let raw = match store_token(&state.dynamo, "reset", email, sub, 3600).await {
        Ok(raw) => raw,
        Err(_) => return false,
    };
    let link = auth_page_link(state, "/auth/reset", &format!("token={raw}"));
    let html = format!(
        "<p>We received a request to reset your FitMentor password:</p><p><a href=\"{link}\">Reset your password</a></p><p>This link expires in 1 hour. If you did not request this, ignore this email — your password stays the same.</p>"
    );
    send_email(state, email, "Reset your FitMentor password", &html).await
}

/// Google accounts are verified by definition (Google proved the email);
/// only `email:` accounts can be unverified. Legacy rows may lack the field.
pub(crate) fn effective_email_verified(user: &UserRow) -> bool {
    if user.cf_access_sub.starts_with("email:") {
        user.email_verified.unwrap_or(false)
    } else {
        true
    }
}

/// Reason string when an `email:` account still needs verification, else
/// None. Fails open on storage errors / missing rows (same philosophy as
/// the ban check: a transient error must not lock everyone out).
pub(crate) async fn email_verification_block(
    store: &crate::dynamo::DynamoStore,
    sub: &str,
) -> Option<String> {
    if !sub.starts_with("email:") {
        return None;
    }
    match dynamo_user::find_user(store, sub).await {
        Ok(Some((user, _))) if !effective_email_verified(&user) => Some(
            "Verify your email first — check your inbox for the FitMentor verification link."
                .to_string(),
        ),
        _ => None,
    }
}

fn email_auth_response(token: &str, user: &UserRow) -> Value {
    json!({
        "token": token,
        "user": {
            "id": user.id,
            "sub": user.cf_access_sub,
            "email": user.email,
            "name": user.name.clone().unwrap_or_default(),
            "emailVerified": effective_email_verified(user),
        }
    })
}

/// POST /v1/auth/email/signup
pub async fn email_signup(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: EmailSignupRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let email = normalize_email(&request.email);
    if !valid_email(&email) {
        return Err(ApiError::BadRequest("Invalid email address".into()));
    }
    if !valid_password(&request.password) {
        return Err(ApiError::BadRequest(
            "Password must be at least 10 characters".into(),
        ));
    }
    let flags = crate::handlers::admin::flags_value(&state.dynamo).await;
    if flags.get("signupsEnabled").and_then(Value::as_bool) == Some(false) {
        return Err(ApiError::BadRequest(
            "Sign-ups are temporarily disabled".into(),
        ));
    }
    if dynamo_user::find_user_by_email(&state.dynamo, &email)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .is_some()
    {
        return Err(ApiError::BadRequest(
            "An account with this email already exists. Sign in with Google, or sign in and set a password in Settings.".into(),
        ));
    }
    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(80).collect::<String>());
    let sub = format!("email:{email}");
    let user = dynamo_user::upsert_user(&state.dynamo, &sub, &email, name.as_deref())
        .await
        .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    let hash = hash_password_value(&request.password)?;
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[
            ("password_hash".to_string(), json!(hash)),
            ("email_verified".to_string(), json!(false)),
        ],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    let _ = send_verification_email(&state, &email, &sub).await;
    let token = auth::issue_token(&state.config, &sub, &email)?;
    Ok(Json(email_auth_response(&token, &user)))
}

/// POST /v1/auth/email/login
pub async fn email_login(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: EmailLoginRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let email = normalize_email(&request.email);
    let generic = || ApiError::BadRequest("Invalid email or password".into());
    if !valid_email(&email) {
        dummy_hash_work(&request.password);
        return Err(generic());
    }
    if attempt_count(&state.dynamo, &email).await >= 10 {
        return Err(ApiError::BadRequest(
            "Too many attempts. Try again in an hour.".into(),
        ));
    }
    let found = dynamo_user::find_user_by_email(&state.dynamo, &email)
        .await
        .ok()
        .flatten();
    let verified = match &found {
        Some(user) => user
            .password_hash
            .as_deref()
            .is_some_and(|hash| verify_password_value(&request.password, hash)),
        None => false,
    };
    if !verified {
        if found.is_none() {
            dummy_hash_work(&request.password);
        }
        bump_attempts(&state.dynamo, &email).await;
        return Err(generic());
    }
    let user = found.expect("verified implies user exists");
    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
    clear_attempts(&state.dynamo, &email).await;
    let token = auth::issue_token(&state.config, &user.cf_access_sub, &email)?;
    Ok(Json(email_auth_response(&token, &user)))
}

/// POST /v1/auth/email/verify — consume a verification token.
pub async fn email_verify(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: TokenRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let Some((email, _sub)) = take_token(&state.dynamo, &request.token, "verify").await else {
        return Err(ApiError::BadRequest(
            "This verification link is invalid or expired".into(),
        ));
    };
    let Some(user) = dynamo_user::find_user_by_email(&state.dynamo, &email)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
    else {
        return Err(ApiError::BadRequest(
            "This verification link is invalid or expired".into(),
        ));
    };
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[("email_verified".to_string(), json!(true))],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    let token = auth::issue_token(&state.config, &user.cf_access_sub, &email)?;
    Ok(Json(json!({
        "ok": true,
        "token": token,
        "email": email,
        "sub": user.cf_access_sub,
        "name": user.name,
    })))
}

/// POST /v1/auth/email/resend-verification — signed-in resend.
pub async fn email_resend_verification(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let Some(user) =
        dynamo_user::find_user_by_email(&state.dynamo, &normalize_email(&auth_user.email))
            .await
            .map_err(|_| ApiError::Internal("account lookup failed".into()))?
    else {
        return Ok(Json(json!({ "ok": true })));
    };
    if effective_email_verified(&user) {
        return Ok(Json(json!({ "ok": true, "alreadyVerified": true })));
    }
    let key = format!("verify:{}", user.email);
    if attempt_count(&state.dynamo, &key).await >= 5 {
        return Err(ApiError::BadRequest(
            "Too many emails requested. Try again later.".into(),
        ));
    }
    bump_attempts(&state.dynamo, &key).await;
    let _ = send_verification_email(&state, &user.email, &user.cf_access_sub).await;
    Ok(Json(json!({ "ok": true })))
}

/// POST /v1/auth/email/request-reset — always generic 200 (no enumeration).
pub async fn email_request_reset(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let email = normalize_email(parsed.get("email").and_then(Value::as_str).unwrap_or(""));
    if valid_email(&email) {
        if let Ok(Some(user)) = dynamo_user::find_user_by_email(&state.dynamo, &email).await {
            let key = format!("reset:{email}");
            if attempt_count(&state.dynamo, &key).await < 5 {
                bump_attempts(&state.dynamo, &key).await;
                let _ = send_reset_email(&state, &email, &user.cf_access_sub).await;
            }
        }
    }
    Ok(Json(json!({ "ok": true })))
}

/// POST /v1/auth/email/reset — consume a reset token and set the password.
pub async fn email_reset(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: ResetPasswordRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    if !valid_password(&request.new_password) {
        return Err(ApiError::BadRequest(
            "Password must be at least 10 characters".into(),
        ));
    }
    let Some((email, _sub)) = take_token(&state.dynamo, &request.token, "reset").await else {
        return Err(ApiError::BadRequest(
            "This reset link is invalid or expired".into(),
        ));
    };
    let Some(user) = dynamo_user::find_user_by_email(&state.dynamo, &email)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
    else {
        return Err(ApiError::BadRequest(
            "This reset link is invalid or expired".into(),
        ));
    };
    let hash = hash_password_value(&request.new_password)?;
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[
            ("password_hash".to_string(), json!(hash)),
            ("email_verified".to_string(), json!(true)),
        ],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(Json(json!({ "ok": true })))
}

/// PUT /v1/user/password — set/change password for the signed-in user.
pub async fn set_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let request: SetPasswordRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    if !valid_password(&request.new_password) {
        return Err(ApiError::BadRequest(
            "Password must be at least 10 characters".into(),
        ));
    }
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    if let Some(existing) = &user.password_hash {
        let current = request.current_password.as_deref().unwrap_or("");
        if !verify_password_value(current, existing) {
            return Err(ApiError::BadRequest("Current password is incorrect".into()));
        }
    }
    let hash = hash_password_value(&request.new_password)?;
    dynamo_user::set_password_hash(&state.dynamo, &user.id, &hash)
        .await
        .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(Json(json!({ "ok": true })))
}

/// GET /v1/me/ban-status — for the suspended-account screen.
pub async fn ban_status(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    match dynamo_user::find_user(&state.dynamo, &auth_user.user_id).await {
        Ok(Some((_, row))) => Ok(Json(json!({
            "banned": row.payload.get("banned").and_then(Value::as_bool).unwrap_or(false),
            "reason": row.payload.get("banned_reason").and_then(Value::as_str).unwrap_or(""),
        }))),
        _ => Ok(Json(json!({ "banned": false, "reason": "" }))),
    }
}

/// POST /v1/me/appeal — banned users request a review (admin queue).
pub async fn appeal(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let message = parsed
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(500)
        .collect::<String>();
    if message.is_empty() {
        return Err(ApiError::BadRequest("Write a short message first".into()));
    }
    let id = Uuid::new_v4().to_string();
    state
        .dynamo
        .put(
            &crate::dynamo::table_partition("admin_appeals"),
            &crate::dynamo::DynamoStore::key_for_id(&id),
            &json!({
                "id": id,
                "user_sub": auth_user.user_id,
                "email": auth_user.email,
                "message": message,
                "status": "open",
                "created_at": crate::db::now_text(),
            }),
            None,
        )
        .await
        .map_err(|_| ApiError::Internal("appeal storage failed".into()))?;
    Ok(Json(json!({ "ok": true, "id": id })))
}

/// POST /v1/me/attribution — store signup source/referral once.
pub async fn attribution(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let clean = |name: &str| -> Option<String> {
        parsed
            .get(name)
            .and_then(Value::as_str)
            .map(|v| v.trim().chars().take(80).collect::<String>())
            .filter(|v| !v.is_empty())
    };
    let Some((user, row)) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
    else {
        return Err(ApiError::Unauthorized);
    };
    let mut changes: Vec<(String, Value)> = Vec::new();
    if row.payload.get("signup_source").is_none() {
        if let Some(source) = clean("source") {
            changes.push(("signup_source".to_string(), json!(source)));
        }
    }
    let mut granted = false;
    if row.payload.get("signup_ref").is_none() {
        if let Some(ref_code) = clean("refCode") {
            changes.push(("signup_ref".to_string(), json!(ref_code)));
            // Referral bonus: first 12 chars of the referrer's internal id.
            if let Ok(users) = state
                .dynamo
                .query(&crate::dynamo::table_partition("users"))
                .await
            {
                if let Some(referrer) = users.iter().find(|r| {
                    r.payload
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|id| id.starts_with(&ref_code))
                }) {
                    let referrer_sub = referrer
                        .payload
                        .get("cf_access_sub")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if !referrer_sub.is_empty() && referrer_sub != auth_user.user_id {
                        crate::handlers::quota::grant_quota_reduction(
                            &state.dynamo,
                            &referrer_sub,
                            20,
                        )
                        .await;
                        granted = true;
                    }
                }
            }
            changes.push(("signup_ref_granted".to_string(), json!(granted)));
        }
    }
    if !changes.is_empty() {
        let _ = dynamo_user::set_user_fields(&state.dynamo, &user.id, &changes).await;
    }
    Ok(Json(json!({ "ok": true, "granted": granted })))
}

/// POST /v1/analytics/landing-visit — API-key only visit counter.
pub async fn landing_visit(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    crate::auth::require_api_key(&headers, &state.config)?;
    let day = Utc::now().format("%Y-%m-%d").to_string();
    crate::handlers::quota::bump_counter(
        &state.dynamo,
        &crate::dynamo::entity_partition("analytics_day", "DAY", &day),
        "visits",
        Utc::now().timestamp() + 90 * 86_400,
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

/// POST /v1/auth/google
pub async fn google(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: GoogleLoginRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    if request.id_token.is_empty() {
        return Err(ApiError::BadRequest("missing id_token".into()));
    }
    if state.config.google_client_ids.is_empty() {
        return Err(ApiError::BadRequest(
            "Google auth is not configured. Set GOOGLE_CLIENT_IDS.".into(),
        ));
    }

    let identity = verify_google_id_token(&state, &request.id_token).await?;
    let (token, user) = issue_for_identity(&state, &identity).await?;

    Ok(Json(json!({
        "token": token,
        "user": {
            "id": user.id,
            "sub": format!("google:{}", identity.sub),
            "email": identity.email,
            "name": identity.name,
        }
    })))
}

/// POST /v1/auth/google/device
///
/// The device flow needs the OAuth client secret on the token poll, so the
/// app sends the device code here instead of calling Google directly.
pub async fn google_device(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: DevicePollRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    if request.device_code.is_empty() {
        return Err(ApiError::BadRequest("missing device_code".into()));
    }

    let Some(client_id) = state.config.google_client_ids.first() else {
        return Err(ApiError::BadRequest(
            "Google auth is not configured. Set GOOGLE_CLIENT_IDS.".into(),
        ));
    };
    if state.config.google_client_secret.is_empty() {
        return Err(ApiError::BadRequest(
            "Google auth is not configured. Set GOOGLE_CLIENT_SECRET.".into(),
        ));
    }

    let response = state
        .http
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", state.config.google_client_secret.as_str()),
            ("device_code", request.device_code.as_str()),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await
        .map_err(|error| ApiError::Internal(format!("Google device poll failed: {error}")))?;

    let status = response.status();
    let value: Value = response.json().await.unwrap_or_else(|_| json!({}));

    if status.is_success() {
        let id_token = value
            .get("id_token")
            .and_then(Value::as_str)
            .ok_or(ApiError::Unauthorized)?;
        let identity = verify_google_id_token(&state, id_token).await?;
        let (token, user) = issue_for_identity(&state, &identity).await?;
        return Ok(Json(json!({
            "status": "ok",
            "token": token,
            "user": {
                "id": user.id,
                "sub": format!("google:{}", identity.sub),
                "email": identity.email,
                "name": identity.name,
            }
        })));
    }

    let error = value.get("error").and_then(Value::as_str).unwrap_or("");
    if error == "authorization_pending" || error == "slow_down" {
        return Ok(Json(json!({ "status": "pending" })));
    }

    Err(ApiError::Unauthorized)
}

/// POST /v1/auth/me — validates a mobile token and returns its user.
pub async fn me(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let user = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .map(|(user, _)| user);
    match user {
        Some(user) => Ok(Json(json!({
            "user": {
                "id": user.id,
                "sub": user.cf_access_sub,
                "email": user.email,
                "name": user.name,
                "emailVerified": effective_email_verified(&user),
            }
        }))),
        None => Err(ApiError::Unauthorized),
    }
}

// ── Browser redirect + poll flow ───────────────────────────────────

#[derive(Deserialize)]
struct StartRequest {
    state: Option<String>,
}

#[derive(Deserialize)]
struct PollRequest {
    state: String,
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Deserialize)]
struct AuthStateRow {
    status: String,
    token: Option<String>,
    user_json: Option<String>,
    error: Option<String>,
    expires_at: i64,
}

fn auth_state_error() -> ApiError {
    ApiError::Internal("OAuth state storage failed".into())
}

fn auth_state_pk(id: &str) -> String {
    entity_partition("google_auth_states", "STATE", id)
}

async fn get_auth_state(state: &AppState, id: &str) -> Result<Option<AuthStateRow>, ApiError> {
    let row = state
        .dynamo
        .get(
            &auth_state_pk(id),
            &crate::dynamo::DynamoStore::key_for_id(id),
        )
        .await
        .map_err(|_| auth_state_error())?;
    row.map(|row| serde_json::from_value(row.payload).map_err(|_| auth_state_error()))
        .transpose()
}

async fn insert_auth_state(state: &AppState, id: &str, expires_at: i64) -> Result<(), ApiError> {
    let store = &state.dynamo;
    let key = crate::dynamo::DynamoStore::key_for_id(id);
    let partition = auth_state_pk(id);
    for _ in 0..4 {
        let old = store
            .get(&partition, &key)
            .await
            .map_err(|_| auth_state_error())?;
        let payload = json!({
            "state": id,
            "status": "pending",
            "token": null,
            "user_json": null,
            "error": null,
            "created_at": crate::db::now_text(),
            "expires_at": expires_at,
        });
        if store
            .put_with_ttl(
                &partition,
                &key,
                &payload,
                old.as_ref().map(|row| row.raw_payload.as_str()),
                Some(expires_at),
            )
            .await
            .is_ok()
        {
            return Ok(());
        }
    }
    Err(auth_state_error())
}

async fn update_auth_state(
    state: &AppState,
    id: &str,
    status: &str,
    token: Option<&str>,
    user_json: Option<&str>,
    error: Option<&str>,
) -> Result<(), ApiError> {
    let store = &state.dynamo;
    let key = crate::dynamo::DynamoStore::key_for_id(id);
    let partition = auth_state_pk(id);
    for _ in 0..4 {
        let Some(old) = store
            .get(&partition, &key)
            .await
            .map_err(|_| auth_state_error())?
        else {
            return Err(auth_state_error());
        };
        let mut payload = old.payload;
        payload["status"] = json!(status);
        payload["token"] = json!(token);
        payload["user_json"] = json!(user_json);
        payload["error"] = json!(error);
        let expires_at = payload.get("expires_at").and_then(Value::as_i64);
        if store
            .put_with_ttl(
                &partition,
                &key,
                &payload,
                Some(&old.raw_payload),
                expires_at,
            )
            .await
            .is_ok()
        {
            return Ok(());
        }
    }
    Err(auth_state_error())
}

async fn delete_auth_state(state: &AppState, id: &str) -> Result<(), ApiError> {
    let store = &state.dynamo;
    let key = crate::dynamo::DynamoStore::key_for_id(id);
    let partition = auth_state_pk(id);
    let Some(old) = store
        .get(&partition, &key)
        .await
        .map_err(|_| auth_state_error())?
    else {
        return Ok(());
    };
    store
        .delete_if_unchanged(&partition, &key, &old.raw_payload)
        .await
        .map_err(|_| auth_state_error())
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn auth_page(title: &str, message: &str, success: bool) -> Html<String> {
    let accent = if success { "#34d399" } else { "#f87171" };
    let title = html_escape(title);
    let message = html_escape(message);
    Html(format!(
        r#"<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
  body {{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#070b10; color:#f8fafc; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; }}
  main {{ max-width:420px; padding:32px; text-align:center; }}
  h1 {{ font-size:24px; margin:0 0 12px; color:{accent}; }}
  p {{ color:#94a3b8; line-height:1.6; margin:0; }}
</style>
</head>
<body><main><h1>{title}</h1><p>{message}</p></main></body>
</html>"#
    ))
}

/// POST /v1/auth/google/start — app starts a browser login.
pub async fn google_start(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: StartRequest =
        serde_json::from_slice(&body).unwrap_or(StartRequest { state: None });
    let state_id = request
        .state
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    if state_id.len() > 160 {
        return Err(ApiError::BadRequest("state is too long".into()));
    }
    if state.config.google_web_client_id.is_empty()
        || state.config.google_web_client_secret.is_empty()
    {
        return Err(ApiError::BadRequest(
            "Google web auth is not configured. Set GOOGLE_WEB_CLIENT_ID and GOOGLE_WEB_CLIENT_SECRET."
                .into(),
        ));
    }

    let expires_at = Utc::now().timestamp() + 600;
    insert_auth_state(&state, &state_id, expires_at).await?;

    let mut auth_url = reqwest::Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &state.config.google_web_client_id)
        .append_pair("redirect_uri", &state.config.google_web_redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("state", &state_id)
        .append_pair("access_type", "online")
        .append_pair("prompt", "select_account");

    Ok(Json(json!({
        "state": state_id,
        "auth_url": auth_url.to_string(),
    })))
}

/// GET /v1/auth/google/callback — browser returns here with the code.
pub async fn google_callback(
    State(state): State<AppState>,
    Query(query): Query<CallbackQuery>,
) -> (StatusCode, Html<String>) {
    let Some(state_id) = query.state.filter(|value| !value.is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            auth_page("Sign-in failed", "Missing OAuth state.", false),
        );
    };

    if let Some(error) = query.error {
        let _ = update_auth_state(&state, &state_id, "error", None, None, Some(&error)).await;
        return (
            StatusCode::OK,
            auth_page(
                "Sign-in cancelled",
                "You can close this tab and return to FitMentor.",
                false,
            ),
        );
    }

    let Some(code) = query.code.filter(|value| !value.is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            auth_page("Sign-in failed", "Missing authorization code.", false),
        );
    };

    let row = get_auth_state(&state, &state_id).await;

    let Ok(Some(row)) = row else {
        return (
            StatusCode::BAD_REQUEST,
            auth_page(
                "Sign-in expired",
                "This sign-in link is no longer valid. Return to FitMentor and try again.",
                false,
            ),
        );
    };
    if row.expires_at < Utc::now().timestamp() {
        let _ = delete_auth_state(&state, &state_id).await;
        return (
            StatusCode::BAD_REQUEST,
            auth_page(
                "Sign-in expired",
                "This sign-in link expired. Return to FitMentor and try again.",
                false,
            ),
        );
    }

    let response = state
        .http
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("code", code.as_str()),
            ("client_id", state.config.google_web_client_id.as_str()),
            (
                "client_secret",
                state.config.google_web_client_secret.as_str(),
            ),
            (
                "redirect_uri",
                state.config.google_web_redirect_uri.as_str(),
            ),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await;

    let value: Value = match response {
        Ok(response) => {
            let status = response.status();
            let value: Value = response.json().await.unwrap_or_else(|_| json!({}));
            if !status.is_success() {
                let message = value
                    .get("error_description")
                    .or_else(|| value.get("error"))
                    .and_then(Value::as_str)
                    .unwrap_or("Google rejected the authorization code.");
                let _ =
                    update_auth_state(&state, &state_id, "error", None, None, Some(message)).await;
                return (
                    StatusCode::BAD_REQUEST,
                    auth_page("Sign-in failed", message, false),
                );
            }
            value
        }
        Err(error) => {
            let message = format!("Could not reach Google: {error}");
            let _ = update_auth_state(&state, &state_id, "error", None, None, Some(&message)).await;
            return (
                StatusCode::BAD_REQUEST,
                auth_page("Sign-in failed", &message, false),
            );
        }
    };

    let Some(id_token) = value.get("id_token").and_then(Value::as_str) else {
        return (
            StatusCode::UNAUTHORIZED,
            auth_page(
                "Sign-in failed",
                "Google did not return an ID token.",
                false,
            ),
        );
    };

    let identity = match verify_google_id_token(&state, id_token).await {
        Ok(identity) => identity,
        Err(_) => {
            return (
                StatusCode::UNAUTHORIZED,
                auth_page("Sign-in failed", "Google token verification failed.", false),
            )
        }
    };
    let (token, user) = match issue_for_identity(&state, &identity).await {
        Ok(result) => result,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                auth_page(
                    "Sign-in failed",
                    "Could not create your FitMentor session.",
                    false,
                ),
            )
        }
    };
    let user_json = json!({
        "id": user.id,
        "sub": format!("google:{}", identity.sub),
        "email": identity.email,
        "name": identity.name,
    });

    if update_auth_state(
        &state,
        &state_id,
        "ok",
        Some(&token),
        Some(&user_json.to_string()),
        None,
    )
    .await
    .is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            auth_page("Sign-in failed", "Could not complete your session.", false),
        );
    }

    (
        StatusCode::OK,
        auth_page(
            "You're signed in",
            "You can close this tab and return to FitMentor.",
            true,
        ),
    )
}

/// POST /v1/auth/google/poll — app checks whether the browser finished.
pub async fn google_poll(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: PollRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let row = get_auth_state(&state, &request.state).await?;

    let Some(row) = row else {
        return Ok(Json(json!({ "status": "expired" })));
    };
    if row.expires_at < Utc::now().timestamp() {
        let _ = delete_auth_state(&state, &request.state).await;
        return Ok(Json(json!({ "status": "expired" })));
    }

    match row.status.as_str() {
        "ok" => {
            let user: Value = row
                .user_json
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or_else(|| json!({}));
            let token = row.token.unwrap_or_default();
            delete_auth_state(&state, &request.state).await?;
            Ok(Json(json!({
                "status": "ok",
                "token": token,
                "user": user,
            })))
        }
        "error" => Ok(Json(json!({
            "status": "error",
            "message": row.error.unwrap_or_else(|| "Sign-in failed".to_string()),
        }))),
        _ => Ok(Json(json!({ "status": "pending" }))),
    }
}
