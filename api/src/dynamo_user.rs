//! User and profile operations for the DynamoDB backend.

use aws_sdk_dynamodb::types::{AttributeValue, Delete, Put, TransactWriteItem};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::db::now_text;
use crate::dynamo::{DynamoRow, DynamoStore};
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
    let put = Put::builder()
        .table_name(store.table_name())
        .item("pk", AttributeValue::S(pk))
        .item("sk", AttributeValue::S("LOOKUP".into()))
        .item(
            "payload",
            AttributeValue::S(json!({ "user_id": user_id }).to_string()),
        )
        .condition_expression("attribute_not_exists(pk)")
        .build()
        .map_err(|error| error.to_string())?;
    Ok(TransactWriteItem::builder().put(put).build())
}

fn user_item(
    store: &DynamoStore,
    user_id: &str,
    payload: &Value,
    old: Option<&str>,
) -> Result<TransactWriteItem, String> {
    let mut put = Put::builder()
        .table_name(store.table_name())
        .item("pk", AttributeValue::S("TABLE#users".into()))
        .item("sk", AttributeValue::S(DynamoStore::key_for_id(user_id)))
        .item("payload", AttributeValue::S(payload.to_string()));
    put = match old {
        Some(value) => put
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(value.into())),
        None => put.condition_expression("attribute_not_exists(pk)"),
    };
    Ok(TransactWriteItem::builder()
        .put(put.build().map_err(|error| error.to_string())?)
        .build())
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
        .get("TABLE#users", &DynamoStore::key_for_id(id))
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
        .get("TABLE#users", &DynamoStore::key_for_id(id))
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
        if let Some((user, row)) = find_user(store, subject).await? {
            let mut updated = row.payload.clone();
            updated["email"] = Value::String(email.to_owned());
            if let Some(name) = name.filter(|value| !value.is_empty()) {
                updated["name"] = Value::String(name.to_owned());
            }
            updated["updated_at"] = Value::String(now_text());
            if user.email.to_lowercase() == email.to_lowercase() {
                if store
                    .put("users", &row.key, &updated, Some(&row.raw_payload))
                    .await
                    .is_ok()
                {
                    return serde_json::from_value(updated).map_err(|error| error.to_string());
                }
                continue;
            }
            let old_lookup = store
                .get(&email_pk(&user.email), "LOOKUP")
                .await?
                .ok_or("old email lookup is missing")?;
            if old_lookup.payload.get("user_id").and_then(Value::as_str) != Some(&user.id) {
                return Err("old email lookup points to the wrong user".into());
            }
            let delete_old = Delete::builder()
                .table_name(store.table_name())
                .key("pk", AttributeValue::S(email_pk(&user.email)))
                .key("sk", AttributeValue::S("LOOKUP".into()))
                .condition_expression("payload = :old")
                .expression_attribute_values(":old", AttributeValue::S(old_lookup.raw_payload))
                .build()
                .map_err(|error| error.to_string())?;
            let actions = vec![
                lookup_item(store, email_pk(email), &user.id)?,
                TransactWriteItem::builder().delete(delete_old).build(),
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
    let rows = store.list("profiles").await?;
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
    let _ = store.put("profiles", &key, &payload, None).await;
    find_profile(store, user_id)
        .await?
        .map(|(profile, _)| profile)
        .ok_or_else(|| "profile create failed".into())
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
            .put("profiles", &row.key, &payload, Some(&row.raw_payload))
            .await
            .is_ok()
        {
            return serde_json::from_value(payload).map_err(|error| error.to_string());
        }
        let _ = profile;
    }
    Err("profile update failed".into())
}
