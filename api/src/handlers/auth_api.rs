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

pub(crate) fn verify_password_value(password: &str, stored: &str) -> bool {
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

pub(crate) async fn attempt_count(store: &crate::dynamo::DynamoStore, email: &str) -> i64 {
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

pub(crate) async fn bump_attempts(store: &crate::dynamo::DynamoStore, email: &str) {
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

pub(crate) async fn clear_attempts(store: &crate::dynamo::DynamoStore, email: &str) {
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
    if user.totp_enabled == Some(true) && user.totp_secret_enc.is_some() {
        let challenge = auth::issue_token_with_ttl(
            &state.config,
            &format!("totp:{}", user.cf_access_sub),
            &email,
            300,
        )?;
        return Ok(Json(
            json!({ "requiresTotp": true, "challenge": challenge }),
        ));
    }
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

// ── TOTP 2FA (shared by user login challenges and the admin unlock) ───────

const B32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub(crate) fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    for chunk in data.chunks(5) {
        let mut buf = [0u8; 5];
        buf[..chunk.len()].copy_from_slice(chunk);
        let n = u64::from_be_bytes([0, 0, 0, buf[0], buf[1], buf[2], buf[3], buf[4]]);
        for i in (0..8).rev() {
            out.push(B32_ALPHABET[((n >> (i * 5)) & 31) as usize] as char);
        }
        // trim padding chars beyond this chunk's real length
        let keep = match chunk.len() {
            1 => 2,
            2 => 4,
            3 => 5,
            4 => 7,
            _ => 8,
        };
        out.truncate(out.len() - (8 - keep));
    }
    out
}

pub(crate) fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let cleaned: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '=' && *c != '-')
        .collect::<String>()
        .to_uppercase();
    let mut out = Vec::new();
    for chunk in cleaned.as_bytes().chunks(8) {
        let mut n: u64 = 0;
        for (i, &b) in chunk.iter().enumerate() {
            let v = B32_ALPHABET.iter().position(|&a| a == b)? as u64;
            n |= v << (35 - i * 5);
        }
        let bytes = n.to_be_bytes();
        let keep = match chunk.len() {
            2 => 1,
            4 => 2,
            5 => 3,
            7 => 4,
            8 => 5,
            _ => return None,
        };
        out.extend_from_slice(&bytes[3..3 + keep]);
    }
    Some(out)
}

fn totp_code(secret: &[u8], counter: i64) -> String {
    use hmac::{Hmac, Mac};
    use sha1::Sha1;
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("hmac accepts any key");
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[19] & 0x0f) as usize;
    let value = ((u32::from(digest[offset]) & 0x7f) << 24)
        | ((u32::from(digest[offset + 1])) << 16)
        | ((u32::from(digest[offset + 2])) << 8)
        | u32::from(digest[offset + 3]);
    format!("{:06}", value % 1_000_000)
}

/// Returns the matched timestep counter (window ±1) on success.
pub(crate) fn totp_verify(secret_b32: &str, code: &str, now_secs: i64) -> Option<i64> {
    let secret = base32_decode(secret_b32)?;
    let code = code.trim().replace(' ', "");
    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let base = now_secs.div_euclid(30);
    for delta in [-1i64, 0, 1] {
        let counter = base + delta;
        if totp_code(&secret, counter) == code {
            return Some(counter);
        }
    }
    None
}

/// One-time use per (key, counter): first write wins, replays are rejected.
pub(crate) async fn totp_consume(
    store: &crate::dynamo::DynamoStore,
    key_id: &str,
    counter: i64,
) -> bool {
    let pk = entity_partition(
        "totp_used",
        "CODE",
        &token_hash(&format!("{key_id}:{counter}")),
    );
    let expires = Utc::now().timestamp() + 180;
    store
        .put_with_ttl(
            &pk,
            "RECORD",
            &json!({ "key": key_id, "counter": counter, "expires_at": expires }),
            None,
            Some(expires),
        )
        .await
        .is_ok()
}

