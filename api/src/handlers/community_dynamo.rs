//! DynamoDB community operations. Rows retain the Neon payload shape so the
//! existing API and migrated history use the same representation.

use chrono::{Duration, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::config::Config;
use crate::db::now_text;
use crate::dynamo::{DynamoRow, DynamoStore};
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

async fn rows(store: &DynamoStore, table: &str) -> Result<Vec<DynamoRow>, String> {
    store.list(table).await.map_err(failure)
}

async fn get(store: &DynamoStore, table: &str, id: &str) -> Result<Option<DynamoRow>, String> {
    store
        .get(&format!("TABLE#{table}"), &DynamoStore::key_for_id(id))
        .await
        .map_err(failure)
}

async fn put(
    store: &DynamoStore,
    table: &str,
    key: &str,
    payload: &Value,
    old: Option<&str>,
) -> Result<(), String> {
    store.put(table, key, payload, old).await.map_err(failure)
}

fn newest(rows: &mut [DynamoRow]) {
    rows.sort_by(|a, b| s(&b.payload, "created_at").cmp(s(&a.payload, "created_at")));
}

async fn visible_feed(store: &DynamoStore, user_id: &str) -> Result<Vec<DynamoRow>, String> {
    let blocks = rows(store, "community_blocks").await?;
    let mut posts = rows(store, "community_posts").await?;
    posts.retain(|row| {
        let author = s(&row.payload, "user_id");
        row.payload.get("parent_id").is_none_or(Value::is_null)
            && n(&row.payload, "hidden") == 0
            && !blocks.iter().any(|block| {
                let blocker = s(&block.payload, "blocker_id");
                let blocked = s(&block.payload, "blocked_id");
                (blocker == user_id && blocked == author)
                    || (blocker == author && blocked == user_id)
            })
    });
    newest(&mut posts);
    Ok(posts)
}

async fn decorated(
    store: &DynamoStore,
    row: &DynamoRow,
    viewer: &str,
    all_posts: &[DynamoRow],
    likes: &[DynamoRow],
) -> Value {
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
    json!({
        "id": id,
        "user_id": s(p, "user_id"),
        "body": body,
        "parent_id": p.get("parent_id"),
        "reshare_id": p.get("reshare_id"),
        "hidden": n(p, "hidden") != 0,
        "created_at": s(p, "created_at"),
        "like_count": likes.iter().filter(|x| s(&x.payload, "post_id") == id).count(),
        "liked_by_me": likes.iter().any(|x| s(&x.payload, "post_id") == id && s(&x.payload, "user_id") == viewer),
        "reply_count": all_posts.iter().filter(|x| s(&x.payload, "parent_id") == id).count(),
        "reshare_count": all_posts.iter().filter(|x| s(&x.payload, "reshare_id") == id).count(),
        "author_name": author_name,
    })
}

async fn decorate_many(
    store: &DynamoStore,
    selected: Vec<DynamoRow>,
    viewer: &str,
) -> Result<Vec<Value>, String> {
    let posts = rows(store, "community_posts").await?;
    let likes = rows(store, "community_likes").await?;
    let mut result = Vec::with_capacity(selected.len());
    for row in &selected {
        result.push(decorated(store, row, viewer, &posts, &likes).await);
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
    put(
        store,
        "community_notifications",
        &DynamoStore::key_for_id(&id),
        &json!({
            "id": id, "user_id": recipient, "actor_id": actor, "post_id": post_id,
            "type": kind, "read": 0, "created_at": now_text(),
        }),
        None,
    )
    .await
}

fn clean_string(value: Option<&Value>, max: usize) -> Option<String> {
    let value = value?.as_str()?.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.chars().take(max).collect())
    }
}

