//! DynamoDB community operations. Rows use the JSON payload shape so the
//! existing API and migrated history use the same representation.
//!
//! Top-level posts live in the intentionally global feed partition
//! (`TABLE#community_posts`) and also get a per-author index row for
//! `myPosts`. Replies live under `TABLE#community_posts#PARENT#<post>` with an
//! id lookup row, likes/reports/notifications use per-post or per-user
//! partitions, and blocks keep a reverse index for feed visibility.

use chrono::{Duration, Utc};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::config::Config;
use crate::db::now_text;
use crate::dynamo::{entity_partition, table_partition, user_partition, DynamoRow, DynamoStore};
use crate::dynamo_user;
use crate::media;

fn s<'a>(value: &'a Value, field: &str) -> &'a str {
    value.get(field).and_then(Value::as_str).unwrap_or("")
}

fn arg<'a>(value: &'a Value, field: &str) -> &'a str {
    s(value, field)
}

fn n(value: &Value, field: &str) -> i64 {
    value.get(field).and_then(Value::as_i64).unwrap_or(0)
}

fn limit(variables: &Value) -> usize {
    variables
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(20)
        .clamp(1, 50) as usize
}

fn failure(error: String) -> String {
    tracing::error!(%error, "DynamoDB community request failed");
    "community_unavailable".into()
}

fn posts_feed_partition() -> String {
    table_partition("community_posts")
}

fn posts_parent_partition(parent_id: &str) -> String {
    entity_partition("community_posts", "PARENT", parent_id)
}

fn posts_user_partition(user_id: &str) -> String {
    user_partition("community_posts", user_id)
}

fn posts_id_partition(post_id: &str) -> String {
    entity_partition("community_posts", "ID", post_id)
}

fn posts_reshare_partition(original_id: &str) -> String {
    entity_partition("community_posts", "RESHARE", original_id)
}

fn likes_partition(post_id: &str) -> String {
    entity_partition("community_likes", "POST", post_id)
}

fn likes_by_user_partition(user_id: &str) -> String {
    user_partition("community_likes_by_user", user_id)
}

fn notifications_partition(user_id: &str) -> String {
    user_partition("community_notifications", user_id)
}

fn notifications_post_partition(post_id: &str) -> String {
    entity_partition("community_notifications", "POST", post_id)
}

fn reports_partition(post_id: &str) -> String {
    entity_partition("community_reports", "POST", post_id)
}

fn blocks_partition(blocker_id: &str) -> String {
    user_partition("community_blocks", blocker_id)
}

fn blocks_target_partition(blocked_id: &str) -> String {
    entity_partition("community_blocks", "TARGET", blocked_id)
}

fn uploads_partition(user_id: &str) -> String {
    user_partition("media_uploads", user_id)
}

fn is_top_level(payload: &Value) -> bool {
    payload.get("parent_id").is_none_or(Value::is_null)
}

fn post_partition(row: &DynamoRow) -> String {
    match row.payload.get("parent_id").and_then(Value::as_str) {
        Some(parent) if !parent.is_empty() => posts_parent_partition(parent),
        _ => posts_feed_partition(),
    }
}

async fn get_post(store: &DynamoStore, id: &str) -> Result<Option<DynamoRow>, String> {
    if id.is_empty() {
        return Ok(None);
    }
    if let Some(row) = store
        .get(&posts_feed_partition(), &DynamoStore::key_for_id(id))
        .await
        .map_err(failure)?
    {
        return Ok(Some(row));
    }
    let Some(lookup) = store
        .get(&posts_id_partition(id), "LOOKUP")
        .await
        .map_err(failure)?
    else {
        return Ok(None);
    };
    let parent = s(&lookup.payload, "parent_id");
    if parent.is_empty() {
        return Ok(None);
    }
    store
        .get(
            &posts_parent_partition(parent),
            &DynamoStore::key_for_id(id),
        )
        .await
        .map_err(failure)
}

async fn get_upload(
    store: &DynamoStore,
    user_id: &str,
    key: &str,
) -> Result<Option<DynamoRow>, String> {
    store
        .get(&uploads_partition(user_id), &DynamoStore::key_for_id(key))
        .await
        .map_err(failure)
}

fn newest(rows: &mut [DynamoRow]) {
    rows.sort_by(|a, b| s(&b.payload, "created_at").cmp(s(&a.payload, "created_at")));
}

