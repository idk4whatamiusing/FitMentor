//! Shared personal-data export and account deletion.
//!
//! Used by both the self-service `/v1/user/export` + `DELETE /v1/user`
//! endpoints and the admin user export/delete/cleanup endpoints so both paths
//! cover the exact same set of partitions and S3 objects.

use serde_json::{json, Value};

use crate::auth;
use crate::config::Config;
use crate::db::now_text;
use crate::dynamo::{table_partition, user_partition, DynamoRow, DynamoStore};
use crate::dynamo_user;
use crate::handlers::community_dynamo;
use crate::media::{self, MediaStore};
use crate::models::UserRow;

pub(crate) const PLAN_TABLES: [&str; 6] = [
    "meal_plans",
    "workout_plans",
    "bmi_advice",
    "sleep_advice",
    "injury_advice",
    "form_advice",
];

/// The two identifiers a user has in DynamoDB: internal `users.id` (profiles,
/// logs, meals, milestones, subscriptions, workout completions) and subject
/// `cf_access_sub` (plans, coach, quota, community, auth records).
pub(crate) struct AccountIdentity<'a> {
    pub internal_id: &'a str,
    pub subject: &'a str,
    pub email: &'a str,
}

impl<'a> AccountIdentity<'a> {
    pub(crate) fn from_user(user: &'a UserRow) -> Self {
        Self {
            internal_id: &user.id,
            subject: &user.cf_access_sub,
            email: &user.email,
        }
    }
}

#[derive(Debug, Default, serde::Serialize)]
pub(crate) struct PurgeOutcome {
    pub object_versions_deleted: usize,
    pub media_skipped: bool,
}

async fn query_payloads(store: &DynamoStore, pk: &str) -> Result<Vec<Value>, String> {
    Ok(store
        .query(pk)
        .await?
        .into_iter()
        .map(|row| row.payload)
        .collect())
}

async fn scan_payloads(store: &DynamoStore, prefix: &str) -> Result<Vec<Value>, String> {
    let mut rows = store.scan_prefix(prefix).await?;
    rows.sort_by(|a, b| (&a.pk, &a.key).cmp(&(&b.pk, &b.key)));
    Ok(rows.into_iter().map(|row| row.payload).collect())
}