fn sanitize_card(value: Option<&Value>) -> Result<Option<Value>, String> {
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
        let Some(upload) = get(store, "media_uploads", key).await? else {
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
    for item in items {
        let key = s(item, "key");
        if let Ok(Some(row)) = get(store, "media_uploads", key).await {
            if s(&row.payload, "user_id") == user_id && s(&row.payload, "status") == "pending" {
                let mut updated = row.payload.clone();
                updated["status"] = json!("claimed");
                updated["post_id"] = json!(post_id);
                updated["claimed_at"] = json!(now_text());
                if let Err(error) = put(
                    store,
                    "media_uploads",
                    &row.key,
                    &updated,
                    Some(&row.raw_payload),
                )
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
    put(
        store,
        "community_posts",
        &DynamoStore::key_for_id(&id),
        &payload,
        None,
    )
    .await?;
    if !is_reshare {
        claim_media(store, user_id, &id, &body).await;
    }
    let selected = get(store, "community_posts", &id)
        .await?
        .ok_or("post_not_found")?;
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
    let Some(r2) = media::R2::from_config(config) else {
        return Err("media_not_configured".into());
    };
    let content_type = arg(vars, "contentType").trim().to_ascii_lowercase();
    let kind = arg(vars, "kind");
    let size = vars.get("size").and_then(Value::as_i64).unwrap_or(0);
    let duration = vars.get("duration").and_then(Value::as_i64);
    media::validate_upload(kind, &content_type, size, duration)?;
    let kind = media::kind_for(&content_type).unwrap_or("image");
    let day_ago = Utc::now() - Duration::days(1);
    let uploads = rows(store, "media_uploads").await?;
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
    put(
        store,
        "media_uploads",
        &DynamoStore::key_for_id(&key),
        &json!({
            "object_key": key, "user_id": user_id, "kind": kind, "content_type": content_type,
            "size_bytes": size, "status": "pending", "post_id": null, "claimed_at": null,
            "created_at": now_text(), "deleted_at": null,
        }),
        None,
    )
    .await?;
    Ok(
        json!({"requestUploadUrl": { "uploadUrl": r2.presign_put(&key,&content_type,media::PUT_TTL_SECONDS),
        "key": key, "kind": kind, "expiresIn": media::PUT_TTL_SECONDS,
        "headers": {"Content-Type": content_type} }}),
    )
}

async fn delete_post_tree(store: &DynamoStore, root: &DynamoRow) -> Result<(), String> {
    let posts = rows(store, "community_posts").await?;
    let mut removed = vec![s(&root.payload, "id").to_string()];
    loop {
        let mut added = false;
        for post in &posts {
            let id = s(&post.payload, "id");
            if !removed.iter().any(|known| known == id)
                && removed
                    .iter()
                    .any(|known| known == s(&post.payload, "parent_id"))
            {
                removed.push(id.to_string());
                added = true;
            }
        }
        if !added {
            break;
        }
    }
    for table in [
        "community_likes",
        "community_notifications",
        "community_reports",
    ] {
        for row in rows(store, table).await? {
            if removed.iter().any(|id| id == s(&row.payload, "post_id")) {
                store
                    .delete_if_unchanged(table, &row.key, &row.raw_payload)
                    .await
                    .map_err(failure)?;
            }
        }
    }
    for upload in rows(store, "media_uploads").await? {
        if removed.iter().any(|id| id == s(&upload.payload, "post_id"))
            && s(&upload.payload, "status") == "claimed"
        {
            let mut updated = upload.payload.clone();
            updated["status"] = json!("deleted");
            updated["deleted_at"] = json!(now_text());
            put(
                store,
                "media_uploads",
                &upload.key,
                &updated,
                Some(&upload.raw_payload),
            )
            .await?;
        }
    }
    for post in &posts {
        if !removed.iter().any(|id| id == s(&post.payload, "id"))
            && removed
                .iter()
                .any(|id| id == s(&post.payload, "reshare_id"))
        {
            let mut updated = post.payload.clone();
            updated["reshare_id"] = Value::Null;
            put(
                store,
                "community_posts",
                &post.key,
                &updated,
                Some(&post.raw_payload),
            )
            .await?;
        }
    }
    // Children are removed before parents, like PostgreSQL's ON DELETE CASCADE.
    for id in removed.iter().rev() {
        let row = if id == s(&root.payload, "id") {
            root
        } else {
            posts
                .iter()
                .find(|post| s(&post.payload, "id") == id)
                .ok_or("post_not_found")?
        };
        store
            .delete_if_unchanged("community_posts", &row.key, &row.raw_payload)
            .await
            .map_err(failure)?;
    }
    Ok(())
}

pub async fn execute(
    store: &DynamoStore,
    config: &Config,
    user_id: &str,
    operation: &str,
    vars: &Value,
) -> Result<Value, String> {
    match operation {
        "feed" | "myPosts" | "search" => {
            let mut selected = if operation == "feed" {
                visible_feed(store, user_id).await?
            } else if operation == "myPosts" {
                let mut posts = rows(store, "community_posts").await?;
                posts.retain(|r| {
                    s(&r.payload, "user_id") == user_id
                        && r.payload.get("parent_id").is_none_or(Value::is_null)
                });
                newest(&mut posts);
                posts
            } else {
                let q = arg(vars, "query").trim().to_lowercase();
                if q.is_empty() {
                    return Ok(json!({"search": []}));
                }
                let mut posts = visible_feed(store, user_id).await?;
                posts.retain(|r| {
                    serde_json::from_str::<Value>(s(&r.payload, "body"))
                        .ok()
                        .is_some_and(|b| s(&b, "text").to_lowercase().contains(&q))
                });
                posts
            };
            selected.truncate(limit(vars));
            let key = match operation {
                "feed" => "feed",
                "myPosts" => "myPosts",
                _ => "search",
            };
            Ok(json!({ key: decorate_many(store,selected,user_id).await? }))
        }
        "post" => {
            let id = arg(vars, "id");
            let Some(post) = get(store, "community_posts", id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let mut replies = rows(store, "community_posts").await?;
            replies.retain(|r| s(&r.payload, "parent_id") == id && n(&r.payload, "hidden") == 0);
            replies.sort_by(|a, b| s(&a.payload, "created_at").cmp(s(&b.payload, "created_at")));
            replies.truncate(50);
            Ok(
                json!({"post": decorate_many(store,vec![post],user_id).await?.remove(0),
                "replies": decorate_many(store,replies,user_id).await? }),
            )
        }
        "notifications" | "unreadNotificationCount" => {
            let mut selected = rows(store, "community_notifications").await?;
            selected.retain(|r| s(&r.payload, "user_id") == user_id);
            if operation == "unreadNotificationCount" {
                return Ok(
                    json!({"unreadNotificationCount": selected.iter().filter(|r| n(&r.payload,"read") == 0).count()}),
                );
            }
            newest(&mut selected);
            selected.truncate(limit(vars));
            Ok(json!({"notifications": selected.iter().map(|r| {
                let p = &r.payload;
                json!({"id":s(p,"id"),"actor_id":s(p,"actor_id"),"post_id":p.get("post_id"),
                    "type":s(p,"type"),"read":n(p,"read") != 0,"created_at":s(p,"created_at")})
            }).collect::<Vec<_>>() }))
        }
        "markNotificationsRead" | "markAllNotificationsRead" => {
            for row in rows(store, "community_notifications").await? {
                if s(&row.payload, "user_id") == user_id && n(&row.payload, "read") == 0 {
                    let mut updated = row.payload.clone();
                    updated["read"] = json!(1);
                    put(
                        store,
                        "community_notifications",
                        &row.key,
                        &updated,
                        Some(&row.raw_payload),
                    )
                    .await?;
                }
            }
            Ok(json!({operation: true}))
        }
        "createPost" => {
            Ok(json!({"createPost":create_post(store,user_id,vars,None,None,None).await?}))
        }
        "replyToPost" => {
            let parent_id = arg(vars, "postId");
            let Some(parent) = get(store, "community_posts", parent_id)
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
            let Some(original) = get(store, "community_posts", original_id)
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
            let Some(row) = get(store, "community_posts", id).await? else {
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
            let Some(post) = get(store, "community_posts", id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let key = DynamoStore::key_for_pair(id, user_id);
            let existing = store
                .get("TABLE#community_likes", &key)
                .await
                .map_err(failure)?;
            let liked = if let Some(row) = existing {
                store
                    .delete_if_unchanged("community_likes", &row.key, &row.raw_payload)
                    .await
                    .map_err(failure)?;
                false
            } else {
                put(
                    store,
                    "community_likes",
                    &key,
                    &json!({"post_id":id,"user_id":user_id,"created_at":now_text()}),
                    None,
                )
                .await?;
                notify(store, s(&post.payload, "user_id"), user_id, id, "like").await?;
                true
            };
            let count = rows(store, "community_likes")
                .await?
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
            put(store,"community_reports",&DynamoStore::key_for_id(&report_id),&json!({
                "id":report_id,"reporter_id":user_id,"post_id":id,"reason":reason,"created_at":now_text()
            }),None).await?;
            Ok(json!({"reportPost":true}))
        }
        "blockUser" | "unblockUser" => {
            let target = arg(vars, "userId");
            if target.is_empty() || target == user_id {
                return Err("invalid_user".into());
            }
            let key = DynamoStore::key_for_pair(user_id, target);
            if operation == "blockUser" {
                if store
                    .get("TABLE#community_blocks", &key)
                    .await
                    .map_err(failure)?
                    .is_none()
                {
                    put(
                        store,
                        "community_blocks",
                        &key,
                        &json!({"blocker_id":user_id,"blocked_id":target,"created_at":now_text()}),
                        None,
                    )
                    .await?;
                }
                Ok(json!({"blockUser":true}))
            } else {
                if let Some(row) = store
                    .get("TABLE#community_blocks", &key)
                    .await
                    .map_err(failure)?
                {
                    store
                        .delete_if_unchanged("community_blocks", &key, &row.raw_payload)
                        .await
                        .map_err(failure)?;
                }
                Ok(json!({"unblockUser":true}))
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
        assert!(get(&store, "community_posts", &id)
            .await
            .expect("lookup")
            .is_none());
    }
}