async fn hidden_authors(store: &DynamoStore, user_id: &str) -> Result<HashSet<String>, String> {
    let mut hidden = HashSet::new();
    for row in store
        .query(&blocks_partition(user_id))
        .await
        .map_err(failure)?
    {
        let blocked = s(&row.payload, "blocked_id");
        if !blocked.is_empty() {
            hidden.insert(blocked.to_string());
        }
    }
    for row in store
        .query(&blocks_target_partition(user_id))
        .await
        .map_err(failure)?
    {
        let blocker = s(&row.payload, "blocker_id");
        if !blocker.is_empty() {
            hidden.insert(blocker.to_string());
        }
    }
    Ok(hidden)
}

async fn visible_feed(store: &DynamoStore, user_id: &str) -> Result<Vec<DynamoRow>, String> {
    let hidden = hidden_authors(store, user_id).await?;
    let mut posts = store
        .query(&posts_feed_partition())
        .await
        .map_err(failure)?;
    posts.retain(|row| {
        let author = s(&row.payload, "user_id");
        is_top_level(&row.payload) && n(&row.payload, "hidden") == 0 && !hidden.contains(author)
    });
    newest(&mut posts);
    Ok(posts)
}

async fn decorated(store: &DynamoStore, row: &DynamoRow, viewer: &str) -> Result<Value, String> {
    let p = &row.payload;
    let id = s(p, "id");
    let body = serde_json::from_str::<Value>(s(p, "body"))
        .unwrap_or_else(|_| json!({ "text": "", "media": [] }));
    let author_name = if s(p, "author_name").is_empty() {
        match dynamo_user::find_user(store, s(p, "user_id")).await {
            Ok(Some((user, _))) => user.name.unwrap_or_else(|| "User".into()),
            _ => "User".into(),
        }
    } else {
        s(p, "author_name").to_string()
    };
    let likes = store.query(&likes_partition(id)).await.map_err(failure)?;
    let like_count = likes
        .iter()
        .filter(|row| s(&row.payload, "post_id") == id)
        .count();
    let liked_by_me = likes
        .iter()
        .any(|row| s(&row.payload, "post_id") == id && s(&row.payload, "user_id") == viewer);
    let reply_count = store
        .query(&posts_parent_partition(id))
        .await
        .map_err(failure)?
        .iter()
        .filter(|row| s(&row.payload, "parent_id") == id)
        .count();
    let reshare_count = store
        .query(&posts_reshare_partition(id))
        .await
        .map_err(failure)?
        .iter()
        .filter(|row| !s(&row.payload, "id").is_empty())
        .count();
    Ok(json!({
        "id": id,
        "user_id": s(p, "user_id"),
        "body": body,
        "parent_id": p.get("parent_id"),
        "reshare_id": p.get("reshare_id"),
        "hidden": n(p, "hidden") != 0,
        "created_at": s(p, "created_at"),
        "like_count": like_count,
        "liked_by_me": liked_by_me,
        "reply_count": reply_count,
        "reshare_count": reshare_count,
        "author_name": author_name,
    }))
}

async fn decorate_many(
    store: &DynamoStore,
    selected: Vec<DynamoRow>,
    viewer: &str,
) -> Result<Vec<Value>, String> {
    let mut result = Vec::with_capacity(selected.len());
    for row in &selected {
        result.push(decorated(store, row, viewer).await?);
    }
    Ok(result)
}

async fn author(store: &DynamoStore, user_id: &str) -> String {
    match dynamo_user::find_user(store, user_id).await {
        Ok(Some((user, _))) => user
            .name
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "User".into()),
        _ => "User".into(),
    }
}

async fn notify(
    store: &DynamoStore,
    recipient: &str,
    actor: &str,
    post_id: &str,
    kind: &str,
) -> Result<(), String> {
    if recipient == actor {
        return Ok(());
    }
    let id = Uuid::new_v4().to_string();
    let key = DynamoStore::key_for_id(&id);
    let payload = json!({
        "id": id, "user_id": recipient, "actor_id": actor, "post_id": post_id,
        "type": kind, "read": 0, "created_at": now_text(),
    });
    let index = json!({
        "id": id, "user_id": recipient, "post_id": post_id, "type": kind,
    });
    let actions = vec![
        store
            .put_item(
                &notifications_partition(recipient),
                &key,
                &payload,
                None,
                None,
            )
            .map_err(failure)?,
        store
            .put_item(
                &notifications_post_partition(post_id),
                &key,
                &index,
                None,
                None,
            )
            .map_err(failure)?,
    ];
    store.transact(actions).await.map_err(failure)
}

fn clean_string(value: Option<&Value>, max: usize) -> Option<String> {
    let value = value?.as_str()?.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.chars().take(max).collect())
    }
}

