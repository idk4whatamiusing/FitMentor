//! User + profile endpoints.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::config::Config;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::handlers::user_data;
use crate::media;
use crate::models::{ProfileRow, UserRow};

fn account_error() -> ApiError {
    ApiError::Internal("account storage failed".into())
}

fn user_profile_payload(user: &UserRow, profile: Option<&ProfileRow>, config: &Config) -> Value {
    let mut payload = json!({
        "data": {
            "user": user.to_json(),
            "profile": profile.map(|p| p.to_json()),
        }
    });
    media::sign_response(&mut payload, config);
    payload
}

pub async fn get_me(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let store = &state.dynamo;
    let user = dynamo_user::upsert_user(store, &auth_user.user_id, &auth_user.email, None)
        .await
        .map_err(|_| account_error())?;
    let profile = dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    Ok(Json(user_profile_payload(
        &user,
        Some(&profile),
        &state.config,
    )))
}

/// GET /v1/user/export — complete, secret-free export of the signed-in
/// account's personal data.
pub async fn export_data(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let (user, _) = dynamo_user::find_user_row_fresh(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or(ApiError::Unauthorized)?;
    let account = user_data::AccountIdentity::from_user(&user);
    let export = user_data::export_account(&state.dynamo, &state.config, &account)
        .await
        .map_err(|error| {
            tracing::error!(%error, "account export failed");
            ApiError::Internal("account export failed".into())
        })?;
    Ok(Json(json!({ "data": export })))
}

/// DELETE /v1/user — permanently delete the signed-in account and all of its
/// personal data. Requires an explicit body `{ "confirm": "DELETE" }`.
pub async fn delete_account(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    if !user_data::is_delete_confirmed(&parsed) {
        return Err(ApiError::BadRequest(
            "Set confirm to DELETE to delete your account".into(),
        ));
    }
    let (user, _) = dynamo_user::find_user_row_fresh(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or(ApiError::Unauthorized)?;
    let account = user_data::AccountIdentity::from_user(&user);
    let outcome = user_data::purge_account(&state.dynamo, &state.config, &account)
        .await
        .map_err(|error| {
            tracing::error!(%error, "account deletion failed");
            ApiError::Internal("account deletion failed".into())
        })?;
    tracing::info!(
        user_id = %user.id,
        versions = outcome.object_versions_deleted,
        media_skipped = outcome.media_skipped,
        "account deleted"
    );
    Ok(Json(json!({ "ok": true })))
}

const RESERVED_NAME_TOKENS: &[&str] = &[
    "admin",
    "administrator",
    "support",
    "official",
    "staff",
    "moderator",
    "helpdesk",
    "system",
];

/// Display names must not impersonate staff or the product itself.
pub(crate) fn is_reserved_display_name(name: &str) -> bool {
    let compact: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect();
    if compact.contains("fitmentor") {
        return true;
    }
    name.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .any(|token| RESERVED_NAME_TOKENS.contains(&token))
}

fn validate_profile_fields(body: &Value) -> Result<(), ApiError> {
    let bad = || ApiError::BadRequest("invalid profile field".into());
    if let Some(v) = body.get("name") {
        let name = v.as_str().ok_or_else(bad)?.trim();
        if name.is_empty() || name.chars().count() > 80 || is_reserved_display_name(name) {
            return Err(bad());
        }
    }
    if let Some(v) = body.get("age") {
        let age = v.as_i64().ok_or_else(bad)?;
        if !(18..=120).contains(&age) {
            return Err(bad());
        }
    }
    let enum_check = |key: &str, allowed: &[&str]| -> Result<(), ApiError> {
        if let Some(v) = body.get(key) {
            let value = v.as_str().ok_or_else(bad)?;
            if !allowed.contains(&value) {
                return Err(bad());
            }
        }
        Ok(())
    };
    enum_check("gender", &["male", "female", "other"])?;
    enum_check(
        "goal",
        &["fat_loss", "muscle_gain", "strength", "recomp", "general"],
    )?;
    enum_check("place", &["gym", "home"])?;
    enum_check("experience", &["beginner", "intermediate", "advanced"])?;
    enum_check("diet", &["veg", "egg", "nonveg"])?;
    if let Some(v) = body.get("heightCm") {
        let n = v.as_f64().ok_or_else(bad)?;
        if !(50.0..=300.0).contains(&n) {
            return Err(bad());
        }
    }
    if let Some(v) = body.get("weightKg") {
        let n = v.as_f64().ok_or_else(bad)?;
        if !(20.0..=500.0).contains(&n) {
            return Err(bad());
        }
    }
    if let Some(v) = body.get("daysPerWeek") {
        let n = v.as_i64().ok_or_else(bad)?;
        if !(1..=7).contains(&n) {
            return Err(bad());
        }
    }
    if let Some(v) = body.get("budgetPerDay") {
        let n = v.as_i64().ok_or_else(bad)?;
        if !(0..=100_000).contains(&n) {
            return Err(bad());
        }
    }
    if let Some(v) = body.get("healthConditions") {
        let items = v.as_array().ok_or_else(bad)?;
        if items.len() > 20
            || items.iter().any(|item| {
                item.as_str()
                    .is_none_or(|text| text.trim().is_empty() || text.chars().count() > 80)
            })
        {
            return Err(bad());
        }
    }
    Ok(())
}

pub async fn update_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    validate_profile_fields(&body)?;
    let store = &state.dynamo;
    let (mut user, _) = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or_else(account_error)?;
    dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    let existing_profile = dynamo_user::find_profile(store, &user.id)
        .await
        .ok()
        .flatten()
        .map(|(profile, _)| profile);
    if let Some(name) = body.get("name").and_then(Value::as_str) {
        user = dynamo_user::upsert_user(store, &auth_user.user_id, &user.email, Some(name))
            .await
            .map_err(|_| account_error())?;
    }
    let fields = [
        ("name", "name"),
        ("age", "age"),
        ("gender", "gender"),
        ("heightCm", "height_cm"),
        ("weightKg", "weight_kg"),
        ("goal", "goal"),
        ("place", "place"),
        ("experience", "experience"),
        ("diet", "diet"),
        ("daysPerWeek", "days_per_week"),
        ("budgetPerDay", "budget_per_day"),
    ];
    let mut changes: Vec<(String, Value)> = fields
        .iter()
        .filter_map(|(input, column)| {
            body.get(*input)
                .filter(|value| !value.is_null())
                .map(|value| ((*column).to_string(), value.clone()))
        })
        .collect();
    if let Some(health) = body.get("healthConditions") {
        let nonempty = health.as_array().is_some_and(|items| !items.is_empty());
        if nonempty {
            let requested = body.get("healthConsentVersion").and_then(Value::as_str);
            let already_consented = existing_profile
                .as_ref()
                .and_then(|profile| profile.health_consent_version.as_deref())
                == Some(crate::handlers::auth_api::SUPPORTED_LEGAL_VERSION);
            if crate::handlers::auth_api::legal_version_supported(requested) {
                changes.push((
                    "health_consent_version".into(),
                    json!(crate::handlers::auth_api::SUPPORTED_LEGAL_VERSION),
                ));
                changes.push(("health_consent_at".into(), json!(crate::db::now_text())));
            } else if !already_consented {
                return Err(ApiError::BadRequest(
                    "health_consent_required: confirm consent before saving health information"
                        .into(),
                ));
            }
        } else {
            // Clearing the selections withdraws health-data consent.
            changes.push(("health_consent_version".into(), Value::Null));
            changes.push(("health_consent_at".into(), Value::Null));
        }
        changes.push((
            "health_conditions".into(),
            Value::String(health.to_string()),
        ));
    }
    if let Some(style) = body.get("avatarStyle").and_then(Value::as_str) {
        if ["initials", "illustration", "none"].contains(&style) {
            changes.push(("avatar_style".into(), json!(style)));
        }
    }
    if let Some(seed) = body.get("avatarSeed").and_then(Value::as_str) {
        let seed: String = seed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(64)
            .collect();
        changes.push(("avatar_seed".into(), json!(seed)));
    }
    if let Some(color) = body.get("avatarColor").and_then(Value::as_str) {
        const PALETTE: [&str; 8] = [
            "orange", "lime", "sky", "violet", "rose", "teal", "sand", "ink",
        ];
        if PALETTE.contains(&color) {
            changes.push(("avatar_color".into(), json!(color)));
        }
    }
    if let Some(prefs) = body.get("notificationPrefs").filter(|v| v.is_object()) {
        let sanitized = json!({
            "reply": prefs.get("reply").and_then(Value::as_bool).unwrap_or(true),
            "reshare": prefs.get("reshare").and_then(Value::as_bool).unwrap_or(true),
            "follow": prefs.get("follow").and_then(Value::as_bool).unwrap_or(true),
        });
        changes.push(("notification_prefs".into(), sanitized));
    }
    let profile = dynamo_user::update_profile(store, &user.id, &changes)
        .await
        .map_err(|_| account_error())?;
    Ok(Json(user_profile_payload(
        &user,
        Some(&profile),
        &state.config,
    )))
}

const MAX_AVATAR_BYTES: i64 = 5_000_000;

/// POST /v1/user/avatar/upload-url — presign a direct-to-S3 avatar upload.
pub async fn request_avatar_upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let Some(bucket) = media::MediaStore::from_config(&state.config) else {
        return Err(ApiError::ServiceUnavailable("media_not_configured".into()));
    };
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let content_type = body
        .get("contentType")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !["image/jpeg", "image/png", "image/webp"].contains(&content_type.as_str()) {
        return Err(ApiError::BadRequest("invalid_avatar_type".into()));
    }
    let size = body.get("size").and_then(Value::as_i64).unwrap_or(0);
    if !(1..=MAX_AVATAR_BYTES).contains(&size) {
        return Err(ApiError::BadRequest("invalid_avatar_size".into()));
    }
    let key = media::avatar_object_key(&auth_user.user_id, &content_type);
    Ok(Json(json!({
        "data": {
            "uploadUrl": bucket.presign_put(&key, &content_type, media::PUT_TTL_SECONDS),
            "key": key,
            "expiresIn": media::PUT_TTL_SECONDS,
            "headers": { "Content-Type": content_type },
        }
    })))
}