fn totp_encrypt(config: &crate::config::Config, plaintext: &str) -> Result<String, ApiError> {
    use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
    use base64::Engine as _;
    use sha2::{Digest, Sha256};
    if config.jwt_secret.is_empty() {
        return Err(ApiError::Internal("JWT_SECRET is not configured".into()));
    }
    let key = Sha256::digest(config.jwt_secret.as_bytes());
    let cipher = Aes256Gcm::new_from_slice(&key).expect("32-byte key");
    let mut nonce_bytes = [0u8; 12];
    nonce_bytes.copy_from_slice(&Uuid::new_v4().into_bytes()[..12]);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|_| ApiError::Internal("2fa encryption failed".into()))?;
    let mut combined = nonce_bytes.to_vec();
    combined.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(combined))
}

fn totp_decrypt(config: &crate::config::Config, stored: &str) -> Option<String> {
    use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
    use base64::Engine as _;
    use sha2::{Digest, Sha256};
    if config.jwt_secret.is_empty() {
        return None;
    }
    let combined = base64::engine::general_purpose::STANDARD
        .decode(stored)
        .ok()?;
    if combined.len() < 13 {
        return None;
    }
    let key = Sha256::digest(config.jwt_secret.as_bytes());
    let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&combined[..12]), &combined[12..])
        .ok()?;
    String::from_utf8(plaintext).ok()
}

#[derive(serde::Deserialize)]
struct TotpCodeRequest {
    code: Option<String>,
    #[serde(rename = "recoveryCode")]
    recovery_code: Option<String>,
}

fn random_recovery_code() -> String {
    let hex = Uuid::new_v4().simple().to_string().to_uppercase();
    format!("{}-{}", &hex[..4], &hex[4..8])
}

/// POST /v1/user/2fa/setup — generate a pending TOTP secret for the caller.
pub async fn totp_setup(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    if user.totp_enabled == Some(true) {
        return Err(ApiError::BadRequest("2FA is already enabled".into()));
    }
    let mut secret_bytes = Uuid::new_v4().into_bytes().to_vec();
    secret_bytes.extend_from_slice(&Uuid::new_v4().into_bytes()[..4]);
    let secret = base32_encode(&secret_bytes);
    let encrypted = totp_encrypt(&state.config, &secret)?;
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[("totp_secret_enc".to_string(), json!(encrypted))],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    let otpauth = format!(
        "otpauth://totp/FitMentor:{}?secret={}&issuer=FitMentor",
        user.email, secret
    );
    Ok(Json(json!({ "secret": secret, "otpauthUrl": otpauth })))
}

/// POST /v1/user/2fa/enable — confirm with a code; returns recovery codes once.
pub async fn totp_enable(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let request: TotpCodeRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let code = request.code.as_deref().unwrap_or("");
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let encrypted = user
        .totp_secret_enc
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("Start 2FA setup first".into()))?;
    let secret = totp_decrypt(&state.config, encrypted)
        .ok_or_else(|| ApiError::Internal("2fa storage unreadable".into()))?;
    let counter = totp_verify(&secret, code, Utc::now().timestamp())
        .ok_or_else(|| ApiError::BadRequest("Invalid code".into()))?;
    if !totp_consume(&state.dynamo, &user.cf_access_sub, counter).await {
        return Err(ApiError::BadRequest(
            "Code already used — try a fresh one".into(),
        ));
    }
    let mut codes = Vec::new();
    let mut hashes = Vec::new();
    for _ in 0..10 {
        let code = random_recovery_code();
        hashes.push(hash_password_value(&code)?.to_string());
        codes.push(code);
    }
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[
            ("totp_enabled".to_string(), json!(true)),
            ("recovery_code_hashes".to_string(), json!(hashes)),
        ],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(Json(json!({ "ok": true, "recoveryCodes": codes })))
}

