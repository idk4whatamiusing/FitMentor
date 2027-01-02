//! User and profile operations for the DynamoDB backend.

use aws_sdk_dynamodb::types::TransactWriteItem;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::db::now_text;
use crate::dynamo::{table_partition, user_partition, DynamoRow, DynamoStore};
use crate::models::{ProfileRow, UserRow};

fn subject_pk(subject: &str) -> String {
    format!("IDENTITY#SUB#{subject}")
}

fn email_pk(email: &str) -> String {
    format!("IDENTITY#EMAIL#{}", email.to_lowercase())
}

fn lookup_item(
    store: &DynamoStore,
    pk: String,
    user_id: &str,
) -> Result<TransactWriteItem, String> {
    store.put_item(&pk, "LOOKUP", &json!({ "user_id": user_id }), None, None)
}

fn deleted_pk(subject: &str) -> String {
    format!("DELETED_ACCOUNT#SUB#{subject}")
}

/// Whether this subject was deleted recently (blocks implicit account
/// resurrection through `/v1/user/me` or stale sessions). A deliberate new
/// signup clears the tombstone.
pub async fn is_account_deleted(store: &DynamoStore, subject: &str) -> Result<bool, String> {
    Ok(store
        .get_fresh(&deleted_pk(subject), "RECORD")
        .await?
        .is_some())
}

/// Records a short-lived deletion tombstone keyed by subject (no email/PII).
/// It auto-expires after 30 days — longer than any session token can live.
pub async fn mark_account_deleted(store: &DynamoStore, subject: &str) -> Result<(), String> {
    let pk = deleted_pk(subject);
    let existing = store.get_fresh(&pk, "RECORD").await?;
    let expires = chrono::Utc::now().timestamp() + 30 * 86_400;
    store
        .put_with_ttl(
            &pk,
            "RECORD",
            &json!({ "deleted_at": now_text() }),
            existing.as_ref().map(|row| row.raw_payload.as_str()),
            Some(expires),
        )
        .await
}

/// Clears a deletion tombstone when a user deliberately signs up again with
/// the same identity, so a deleted account can be recreated.
pub async fn clear_account_deleted(store: &DynamoStore, subject: &str) {
    let pk = deleted_pk(subject);
    if let Ok(Some(row)) = store.get_fresh(&pk, "RECORD").await {
        let _ = store
            .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
            .await;
    }
}

fn user_item(
    store: &DynamoStore,
    user_id: &str,
    payload: &Value,
    old: Option<&str>,
) -> Result<TransactWriteItem, String> {
    store.put_item(
        &table_partition("users"),
        &DynamoStore::key_for_id(user_id),
        payload,
        old,
        None,
    )
}

fn parse_user(row: &DynamoRow) -> Result<UserRow, String> {
    serde_json::from_value(row.payload.clone()).map_err(|error| error.to_string())
}

pub async fn find_user(
    store: &DynamoStore,
    subject: &str,
) -> Result<Option<(UserRow, DynamoRow)>, String> {
    let Some(lookup) = store.get(&subject_pk(subject), "LOOKUP").await? else {
        return Ok(None);
    };
    let id = lookup
        .payload
        .get("user_id")
        .and_then(Value::as_str)
        .ok_or("subject lookup has no user_id")?;
    let row = store
        .get(&table_partition("users"), &DynamoStore::key_for_id(id))
        .await?
        .ok_or("subject lookup points to a missing user")?;
    let user = parse_user(&row)?;
    if user.cf_access_sub != subject {
        return Err("subject lookup points to the wrong user".into());
    }
    Ok(Some((user, row)))
}

/// Uncached user lookup for auth revocation/version checks.
pub async fn find_user_fresh(
    store: &DynamoStore,
    subject: &str,
) -> Result<Option<UserRow>, String> {
    Ok(find_user_row_fresh(store, subject)
        .await?
        .map(|(user, _)| user))
}

pub async fn find_user_row_fresh(
    store: &DynamoStore,
    subject: &str,
) -> Result<Option<(UserRow, DynamoRow)>, String> {
    let Some(lookup) = store.get_fresh(&subject_pk(subject), "LOOKUP").await? else {
        return Ok(None);
    };
    let id = lookup
        .payload
        .get("user_id")
        .and_then(Value::as_str)
        .ok_or("subject lookup has no user_id")?;
    let row = store
        .get_fresh(&table_partition("users"), &DynamoStore::key_for_id(id))
        .await?
        .ok_or("subject lookup points to a missing user")?;
    let user = parse_user(&row)?;
    if user.cf_access_sub != subject {
        return Err("subject lookup points to the wrong user".into());
    }
    Ok(Some((user, row)))
}