/// POST /v1/user/avatar — attach a previously uploaded avatar key to the profile.
pub async fn set_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let key = body.get("key").and_then(Value::as_str).unwrap_or("").trim();
    if key.is_empty() || !media::avatar_key_belongs_to(key, &auth_user.user_id) {
        return Err(ApiError::BadRequest("invalid_avatar_key".into()));
    }
    // Verify the actual stored size before attaching (declared size at
    // presign time is untrusted).
    if let Some(bucket) = media::MediaStore::from_config(&state.config) {
        match bucket.object_size(key).await {
            Some(size) if size <= MAX_AVATAR_BYTES as u64 => {}
            _ => return Err(ApiError::BadRequest("invalid_avatar_size".into())),
        }
    }
    let store = &state.dynamo;
    let (user, _) = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or_else(account_error)?;
    dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    let old_key = dynamo_user::find_profile(store, &user.id)
        .await
        .ok()
        .flatten()
        .and_then(|(profile, _)| profile.avatar_key);
    let profile =
        dynamo_user::update_profile(store, &user.id, &[("avatar_key".into(), json!(key))])
            .await
            .map_err(|_| account_error())?;
    if let (Some(old), Some(bucket)) = (
        old_key.filter(|old| old != key),
        media::MediaStore::from_config(&state.config),
    ) {
        if let Err(error) = bucket.delete_object(&old).await {
            tracing::warn!(%error, "failed to delete replaced avatar");
        }
    }
    Ok(Json(user_profile_payload(
        &user,
        Some(&profile),
        &state.config,
    )))
}