pub(crate) fn sanitize_card(value: Option<&Value>) -> Result<Option<Value>, String> {
    let Some(card) = value.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let kind = s(card, "kind");
    if ![
        "insight",
        "progress",
        "workout",
        "meal",
        "coach",
        "milestone",
        "text",
    ]
    .contains(&kind)
    {
        return Err("invalid_card".into());
    }
    let title = clean_string(card.get("title"), 120).ok_or("invalid_card")?;
    let mut result = json!({ "kind": kind, "title": title });
    for (field, max) in [
        ("subtitle", 160),
        ("body", 800),
        ("footnote", 120),
        ("date", 40),
    ] {
        if let Some(value) = clean_string(card.get(field), max) {
            result[field] = json!(value);
        }
    }
    if let Some(stats) = card.get("stats").and_then(Value::as_array) {
        let items: Vec<_> = stats.iter().take(6).filter_map(|v| {
            Some(json!({ "label": clean_string(v.get("label"),40)?, "value": clean_string(v.get("value"),40)? }))
        }).collect();
        if !items.is_empty() {
            result["stats"] = json!(items);
        }
    }
    Ok(Some(result))
}

async fn build_body(store: &DynamoStore, user_id: &str, vars: &Value) -> Result<String, String> {
    let text = arg(vars, "text").trim();
    if text.chars().count() > 2000 {
        return Err("post_too_long".into());
    }
    let card = sanitize_card(vars.get("card"))?;
    let requested = vars
        .get("media")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if requested.len() > 4 {
        return Err("too_many_media".into());
    }
    let mut media_items = Vec::new();
    for item in requested {
        let key = s(&item, "key");
        if key.is_empty() {
            return Err("invalid_media".into());
        }
        let Some(upload) = get_upload(store, user_id, key).await? else {
            return Err("media_not_found".into());
        };
        let p = upload.payload;
        if s(&p, "user_id") != user_id || !["pending", "claimed"].contains(&s(&p, "status")) {
            return Err("media_not_found".into());
        }
        let mut entry = json!({ "key": key, "kind": s(&p,"kind"), "content_type": s(&p,"content_type"), "size": n(&p,"size_bytes") });
        for field in ["width", "height", "duration"] {
            if let Some(value) = item.get(field) {
                entry[field] = value.clone();
            }
        }
        media_items.push(entry);
    }
    if text.is_empty() && media_items.is_empty() && card.is_none() {
        return Err("empty_post".into());
    }
    let caption = if text.is_empty() {
        card.as_ref().map(|v| s(v, "title")).unwrap_or("")
    } else {
        text
    };
    let mut body = json!({ "text": caption, "media": media_items });
    if let Some(card) = card {
        body["card"] = card;
    }
    Ok(body.to_string())
}

async fn claim_media(store: &DynamoStore, user_id: &str, post_id: &str, body: &str) {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return;
    };
    let Some(items) = value.get("media").and_then(Value::as_array) else {
        return;
    };
    let partition = uploads_partition(user_id);
    for item in items {
        let key = s(item, "key");
        if let Ok(Some(row)) = get_upload(store, user_id, key).await {
            if s(&row.payload, "user_id") == user_id && s(&row.payload, "status") == "pending" {
                let mut updated = row.payload.clone();
                updated["status"] = json!("claimed");
                updated["post_id"] = json!(post_id);
                updated["claimed_at"] = json!(now_text());
                if let Err(error) = store
                    .put(&partition, &row.key, &updated, Some(&row.raw_payload))
                    .await
                {
                    tracing::warn!(%error,"failed to claim community media");
                }
            }
        }
    }
}

async fn create_post(
    store: &DynamoStore,
    user_id: &str,
    vars: &Value,
    parent: Option<String>,
    reshare: Option<String>,
    body_override: Option<String>,
) -> Result<Value, String> {
    let is_reshare = body_override.is_some();
    let body = match body_override {
        Some(value) => value,
        None => build_body(store, user_id, vars).await?,
    };
    let id = Uuid::new_v4().to_string();
    let payload = json!({ "id": id, "user_id": user_id, "author_name": author(store,user_id).await,
        "body": body, "parent_id": parent, "reshare_id": reshare, "hidden": 0, "created_at": now_text() });
    let key = DynamoStore::key_for_id(&id);
    let mut actions = Vec::new();
    if let Some(parent_id) = parent.as_deref() {
        actions.push(
            store
                .put_item(
                    &posts_parent_partition(parent_id),
                    &key,
                    &payload,
                    None,
                    None,
                )
                .map_err(failure)?,
        );
        actions.push(
            store
                .put_item(
                    &posts_id_partition(&id),
                    "LOOKUP",
                    &json!({ "parent_id": parent_id }),
                    None,
                    None,
                )
                .map_err(failure)?,
        );
    } else {
        actions.push(
            store
                .put_item(&posts_feed_partition(), &key, &payload, None, None)
                .map_err(failure)?,
        );
        actions.push(
            store
                .put_item(&posts_user_partition(user_id), &key, &payload, None, None)
                .map_err(failure)?,
        );
        if let Some(original_id) = reshare.as_deref() {
            actions.push(
                store
                    .put_item(
                        &posts_reshare_partition(original_id),
                        &key,
                        &json!({ "id": id, "user_id": user_id }),
                        None,
                        None,
                    )
                    .map_err(failure)?,
            );
        }
    }
    store.transact(actions).await.map_err(failure)?;
    if !is_reshare {
        claim_media(store, user_id, &id, &body).await;
    }
    let selected = get_post(store, &id).await?.ok_or("post_not_found")?;
    Ok(decorate_many(store, vec![selected], user_id)
        .await?
        .remove(0))
}