/// POST /v1/user/2fa/disable — confirm with a TOTP or recovery code.
pub async fn totp_disable(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let request: TotpCodeRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let encrypted = user
        .totp_secret_enc
        .as_deref()
        .ok_or_else(|| ApiError::BadRequest("2FA is not enabled".into()))?;
    let secret = totp_decrypt(&state.config, encrypted)
        .ok_or_else(|| ApiError::Internal("2fa storage unreadable".into()))?;
    let mut ok = false;
    if let Some(code) = &request.code {
        if let Some(counter) = totp_verify(&secret, code, Utc::now().timestamp()) {
            ok = totp_consume(&state.dynamo, &user.cf_access_sub, counter).await;
        }
    }
    if !ok {
        if let Some(recovery) = &request.recovery_code {
            if let Some(hashes) = &user.recovery_code_hashes {
                if hashes
                    .iter()
                    .any(|h| verify_password_value(recovery.trim(), h))
                {
                    ok = true;
                }
            }
        }
    }
    if !ok {
        return Err(ApiError::BadRequest("Invalid code".into()));
    }
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[
            ("totp_enabled".to_string(), json!(false)),
            ("totp_secret_enc".to_string(), Value::Null),
            ("recovery_code_hashes".to_string(), Value::Null),
        ],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(serde::Deserialize)]
struct TotpLoginRequest {
    code: Option<String>,
    #[serde(rename = "recoveryCode")]
    recovery_code: Option<String>,
    challenge: String,
}

/// POST /v1/auth/email/verify-totp — second factor after email password.
pub async fn totp_login_verify(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: TotpLoginRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let invalid = || ApiError::BadRequest("Invalid code".into());
    let subject =
        auth::verify_token_subject(&state.config, &request.challenge).ok_or_else(invalid)?;
    let sub = subject
        .strip_prefix("totp:")
        .ok_or_else(invalid)?
        .to_string();
    let (mut user, _) = dynamo_user::find_user(&state.dynamo, &sub)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or_else(invalid)?;
    if user.totp_enabled != Some(true) {
        return Err(invalid());
    }
    let mut ok = false;
    if let Some(recovery) = &request.recovery_code {
        if let Some(hashes) = &user.recovery_code_hashes {
            if let Some(pos) = hashes
                .iter()
                .position(|h| verify_password_value(recovery.trim(), h))
            {
                let mut remaining = hashes.clone();
                remaining.remove(pos);
                dynamo_user::set_user_fields(
                    &state.dynamo,
                    &user.id,
                    &[("recovery_code_hashes".to_string(), json!(remaining))],
                )
                .await
                .map_err(|_| ApiError::Internal("account storage failed".into()))?;
                ok = true;
            }
        }
    } else if let Some(code) = &request.code {
        let encrypted = user.totp_secret_enc.as_deref().ok_or_else(invalid)?;
        let secret = totp_decrypt(&state.config, encrypted).ok_or_else(invalid)?;
        if let Some(counter) = totp_verify(&secret, code, Utc::now().timestamp()) {
            ok = totp_consume(&state.dynamo, &sub, counter).await;
        }
    }
    if !ok {
        return Err(invalid());
    }
    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
    clear_attempts(&state.dynamo, &normalize_email(&user.email)).await;
    let token = auth::issue_token(&state.config, &user.cf_access_sub, &user.email)?;
    user.totp_enabled = Some(true);
    Ok(Json(email_auth_response(&token, &user)))
}

// ── Passkeys (WebAuthn) ────────────────────────────────────────────────────

fn webauthn_instance(state: &AppState) -> Result<webauthn_rs::Webauthn, ApiError> {
    use webauthn_rs::prelude::*;
    let origin = Url::parse(state.config.app_url.trim_end_matches('/'))
        .map_err(|_| ApiError::Internal("invalid APP_URL".into()))?;
    let rp_id = origin
        .host_str()
        .unwrap_or("app.fitmentor.gt.tc")
        .to_string();
    WebauthnBuilder::new(&rp_id, &origin)
        .map_err(|_| ApiError::Internal("webauthn not configured".into()))?
        .build()
        .map_err(|_| ApiError::Internal("webauthn not configured".into()))
}

fn passkey_user_uuid(user: &UserRow) -> Uuid {
    Uuid::parse_str(&user.id).unwrap_or_else(|_| Uuid::new_v4())
}

fn stored_passkeys(user: &UserRow) -> Vec<crate::models::StoredPasskey> {
    user.passkeys.clone().unwrap_or_default()
}

fn passkey_meta(list: &[crate::models::StoredPasskey]) -> Vec<Value> {
    list.iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "created_at": p.created_at,
                "last_used_at": p.last_used_at,
            })
        })
        .collect()
}