fn sanitized_user(user: &UserRow, row: &DynamoRow) -> Value {
    let passkeys: Vec<Value> = user
        .passkeys
        .as_ref()
        .map(|items| {
            items
                .iter()
                .map(|passkey| {
                    json!({
                        "id": passkey.id,
                        "name": passkey.name,
                        "createdAt": passkey.created_at,
                        "lastUsedAt": passkey.last_used_at,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "id": user.id,
        "sub": user.cf_access_sub,
        "email": user.email,
        "name": user.name,
        "createdAt": user.created_at,
        "updatedAt": row.payload.get("updated_at").cloned().unwrap_or(Value::Null),
        "accountKind": user.account_kind.as_deref().unwrap_or("real"),
        "emailVerified": user.email_verified.unwrap_or(false),
        "verified": user.verified,
        "signupSource": user.signup_source,
        "signupRef": user.signup_ref,
        "totpEnabled": user.totp_enabled.unwrap_or(false),
        "hasPassword": user.password_hash.is_some(),
        "passkeys": passkeys,
        "termsVersion": user.terms_version,
        "privacyVersion": user.privacy_version,
        "termsAcceptedAt": user.terms_accepted_at,
        "privacyAcceptedAt": user.privacy_accepted_at,
        "banned": row.payload.get("banned").and_then(Value::as_bool).unwrap_or(false),
        "bannedReason": row.payload.get("banned_reason").cloned().unwrap_or(Value::Null),
    })
}

/// Build a complete, secret-free export of one account.
pub(crate) async fn export_account(
    store: &DynamoStore,
    config: &Config,
    account: &AccountIdentity<'_>,
) -> Result<Value, String> {
    let internal = account.internal_id;
    let subject = account.subject;
    let email = account.email;
    let user_row = store
        .get_fresh(
            &table_partition("users"),
            &DynamoStore::key_for_id(internal),
        )
        .await?
        .ok_or("account not found")?;
    let user: UserRow =
        serde_json::from_value(user_row.payload.clone()).map_err(|error| error.to_string())?;
    if user.cf_access_sub != subject {
        return Err("account identity mismatch".into());
    }

    let profile = dynamo_user::find_profile(store, internal)
        .await?
        .map(|(profile, _)| profile.to_json());
    let logs = query_payloads(store, &user_partition("daily_logs", internal)).await?;
    let meals = query_payloads(store, &user_partition("meal_entries", internal)).await?;
    let milestones = query_payloads(store, &user_partition("milestones", internal)).await?;
    let subscriptions = query_payloads(store, &user_partition("subscriptions", internal)).await?;
    let quota_counters = query_payloads(store, &user_partition("ai_quota_v2", subject)).await?;
    let chat_sessions = query_payloads(store, &user_partition("chat_sessions", subject)).await?;
    let chat_messages = query_payloads(store, &user_partition("chat_messages", subject)).await?;
    let coach_facts = query_payloads(store, &user_partition("coach_facts", subject)).await?;
    let coach_summaries =
        query_payloads(store, &user_partition("coach_summaries", subject)).await?;

    let mut plans = serde_json::Map::new();
    for table in PLAN_TABLES {
        let prefix = format!("TABLE#{table}#USER#{subject}#DATE#");
        plans.insert(
            table.to_string(),
            Value::Array(scan_payloads(store, &prefix).await?),
        );
    }
    let workout_completions = scan_payloads(
        store,
        &format!("TABLE#workout_completions#USER#{internal}#DATE#"),
    )
    .await?;

    let community = community_dynamo::export_account_data(store, subject).await?;
    let posts = community.get("posts").cloned().unwrap_or_else(|| json!([]));
    let appeals: Vec<Value> = store
        .query(&table_partition("admin_appeals"))
        .await?
        .into_iter()
        .filter(|row| {
            field(row, "user_sub") == subject || email_matches(field(row, "email"), email)
        })
        .map(|row| {
            json!({
                "id": field(&row, "id"),
                "message": field(&row, "message"),
                "status": field(&row, "status"),
                "createdAt": field(&row, "created_at"),
            })
        })
        .collect();

    let mut media_keys: Vec<String> = Vec::new();
    if let Some(uploads) = community.get("mediaUploads").and_then(Value::as_array) {
        for row in uploads {
            if let Some(key) = row.get("object_key").and_then(Value::as_str) {
                if !key.is_empty() {
                    media_keys.push(key.to_string());
                }
            }
        }
    }
    if let Some(key) = profile
        .as_ref()
        .and_then(|value| value.get("avatarKey"))
        .and_then(Value::as_str)
    {
        if !key.is_empty() {
            media_keys.push(key.to_string());
        }
    }
    media_keys.sort();
    media_keys.dedup();

    let (media_storage, media_downloads) = match MediaStore::from_config(config) {
        Some(bucket) => {
            let (media_prefix, ai_prefix) = media::user_object_prefixes(subject);
            let u_keys = bucket.list_keys(&media_prefix).await?;
            let ai_keys = bucket.list_keys(&ai_prefix).await?;
            let mut all_keys = media_keys.clone();
            all_keys.extend(u_keys.iter().cloned());
            all_keys.extend(ai_keys.iter().cloned());
            all_keys.sort();
            all_keys.dedup();
            let downloads: Vec<Value> = all_keys
                .iter()
                .map(|key| {
                    json!({
                        "key": key,
                        "url": bucket.presign_get(key, media::GET_TTL_SECONDS),
                    })
                })
                .collect();
            (
                json!({ "u": u_keys, "ai": ai_keys }),
                Value::Array(downloads),
            )
        }
        None => (json!({ "u": [], "ai": [] }), json!([])),
    };

    Ok(json!({
        "exportedAt": now_text(),
        "formatVersion": 1,
        "user": sanitized_user(&user, &user_row),
        "profile": profile,
        "logs": logs,
        "meals": meals,
        "milestones": milestones,
        "plans": Value::Object(plans),
        "workoutCompletions": workout_completions,
        "chatSessions": chat_sessions,
        "chatMessages": chat_messages,
        "coachFacts": coach_facts,
        "coachSummaries": coach_summaries,
        "posts": posts,
        "subscriptions": subscriptions,
        "quotaCounters": quota_counters,
        "community": community,
        "banAppeals": appeals,
        "mediaKeys": media_keys,
        "mediaStorage": media_storage,
        "mediaDownloads": media_downloads,
    }))
}

async fn delete_partition(store: &DynamoStore, pk: &str) -> Result<usize, String> {
    let rows = store.query(pk).await?;
    let count = rows.len();
    for row in rows {
        store.delete(&row.pk, &row.key).await?;
    }
    Ok(count)
}

async fn delete_scan_rows<F>(store: &DynamoStore, prefix: &str, matches: F) -> Result<usize, String>
where
    F: Fn(&DynamoRow) -> bool,
{
    let mut deleted = 0usize;
    for row in store.scan_prefix(prefix).await? {
        if matches(&row) {
            store.delete(&row.pk, &row.key).await?;
            deleted += 1;
        }
    }
    Ok(deleted)
}

async fn delete_scan_prefix(store: &DynamoStore, prefix: &str) -> Result<usize, String> {
    delete_scan_rows(store, prefix, |_| true).await
}

fn field<'a>(row: &'a DynamoRow, name: &str) -> &'a str {
    row.payload.get(name).and_then(Value::as_str).unwrap_or("")
}

fn email_matches(value: &str, email: &str) -> bool {
    !value.is_empty() && value.eq_ignore_ascii_case(email)
}

/// The self-service delete endpoint requires an explicit `{ "confirm": "DELETE" }`
/// body so a stray request can never wipe an account.
pub(crate) fn is_delete_confirmed(body: &Value) -> bool {
    body.get("confirm").and_then(Value::as_str) == Some("DELETE")
}

fn auth_state_matches(row: &DynamoRow, subject: &str, email: &str, config: &Config) -> bool {
    if let Some(user_json) = row
        .payload
        .get("user_json")
        .and_then(Value::as_str)
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
    {
        if user_json.get("sub").and_then(Value::as_str) == Some(subject)
            || user_json
                .get("email")
                .and_then(Value::as_str)
                .is_some_and(|value| email_matches(value, email))
        {
            return true;
        }
    }
    if let Some(token) = row.payload.get("token").and_then(Value::as_str) {
        if auth::verify_user_claims(config, token)
            .is_some_and(|claims| claims.sub == subject || email_matches(&claims.email, email))
        {
            return true;
        }
    }
    false
}

/// Permanently delete an account and every personal-data row/object.
///
/// S3 media is removed first so a transient S3 failure aborts before the
/// DynamoDB user record is destroyed and can be retried safely.
pub(crate) async fn purge_account(
    store: &DynamoStore,
    config: &Config,
    account: &AccountIdentity<'_>,
) -> Result<PurgeOutcome, String> {
    let internal = account.internal_id;
    let subject = account.subject;
    let email = account.email;

    let mut outcome = PurgeOutcome::default();
    if let Some(bucket) = MediaStore::from_config(config) {
        let (media_prefix, ai_prefix) = media::user_object_prefixes(subject);
        outcome.object_versions_deleted += bucket
            .delete_prefix(&media_prefix)
            .await
            .map_err(|error| format!("media cleanup failed: {error}"))?;
        outcome.object_versions_deleted += bucket
            .delete_prefix(&ai_prefix)
            .await
            .map_err(|error| format!("media cleanup failed: {error}"))?;
    } else {
        outcome.media_skipped = true;
        tracing::warn!("media bucket not configured; skipping S3 cleanup");
    }

    // Community, DM, uploads, social mirrors, hosted communities.
    community_dynamo::purge_account_data(store, subject).await?;

    // Internal-id partitions.
    for table in [
        "profiles",
        "daily_logs",
        "meal_entries",
        "milestones",
        "subscriptions",
    ] {
        delete_partition(store, &user_partition(table, internal)).await?;
    }
    delete_scan_prefix(
        store,
        &format!("TABLE#workout_completions#USER#{internal}#DATE#"),
    )
    .await?;
    delete_scan_prefix(store, &format!("COUNTER#MEAL#{internal}#")).await?;

    // Payment-provider lookup guards pointing at this account.
    delete_scan_rows(store, "POLAR#SUB#", |row| field(row, "user_id") == internal).await?;

    // Subject partitions: coach, quota, dated plans.
    for table in [
        "chat_sessions",
        "chat_messages",
        "coach_facts",
        "coach_summaries",
        "ai_quota_v2",
    ] {
        delete_partition(store, &user_partition(table, subject)).await?;
    }
    for table in PLAN_TABLES {
        delete_scan_prefix(store, &format!("TABLE#{table}#USER#{subject}#DATE#")).await?;
    }

    // Auth records: tokens, challenges, WebAuthn/TOTP state, OAuth states,
    // login attempt rows, and ban appeals.
    delete_scan_rows(store, "TABLE#auth_tokens#TOKEN#", |row| {
        field(row, "sub") == subject || email_matches(field(row, "email"), email)
    })
    .await?;
    delete_scan_rows(store, "TABLE#auth_challenges#TOKEN#", |row| {
        let owner = field(row, "owner");
        owner == subject || owner == format!("totp:{subject}") || email_matches(owner, email)
    })
    .await?;
    let lowered_email = email.to_lowercase();
    delete_scan_rows(store, "TABLE#auth_attempts#HOUR#", |row| {
        email_matches(field(row, "email"), email)
            || row.key == DynamoStore::key_for_id(email)
            || row.key == DynamoStore::key_for_id(&lowered_email)
    })
    .await?;
    delete_scan_rows(store, "TABLE#webauthn_challenges#STATE#", |row| {
        field(row, "user_sub") == subject
    })
    .await?;
    delete_scan_rows(store, "TABLE#totp_used#CODE#", |row| {
        field(row, "key") == subject
    })
    .await?;
    delete_scan_rows(store, "TABLE#google_auth_states#STATE#", |row| {
        auth_state_matches(row, subject, email, config)
    })
    .await?;
    // admin_appeals only holds appeals; remove only rows for this account.
    let appeals = store.query(&table_partition("admin_appeals")).await?;
    for row in appeals {
        if field(&row, "user_sub") == subject || email_matches(field(&row, "email"), email) {
            store.delete(&row.pk, &row.key).await?;
        }
    }

    // Block implicit resurrection (e.g. a stale web session calling /me)
    // before removing the identity lookups and user row.
    dynamo_user::mark_account_deleted(store, subject).await?;

    let finalize = async {
        // Identity lookups (only when still pointing at this internal id).
        let subject_pk = format!("IDENTITY#SUB#{subject}");
        if let Some(row) = store.get_fresh(&subject_pk, "LOOKUP").await? {
            if row.payload.get("user_id").and_then(Value::as_str) == Some(internal) {
                store.delete(&subject_pk, "LOOKUP").await?;
            }
        }
        let email_pk = format!("IDENTITY#EMAIL#{}", email.to_lowercase());
        if let Some(row) = store.get_fresh(&email_pk, "LOOKUP").await? {
            if row.payload.get("user_id").and_then(Value::as_str) == Some(internal) {
                store.delete(&email_pk, "LOOKUP").await?;
            }
        }

        // Delete the user row last.
        store
            .delete(
                &table_partition("users"),
                &DynamoStore::key_for_id(internal),
            )
            .await?;
        Ok::<(), String>(())
    }
    .await;
    if let Err(error) = finalize {
        // Roll back the tombstone so the account can still be retried/deleted.
        dynamo_user::clear_account_deleted(store, subject).await;
        return Err(error);
    }

    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delete_confirmation_requires_exact_token() {
        assert!(is_delete_confirmed(&json!({ "confirm": "DELETE" })));
        assert!(!is_delete_confirmed(&json!({ "confirm": "delete" })));
        assert!(!is_delete_confirmed(&json!({ "confirm": "DELETE " })));
        assert!(!is_delete_confirmed(&json!({ "confirm": true })));
        assert!(!is_delete_confirmed(&json!({})));
    }

    #[test]
    fn sanitized_user_omits_credentials_and_internal_notes() {
        let user: UserRow = serde_json::from_value(json!({
            "id": "u-internal-1",
            "cf_access_sub": "google:123",
            "email": "person@example.com",
            "name": "Person",
            "created_at": "2026-01-01T00:00:00Z",
            "password_hash": "$argon2id$secret-hash-marker",
            "totp_secret_enc": "secret-totp-marker",
            "totp_enabled": true,
            "recovery_code_hashes": ["recovery-hash-marker"],
            "admin_notes": "internal admin note marker",
            "admin_tags": ["internal-tag-marker"],
            "email_verified": true,
            "passkeys": [{
                "id": "pk-1",
                "name": "Laptop",
                "credential": { "x": [1, 2], "y": [3, 4], "counter": 7 },
                "created_at": "2026-01-02T00:00:00Z",
                "last_used_at": null
            }]
        }))
        .expect("valid user row");
        let row = DynamoRow {
            pk: table_partition("users"),
            key: DynamoStore::key_for_id("u-internal-1"),
            payload: json!({
                "id": "u-internal-1",
                "cf_access_sub": "google:123",
                "email": "person@example.com",
                "name": "Person",
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-02T00:00:00Z",
                "banned": false,
                "banned_reason": null,
                "password_hash": "$argon2id$secret-hash-marker",
                "totp_secret_enc": "secret-totp-marker",
                "recovery_code_hashes": ["recovery-hash-marker"],
                "admin_notes": "internal admin note marker"
            }),
            raw_payload: "{}".into(),
        };

        let sanitized = sanitized_user(&user, &row);
        let text = sanitized.to_string();
        for secret in [
            "secret-hash-marker",
            "secret-totp-marker",
            "recovery-hash-marker",
            "internal admin note marker",
            "internal-tag-marker",
            "\"x\":",
            "\"counter\"",
            "adminNotes",
            "adminTags",
        ] {
            assert!(!text.contains(secret), "export leaked {secret}: {text}");
        }
        assert_eq!(sanitized["hasPassword"], json!(true));
        assert_eq!(sanitized["totpEnabled"], json!(true));
        assert_eq!(sanitized["emailVerified"], json!(true));
        assert_eq!(sanitized["passkeys"][0]["id"], json!("pk-1"));
        assert_eq!(sanitized["passkeys"][0]["name"], json!("Laptop"));
        assert!(sanitized["passkeys"][0].get("credential").is_none());
    }

    #[test]
    fn email_matches_is_case_insensitive_and_ignores_empty() {
        assert!(email_matches("Person@Example.com", "person@example.com"));
        assert!(!email_matches("", ""));
        assert!(!email_matches("other@example.com", "person@example.com"));
    }
}