pub async fn find_user_by_email(
    store: &DynamoStore,
    email: &str,
) -> Result<Option<UserRow>, String> {
    let Some(lookup) = store.get(&email_pk(email), "LOOKUP").await? else {
        return Ok(None);
    };
    let id = lookup
        .payload
        .get("user_id")
        .and_then(Value::as_str)
        .ok_or("email lookup has no user_id")?;
    let row = store
        .get(&table_partition("users"), &DynamoStore::key_for_id(id))
        .await?
        .ok_or("email lookup points to a missing user")?;
    let user = parse_user(&row)?;
    if user.email.to_lowercase() != email.to_lowercase() {
        return Err("email lookup points to the wrong user".into());
    }
    Ok(Some(user))
}

/// Uncached email lookup for sign-in flows (fresh password/2FA/token state).
pub async fn find_user_by_email_fresh(
    store: &DynamoStore,
    email: &str,
) -> Result<Option<UserRow>, String> {
    let Some(lookup) = store.get_fresh(&email_pk(email), "LOOKUP").await? else {
        return Ok(None);
    };
    let id = lookup
        .payload
        .get("user_id")
        .and_then(Value::as_str)
        .ok_or("email lookup has no user_id")?;
    let row = store
        .get_fresh(&table_partition("users"), &DynamoStore::key_for_id(id))
        .await?
        .ok_or("email lookup points to a missing user")?;
    let user = parse_user(&row)?;
    if user.email.to_lowercase() != email.to_lowercase() {
        return Err("email lookup points to the wrong user".into());
    }
    Ok(Some(user))
}

pub async fn upsert_user(
    store: &DynamoStore,
    subject: &str,
    email: &str,
    name: Option<&str>,
) -> Result<UserRow, String> {
    if subject.is_empty() || subject.len() > 512 || email.is_empty() || email.len() > 320 {
        return Err("invalid account identity".into());
    }
    for _ in 0..4 {
        if is_account_deleted(store, subject).await? {
            return Err("account deleted".into());
        }
        if let Some((user, row)) = find_user_row_fresh(store, subject).await? {
            let mut updated = row.payload.clone();
            updated["email"] = Value::String(email.to_owned());
            if let Some(name) = name.filter(|value| !value.is_empty()) {
                updated["name"] = Value::String(name.to_owned());
            }
            updated["updated_at"] = Value::String(now_text());
            if user.email.to_lowercase() == email.to_lowercase() {
                if store
                    .put(
                        &table_partition("users"),
                        &row.key,
                        &updated,
                        Some(&row.raw_payload),
                    )
                    .await
                    .is_ok()
                {
                    return serde_json::from_value(updated).map_err(|error| error.to_string());
                }
                continue;
            }
            let old_lookup = store
                .get_fresh(&email_pk(&user.email), "LOOKUP")
                .await?
                .ok_or("old email lookup is missing")?;
            if old_lookup.payload.get("user_id").and_then(Value::as_str) != Some(&user.id) {
                return Err("old email lookup points to the wrong user".into());
            }
            let delete_old =
                store.delete_item(&email_pk(&user.email), "LOOKUP", &old_lookup.raw_payload)?;
            let actions = vec![
                lookup_item(store, email_pk(email), &user.id)?,
                delete_old,
                user_item(store, &user.id, &updated, Some(&row.raw_payload))?,
            ];
            if store.transact(actions).await.is_ok() {
                return serde_json::from_value(updated).map_err(|error| error.to_string());
            }
            continue;
        }
        let id = Uuid::new_v4().to_string();
        let now = now_text();
        let payload = json!({
            "id": id,
            "cf_access_sub": subject,
            "email": email,
            "name": name.filter(|value| !value.is_empty()).unwrap_or("Friend"),
            // Google proved ownership of the email; email: accounts start
            // unverified and flip after clicking the verification link.
            "email_verified": subject.starts_with("google:"),
            // Timestamp version ensures tokens issued before a prior deletion
            // of the same subject can never match a recreated account.
            "token_version": chrono::Utc::now().timestamp(),
            "created_at": now,
            "updated_at": now,
        });
        let actions = vec![
            lookup_item(store, subject_pk(subject), &id)?,
            lookup_item(store, email_pk(email), &id)?,
            user_item(store, &id, &payload, None)?,
        ];
        if store.transact(actions).await.is_ok() {
            return serde_json::from_value(payload).map_err(|error| error.to_string());
        }
        if store.get(&email_pk(email), "LOOKUP").await?.is_some() {
            return Err("email already belongs to another account".into());
        }
    }
    Err("account update failed".into())
}