async fn store_webauthn_state(
    state: &AppState,
    purpose: &str,
    user_sub: &str,
    state_json: Value,
) -> Result<String, ApiError> {
    let pending_id = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let expires = Utc::now().timestamp() + 300;
    state
        .dynamo
        .put_with_ttl(
            &entity_partition("webauthn_challenges", "STATE", &token_hash(&pending_id)),
            "RECORD",
            &json!({
                "purpose": purpose,
                "user_sub": user_sub,
                "state": state_json,
                "expires_at": expires,
            }),
            None,
            Some(expires),
        )
        .await
        .map_err(|_| ApiError::Internal("challenge storage failed".into()))?;
    Ok(pending_id)
}

async fn take_webauthn_state(
    state: &AppState,
    pending_id: &str,
    purpose: &str,
) -> Option<(String, Value)> {
    let pk = entity_partition("webauthn_challenges", "STATE", &token_hash(pending_id));
    let row = state.dynamo.get(&pk, "RECORD").await.ok()??;
    let expires = row
        .payload
        .get("expires_at")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let stored_purpose = row
        .payload
        .get("purpose")
        .and_then(Value::as_str)
        .unwrap_or("");
    let _ = state
        .dynamo
        .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
        .await;
    if expires <= Utc::now().timestamp() || stored_purpose != purpose {
        return None;
    }
    let user_sub = row
        .payload
        .get("user_sub")
        .and_then(Value::as_str)?
        .to_string();
    let state_json = row.payload.get("state")?.clone();
    Some((user_sub, state_json))
}

/// POST /v1/user/passkeys/register/begin — signed-in passkey enrollment.
pub async fn passkey_register_begin(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let webauthn = webauthn_instance(&state)?;
    let existing = stored_passkeys(&user);
    let exclude = if existing.is_empty() {
        None
    } else {
        Some(
            existing
                .iter()
                .map(|p| p.credential.cred_id().clone())
                .collect(),
        )
    };
    let display = user.name.clone().unwrap_or_else(|| "User".into());
    let (ccr, reg_state) = webauthn
        .start_passkey_registration(passkey_user_uuid(&user), &user.email, &display, exclude)
        .map_err(|_| ApiError::Internal("passkey registration failed".into()))?;
    let state_json =
        serde_json::to_value(&reg_state).map_err(|_| ApiError::Internal("state failed".into()))?;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let _ = parsed;
    let pending_id =
        store_webauthn_state(&state, "register", &user.cf_access_sub, state_json).await?;
    Ok(Json(json!({
        "pendingId": pending_id,
        "options": serde_json::to_value(&ccr).unwrap_or(Value::Null),
    })))
}

#[derive(serde::Deserialize)]
struct PasskeyFinishRequest {
    #[serde(rename = "pendingId")]
    pending_id: String,
    credential: Value,
}

/// POST /v1/user/passkeys/register/finish — complete enrollment.
pub async fn passkey_register_finish(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let request: PasskeyFinishRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let (user_sub, state_json) = take_webauthn_state(&state, &request.pending_id, "register")
        .await
        .ok_or_else(|| ApiError::BadRequest("Passkey setup expired — try again".into()))?;
    if user_sub != auth_user.user_id {
        return Err(ApiError::Unauthorized);
    }
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let webauthn = webauthn_instance(&state)?;
    let reg_state: webauthn_rs::prelude::PasskeyRegistration =
        serde_json::from_value(state_json)
            .map_err(|_| ApiError::BadRequest("invalid state".into()))?;
    let credential: webauthn_rs::prelude::RegisterPublicKeyCredential =
        serde_json::from_value(request.credential)
            .map_err(|_| ApiError::BadRequest("invalid credential".into()))?;
    let passkey = webauthn
        .finish_passkey_registration(&credential, &reg_state)
        .map_err(|_| ApiError::BadRequest("Passkey could not be verified".into()))?;
    let mut list = stored_passkeys(&user);
    let cred_id_str = {
        use base64::Engine as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(passkey.cred_id().as_slice())
    };
    if list.iter().any(|p| p.id == cred_id_str) {
        return Err(ApiError::BadRequest(
            "This passkey is already registered".into(),
        ));
    }
    list.push(crate::models::StoredPasskey {
        id: cred_id_str,
        name: format!("Passkey {}", crate::db::now_text().get(..10).unwrap_or("")),
        credential: passkey.clone(),
        created_at: crate::db::now_text(),
        last_used_at: None,
    });
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[("passkeys".to_string(), json!(list))],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(Json(json!({ "ok": true, "passkeys": passkey_meta(&list) })))
}