/// DELETE /v1/user/avatar — remove the profile avatar (falls back to initials).
pub async fn delete_avatar(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let store = &state.dynamo;
    let (user, _) = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or_else(account_error)?;
    dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    let old_key = dynamo_user::find_profile(store, &user.id)
        .await
        .ok()
        .flatten()
        .and_then(|(profile, _)| profile.avatar_key);
    let profile =
        dynamo_user::update_profile(store, &user.id, &[("avatar_key".into(), Value::Null)])
            .await
            .map_err(|_| account_error())?;
    if let (Some(old), Some(bucket)) = (old_key, media::MediaStore::from_config(&state.config)) {
        if let Err(error) = bucket.delete_object(&old).await {
            tracing::warn!(%error, "failed to delete removed avatar");
        }
    }
    Ok(Json(user_profile_payload(
        &user,
        Some(&profile),
        &state.config,
    )))
}

pub async fn update_protein_target(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let store = &state.dynamo;
    let (user, _) = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| account_error())?
        .ok_or_else(account_error)?;
    let protein = body.get("proteinG").and_then(Value::as_i64);
    dynamo_user::ensure_profile(store, &user.id)
        .await
        .map_err(|_| account_error())?;
    dynamo_user::update_profile(
        store,
        &user.id,
        &[("custom_protein_g".into(), json!(protein))],
    )
    .await
    .map_err(|_| account_error())?;
    Ok(Json(json!({ "data": { "user": user.to_json() } })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn profile_validation_rejects_bad_types_and_ranges() {
        assert!(validate_profile_fields(&json!({ "age": 17 })).is_err());
        assert!(validate_profile_fields(&json!({ "age": "30" })).is_err());
        assert!(validate_profile_fields(&json!({ "gender": "admin" })).is_err());
        assert!(validate_profile_fields(&json!({ "healthConditions": "diabetes" })).is_err());
        assert!(validate_profile_fields(&json!({ "healthConditions": ["x".repeat(81)] })).is_err());
        // Staff/product impersonation via display name is rejected.
        assert!(validate_profile_fields(&json!({ "name": "FitMentor Support" })).is_err());
        assert!(validate_profile_fields(&json!({ "name": "Admin" })).is_err());
        assert!(validate_profile_fields(&json!({ "name": "Official Coach" })).is_err());
        assert!(validate_profile_fields(&json!({ "name": "Asha Admini" })).is_ok());
        assert!(validate_profile_fields(&json!({
            "name": "Asha", "age": 30, "gender": "female", "heightCm": 165,
            "weightKg": 60, "daysPerWeek": 4, "budgetPerDay": 200,
            "healthConditions": ["asthma"]
        }))
        .is_ok());
    }
}