async fn request_upload(
    store: &DynamoStore,
    config: &Config,
    user_id: &str,
    vars: &Value,
) -> Result<Value, String> {
    let Some(bucket) = media::MediaStore::from_config(config) else {
        return Err("media_not_configured".into());
    };
    let content_type = arg(vars, "contentType").trim().to_ascii_lowercase();
    let kind = arg(vars, "kind");
    let size = vars.get("size").and_then(Value::as_i64).unwrap_or(0);
    let duration = vars.get("duration").and_then(Value::as_i64);
    media::validate_upload(kind, &content_type, size, duration)?;
    let kind = media::kind_for(&content_type).unwrap_or("image");
    let day_ago = Utc::now() - Duration::days(1);
    let uploads = store
        .query(&uploads_partition(user_id))
        .await
        .map_err(failure)?;
    let owned: Vec<_> = uploads
        .iter()
        .filter(|row| s(&row.payload, "user_id") == user_id)
        .collect();
    let count = owned
        .iter()
        .filter(|row| {
            crate::db::parse_timestamp(s(&row.payload, "created_at"))
                .is_some_and(|when| when > day_ago)
        })
        .count() as i64;
    if count >= media::DAILY_UPLOAD_LIMIT {
        return Err("upload_daily_limit".into());
    }
    let stored: i64 = owned
        .iter()
        .filter(|row| s(&row.payload, "status") != "deleted")
        .map(|row| n(&row.payload, "size_bytes"))
        .sum();
    if stored.saturating_add(size) > media::TOTAL_STORAGE_BYTES {
        return Err("storage_limit".into());
    }
    let key = media::object_key(user_id, &content_type);
    store
        .put(
            &uploads_partition(user_id),
            &DynamoStore::key_for_id(&key),
            &json!({
                "object_key": key, "user_id": user_id, "kind": kind, "content_type": content_type,
                "size_bytes": size, "status": "pending", "post_id": null, "claimed_at": null,
                "created_at": now_text(), "deleted_at": null,
            }),
            None,
        )
        .await
        .map_err(failure)?;
    Ok(
        json!({"requestUploadUrl": { "uploadUrl": bucket.presign_put(&key,&content_type,media::PUT_TTL_SECONDS),
        "key": key, "kind": kind, "expiresIn": media::PUT_TTL_SECONDS,
        "headers": {"Content-Type": content_type} }}),
    )
}

async fn collect_post_tree(store: &DynamoStore, root: DynamoRow) -> Result<Vec<DynamoRow>, String> {
    let mut rows = vec![root];
    let mut index = 0;
    while index < rows.len() {
        let id = s(&rows[index].payload, "id").to_string();
        for child in store
            .query(&posts_parent_partition(&id))
            .await
            .map_err(failure)?
        {
            if s(&child.payload, "parent_id") == id
                && !rows
                    .iter()
                    .any(|known| s(&known.payload, "id") == s(&child.payload, "id"))
            {
                rows.push(child);
            }
        }
        index += 1;
    }
    Ok(rows)
}

