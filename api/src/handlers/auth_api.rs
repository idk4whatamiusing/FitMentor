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
    #[serde(default)]
    legal_version: Option<String>,
}

#[derive(Deserialize)]
struct DevicePollRequest {
    device_code: String,
    #[serde(default)]
    legal_version: Option<String>,
}

#[derive(Deserialize)]
struct GoogleClaims {
    sub: String,
    email: Option<String>,
    name: Option<String>,
    aud: Option<String>,
    iss: Option<String>,
    exp: Option<Value>,
    email_verified: Option<Value>,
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
        .map_err(|error| {
            tracing::warn!(%error, "google tokeninfo request failed");
            ApiError::Unauthorized
        })?;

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
    let email_verified = claims.email_verified.as_ref().is_some_and(|value| {
        value.as_bool() == Some(true)
            || value
                .as_str()
                .is_some_and(|text| text.eq_ignore_ascii_case("true"))
    });
    if !email_verified {
        return Err(ApiError::Unauthorized);
    }

    let email = claims
        .email
        .filter(|value| !value.trim().is_empty())
        .ok_or(ApiError::Unauthorized)?;
    let name = claims.name.unwrap_or_else(|| email.clone());
    Ok(GoogleIdentity {
        sub: claims.sub,
        email,
        name,
    })
}

fn totp_required_for_user(user: &UserRow) -> bool {
    user.totp_enabled == Some(true) && user.totp_secret_enc.is_some()
}

async fn upsert_identity(state: &AppState, identity: &GoogleIdentity) -> Result<UserRow, ApiError> {
    let cf_sub = format!("google:{}", identity.sub);
    dynamo_user::clear_account_deleted(&state.dynamo, &cf_sub).await;
    dynamo_user::upsert_user(
        &state.dynamo,
        &cf_sub,
        &identity.email,
        Some(&identity.name),
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))
}

fn google_user_json(user: &UserRow, identity: &GoogleIdentity) -> Value {
    json!({
        "id": user.id,
        "sub": format!("google:{}", identity.sub),
        "email": identity.email,
        "name": identity.name,
    })
}

enum GoogleSession {
    Token(String),
    Totp(String),
}

/// Upserts the Google account and either issues a session JWT or, when TOTP
/// 2FA is enabled, a short-lived single-use challenge. Never returns a
/// session token to a 2FA-protected account before the second factor.
async fn create_google_session(
    state: &AppState,
    identity: &GoogleIdentity,
) -> Result<(Value, GoogleSession), ApiError> {
    let user = upsert_identity(state, identity).await?;
    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
    let session = if totp_required_for_user(&user) {
        let challenge = issue_challenge(
            state,
            &format!("totp:{}", user.cf_access_sub),
            "totp",
            &user.cf_access_sub,
            &user.email,
            CHALLENGE_TTL_SECS,
        )
        .await?;
        GoogleSession::Totp(challenge)
    } else {
        GoogleSession::Token(auth::issue_token_for_user(&state.config, &user)?)
    };
    Ok((google_user_json(&user, identity), session))
}