pub async fn find_profile(
    store: &DynamoStore,
    user_id: &str,
) -> Result<Option<(ProfileRow, DynamoRow)>, String> {
    let rows = store.query(&user_partition("profiles", user_id)).await?;
    rows.into_iter()
        .find(|row| row.payload.get("user_id").and_then(Value::as_str) == Some(user_id))
        .map(|row| {
            let profile =
                serde_json::from_value(row.payload.clone()).map_err(|error| error.to_string())?;
            Ok((profile, row))
        })
        .transpose()
}

pub async fn ensure_profile(store: &DynamoStore, user_id: &str) -> Result<ProfileRow, String> {
    if let Some((profile, _)) = find_profile(store, user_id).await? {
        return Ok(profile);
    }
    let id = format!("profile:{user_id}");
    let now = now_text();
    let payload = json!({
        "id": id,
        "user_id": user_id,
        "name": "Friend",
        "age": 22,
        "gender": "male",
        "height_cm": 170,
        "weight_kg": 65,
        "goal": "muscle_gain",
        "place": "gym",
        "experience": "beginner",
        "diet": "veg",
        "days_per_week": 4,
        "budget_per_day": 150,
        "health_conditions": "[]",
        "custom_protein_g": null,
        "created_at": now,
        "updated_at": now,
    });
    let key = DynamoStore::key_for_id(&id);
    let _ = store
        .put(&user_partition("profiles", user_id), &key, &payload, None)
        .await;
    find_profile(store, user_id)
        .await?
        .map(|(profile, _)| profile)
        .ok_or_else(|| "profile create failed".into())
}

/// Set fields on the users-table row (CAS loop), e.g. password_hash,
/// email_verified, banned, signup attribution.
pub async fn set_user_fields(
    store: &DynamoStore,
    internal_id: &str,
    changes: &[(String, Value)],
) -> Result<UserRow, String> {
    for _ in 0..4 {
        let pk = table_partition("users");
        let Some(row) = store
            .get_fresh(&pk, &DynamoStore::key_for_id(internal_id))
            .await?
        else {
            return Err("user not found".into());
        };
        let mut payload = row.payload.clone();
        for (key, value) in changes {
            payload[key] = value.clone();
        }
        payload["updated_at"] = Value::String(now_text());
        if store
            .put(&pk, &row.key, &payload, Some(&row.raw_payload))
            .await
            .is_ok()
        {
            return serde_json::from_value(payload).map_err(|error| error.to_string());
        }
    }
    Err("user update failed".into())
}

pub async fn set_password_hash(
    store: &DynamoStore,
    internal_id: &str,
    hash: &str,
) -> Result<(), String> {
    set_user_fields(
        store,
        internal_id,
        &[("password_hash".to_string(), Value::String(hash.to_string()))],
    )
    .await?;
    Ok(())
}

/// Increment the account's token version, invalidating every previously
/// issued API JWT for this user. Returns the new version.
pub async fn bump_token_version(store: &DynamoStore, internal_id: &str) -> Result<i64, String> {
    for _ in 0..4 {
        let pk = table_partition("users");
        let Some(row) = store
            .get_fresh(&pk, &DynamoStore::key_for_id(internal_id))
            .await?
        else {
            return Err("user not found".into());
        };
        let current = row
            .payload
            .get("token_version")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let next = current + 1;
        let mut payload = row.payload.clone();
        payload["token_version"] = json!(next);
        payload["updated_at"] = Value::String(now_text());
        if store
            .put(&pk, &row.key, &payload, Some(&row.raw_payload))
            .await
            .is_ok()
        {
            return Ok(next);
        }
    }
    Err("user update failed".into())
}

pub async fn update_profile(
    store: &DynamoStore,
    user_id: &str,
    changes: &[(String, Value)],
) -> Result<ProfileRow, String> {
    for _ in 0..4 {
        let (profile, row) = find_profile(store, user_id)
            .await?
            .ok_or("profile not found")?;
        let mut payload = row.payload.clone();
        for (key, value) in changes {
            payload[key] = value.clone();
        }
        payload["updated_at"] = Value::String(now_text());
        if store
            .put(
                &user_partition("profiles", user_id),
                &row.key,
                &payload,
                Some(&row.raw_payload),
            )
            .await
            .is_ok()
        {
            return serde_json::from_value(payload).map_err(|error| error.to_string());
        }
        let _ = profile;
    }
    Err("profile update failed".into())
}