/// GET /v1/user/passkeys — list enrolled passkeys (metadata only).
pub async fn passkey_list(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    Ok(Json(
        json!({ "passkeys": passkey_meta(&stored_passkeys(&user)) }),
    ))
}

/// DELETE /v1/user/passkeys/{id} — remove one enrolled passkey.
pub async fn passkey_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let (user, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let mut list = stored_passkeys(&user);
    let before = list.len();
    list.retain(|p| p.id != id);
    if list.len() == before {
        return Err(ApiError::NotFound);
    }
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[("passkeys".to_string(), json!(list))],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(Json(json!({ "ok": true, "passkeys": passkey_meta(&list) })))
}

/// POST /v1/auth/passkey/begin — start passkey sign-in (discoverable or by email).
pub async fn passkey_login_begin(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let email = normalize_email(parsed.get("email").and_then(Value::as_str).unwrap_or(""));
    let (expected_sub, credentials) = if !email.is_empty() {
        match dynamo_user::find_user_by_email(&state.dynamo, &email).await {
            Ok(Some(user)) => {
                let creds: Vec<webauthn_rs::prelude::Passkey> = stored_passkeys(&user)
                    .into_iter()
                    .map(|p| p.credential)
                    .collect();
                (user.cf_access_sub.clone(), creds)
            }
            _ => (String::new(), Vec::new()),
        }
    } else {
        (String::new(), Vec::new())
    };
    let webauthn = webauthn_instance(&state)?;
    let (rcr, auth_state) = webauthn
        .start_passkey_authentication(&credentials)
        .map_err(|_| ApiError::Internal("passkey sign-in failed".into()))?;
    let state_json =
        serde_json::to_value(&auth_state).map_err(|_| ApiError::Internal("state failed".into()))?;
    let pending_id = store_webauthn_state(&state, "login", &expected_sub, state_json).await?;
    Ok(Json(json!({
        "pendingId": pending_id,
        "options": serde_json::to_value(&rcr).unwrap_or(Value::Null),
    })))
}

#[derive(serde::Deserialize)]
struct PasskeyLoginFinishRequest {
    #[serde(rename = "pendingId")]
    pending_id: String,
    credential: Value,
    challenge: Option<String>,
}

