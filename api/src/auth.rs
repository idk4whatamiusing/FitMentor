//! Authentication:
//! - Web (Pages server-to-server): `x-api-key` + `x-user-id`.
//! - Mobile: `Authorization: Bearer <HS256 JWT>` issued by `/v1/auth/google`.

use base64::Engine as _;
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::app::AppState;
use crate::config::Config;
use crate::dynamo_user;
use crate::error::ApiError;
use crate::models::UserRow;
use axum::http::HeaderMap;

type HmacSha256 = Hmac<Sha256>;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;

pub struct AuthUser {
    pub user_id: String,
    pub email: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub email: String,
    pub iat: i64,
    pub exp: i64,
    /// Account token version; stale tokens are rejected after logout or a
    /// password change/reset.
    #[serde(default)]
    pub ver: i64,
    /// Unique token id (keeps otherwise-identical tokens distinct).
    #[serde(default)]
    pub jti: String,
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

pub fn require_api_key(headers: &HeaderMap, config: &Config) -> Result<(), ApiError> {
    let secret = &config.api_shared_secret;
    if secret.is_empty() {
        return Err(ApiError::Unauthorized);
    }
    let key = header(headers, "x-api-key").unwrap_or_default();
    if !constant_time_eq(key.as_bytes(), secret.as_bytes()) {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

fn is_user_subject(sub: &str) -> bool {
    !sub.is_empty()
        && !sub.starts_with("totp:")
        && sub != "admin-challenge"
        && sub != "admin-console"
}

async fn verify_user_token(state: &AppState, token: &str) -> Result<AuthUser, ApiError> {
    let claims = verify_user_claims(&state.config, token).ok_or(ApiError::Unauthorized)?;
    let user = dynamo_user::find_user_fresh(&state.dynamo, &claims.sub)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    if user.token_version() != claims.ver {
        return Err(ApiError::Unauthorized);
    }
    Ok(AuthUser {
        user_id: claims.sub,
        email: claims.email,
    })
}

pub async fn require_user(state: &AppState, headers: &HeaderMap) -> Result<AuthUser, ApiError> {
    if let Some(value) = header(headers, "authorization") {
        if let Some(token) = value.strip_prefix("Bearer ") {
            return verify_user_token(state, token).await;
        }
    }

    require_api_key(headers, &state.config)?;
    let user_id = header(headers, "x-user-id").unwrap_or_default();
    if user_id.is_empty() {
        return Err(ApiError::Unauthorized);
    }
    Ok(AuthUser {
        user_id: user_id.to_string(),
        email: header(headers, "x-user-email")
            .unwrap_or_default()
            .to_string(),
    })
}

/// Issues a session JWT for a real account carrying its current token version.
pub fn issue_token_for_user(config: &Config, user: &UserRow) -> Result<String, ApiError> {
    issue_token_with_ttl(
        config,
        &user.cf_access_sub,
        &user.email,
        config.jwt_ttl_days * 86_400,
        user.token_version(),
    )
}

pub fn issue_token(config: &Config, sub: &str, email: &str) -> Result<String, ApiError> {
    issue_token_with_ttl(
        config,
        sub,
        email,
        config.jwt_ttl_days * 86_400,
        0,
    )
}

pub fn issue_token_with_ttl(
    config: &Config,
    sub: &str,
    email: &str,
    ttl_secs: i64,
    ver: i64,
) -> Result<String, ApiError> {
    if config.jwt_secret.is_empty() {
        return Err(ApiError::Internal("JWT_SECRET is not configured".into()));
    }
    let header = B64.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let now = Utc::now().timestamp();
    let claims = Claims {
        sub: sub.to_string(),
        email: email.to_string(),
        iat: now,
        exp: now + ttl_secs,
        ver,
        jti: uuid::Uuid::new_v4().simple().to_string(),
    };
    let payload = B64.encode(
        serde_json::to_vec(&claims)
            .map_err(|error| ApiError::Internal(format!("JWT payload: {error}")))?,
    );
    let signing_input = format!("{header}.{payload}");
    let signature = sign(&config.jwt_secret, signing_input.as_bytes())?;
    Ok(format!("{signing_input}.{signature}"))
}

fn verify_claims(config: &Config, token: &str) -> Option<Claims> {
    if config.jwt_secret.is_empty() {
        return None;
    }
    let mut parts = token.split('.');
    let header = parts.next()?;
    let payload = parts.next()?;
    let signature = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let header_json: serde_json::Value = serde_json::from_slice(&B64.decode(header).ok()?).ok()?;
    if header_json.get("alg")?.as_str()? != "HS256" {
        return None;
    }

    let expected = sign(&config.jwt_secret, format!("{header}.{payload}").as_bytes()).ok()?;
    if !constant_time_eq(expected.as_bytes(), signature.as_bytes()) {
        return None;
    }

    let claims: Claims = serde_json::from_slice(&B64.decode(payload).ok()?).ok()?;
    if claims.sub.is_empty() || claims.exp <= Utc::now().timestamp() {
        return None;
    }
    Some(claims)
}

/// Validates a token as a user session token (rejecting challenge/admin
/// tokens that share the same signing key).
pub(crate) fn verify_user_claims(config: &Config, token: &str) -> Option<Claims> {
    let claims = verify_claims(config, token)?;
    if !is_user_subject(&claims.sub) {
        return None;
    }
    Some(claims)
}

/// Subject of a valid token (signature + expiry checked), if any.
/// Used for challenge/admin tokens, so it does not apply the user-subject
/// restriction.
pub(crate) fn verify_token_subject(config: &Config, token: &str) -> Option<String> {
    verify_claims(config, token).map(|claims| claims.sub)
}

fn sign(secret: &str, data: &[u8]) -> Result<String, ApiError> {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|error| ApiError::Internal(format!("JWT signing key: {error}")))?;
    mac.update(data);
    Ok(B64.encode(mac.finalize().into_bytes()))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff = u8::from(a.len() != b.len());
    for i in 0..max_len {
        let x = *a.get(i).unwrap_or(&0);
        let y = *b.get(i).unwrap_or(&0);
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers_with(name: &'static str, value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(name, HeaderValue::from_str(value).expect("valid header"));
        headers
    }

    #[test]
    fn api_key_requires_exact_match() {
        let config = Config::test_default();
        assert!(require_api_key(
            &headers_with("x-api-key", "test-api-secret"),
            &config
        )
        .is_ok());
        assert!(require_api_key(
            &headers_with("x-api-key", "test-api-secreT"),
            &config
        )
        .is_err());
        assert!(require_api_key(
            &headers_with("x-api-key", "test-api-secret-extra"),
            &config
        )
        .is_err());
        assert!(require_api_key(&HeaderMap::new(), &config).is_err());
        let mut empty = config.clone();
        empty.api_shared_secret.clear();
        assert!(require_api_key(
            &headers_with("x-api-key", ""),
            &empty
        )
        .is_err());
    }

    #[test]
    fn user_tokens_reject_challenge_and_admin_subjects() {
        let config = Config::test_default();
        let user_token = issue_token_with_ttl(&config, "google:user-1", "a@b.test", 60, 3)
            .expect("token issued");
        let claims = verify_user_claims(&config, &user_token).expect("user token valid");
        assert_eq!(claims.sub, "google:user-1");
        assert_eq!(claims.ver, 3);
        assert!(!claims.jti.is_empty());

        for subject in ["totp:google:user-1", "admin-challenge", "admin-console"] {
            let token = issue_token_with_ttl(&config, subject, "", 60, 0).expect("token issued");
            assert!(
                verify_user_claims(&config, &token).is_none(),
                "{subject} must not authenticate as a user"
            );
            assert_eq!(
                verify_token_subject(&config, &token).as_deref(),
                Some(subject)
            );
        }
    }

    #[test]
    fn token_verification_checks_expiry_and_signature() {
        let config = Config::test_default();
        let expired = issue_token_with_ttl(&config, "google:user-1", "a@b.test", -5, 0)
            .expect("token issued");
        assert!(verify_claims(&config, &expired).is_none());

        let valid = issue_token_with_ttl(&config, "google:user-1", "a@b.test", 60, 0)
            .expect("token issued");
        let mut other = config.clone();
        other.jwt_secret = "another-secret-another-secret-00".to_string();
        assert!(verify_claims(&other, &valid).is_none());

        let mut tampered = valid.clone();
        tampered.push('x');
        assert!(verify_claims(&config, &tampered).is_none());
    }
}