async fn delete_post_tree(store: &DynamoStore, root: &DynamoRow) -> Result<(), String> {
    let rows = collect_post_tree(store, clone_row(root)).await?;
    let removed: HashSet<String> = rows
        .iter()
        .map(|row| s(&row.payload, "id").to_string())
        .collect();

    for id in &removed {
        let likes_pk = likes_partition(id);
        for row in store.query(&likes_pk).await.map_err(failure)? {
            store
                .delete_if_unchanged(&likes_pk, &row.key, &row.raw_payload)
                .await
                .map_err(failure)?;
        }
        let reports_pk = reports_partition(id);
        for row in store.query(&reports_pk).await.map_err(failure)? {
            store
                .delete_if_unchanged(&reports_pk, &row.key, &row.raw_payload)
                .await
                .map_err(failure)?;
        }
        let notification_index = notifications_post_partition(id);
        for pointer in store.query(&notification_index).await.map_err(failure)? {
            let recipient = s(&pointer.payload, "user_id");
            let notification_id = s(&pointer.payload, "id");
            if !recipient.is_empty() && !notification_id.is_empty() {
                let recipient_pk = notifications_partition(recipient);
                if let Some(row) = store
                    .get(&recipient_pk, &DynamoStore::key_for_id(notification_id))
                    .await
                    .map_err(failure)?
                {
                    store
                        .delete_if_unchanged(&recipient_pk, &row.key, &row.raw_payload)
                        .await
                        .map_err(failure)?;
                }
            }
            store
                .delete_if_unchanged(&notification_index, &pointer.key, &pointer.raw_payload)
                .await
                .map_err(failure)?;
        }
    }

    // Mark media claimed by removed posts as deleted (objects are removed by
    // the scheduled cleanup after the one-hour grace period).
    for row in &rows {
        let post_id = s(&row.payload, "id");
        let author_id = s(&row.payload, "user_id");
        let Ok(body) = serde_json::from_str::<Value>(s(&row.payload, "body")) else {
            continue;
        };
        let Some(items) = body.get("media").and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            let key = s(item, "key");
            if key.is_empty() {
                continue;
            }
            let Some(upload) = get_upload(store, author_id, key).await? else {
                continue;
            };
            if s(&upload.payload, "post_id") == post_id && s(&upload.payload, "status") == "claimed"
            {
                let mut updated = upload.payload.clone();
                updated["status"] = json!("deleted");
                updated["deleted_at"] = json!(now_text());
                store
                    .put(
                        &uploads_partition(author_id),
                        &upload.key,
                        &updated,
                        Some(&upload.raw_payload),
                    )
                    .await
                    .map_err(failure)?;
            }
        }
    }

    // Clear references from surviving reshares of removed posts.
    for id in &removed {
        let index_pk = posts_reshare_partition(id);
        for pointer in store.query(&index_pk).await.map_err(failure)? {
            let reshare_post_id = s(&pointer.payload, "id");
            if reshare_post_id.is_empty() || removed.contains(reshare_post_id) {
                continue;
            }
            let Some(row) = store
                .get(
                    &posts_feed_partition(),
                    &DynamoStore::key_for_id(reshare_post_id),
                )
                .await
                .map_err(failure)?
            else {
                store
                    .delete_if_unchanged(&index_pk, &pointer.key, &pointer.raw_payload)
                    .await
                    .map_err(failure)?;
                continue;
            };
            if s(&row.payload, "reshare_id") != id {
                continue;
            }
            let mut updated = row.payload.clone();
            updated["reshare_id"] = Value::Null;
            let author_id = s(&row.payload, "user_id");
            let user_index_pk = posts_user_partition(author_id);
            let mut actions = vec![
                store
                    .put_item(
                        &posts_feed_partition(),
                        &row.key,
                        &updated,
                        Some(&row.raw_payload),
                        None,
                    )
                    .map_err(failure)?,
                store
                    .delete_item(&index_pk, &pointer.key, &pointer.raw_payload)
                    .map_err(failure)?,
            ];
            if let Some(user_row) = store
                .get(&user_index_pk, &DynamoStore::key_for_id(reshare_post_id))
                .await
                .map_err(failure)?
            {
                actions.push(
                    store
                        .put_item(
                            &user_index_pk,
                            &user_row.key,
                            &updated,
                            Some(&user_row.raw_payload),
                            None,
                        )
                        .map_err(failure)?,
                );
            }
            store.transact(actions).await.map_err(failure)?;
        }
    }

    // Children are removed before parents; remove their index rows too.
    for row in rows.iter().rev() {
        let id = s(&row.payload, "id");
        let partition = post_partition(row);
        if is_top_level(&row.payload) {
            let author_id = s(&row.payload, "user_id");
            let user_index_pk = posts_user_partition(author_id);
            if let Some(user_row) = store
                .get(&user_index_pk, &DynamoStore::key_for_id(id))
                .await
                .map_err(failure)?
            {
                store
                    .delete_if_unchanged(&user_index_pk, &user_row.key, &user_row.raw_payload)
                    .await
                    .map_err(failure)?;
            }
            let reshare_id = s(&row.payload, "reshare_id");
            if !reshare_id.is_empty() {
                let index_pk = posts_reshare_partition(reshare_id);
                if let Some(pointer) = store
                    .get(&index_pk, &DynamoStore::key_for_id(id))
                    .await
                    .map_err(failure)?
                {
                    store
                        .delete_if_unchanged(&index_pk, &pointer.key, &pointer.raw_payload)
                        .await
                        .map_err(failure)?;
                }
            }
        } else {
            let lookup_pk = posts_id_partition(id);
            if let Some(lookup) = store.get(&lookup_pk, "LOOKUP").await.map_err(failure)? {
                store
                    .delete_if_unchanged(&lookup_pk, &lookup.key, &lookup.raw_payload)
                    .await
                    .map_err(failure)?;
            }
        }
        store
            .delete_if_unchanged(&partition, &row.key, &row.raw_payload)
            .await
            .map_err(failure)?;
    }
    Ok(())
}

