//! Coach session and message persistence for DynamoDB.

use aws_sdk_dynamodb::types::{AttributeValue, Put, TransactWriteItem};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::db::now_text;
use crate::dynamo::{DynamoRow, DynamoStore};
use crate::models::SessionRow;

pub async fn session(
    store: &DynamoStore,
    user_id: &str,
    session_id: &str,
) -> Result<Option<(SessionRow, DynamoRow)>, String> {
    let row = store
        .get("TABLE#chat_sessions", &DynamoStore::key_for_id(session_id))
        .await?;
    row.filter(|row| {
        row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
            && row.payload.get("deleted_at").is_none_or(Value::is_null)
    })
    .map(|row| {
        let session =
            serde_json::from_value(row.payload.clone()).map_err(|error| error.to_string())?;
        Ok((session, row))
    })
    .transpose()
}

pub async fn sessions(store: &DynamoStore, user_id: &str) -> Result<Vec<SessionRow>, String> {
    let mut rows: Vec<SessionRow> = store
        .list("chat_sessions")
        .await?
        .into_iter()
        .filter(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("deleted_at").is_none_or(Value::is_null)
        })
        .map(|row| serde_json::from_value(row.payload).map_err(|error| error.to_string()))
        .collect::<Result<_, _>>()?;
    rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(rows)
}

pub async fn messages(
    store: &DynamoStore,
    user_id: &str,
    session_id: &str,
) -> Result<Vec<Value>, String> {
    let mut rows: Vec<DynamoRow> = store
        .list("chat_messages")
        .await?
        .into_iter()
        .filter(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("session_id").and_then(Value::as_str) == Some(session_id)
        })
        .collect();
    rows.sort_by(|a, b| a.payload["seq"].as_i64().cmp(&b.payload["seq"].as_i64()));
    if !rows.is_empty() {
        return Ok(rows
            .into_iter()
            .map(|row| {
                json!({
                    "role": row.payload["role"],
                    "content": row.payload["content"],
                })
            })
            .collect());
    }
    let legacy = session(store, user_id, session_id).await?;
    Ok(legacy
        .and_then(|(session, _)| serde_json::from_str::<Vec<Value>>(&session.messages).ok())
        .unwrap_or_default())
}

pub async fn insert_messages(
    store: &DynamoStore,
    user_id: &str,
    session_id: &str,
    items: &[(String, String)],
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    for _ in 0..5 {
        if session(store, user_id, session_id).await?.is_none() {
            return Err("chat session not found".into());
        }
        let rows = store.list("chat_messages").await?;
        let max_seq = rows
            .iter()
            .filter(|row| {
                row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                    && row.payload.get("session_id").and_then(Value::as_str) == Some(session_id)
            })
            .filter_map(|row| row.payload.get("seq").and_then(Value::as_i64))
            .max()
            .unwrap_or(0);
        let mut actions = Vec::with_capacity(items.len());
        for (offset, (role, content)) in items.iter().enumerate() {
            let seq = max_seq + offset as i64 + 1;
            let id = format!("{session_id}:{seq}");
            let payload = json!({
                "id": id,
                "session_id": session_id,
                "user_id": user_id,
                "role": role,
                "content": content,
                "seq": seq,
                "created_at": now_text(),
            });
            let put = Put::builder()
                .table_name(store.table_name())
                .item("pk", AttributeValue::S("TABLE#chat_messages".into()))
                .item("sk", AttributeValue::S(DynamoStore::key_for_id(&id)))
                .item("payload", AttributeValue::S(payload.to_string()))
                .condition_expression("attribute_not_exists(pk)")
                .build()
                .map_err(|error| error.to_string())?;
            actions.push(TransactWriteItem::builder().put(put).build());
        }
        if store.transact(actions).await.is_ok() {
            return Ok(());
        }
    }
    Err("chat message write failed".into())
}

pub async fn create_session(
    store: &DynamoStore,
    user_id: &str,
    title: &str,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let now = now_text();
    let payload = json!({
        "id": id,
        "user_id": user_id,
        "title": title,
        "messages": "[]",
        "created_at": now,
        "updated_at": now,
    });
    store
        .put(
            "chat_sessions",
            &DynamoStore::key_for_id(&id),
            &payload,
            None,
        )
        .await?;
    Ok(id)
}

pub async fn update_session(
    store: &DynamoStore,
    user_id: &str,
    session_id: &str,
    title: Option<&str>,
    messages: Option<&str>,
) -> Result<Option<SessionRow>, String> {
    for _ in 0..5 {
        let Some((_, old)) = session(store, user_id, session_id).await? else {
            return Ok(None);
        };
        let mut payload = old.payload.clone();
        if let Some(title) = title {
            payload["title"] = json!(title);
        }
        if let Some(messages) = messages {
            payload["messages"] = json!(messages);
        }
        payload["updated_at"] = json!(now_text());
        if store
            .put("chat_sessions", &old.key, &payload, Some(&old.raw_payload))
            .await
            .is_ok()
        {
            return serde_json::from_value(payload)
                .map(Some)
                .map_err(|error| error.to_string());
        }
    }
    Err("chat session update failed".into())
}

pub async fn delete_session(
    store: &DynamoStore,
    user_id: &str,
    session_id: &str,
) -> Result<bool, String> {
    for _ in 0..5 {
        let Some(old) = store
            .get("TABLE#chat_sessions", &DynamoStore::key_for_id(session_id))
            .await?
        else {
            return Ok(false);
        };
        if old.payload.get("user_id").and_then(Value::as_str) != Some(user_id) {
            return Ok(false);
        }
        if old.payload.get("deleted_at").is_none_or(Value::is_null) {
            let mut tombstone = old.payload.clone();
            tombstone["deleted_at"] = json!(now_text());
            if store
                .put(
                    "chat_sessions",
                    &old.key,
                    &tombstone,
                    Some(&old.raw_payload),
                )
                .await
                .is_err()
            {
                continue;
            }
        }
        let rows = store.list("chat_messages").await?;
        for row in rows {
            if row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("session_id").and_then(Value::as_str) == Some(session_id)
            {
                store
                    .delete_if_unchanged("chat_messages", &row.key, &row.raw_payload)
                    .await?;
            }
        }
        let current = store
            .get("TABLE#chat_sessions", &DynamoStore::key_for_id(session_id))
            .await?
            .ok_or("chat session vanished")?;
        store
            .delete_if_unchanged("chat_sessions", &current.key, &current.raw_payload)
            .await?;
        return Ok(true);
    }
    Err("chat session delete failed".into())
}