/// POST /v1/auth/passkey/finish — complete passkey sign-in (or second factor
/// when a totp:{sub} challenge is supplied).
pub async fn passkey_login_finish(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: PasskeyLoginFinishRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let (expected_sub, state_json) = take_webauthn_state(&state, &request.pending_id, "login")
        .await
        .ok_or_else(|| ApiError::BadRequest("Passkey sign-in expired — try again".into()))?;
    let webauthn = webauthn_instance(&state)?;
    let auth_state: webauthn_rs::prelude::PasskeyAuthentication =
        serde_json::from_value(state_json)
            .map_err(|_| ApiError::BadRequest("invalid state".into()))?;
    let credential: webauthn_rs::prelude::PublicKeyCredential =
        serde_json::from_value(request.credential)
            .map_err(|_| ApiError::BadRequest("invalid credential".into()))?;
    let result = webauthn
        .finish_passkey_authentication(&credential, &auth_state)
        .map_err(|_| ApiError::BadRequest("Passkey could not be verified".into()))?;
    let cred_id_str = {
        use base64::Engine as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(result.cred_id().as_slice())
    };

    // Resolve the owning user: expected sub if the ceremony was email-scoped,
    // otherwise scan stored passkeys for this credential id.
    let mut owner: Option<UserRow> = None;
    if !expected_sub.is_empty() {
        if let Ok(Some((user, _))) = dynamo_user::find_user(&state.dynamo, &expected_sub).await {
            if stored_passkeys(&user).iter().any(|p| p.id == cred_id_str) {
                owner = Some(user);
            }
        }
    }
    if owner.is_none() {
        let users = state
            .dynamo
            .query(&crate::dynamo::table_partition("users"))
            .await
            .map_err(|_| ApiError::Internal("account lookup failed".into()))?;
        for row in &users {
            let sub = row
                .payload
                .get("cf_access_sub")
                .and_then(Value::as_str)
                .unwrap_or("");
            if sub.is_empty() {
                continue;
            }
            if let Ok(Some((user, _))) = dynamo_user::find_user(&state.dynamo, sub).await {
                if stored_passkeys(&user).iter().any(|p| p.id == cred_id_str) {
                    owner = Some(user);
                    break;
                }
            }
        }
    }
    let mut user = owner.ok_or_else(|| ApiError::BadRequest("Passkey not recognized".into()))?;

    // Second-factor mode: the assertion must belong to the challenged user.
    if let Some(challenge) = &request.challenge {
        let subject = auth::verify_token_subject(&state.config, challenge)
            .ok_or_else(|| ApiError::BadRequest("Session expired — sign in again".into()))?;
        let challenged_sub = subject
            .strip_prefix("totp:")
            .ok_or_else(|| ApiError::BadRequest("Session expired — sign in again".into()))?;
        if challenged_sub != user.cf_access_sub {
            return Err(ApiError::BadRequest(
                "Passkey does not match this account".into(),
            ));
        }
    }

    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;

    // Persist counter + last-used.
    let mut list = stored_passkeys(&user);
    for entry in list.iter_mut() {
        if entry.id == cred_id_str {
            entry.credential.update_credential(&result);
            entry.last_used_at = Some(crate::db::now_text());
        }
    }
    let _ = dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[("passkeys".to_string(), json!(list))],
    )
    .await;
    user.passkeys = Some(list);

    let token = auth::issue_token(&state.config, &user.cf_access_sub, &user.email)?;
    Ok(Json(email_auth_response(&token, &user)))
}

#[derive(serde::Deserialize)]
struct SecondFactorStatusRequest {
    sub: String,
}

/// POST /v1/auth/second-factor/status — does this account require a second
/// factor after primary sign-in? (API-key callers only, e.g. web OAuth flow.)
pub async fn second_factor_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    auth::require_api_key(&headers, &state.config)?;
    let request: SecondFactorStatusRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let enabled = match dynamo_user::find_user(&state.dynamo, &request.sub).await {
        Ok(Some((user, _))) => user.totp_enabled == Some(true),
        _ => false,
    };
    Ok(Json(json!({ "required": enabled })))
}

/// POST /v1/auth/totp/challenge — issue a second-factor challenge for a sub.
pub async fn totp_challenge(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    auth::require_api_key(&headers, &state.config)?;
    let request: SecondFactorStatusRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let (user, _) = dynamo_user::find_user(&state.dynamo, &request.sub)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::BadRequest("unknown account".into()))?;
    if user.totp_enabled != Some(true) {
        return Ok(Json(json!({ "required": false })));
    }
    let challenge = auth::issue_token_with_ttl(
        &state.config,
        &format!("totp:{}", user.cf_access_sub),
        &user.email,
        300,
    )?;
    Ok(Json(json!({ "required": true, "challenge": challenge })))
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

    let totp_required = user.totp_enabled == Some(true) && user.totp_secret_enc.is_some();
    if update_auth_state(
        &state,
        &state_id,
        if totp_required { "totp_required" } else { "ok" },
        if totp_required { None } else { Some(&token) },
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
        "totp_required" => {
            let user: Value = row
                .user_json
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or_else(|| json!({}));
            let sub = user
                .get("sub")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let email = user
                .get("email")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            match auth::issue_token_with_ttl(&state.config, &format!("totp:{sub}"), &email, 300) {
                Ok(challenge) => {
                    let _ = delete_auth_state(&state, &request.state).await;
                    Ok(Json(
                        json!({ "status": "totp_required", "challenge": challenge }),
                    ))
                }
                Err(e) => Err(e),
            }
        }
        "error" => Ok(Json(json!({
            "status": "error",
            "message": row.error.unwrap_or_else(|| "Sign-in failed".to_string()),
        }))),
        _ => Ok(Json(json!({ "status": "pending" }))),
    }
}