fn clone_row(row: &DynamoRow) -> DynamoRow {
    DynamoRow {
        key: row.key.clone(),
        payload: row.payload.clone(),
        raw_payload: row.raw_payload.clone(),
    }
}

pub async fn execute(
    store: &DynamoStore,
    config: &Config,
    user_id: &str,
    operation: &str,
    vars: &Value,
) -> Result<Value, String> {
    match operation {
        "feed" | "myPosts" | "myLikedPosts" | "search" => {
            let mut selected = if operation == "feed" {
                visible_feed(store, user_id).await?
            } else if operation == "myLikedPosts" {
                let mut mirrors = store
                    .query(&likes_by_user_partition(user_id))
                    .await
                    .map_err(failure)?;
                mirrors.retain(|row| s(&row.payload, "user_id") == user_id);
                mirrors
                    .sort_by(|a, b| s(&b.payload, "created_at").cmp(s(&a.payload, "created_at")));
                let hidden = hidden_authors(store, user_id).await?;
                let mut posts = Vec::new();
                for mirror in mirrors.into_iter().take(limit(vars).saturating_mul(3)) {
                    let post_id = s(&mirror.payload, "post_id");
                    if post_id.is_empty() {
                        continue;
                    }
                    if let Ok(Some(post)) = get_post(store, post_id).await {
                        if n(&post.payload, "hidden") == 0
                            && !hidden.contains(s(&post.payload, "user_id"))
                        {
                            posts.push(post);
                        }
                    }
                }
                posts
            } else if operation == "myPosts" {
                let mut posts = store
                    .query(&posts_user_partition(user_id))
                    .await
                    .map_err(failure)?;
                posts.retain(|row| {
                    s(&row.payload, "user_id") == user_id && is_top_level(&row.payload)
                });
                newest(&mut posts);
                posts
            } else {
                let q = arg(vars, "query").trim().to_lowercase();
                if q.is_empty() {
                    return Ok(json!({"search": []}));
                }
                let mut posts = visible_feed(store, user_id).await?;
                posts.retain(|row| {
                    serde_json::from_str::<Value>(s(&row.payload, "body"))
                        .ok()
                        .is_some_and(|b| s(&b, "text").to_lowercase().contains(&q))
                });
                posts
            };
            selected.truncate(limit(vars));
            let key = match operation {
                "feed" => "feed",
                "myPosts" => "myPosts",
                "myLikedPosts" => "myLikedPosts",
                _ => "search",
            };
            Ok(json!({ key: decorate_many(store,selected,user_id).await? }))
        }
        "post" => {
            let id = arg(vars, "id");
            let Some(post) = get_post(store, id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let mut replies = store
                .query(&posts_parent_partition(id))
                .await
                .map_err(failure)?;
            replies.retain(|r| s(&r.payload, "parent_id") == id && n(&r.payload, "hidden") == 0);
            replies.sort_by(|a, b| s(&a.payload, "created_at").cmp(s(&b.payload, "created_at")));
            replies.truncate(50);
            Ok(
                json!({"post": decorate_many(store,vec![post],user_id).await?.remove(0),
                "replies": decorate_many(store,replies,user_id).await? }),
            )
        }
        "notifications" | "unreadNotificationCount" => {
            let mut selected = store
                .query(&notifications_partition(user_id))
                .await
                .map_err(failure)?;
            selected.retain(|r| s(&r.payload, "user_id") == user_id);
            if operation == "unreadNotificationCount" {
                return Ok(
                    json!({"unreadNotificationCount": selected.iter().filter(|r| n(&r.payload,"read") == 0).count()}),
                );
            }
            newest(&mut selected);
            selected.truncate(limit(vars));
            let mut names: HashMap<String, String> = HashMap::new();
            let mut notifications = Vec::with_capacity(selected.len());
            for row in &selected {
                let p = &row.payload;
                let actor_id = s(p, "actor_id");
                let actor_name = if actor_id.is_empty() {
                    "User".to_string()
                } else if let Some(name) = names.get(actor_id) {
                    name.clone()
                } else {
                    let name = dynamo_user::find_user(store, actor_id)
                        .await
                        .ok()
                        .flatten()
                        .and_then(|(user, _)| user.name)
                        .filter(|name| !name.trim().is_empty())
                        .unwrap_or_else(|| "User".to_string());
                    names.insert(actor_id.to_string(), name.clone());
                    name
                };
                notifications.push(json!({
                    "id": s(p, "id"),
                    "actor_id": actor_id,
                    "actor_name": actor_name,
                    "post_id": p.get("post_id"),
                    "type": s(p, "type"),
                    "read": n(p, "read") != 0,
                    "created_at": s(p, "created_at"),
                }));
            }
            Ok(json!({"notifications": notifications}))
        }
        "markNotificationsRead" | "markAllNotificationsRead" => {
            let partition = notifications_partition(user_id);
            for row in store.query(&partition).await.map_err(failure)? {
                if s(&row.payload, "user_id") == user_id && n(&row.payload, "read") == 0 {
                    let mut updated = row.payload.clone();
                    updated["read"] = json!(1);
                    store
                        .put(&partition, &row.key, &updated, Some(&row.raw_payload))
                        .await
                        .map_err(failure)?;
                }
            }
            Ok(json!({operation: true}))
        }
        "createPost" => {
            Ok(json!({"createPost":create_post(store,user_id,vars,None,None,None).await?}))
        }
        "replyToPost" => {
            let parent_id = arg(vars, "postId");
            let Some(parent) = get_post(store, parent_id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let post =
                create_post(store, user_id, vars, Some(parent_id.into()), None, None).await?;
            notify(
                store,
                s(&parent.payload, "user_id"),
                user_id,
                parent_id,
                "reply",
            )
            .await?;
            Ok(json!({"replyToPost":post}))
        }
        "resharePost" => {
            let original_id = arg(vars, "postId");
            let Some(original) = get_post(store, original_id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let post = create_post(
                store,
                user_id,
                vars,
                None,
                Some(original_id.into()),
                Some(s(&original.payload, "body").into()),
            )
            .await?;
            notify(
                store,
                s(&original.payload, "user_id"),
                user_id,
                original_id,
                "reshare",
            )
            .await?;
            Ok(json!({"resharePost":post}))
        }
        "deletePost" => {
            let id = arg(vars, "id");
            let Some(row) = get_post(store, id).await? else {
                return Ok(json!({"deletePost":false}));
            };
            if s(&row.payload, "user_id") != user_id {
                return Ok(json!({"deletePost":false}));
            }
            delete_post_tree(store, &row).await?;
            Ok(json!({"deletePost":true}))
        }
        "toggleLike" => {
            let id = arg(vars, "postId");
            let Some(post) = get_post(store, id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let partition = likes_partition(id);
            let key = DynamoStore::key_for_pair(id, user_id);
            let mirror_key = DynamoStore::key_for_pair(user_id, id);
            let existing = store.get(&partition, &key).await.map_err(failure)?;
            let liked = if let Some(row) = existing {
                store
                    .delete_if_unchanged(&partition, &row.key, &row.raw_payload)
                    .await
                    .map_err(failure)?;
                if let Ok(Some(mirror)) = store
                    .get(&likes_by_user_partition(user_id), &mirror_key)
                    .await
                {
                    let _ = store
                        .delete_if_unchanged(
                            &likes_by_user_partition(user_id),
                            &mirror.key,
                            &mirror.raw_payload,
                        )
                        .await;
                }
                false
            } else {
                store
                    .put(
                        &partition,
                        &key,
                        &json!({"post_id":id,"user_id":user_id,"created_at":now_text()}),
                        None,
                    )
                    .await
                    .map_err(failure)?;
                notify(store, s(&post.payload, "user_id"), user_id, id, "like").await?;
                // Mirror under the liker so "Liked" can list their posts.
                let _ = store
                    .put(
                        &likes_by_user_partition(user_id),
                        &mirror_key,
                        &json!({"post_id":id,"user_id":user_id,"created_at":now_text()}),
                        None,
                    )
                    .await;
                true
            };
            let count = store
                .query(&partition)
                .await
                .map_err(failure)?
                .iter()
                .filter(|r| s(&r.payload, "post_id") == id)
                .count();
            Ok(json!({"toggleLike":{"liked":liked,"count":count}}))
        }
        "reportPost" => {
            let id = arg(vars, "postId");
            let reason = arg(vars, "reason");
            if id.is_empty() || reason.is_empty() {
                return Err("missing_post_or_reason".into());
            }
            let report_id = Uuid::new_v4().to_string();
            let partition = reports_partition(id);
            store
                .put(
                    &partition,
                    &DynamoStore::key_for_id(&report_id),
                    &json!({
                        "id":report_id,"reporter_id":user_id,"post_id":id,"reason":reason,"created_at":now_text()
                    }),
                    None,
                )
                .await
                .map_err(failure)?;
            Ok(json!({"reportPost":true}))
        }
        "blockUser" | "unblockUser" => {
            let target = arg(vars, "userId");
            if target.is_empty() || target == user_id {
                return Err("invalid_user".into());
            }
            let key = DynamoStore::key_for_pair(user_id, target);
            let partition = blocks_partition(user_id);
            let target_partition = blocks_target_partition(target);
            if operation == "blockUser" {
                if store
                    .get(&partition, &key)
                    .await
                    .map_err(failure)?
                    .is_none()
                {
                    let payload =
                        json!({"blocker_id":user_id,"blocked_id":target,"created_at":now_text()});
                    let actions = vec![
                        store
                            .put_item(&partition, &key, &payload, None, None)
                            .map_err(failure)?,
                        store
                            .put_item(&target_partition, &key, &payload, None, None)
                            .map_err(failure)?,
                    ];
                    if store.transact(actions).await.is_err()
                        && store
                            .get(&partition, &key)
                            .await
                            .map_err(failure)?
                            .is_none()
                    {
                        return Err(failure("block write failed".into()));
                    }
                }
                Ok(json!({"blockUser":true}))
            } else {
                for _ in 0..3 {
                    let canonical = store.get(&partition, &key).await.map_err(failure)?;
                    let reverse = store.get(&target_partition, &key).await.map_err(failure)?;
                    if canonical.is_none() && reverse.is_none() {
                        return Ok(json!({"unblockUser":true}));
                    }
                    let mut actions = Vec::new();
                    if let Some(row) = canonical {
                        actions.push(
                            store
                                .delete_item(&partition, &row.key, &row.raw_payload)
                                .map_err(failure)?,
                        );
                    }
                    if let Some(row) = reverse {
                        actions.push(
                            store
                                .delete_item(&target_partition, &row.key, &row.raw_payload)
                                .map_err(failure)?,
                        );
                    }
                    if store.transact(actions).await.is_ok() {
                        return Ok(json!({"unblockUser":true}));
                    }
                }
                Err(failure("unblock write failed".into()))
            }
        }
        "requestUploadUrl" => request_upload(store, config, user_id, vars).await,
        _ => Err(format!("unknown_operation: {operation}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn community_card_keeps_only_known_fields() {
        let card = sanitize_card(Some(
            &json!({"kind":"meal","title":"Lunch","html":"<script>"}),
        ))
        .expect("valid card")
        .expect("present card");
        assert!(card.get("html").is_none());
        assert_eq!(card["title"], "Lunch");
    }

    #[tokio::test]
    #[ignore = "requires staged DynamoDB; creates and removes synthetic posts"]
    async fn staged_community_post_lifecycle() {
        let table = std::env::var("FITMENTOR_DYNAMO_TABLE").expect("FITMENTOR_DYNAMO_TABLE");
        let aws = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
        let store = DynamoStore::new(aws_sdk_dynamodb::Client::new(&aws), table);
        let user = format!("ddb-test-{}", Uuid::new_v4());
        let config = Config::from_env().expect("test config");
        let created = execute(
            &store,
            &config,
            &user,
            "createPost",
            &json!({"text":"staged community test"}),
        )
        .await
        .expect("create");
        let id = created["createPost"]["id"]
            .as_str()
            .expect("id")
            .to_string();
        let feed = execute(&store, &config, &user, "myPosts", &json!({}))
            .await
            .expect("my posts");
        assert!(feed["myPosts"]
            .as_array()
            .expect("posts")
            .iter()
            .any(|p| p["id"] == id));
        let liked = execute(&store, &config, &user, "toggleLike", &json!({"postId":id}))
            .await
            .expect("like");
        assert_eq!(liked["toggleLike"]["liked"], true);
        let unliked = execute(&store, &config, &user, "toggleLike", &json!({"postId":id}))
            .await
            .expect("unlike");
        assert_eq!(unliked["toggleLike"]["liked"], false);
        let deleted = execute(&store, &config, &user, "deletePost", &json!({"id":id}))
            .await
            .expect("delete");
        assert_eq!(deleted["deletePost"], true);
        assert!(get_post(&store, &id).await.expect("lookup").is_none());
    }
}