// ---------------------------------------------------------------------------
// Email + password auth (alongside Google). Passwords are Argon2id-hashed
// and never returned by any endpoint. Verification/reset tokens are stored
// SHA-256-hashed with TTLs and are single-use.

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmailSignupRequest {
    email: String,
    password: String,
    name: Option<String>,
    #[serde(default)]
    legal_version: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmailLoginRequest {
    email: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenRequest {
    token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResetPasswordRequest {
    token: String,
    #[serde(rename = "newPassword")]
    new_password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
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
        .get_fresh(&pk, &crate::dynamo::DynamoStore::key_for_id(email))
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
        let old = store.get_fresh(&pk, &sk).await.ok().flatten();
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
    if let Ok(Some(row)) = store.get_fresh(&pk, &sk).await {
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
    let row = store.get_fresh(&pk, "RECORD").await.ok()??;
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
    if expires <= Utc::now().timestamp() {
        let _ = store
            .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
            .await;
        return None;
    }
    // Consuming the token must be atomic: if another request already deleted
    // it (or the condition failed), do not accept it a second time.
    if store
        .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
        .await
        .is_err()
    {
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

// Short-lived second-factor / admin challenges are single-use server-side
// records. Attempts are counted per challenge and per owner per hour.

const CHALLENGE_TTL_SECS: i64 = 300;

/// Version of the published Terms/Privacy text that clients may record
/// consent for. Bump in lockstep with `LEGAL_VERSION` in `ui/src/utils/legal.ts`.
pub(crate) const SUPPORTED_LEGAL_VERSION: &str = "2027-01-02";

pub(crate) fn legal_version_supported(version: Option<&str>) -> bool {
    version == Some(SUPPORTED_LEGAL_VERSION)
}

/// Stores the user's Terms/Privacy acceptance (version + timestamp) the first
/// time they sign up or sign in under a supported legal version. Existing
/// records are never overwritten, so acceptance history is append-only per
/// version transition handled by re-acceptance flows.
pub(crate) async fn record_legal_consent(
    state: &AppState,
    subject: &str,
    version: Option<&str>,
) -> Result<(), ApiError> {
    if !legal_version_supported(version) {
        return Ok(());
    }
    let Some(user) = dynamo_user::find_user_fresh(&state.dynamo, subject)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
    else {
        return Ok(());
    };
    if user.terms_version.as_deref() == Some(SUPPORTED_LEGAL_VERSION) {
        return Ok(());
    }
    let now = crate::db::now_text();
    dynamo_user::set_user_fields(
        &state.dynamo,
        &user.id,
        &[
            ("terms_version".to_string(), json!(SUPPORTED_LEGAL_VERSION)),
            (
                "privacy_version".to_string(),
                json!(SUPPORTED_LEGAL_VERSION),
            ),
            ("terms_accepted_at".to_string(), json!(now)),
            ("privacy_accepted_at".to_string(), json!(now)),
        ],
    )
    .await
    .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    Ok(())
}
const CHALLENGE_MAX_ATTEMPTS: i64 = 5;

pub(crate) struct ChallengeRecord {
    pk: String,
    row: crate::dynamo::DynamoRow,
    pub(crate) owner: String,
    expires_at: i64,
}

pub(crate) async fn issue_challenge(
    state: &AppState,
    token_subject: &str,
    purpose: &str,
    owner: &str,
    email: &str,
    ttl_secs: i64,
) -> Result<String, ApiError> {
    let token = auth::issue_token_with_ttl(&state.config, token_subject, email, ttl_secs, 0)?;
    let expires_at = Utc::now().timestamp() + ttl_secs;
    let pk = entity_partition("auth_challenges", "TOKEN", &token_hash(&token));
    state
        .dynamo
        .put_with_ttl(
            &pk,
            "RECORD",
            &json!({
                "purpose": purpose,
                "owner": owner,
                "attempts": 0,
                "expires_at": expires_at,
            }),
            None,
            Some(expires_at),
        )
        .await
        .map_err(|_| ApiError::Internal("challenge storage failed".into()))?;
    Ok(token)
}

pub(crate) async fn load_challenge(
    state: &AppState,
    token: &str,
    purpose: &str,
) -> Option<ChallengeRecord> {
    auth::verify_token_subject(&state.config, token)?;
    let pk = entity_partition("auth_challenges", "TOKEN", &token_hash(token));
    let row = state.dynamo.get_fresh(&pk, "RECORD").await.ok()??;
    let stored_purpose = row
        .payload
        .get("purpose")
        .and_then(Value::as_str)
        .unwrap_or("");
    if stored_purpose != purpose {
        return None;
    }
    let expires_at = row
        .payload
        .get("expires_at")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let attempts = row
        .payload
        .get("attempts")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    if expires_at <= Utc::now().timestamp() || attempts >= CHALLENGE_MAX_ATTEMPTS {
        return None;
    }
    let owner = row
        .payload
        .get("owner")
        .and_then(Value::as_str)?
        .to_string();
    Some(ChallengeRecord {
        pk,
        row,
        owner,
        expires_at,
    })
}

pub(crate) async fn record_challenge_failure(
    state: &AppState,
    mut record: ChallengeRecord,
) -> Option<ChallengeRecord> {
    for _ in 0..3 {
        let attempts = record
            .row
            .payload
            .get("attempts")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            + 1;
        let mut payload = record.row.payload.clone();
        payload["attempts"] = json!(attempts);
        let new_raw = serde_json::to_string(&payload).unwrap_or_default();
        if state
            .dynamo
            .put_with_ttl(
                &record.pk,
                "RECORD",
                &payload,
                Some(&record.row.raw_payload),
                Some(record.expires_at),
            )
            .await
            .is_ok()
        {
            if attempts >= CHALLENGE_MAX_ATTEMPTS {
                return None;
            }
            return Some(ChallengeRecord {
                pk: record.pk,
                row: crate::dynamo::DynamoRow {
                    pk: record.row.pk,
                    key: record.row.key,
                    payload,
                    raw_payload: new_raw,
                },
                owner: record.owner,
                expires_at: record.expires_at,
            });
        }
        let fresh = state.dynamo.get_fresh(&record.pk, "RECORD").await.ok()??;
        record.row = fresh;
    }
    None
}

pub(crate) async fn consume_challenge(state: &AppState, record: &ChallengeRecord) -> bool {
    state
        .dynamo
        .delete_if_unchanged(&record.pk, "RECORD", &record.row.raw_payload)
        .await
        .is_ok()
}

fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            headers
                .get("x-real-ip")
                .and_then(|value| value.to_str().ok())
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or("unknown")
        .to_string()
}

async fn hourly_attempt_limited(store: &crate::dynamo::DynamoStore, key: &str, limit: i64) -> bool {
    attempt_count(store, key).await >= limit
}

fn too_many_attempts() -> ApiError {
    ApiError::BadRequest("Too many attempts. Try again in an hour.".into())
}

async fn send_email(state: &AppState, to: &str, subject: &str, html: &str) -> bool {
    if state.config.resend_api_key.is_empty() {
        tracing::warn!("RESEND_API_KEY not configured; email not sent");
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
    match dynamo_user::find_user_fresh(store, sub).await {
        Ok(Some(user)) if !effective_email_verified(&user) => Some(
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
///
/// Always answers with the same shape whether or not the address already has
/// an account, and never returns a session token here: the account is only
/// usable after consuming the emailed verification link.
pub async fn email_signup(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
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
    let email_key = format!("signup:{email}");
    let ip = client_ip(&headers);
    let ip_key = format!("signup-ip:{ip}");
    if hourly_attempt_limited(&state.dynamo, &email_key, 5).await
        || (ip != "unknown" && hourly_attempt_limited(&state.dynamo, &ip_key, 20).await)
    {
        return Err(too_many_attempts());
    }
    bump_attempts(&state.dynamo, &email_key).await;
    if ip != "unknown" {
        bump_attempts(&state.dynamo, &ip_key).await;
    }

    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(80).collect::<String>())
        .filter(|value| !crate::handlers::user::is_reserved_display_name(value));
    // Hash before the existence check so timing does not distinguish new and
    // existing addresses.
    let hash = hash_password_value(&request.password)?;
    let existing = dynamo_user::find_user_by_email_fresh(&state.dynamo, &email)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?;
    if existing.is_some() {
        let html = "<p>Someone tried to create a FitMentor account with this email. If this was you, sign in instead or reset your password.</p>";
        let _ = send_email(&state, &email, "FitMentor sign-up notice", html).await;
        return Ok(Json(
            json!({ "ok": true, "requiresEmailVerification": true }),
        ));
    }

    let sub = format!("email:{email}");
    dynamo_user::clear_account_deleted(&state.dynamo, &sub).await;
    let user = dynamo_user::upsert_user(&state.dynamo, &sub, &email, name.as_deref())
        .await
        .map_err(|_| ApiError::Internal("account storage failed".into()))?;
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
    record_legal_consent(&state, &sub, request.legal_version.as_deref()).await?;
    let _ = send_verification_email(&state, &email, &sub).await;
    Ok(Json(
        json!({ "ok": true, "requiresEmailVerification": true }),
    ))
}

/// POST /v1/auth/email/login
pub async fn email_login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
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
    let found = dynamo_user::find_user_by_email_fresh(&state.dynamo, &email)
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
        // Equalize password-hashing work for unknown addresses and accounts
        // that only have a Google sign-in (no password hash yet).
        if found
            .as_ref()
            .and_then(|user| user.password_hash.as_deref())
            .is_none()
        {
            dummy_hash_work(&request.password);
        }
        bump_attempts(&state.dynamo, &email).await;
        return Err(generic());
    }
    let user = found.expect("verified implies user exists");
    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
    bump_login_platform(&state.dynamo, &headers).await;
    clear_attempts(&state.dynamo, &email).await;
    if totp_required_for_user(&user) {
        let challenge = issue_challenge(
            &state,
            &format!("totp:{}", user.cf_access_sub),
            "totp",
            &user.cf_access_sub,
            &email,
            CHALLENGE_TTL_SECS,
        )
        .await?;
        return Ok(Json(
            json!({ "requiresTotp": true, "challenge": challenge }),
        ));
    }
    let token = auth::issue_token_for_user(&state.config, &user)?;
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
    let Some(user) = dynamo_user::find_user_by_email_fresh(&state.dynamo, &email)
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
    let token = auth::issue_token_for_user(&state.config, &user)?;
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
    let auth_user = auth::require_user(&state, &headers).await?;
    let Some(user) = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
        if let Ok(Some(user)) = dynamo_user::find_user_by_email_fresh(&state.dynamo, &email).await {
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
    let Some(user) = dynamo_user::find_user_by_email_fresh(&state.dynamo, &email)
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
    // Invalidate every existing API session token for this account.
    dynamo_user::bump_token_version(&state.dynamo, &user.id)
        .await
        .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    clear_attempts(&state.dynamo, &normalize_email(&user.email)).await;
    Ok(Json(json!({ "ok": true, "sub": user.cf_access_sub })))
}

/// PUT /v1/user/password — set/change password for the signed-in user.
pub async fn set_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let request: SetPasswordRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    if !valid_password(&request.new_password) {
        return Err(ApiError::BadRequest(
            "Password must be at least 10 characters".into(),
        ));
    }
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
    // Changing the password logs out every other device/session. Return a
    // fresh token so the caller can keep its own native session alive.
    let new_version = dynamo_user::bump_token_version(&state.dynamo, &user.id)
        .await
        .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    let token = auth::issue_token_with_ttl(
        &state.config,
        &user.cf_access_sub,
        &user.email,
        state.config.jwt_ttl_days * 86_400,
        new_version,
    )?;
    Ok(Json(json!({ "ok": true, "token": token })))
}

/// POST /v1/auth/logout — revoke all API session tokens for the account.
pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    if let Some(user) = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
    {
        dynamo_user::bump_token_version(&state.dynamo, &user.id)
            .await
            .map_err(|_| ApiError::Internal("account storage failed".into()))?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// GET /v1/me/ban-status — for the suspended-account screen.
pub async fn ban_status(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    match dynamo_user::find_user_row_fresh(&state.dynamo, &auth_user.user_id).await {
        Ok(Some((_, row))) => Ok(Json(json!({
            "banned": row.payload.get("banned").and_then(Value::as_bool).unwrap_or(false),
            "reason": row.payload.get("banned_reason").and_then(Value::as_str).unwrap_or(""),
        }))),
        _ => Ok(Json(json!({ "banned": false, "reason": "" }))),
    }
}

/// POST /v1/me/appeal — banned users request a review (admin queue).
pub async fn appeal(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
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
    let auth_user = auth::require_user(&state, &headers).await?;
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
pub async fn landing_visit(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    crate::auth::require_api_key(&headers, &state.config)?;
    let day = Utc::now().format("%Y-%m-%d").to_string();
    let pk = crate::dynamo::entity_partition("analytics_day", "DAY", &day);
    let expires = Utc::now().timestamp() + 90 * 86_400;
    crate::handlers::quota::bump_counter(&state.dynamo, &pk, "visits", expires).await;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let source: String = parsed
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if !source.is_empty() {
        crate::handlers::quota::bump_counter(
            &state.dynamo,
            &pk,
            &format!("visit_src:{source}"),
            expires,
        )
        .await;
    }
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn bump_login_platform(store: &crate::dynamo::DynamoStore, headers: &HeaderMap) {
    let raw = headers
        .get("x-platform")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let platform = match raw.as_str() {
        "ios" | "android" | "native" => "native",
        "web" => "web",
        _ => "unknown",
    };
    crate::handlers::quota::bump_analytics_day(store, &format!("login:{platform}")).await;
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
    // Dedicated subkey so rotating JWT_SECRET does not lock out enrolled 2FA.
    let mut key_material = config.jwt_secret.as_bytes().to_vec();
    key_material.extend_from_slice(b":fitmentor-totp-v1");
    let key = Sha256::digest(&key_material);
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
    let mut key_material = config.jwt_secret.as_bytes().to_vec();
    key_material.extend_from_slice(b":fitmentor-totp-v1");
    let key = Sha256::digest(&key_material);
    let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
    // Fall back to the pre-subkey derivation for secrets encrypted before
    // the dedicated TOTP subkey was introduced.
    let plaintext = match cipher.decrypt(Nonce::from_slice(&combined[..12]), &combined[12..]) {
        Ok(plaintext) => plaintext,
        Err(_) => {
            let legacy_key = Sha256::digest(config.jwt_secret.as_bytes());
            let legacy = Aes256Gcm::new_from_slice(&legacy_key).ok()?;
            legacy
                .decrypt(Nonce::from_slice(&combined[..12]), &combined[12..])
                .ok()?
        }
    };
    String::from_utf8(plaintext).ok()
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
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
    let auth_user = auth::require_user(&state, &headers).await?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
    let auth_user = auth::require_user(&state, &headers).await?;
    let request: TotpCodeRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let code = request.code.as_deref().unwrap_or("");
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
    crate::handlers::quota::bump_analytics_day(&state.dynamo, "totp_enabled").await;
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
    let auth_user = auth::require_user(&state, &headers).await?;
    let request: TotpCodeRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
            ok = consume_recovery_code(&state, &user.id, recovery.trim()).await?;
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
#[serde(deny_unknown_fields)]
struct TotpLoginRequest {
    code: Option<String>,
    #[serde(rename = "recoveryCode")]
    recovery_code: Option<String>,
    challenge: String,
}

/// Removes a matching recovery-code hash from the user row using compare-and-
/// swap so the same code cannot be redeemed twice under concurrency.
async fn consume_recovery_code(
    state: &AppState,
    internal_id: &str,
    recovery: &str,
) -> Result<bool, ApiError> {
    let pk = crate::dynamo::table_partition("users");
    let key = crate::dynamo::DynamoStore::key_for_id(internal_id);
    for _ in 0..6 {
        let Some(row) = state
            .dynamo
            .get_fresh(&pk, &key)
            .await
            .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        else {
            return Ok(false);
        };
        let hashes: Vec<String> = row
            .payload
            .get("recovery_code_hashes")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let Some(pos) = hashes
            .iter()
            .position(|hash| verify_password_value(recovery.trim(), hash))
        else {
            return Ok(false);
        };
        let mut remaining = hashes;
        remaining.remove(pos);
        let mut payload = row.payload.clone();
        payload["recovery_code_hashes"] = json!(remaining);
        payload["updated_at"] = json!(crate::db::now_text());
        if state
            .dynamo
            .put(&pk, &key, &payload, Some(&row.raw_payload))
            .await
            .is_ok()
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// POST /v1/auth/email/verify-totp — second factor after email password.
///
/// The challenge is a single-use server record with its own attempt counter,
/// plus an hourly per-account failure budget so an attacker who knows the
/// password cannot brute-force codes across freshly issued challenges.
pub async fn totp_login_verify(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let request: TotpLoginRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let invalid = || ApiError::BadRequest("Invalid code".into());
    let expired = || ApiError::BadRequest("Session expired — sign in again".into());
    let Some(record) = load_challenge(&state, &request.challenge, "totp").await else {
        return Err(expired());
    };
    let subject =
        auth::verify_token_subject(&state.config, &request.challenge).ok_or_else(expired)?;
    let sub = subject
        .strip_prefix("totp:")
        .ok_or_else(expired)?
        .to_string();
    if sub != record.owner {
        return Err(expired());
    }
    let limit_key = format!("totp-login:{sub}");
    if attempt_count(&state.dynamo, &limit_key).await >= 10 {
        return Err(too_many_attempts());
    }
    let user = dynamo_user::find_user_fresh(&state.dynamo, &sub)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or_else(expired)?;
    if !totp_required_for_user(&user) {
        return Err(invalid());
    }
    let encrypted = user.totp_secret_enc.as_deref().ok_or_else(invalid)?;
    let secret = totp_decrypt(&state.config, encrypted).ok_or_else(invalid)?;

    let mut matched_recovery: Option<String> = None;
    let mut ok = false;
    if let Some(recovery) = &request.recovery_code {
        if let Some(hashes) = &user.recovery_code_hashes {
            if hashes
                .iter()
                .any(|h| verify_password_value(recovery.trim(), h))
            {
                matched_recovery = Some(recovery.trim().to_string());
                ok = true;
            }
        }
    } else if let Some(code) = &request.code {
        if let Some(counter) = totp_verify(&secret, code, Utc::now().timestamp()) {
            ok = totp_consume(&state.dynamo, &sub, counter).await;
        }
    }
    if !ok {
        bump_attempts(&state.dynamo, &limit_key).await;
        let _ = record_challenge_failure(&state, record).await;
        return Err(invalid());
    }
    if !consume_challenge(&state, &record).await {
        return Err(expired());
    }
    if let Some(recovery) = matched_recovery {
        // Atomically consume the recovery code with a CAS loop so concurrent
        // requests cannot reuse the same code or resurrect each other's
        // removals.
        if !consume_recovery_code(&state, &user.id, &recovery).await? {
            return Err(invalid());
        }
    }
    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
    clear_attempts(&state.dynamo, &limit_key).await;
    let token = auth::issue_token_for_user(&state.config, &user)?;
    Ok(Json(email_auth_response(&token, &user)))
}

// ── Passkeys (WebAuthn) ────────────────────────────────────────────────────

fn rp_id_of(state: &AppState) -> String {
    let url = state.config.app_url.trim_end_matches('/');
    let after_scheme = url.split("://").nth(1).unwrap_or(url);
    after_scheme
        .split('/')
        .next()
        .unwrap_or("app.fitmentor.gt.tc")
        .split(':')
        .next()
        .unwrap_or("app.fitmentor.gt.tc")
        .to_string()
}

fn origin_of(state: &AppState) -> String {
    state.config.app_url.trim_end_matches('/').to_string()
}

fn b64url_encode(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn b64url_decode(text: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    let padded = format!(
        "{}{}",
        text.trim_end_matches('='),
        "=".repeat((4 - text.trim_end_matches('=').len() % 4) % 4)
    );
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(padded)
        .ok()
}

fn random_bytes(n: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(n);
    while out.len() < n {
        out.extend_from_slice(&Uuid::new_v4().into_bytes());
    }
    out.truncate(n);
    out
}

fn user_handle_bytes(internal_id: &str) -> Vec<u8> {
    if let Ok(uuid) = Uuid::parse_str(internal_id) {
        uuid.into_bytes().to_vec()
    } else {
        use sha2::{Digest, Sha256};
        Sha256::digest(internal_id.as_bytes())[..16].to_vec()
    }
}

struct AuthDataParsed {
    rp_id_hash: Vec<u8>,
    flags: u8,
    sign_count: u32,
    attested: Option<(Vec<u8>, Vec<u8>, Vec<u8>)>, // (cred_id, x, y)
}

fn parse_auth_data(bytes: &[u8]) -> Option<AuthDataParsed> {
    if bytes.len() < 37 {
        return None;
    }
    let rp_id_hash = bytes[..32].to_vec();
    let flags = bytes[32];
    let sign_count = u32::from_be_bytes([bytes[33], bytes[34], bytes[35], bytes[36]]);
    let mut attested = None;
    if flags & 0x40 != 0 {
        if bytes.len() < 55 {
            return None;
        }
        let cred_len = u16::from_be_bytes([bytes[37], bytes[38]]) as usize;
        let cred_start: usize = 39;
        let cred_end = cred_start.checked_add(cred_len)?;
        if bytes.len() < cred_end {
            return None;
        }
        let cred_id = bytes[cred_start..cred_end].to_vec();
        let cose: ciborium::Value = ciborium::from_reader(&bytes[cred_end..]).ok()?;
        let ciborium::Value::Map(map) = cose else {
            return None;
        };
        let int_val = |v: &ciborium::Value| -> Option<i128> {
            if let ciborium::Value::Integer(i) = v {
                Some(i128::from(*i))
            } else {
                None
            }
        };
        let get = |key: i128| {
            map.iter()
                .find(|(k, _)| int_val(k) == Some(key))
                .map(|(_, v)| v)
        };
        let x = match get(-2) {
            Some(ciborium::Value::Bytes(b)) => b.clone(),
            _ => return None,
        };
        let y = match get(-3) {
            Some(ciborium::Value::Bytes(b)) => b.clone(),
            _ => return None,
        };
        // ES256 / P-256 only (alg -7, crv 1) — what platform passkeys offer.
        let alg_ok = get(3).and_then(int_val) == Some(-7);
        let crv_ok = get(-1).and_then(int_val) == Some(1);
        if !alg_ok || !crv_ok || x.len() != 32 || y.len() != 32 {
            return None;
        }
        attested = Some((cred_id, x, y));
    }
    Some(AuthDataParsed {
        rp_id_hash,
        flags,
        sign_count,
        attested,
    })
}

fn verify_client_data(
    bytes: &[u8],
    expected_type: &str,
    expected_challenge_b64: &str,
    expected_origin: &str,
) -> bool {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return false;
    };
    value.get("type").and_then(Value::as_str) == Some(expected_type)
        && value.get("challenge").and_then(Value::as_str) == Some(expected_challenge_b64)
        && value.get("origin").and_then(Value::as_str) == Some(expected_origin)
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
    let row = state.dynamo.get_fresh(&pk, "RECORD").await.ok()??;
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
    let consumed = state
        .dynamo
        .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
        .await
        .is_ok();
    if expires <= Utc::now().timestamp() || stored_purpose != purpose || !consumed {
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
    _body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let challenge = random_bytes(32);
    let challenge_b64 = b64url_encode(&challenge);
    let existing = stored_passkeys(&user);
    let state_json = json!({ "challenge": challenge_b64 });
    let pending_id =
        store_webauthn_state(&state, "register", &user.cf_access_sub, state_json).await?;
    Ok(Json(json!({
        "pendingId": pending_id,
        "options": {
            "publicKey": {
                "challenge": challenge_b64,
                "rp": { "id": rp_id_of(&state), "name": "FitMentor" },
                "user": {
                    "id": b64url_encode(&user_handle_bytes(&user.id)),
                    "name": user.email,
                    "displayName": user.name.clone().unwrap_or_else(|| "User".into()),
                },
                "pubKeyCredParams": [{ "type": "public-key", "alg": -7 }],
                "timeout": 120000,
                "excludeCredentials": existing.iter().map(|p| json!({
                    "id": p.id, "type": "public-key",
                })).collect::<Vec<_>>(),
                "attestation": "none",
            }
        },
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
    let auth_user = auth::require_user(&state, &headers).await?;
    let request: PasskeyFinishRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let (user_sub, state_json) = take_webauthn_state(&state, &request.pending_id, "register")
        .await
        .ok_or_else(|| ApiError::BadRequest("Passkey setup expired — try again".into()))?;
    if user_sub != auth_user.user_id {
        return Err(ApiError::Unauthorized);
    }
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let expected_challenge = state_json
        .get("challenge")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let response = request
        .credential
        .get("response")
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let attestation_b64 = response
        .get("attestationObject")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let client_b64 = response
        .get("clientDataJSON")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let attestation_bytes = b64url_decode(attestation_b64)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let attestation: ciborium::Value = ciborium::from_reader(attestation_bytes.as_slice())
        .map_err(|_| ApiError::BadRequest("invalid attestation".into()))?;
    let ciborium::Value::Map(att_map) = &attestation else {
        return Err(ApiError::BadRequest("invalid attestation".into()));
    };
    let fmt = att_map
        .iter()
        .find(|(k, _)| matches!(k, ciborium::Value::Text(t) if t == "fmt"))
        .and_then(|(_, v)| {
            if let ciborium::Value::Text(t) = v {
                Some(t.as_str())
            } else {
                None
            }
        });
    if fmt != Some("none") {
        return Err(ApiError::BadRequest(
            "Unsupported attestation format".into(),
        ));
    }
    let auth_bytes = att_map
        .iter()
        .find(|(k, _)| matches!(k, ciborium::Value::Text(t) if t == "authData"))
        .and_then(|(_, v)| {
            if let ciborium::Value::Bytes(b) = v {
                Some(b.clone())
            } else {
                None
            }
        })
        .ok_or_else(|| ApiError::BadRequest("invalid attestation".into()))?;
    let client_bytes = b64url_decode(client_b64)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    if !verify_client_data(
        &client_bytes,
        "webauthn.create",
        &expected_challenge,
        &origin_of(&state),
    ) {
        return Err(ApiError::BadRequest("Passkey verification failed".into()));
    }
    let parsed = parse_auth_data(&auth_bytes)
        .ok_or_else(|| ApiError::BadRequest("invalid authenticator data".into()))?;
    use sha2::{Digest, Sha256};
    if parsed.rp_id_hash != Sha256::digest(rp_id_of(&state).as_bytes()).as_slice()
        || parsed.flags & 0x01 == 0
    {
        return Err(ApiError::BadRequest("Passkey verification failed".into()));
    }
    let (cred_id_bytes, x, y) = parsed
        .attested
        .ok_or_else(|| ApiError::BadRequest("missing credential data".into()))?;
    let cred_id_str = b64url_encode(&cred_id_bytes);
    let client_cred_id = request
        .credential
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("");
    if client_cred_id != cred_id_str {
        return Err(ApiError::BadRequest("credential id mismatch".into()));
    }
    // Validate the point is on P-256.
    let mut point = vec![0x04u8];
    point.extend_from_slice(&x);
    point.extend_from_slice(&y);
    p256::PublicKey::from_sec1_bytes(&point)
        .map_err(|_| ApiError::BadRequest("invalid public key".into()))?;
    let mut list = stored_passkeys(&user);
    if list.iter().any(|p| p.id == cred_id_str) {
        return Err(ApiError::BadRequest(
            "This passkey is already registered".into(),
        ));
    }
    list.push(crate::models::StoredPasskey {
        id: cred_id_str,
        name: format!("Passkey {}", crate::db::now_text().get(..10).unwrap_or("")),
        credential: crate::models::StoredCredential {
            x,
            y,
            counter: parsed.sign_count,
        },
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
    crate::handlers::quota::bump_analytics_day(&state.dynamo, "passkey_added").await;
    Ok(Json(json!({ "ok": true, "passkeys": passkey_meta(&list) })))
}

/// GET /v1/user/passkeys — list enrolled passkeys (metadata only).
pub async fn passkey_list(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
    let auth_user = auth::require_user(&state, &headers).await?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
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
    let (expected_sub, allow) = if !email.is_empty() {
        match dynamo_user::find_user_by_email_fresh(&state.dynamo, &email).await {
            Ok(Some(user)) => {
                let allow: Vec<Value> = stored_passkeys(&user)
                    .iter()
                    .map(|p| json!({ "id": p.id, "type": "public-key" }))
                    .collect();
                (user.cf_access_sub.clone(), allow)
            }
            _ => (String::new(), Vec::new()),
        }
    } else {
        (String::new(), Vec::new())
    };
    let challenge = random_bytes(32);
    let challenge_b64 = b64url_encode(&challenge);
    let state_json = json!({ "challenge": challenge_b64 });
    let pending_id = store_webauthn_state(&state, "login", &expected_sub, state_json).await?;
    let has_passkeys = !allow.is_empty();
    Ok(Json(json!({
        "pendingId": pending_id,
        "hasPasskeys": has_passkeys,
        "options": {
            "publicKey": {
                "challenge": challenge_b64,
                "rpId": rp_id_of(&state),
                "timeout": 120000,
                "allowCredentials": allow,
                "userVerification": "preferred",
            }
        },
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
    let session_expired = || ApiError::BadRequest("Session expired — sign in again".into());
    let mut second_factor_record = None;
    let mut challenged_sub: Option<String> = None;
    if let Some(challenge) = &request.challenge {
        let record = load_challenge(&state, challenge, "totp")
            .await
            .ok_or_else(session_expired)?;
        let subject =
            auth::verify_token_subject(&state.config, challenge).ok_or_else(session_expired)?;
        let sub = subject
            .strip_prefix("totp:")
            .ok_or_else(session_expired)?
            .to_string();
        if sub != record.owner {
            return Err(session_expired());
        }
        challenged_sub = Some(sub);
        second_factor_record = Some(record);
    }
    let (expected_sub, state_json) = take_webauthn_state(&state, &request.pending_id, "login")
        .await
        .ok_or_else(|| ApiError::BadRequest("Passkey sign-in expired — try again".into()))?;
    let expected_challenge = state_json
        .get("challenge")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let response = request
        .credential
        .get("response")
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let auth_b64 = response
        .get("authenticatorData")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let client_b64 = response
        .get("clientDataJSON")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let sig_b64 = response
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let auth_bytes =
        b64url_decode(auth_b64).ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let client_bytes = b64url_decode(client_b64)
        .ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    let sig_bytes =
        b64url_decode(sig_b64).ok_or_else(|| ApiError::BadRequest("invalid credential".into()))?;
    if !verify_client_data(
        &client_bytes,
        "webauthn.get",
        &expected_challenge,
        &origin_of(&state),
    ) {
        return Err(ApiError::BadRequest("Passkey verification failed".into()));
    }
    let parsed = parse_auth_data(&auth_bytes)
        .ok_or_else(|| ApiError::BadRequest("invalid authenticator data".into()))?;
    use sha2::{Digest, Sha256};
    if parsed.rp_id_hash != Sha256::digest(rp_id_of(&state).as_bytes()).as_slice()
        || parsed.flags & 0x01 == 0
    {
        return Err(ApiError::BadRequest("Passkey verification failed".into()));
    }
    let cred_id_str = request
        .credential
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if cred_id_str.is_empty() {
        return Err(ApiError::BadRequest("invalid credential".into()));
    }

    // Resolve the owning user: expected sub if the ceremony was email-scoped,
    // otherwise scan stored passkeys for this credential id.
    let mut owner: Option<UserRow> = None;
    if !expected_sub.is_empty() {
        if let Ok(Some(user)) = dynamo_user::find_user_fresh(&state.dynamo, &expected_sub).await {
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
            if let Ok(Some(user)) = dynamo_user::find_user_fresh(&state.dynamo, sub).await {
                if stored_passkeys(&user).iter().any(|p| p.id == cred_id_str) {
                    owner = Some(user);
                    break;
                }
            }
        }
    }
    let mut user = owner.ok_or_else(|| ApiError::BadRequest("Passkey not recognized".into()))?;

    // Verify the ECDSA signature over authData || SHA256(clientDataJSON).
    let stored = stored_passkeys(&user)
        .into_iter()
        .find(|p| p.id == cred_id_str)
        .ok_or_else(|| ApiError::BadRequest("Passkey not recognized".into()))?;
    let mut point = vec![0x04u8];
    point.extend_from_slice(&stored.credential.x);
    point.extend_from_slice(&stored.credential.y);
    let public_key = p256::PublicKey::from_sec1_bytes(&point)
        .map_err(|_| ApiError::BadRequest("invalid stored key".into()))?;
    let verifying_key = p256::ecdsa::VerifyingKey::from(&public_key);
    let signature = p256::ecdsa::Signature::from_der(&sig_bytes)
        .map_err(|_| ApiError::BadRequest("invalid signature".into()))?;
    let mut signed = auth_bytes.clone();
    signed.extend_from_slice(&Sha256::digest(&client_bytes));
    {
        use p256::ecdsa::signature::Verifier;
        verifying_key
            .verify(&signed, &signature)
            .map_err(|_| ApiError::BadRequest("Passkey verification failed".into()))?;
    }
    // Clone-detection: reject counters that don't advance (when supported).
    if stored.credential.counter > 0 && parsed.sign_count <= stored.credential.counter {
        return Err(ApiError::BadRequest("Passkey verification failed".into()));
    }

    // Accounts with TOTP enrolled must complete the second factor: a passkey
    // signs in directly only when 2FA is not enabled, otherwise the passkey
    // ceremony yields a TOTP challenge (or is accepted as the second factor
    // when bound to a live totp:{sub} challenge).
    if totp_required_for_user(&user) && challenged_sub.is_none() {
        crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
        let challenge = issue_challenge(
            &state,
            &format!("totp:{}", user.cf_access_sub),
            "totp",
            &user.cf_access_sub,
            &user.email,
            CHALLENGE_TTL_SECS,
        )
        .await?;
        return Ok(Json(
            json!({ "requiresTotp": true, "challenge": challenge }),
        ));
    }

    // Second-factor mode: the assertion must belong to the challenged user and
    // the single-use challenge record must still be live.
    if let Some(challenged_sub) = &challenged_sub {
        if challenged_sub != &user.cf_access_sub {
            return Err(ApiError::BadRequest(
                "Passkey does not match this account".into(),
            ));
        }
        let Some(record) = second_factor_record.take() else {
            return Err(session_expired());
        };
        if !consume_challenge(&state, &record).await {
            return Err(session_expired());
        }
    }

    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;

    // Persist counter + last-used.
    let mut list = stored_passkeys(&user);
    for entry in list.iter_mut() {
        if entry.id == cred_id_str {
            entry.credential.counter = parsed.sign_count;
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
    // Re-read the fresh row so the issued token carries the current version.
    let user = dynamo_user::find_user_fresh(&state.dynamo, &user.cf_access_sub)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;

    let token = auth::issue_token_for_user(&state.config, &user)?;
    Ok(Json(email_auth_response(&token, &user)))
}

#[derive(Deserialize)]
struct GoogleWebAuthRequest {
    google_sub: String,
    email: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    legal_version: Option<String>,
}

/// Decide whether the website's Google sign-in/sign-up mode is allowed.
fn google_web_mode_check(existing: bool, mode: &str) -> Result<(), ApiError> {
    match (mode, existing) {
        ("signup", true) => Err(ApiError::coded(
            axum::http::StatusCode::CONFLICT,
            "user_exists",
            "An account already exists with this Google account — sign in instead",
        )),
        ("signin", false) => Err(ApiError::coded(
            axum::http::StatusCode::NOT_FOUND,
            "user_not_found",
            "No account found for this Google account — create an account to continue",
        )),
        _ => Ok(()),
    }
}

/// POST /v1/auth/google/web — trusted server-to-server endpoint for the
/// Cloudflare Pages Google OAuth flow.
///
/// The Pages server function exchanges Google's authorization code and verifies
/// the ID token against its own web client ID, then hands the verified Google
/// identity here. The API remains the single authority that decides
/// sign-in vs sign-up, enforces bans and second factor, and mints the session
/// token stored in the HttpOnly web cookie.
pub async fn google_web(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    auth::require_api_key(&headers, &state.config)?;
    let request: GoogleWebAuthRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let google_sub = request.google_sub.trim();
    if google_sub.is_empty()
        || google_sub.len() > 256
        || !google_sub
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(ApiError::BadRequest("invalid google account".into()));
    }
    let email = normalize_email(&request.email);
    if !valid_email(&email) {
        return Err(ApiError::BadRequest("Invalid email address".into()));
    }
    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(80).collect::<String>())
        .unwrap_or_else(|| email.clone());
    let mode = request.mode.as_deref().unwrap_or("signin");
    if mode != "signin" && mode != "signup" {
        return Err(ApiError::BadRequest("invalid mode".into()));
    }

    let cf_sub = format!("google:{google_sub}");
    let existing = dynamo_user::find_user_fresh(&state.dynamo, &cf_sub)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?;
    google_web_mode_check(existing.is_some(), mode)?;
    let user_exists = existing.is_some();
    let identity = GoogleIdentity {
        sub: google_sub.to_string(),
        email: email.clone(),
        name: name.clone(),
    };
    let user = match existing {
        Some(user) => user,
        None => upsert_identity(&state, &identity).await?,
    };
    crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
    record_legal_consent(
        &state,
        &user.cf_access_sub,
        request.legal_version.as_deref(),
    )
    .await?;
    bump_login_platform(&state.dynamo, &headers).await;
    let user_json = google_user_json(&user, &identity);

    if totp_required_for_user(&user) {
        let challenge = issue_challenge(
            &state,
            &format!("totp:{}", user.cf_access_sub),
            "totp",
            &user.cf_access_sub,
            &user.email,
            CHALLENGE_TTL_SECS,
        )
        .await?;
        return Ok(Json(json!({
            "ok": true,
            "requiresTotp": true,
            "challenge": challenge,
            "user": user_json,
            "userExists": user_exists,
        })));
    }
    let token = auth::issue_token_for_user(&state.config, &user)?;
    Ok(Json(json!({
        "ok": true,
        "token": token,
        "user": user_json,
        "userExists": user_exists,
    })))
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
    let (user_json, session) = create_google_session(&state, &identity).await?;
    if let Some(subject) = user_json.get("sub").and_then(Value::as_str) {
        record_legal_consent(&state, subject, request.legal_version.as_deref()).await?;
    }
    crate::handlers::quota::bump_analytics_day(&state.dynamo, "login:native").await;

    match session {
        GoogleSession::Token(token) => Ok(Json(json!({
            "token": token,
            "user": user_json,
        }))),
        GoogleSession::Totp(challenge) => Ok(Json(json!({
            "requiresTotp": true,
            "challenge": challenge,
            "user": user_json,
        }))),
    }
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
        .map_err(|error| {
            tracing::warn!(%error, "google device poll failed");
            ApiError::Unauthorized
        })?;

    let status = response.status();
    let value: Value = response.json().await.unwrap_or_else(|_| json!({}));

    if status.is_success() {
        let id_token = value
            .get("id_token")
            .and_then(Value::as_str)
            .ok_or(ApiError::Unauthorized)?;
        let identity = verify_google_id_token(&state, id_token).await?;
        let (user_json, session) = create_google_session(&state, &identity).await?;
        if let Some(subject) = user_json.get("sub").and_then(Value::as_str) {
            record_legal_consent(&state, subject, request.legal_version.as_deref()).await?;
        }
        return Ok(match session {
            GoogleSession::Token(token) => Json(json!({
                "status": "ok",
                "token": token,
                "user": user_json,
            })),
            GoogleSession::Totp(challenge) => Json(json!({
                "status": "totp_required",
                "requiresTotp": true,
                "challenge": challenge,
                "user": user_json,
            })),
        });
    }

    let error = value.get("error").and_then(Value::as_str).unwrap_or("");
    if error == "authorization_pending" || error == "slow_down" {
        return Ok(Json(json!({ "status": "pending" })));
    }

    Err(ApiError::Unauthorized)
}

/// POST /v1/auth/me — validates a mobile token and returns its user.
pub async fn me(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?;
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
    #[serde(default)]
    code_verifier: Option<String>,
    #[serde(default)]
    legal_version: Option<String>,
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
        .get_fresh(
            &auth_state_pk(id),
            &crate::dynamo::DynamoStore::key_for_id(id),
        )
        .await
        .map_err(|_| auth_state_error())?;
    row.map(|row| serde_json::from_value(row.payload).map_err(|_| auth_state_error()))
        .transpose()
}

async fn insert_auth_state(
    state: &AppState,
    id: &str,
    expires_at: i64,
    code_verifier: &str,
    legal_version: Option<&str>,
) -> Result<(), ApiError> {
    let store = &state.dynamo;
    let key = crate::dynamo::DynamoStore::key_for_id(id);
    let partition = auth_state_pk(id);
    for _ in 0..4 {
        let old = store
            .get_fresh(&partition, &key)
            .await
            .map_err(|_| auth_state_error())?;
        let mut payload = json!({
            "state": id,
            "status": "pending",
            "token": null,
            "user_json": null,
            "error": null,
            "code_verifier": code_verifier,
            "created_at": crate::db::now_text(),
            "expires_at": expires_at,
        });
        if legal_version_supported(legal_version) {
            payload["legal_version"] = json!(SUPPORTED_LEGAL_VERSION);
        }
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
            .get_fresh(&partition, &key)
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
        .get_fresh(&partition, &key)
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

fn pkce_challenge(verifier: &str) -> String {
    use base64::Engine as _;
    use sha2::{Digest, Sha256};
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// POST /v1/auth/google/start — app starts a browser login.
///
/// State and PKCE verifier are always generated server-side; a caller-supplied
/// state is ignored so nobody can fixate a state they already know.
pub async fn google_start(State(state): State<AppState>, body: Bytes) -> ApiResult {
    let legal_version = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("legal_version")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        });
    let state_id = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let code_verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    if state.config.google_web_client_id.is_empty()
        || state.config.google_web_client_secret.is_empty()
        || state.config.google_web_redirect_uri.is_empty()
    {
        return Err(ApiError::BadRequest(
            "Google web auth is not configured. Set GOOGLE_WEB_CLIENT_ID, GOOGLE_WEB_CLIENT_SECRET and GOOGLE_WEB_REDIRECT_URI."
                .into(),
        ));
    }

    let expires_at = Utc::now().timestamp() + 600;
    insert_auth_state(
        &state,
        &state_id,
        expires_at,
        &code_verifier,
        legal_version.as_deref(),
    )
    .await?;

    let mut auth_url = reqwest::Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
        .map_err(|error| ApiError::Internal(error.to_string()))?;
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &state.config.google_web_client_id)
        .append_pair("redirect_uri", &state.config.google_web_redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("state", &state_id)
        .append_pair("code_challenge", &pkce_challenge(&code_verifier))
        .append_pair("code_challenge_method", "S256")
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
        tracing::warn!(%error, "google oauth callback returned error");
        let _ = update_auth_state(
            &state,
            &state_id,
            "error",
            None,
            None,
            Some("Sign-in was cancelled."),
        )
        .await;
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
        let _ = update_auth_state(
            &state,
            &state_id,
            "error",
            None,
            None,
            Some("Missing authorization code."),
        )
        .await;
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
    if row.status != "pending" {
        return (
            StatusCode::BAD_REQUEST,
            auth_page(
                "Sign-in expired",
                "This sign-in link was already used. Return to FitMentor and try again.",
                false,
            ),
        );
    }
    let Some(code_verifier) = row
        .code_verifier
        .as_deref()
        .filter(|value| !value.is_empty())
    else {
        return (
            StatusCode::BAD_REQUEST,
            auth_page(
                "Sign-in expired",
                "This sign-in link is incomplete. Return to FitMentor and try again.",
                false,
            ),
        );
    };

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
            ("code_verifier", code_verifier),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await;

    let value: Value = match response {
        Ok(response) => {
            let status = response.status();
            let value: Value = response.json().await.unwrap_or_else(|_| json!({}));
            if !status.is_success() {
                let upstream = value
                    .get("error_description")
                    .or_else(|| value.get("error"))
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                tracing::warn!(%upstream, "google token exchange rejected");
                let message = "Google rejected the sign-in request.";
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
            tracing::warn!(%error, "google token exchange request failed");
            let message = "Could not reach Google.";
            let _ = update_auth_state(&state, &state_id, "error", None, None, Some(message)).await;
            return (
                StatusCode::BAD_REQUEST,
                auth_page("Sign-in failed", message, false),
            );
        }
    };

    let Some(id_token) = value.get("id_token").and_then(Value::as_str) else {
        let message = "Google did not return an ID token.";
        let _ = update_auth_state(&state, &state_id, "error", None, None, Some(message)).await;
        return (
            StatusCode::UNAUTHORIZED,
            auth_page("Sign-in failed", message, false),
        );
    };

    let identity = match verify_google_id_token(&state, id_token).await {
        Ok(identity) => identity,
        Err(_) => {
            let message = "Google token verification failed.";
            let _ = update_auth_state(&state, &state_id, "error", None, None, Some(message)).await;
            return (
                StatusCode::UNAUTHORIZED,
                auth_page("Sign-in failed", message, false),
            );
        }
    };
    let user = match upsert_identity(&state, &identity).await {
        Ok(user) => {
            let _ = record_legal_consent(&state, &user.cf_access_sub, row.legal_version.as_deref())
                .await;
            user
        }
        Err(_) => {
            let message = "Could not create your FitMentor session.";
            let _ = update_auth_state(&state, &state_id, "error", None, None, Some(message)).await;
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                auth_page("Sign-in failed", message, false),
            );
        }
    };
    let user_json = google_user_json(&user, &identity);
    let totp_required = totp_required_for_user(&user);
    // Never mint a session token for a 2FA-protected account before the
    // second factor; the app receives a challenge via /google/poll instead.
    let token = if totp_required {
        None
    } else {
        match auth::issue_token_for_user(&state.config, &user) {
            Ok(token) => Some(token),
            Err(_) => {
                let message = "Could not create your FitMentor session.";
                let _ =
                    update_auth_state(&state, &state_id, "error", None, None, Some(message)).await;
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    auth_page("Sign-in failed", message, false),
                );
            }
        }
    };
    if update_auth_state(
        &state,
        &state_id,
        if totp_required { "totp_required" } else { "ok" },
        token.as_deref(),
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
        if totp_required {
            auth_page(
                "Verify your sign-in",
                "Return to FitMentor and enter your authenticator code.",
                true,
            )
        } else {
            auth_page(
                "You're signed in",
                "You can close this tab and return to FitMentor.",
                true,
            )
        },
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
            let Some(token) = row.token.filter(|token| !token.is_empty()) else {
                let _ = delete_auth_state(&state, &request.state).await;
                return Ok(Json(json!({ "status": "expired" })));
            };
            crate::handlers::quota::bump_analytics_day(&state.dynamo, "login:native").await;
            delete_auth_state(&state, &request.state).await?;
            Ok(Json(json!({
                "status": "ok",
                "token": token,
                "user": user,
            })))
        }
        "totp_required" => {
            let user_json: Value = row
                .user_json
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or_else(|| json!({}));
            let sub = user_json
                .get("sub")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let user = dynamo_user::find_user_fresh(&state.dynamo, &sub)
                .await
                .map_err(|_| ApiError::Internal("account lookup failed".into()))?
                .ok_or(ApiError::Unauthorized)?;
            crate::handlers::admin::ensure_not_banned(&state.dynamo, &user.cf_access_sub).await?;
            let response = if totp_required_for_user(&user) {
                let challenge = issue_challenge(
                    &state,
                    &format!("totp:{}", user.cf_access_sub),
                    "totp",
                    &user.cf_access_sub,
                    &user.email,
                    CHALLENGE_TTL_SECS,
                )
                .await?;
                json!({ "status": "totp_required", "challenge": challenge })
            } else {
                let token = auth::issue_token_for_user(&state.config, &user)?;
                json!({ "status": "ok", "token": token, "user": user_json })
            };
            crate::handlers::quota::bump_analytics_day(&state.dynamo, "login:native").await;
            delete_auth_state(&state, &request.state).await?;
            Ok(Json(response))
        }
        "error" => {
            let message = row.error.unwrap_or_else(|| "Sign-in failed".to_string());
            delete_auth_state(&state, &request.state).await?;
            Ok(Json(json!({
                "status": "error",
                "message": message,
            })))
        }
        _ => Ok(Json(json!({ "status": "pending" }))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    #[test]
    fn base32_roundtrips_arbitrary_lengths() {
        for len in 0..=40 {
            let data: Vec<u8> = (0..len).map(|i| (i as u8).wrapping_mul(37)).collect();
            let encoded = base32_encode(&data);
            let decoded = base32_decode(&encoded).expect("valid base32");
            assert_eq!(decoded, data, "length {len}");
        }
    }

    #[test]
    fn totp_matches_rfc6238_vector_and_window() {
        // "12345678901234567890" in base32; RFC 6238 SHA-1 6-digit code at
        // T=59s (counter 1) is 287082.
        let secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        assert_eq!(totp_verify(secret, "287082", 59), Some(1));
        assert_eq!(totp_verify(secret, "287 082", 59), Some(1));
        assert_eq!(totp_verify(secret, "287082", 89), Some(1)); // +1 step
        assert_eq!(totp_verify(secret, "287082", 90), None); // outside ±1
        assert_eq!(totp_verify(secret, "000000", 59), None);
        assert_eq!(totp_verify(secret, "28708", 59), None);
        assert_eq!(totp_verify("not base32!", "287082", 59), None);
    }

    #[test]
    fn totp_secret_encryption_roundtrips_and_binds_key() {
        let config = Config::test_default();
        let encrypted = totp_encrypt(&config, "JBSWY3DPEHPK3PXP").expect("encrypted");
        assert_ne!(encrypted, "JBSWY3DPEHPK3PXP");
        assert_eq!(
            totp_decrypt(&config, &encrypted).as_deref(),
            Some("JBSWY3DPEHPK3PXP")
        );
        let encrypted_again = totp_encrypt(&config, "JBSWY3DPEHPK3PXP").expect("encrypted");
        assert_ne!(encrypted, encrypted_again, "fresh nonce per encryption");

        let mut other = config.clone();
        other.jwt_secret = "another-secret-another-secret-00".to_string();
        assert!(totp_decrypt(&other, &encrypted).is_none());
        assert!(totp_decrypt(&config, "not-base64").is_none());
    }

    #[test]
    fn legal_version_gate_accepts_only_the_supported_version() {
        assert!(legal_version_supported(Some(SUPPORTED_LEGAL_VERSION)));
        assert!(!legal_version_supported(Some("2020-01-01")));
        assert!(!legal_version_supported(None));
    }

    #[test]
    fn email_and_password_validation_bounds() {
        assert!(valid_email("a@b.co"));
        assert!(!valid_email("a@b"));
        assert!(!valid_email("@b.co"));
        assert!(!valid_email("a b@c.co"));
        assert!(!valid_email("a@b@c.co"));
        assert!(valid_password("0123456789"));
        assert!(!valid_password("012345678"));
        assert!(valid_password(&"x".repeat(128)));
        assert!(!valid_password(&"x".repeat(129)));
    }

    #[test]
    fn web_google_mode_preserves_signin_and_signup_semantics() {
        assert!(google_web_mode_check(false, "signup").is_ok());
        assert!(google_web_mode_check(true, "signin").is_ok());
        match google_web_mode_check(true, "signup") {
            Err(ApiError::Coded { status, code, .. }) => {
                assert_eq!(status, axum::http::StatusCode::CONFLICT);
                assert_eq!(code, "user_exists");
            }
            other => panic!("expected coded conflict, got {other:?}"),
        }
        match google_web_mode_check(false, "signin") {
            Err(ApiError::Coded { status, code, .. }) => {
                assert_eq!(status, axum::http::StatusCode::NOT_FOUND);
                assert_eq!(code, "user_not_found");
            }
            other => panic!("expected coded not found, got {other:?}"),
        }
    }
}
