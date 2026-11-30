//! Community feed, posts, likes, replies, reshares, notifications, reports,
//! and blocks.
//!
//! The front end sends lightweight "GraphQL" requests
//! (`{ query: "query feed(...)", variables: {...} }`). The old service only
//! dispatched on the operation name, so this module does the same and returns
//! `{ "data": ... }` / `{ "errors": [...] }`.

use aurora_dsql_sqlx_connector::{retry_on_occ, OCCRetryConfig};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::config::Config;
use crate::error::{ApiError, ApiResult};
use crate::media;

#[derive(Deserialize)]
struct GraphqlRequest {
    query: String,
    variables: Option<Value>,
}

fn operation_name(query: &str) -> String {
    let trimmed = query.trim_start();
    let rest = trimmed
        .strip_prefix("query")
        .or_else(|| trimmed.strip_prefix("mutation"))
        .unwrap_or("");
    rest.trim_start()
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect()
}

fn var_str(variables: &Value, key: &str) -> String {
    variables
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn var_i64(variables: &Value, key: &str, default: i64) -> i64 {
    variables
        .get(key)
        .and_then(Value::as_i64)
        .unwrap_or(default)
}

fn limit_for(variables: &Value, default: i64) -> i64 {
    var_i64(variables, "limit", default).clamp(1, 50)
}

fn media_for(variables: &Value) -> Value {
    variables.get("media").cloned().unwrap_or_else(|| json!([]))
}

fn ok(data: Value) -> Value {
    json!({ "data": data })
}

fn gql_err(message: impl Into<String>) -> Value {
    json!({ "errors": [{ "message": message.into() }] })
}

#[derive(sqlx::FromRow)]
struct PostRow {
    id: String,
    user_id: String,
    body: String,
    parent_id: Option<String>,
    reshare_id: Option<String>,
    hidden: i64,
    created_at: String,
    like_count: i64,
    liked_by_me: i64,
    reply_count: i64,
    reshare_count: i64,
    author_name: String,
}

impl PostRow {
    fn to_json(&self) -> Value {
        let body = serde_json::from_str::<Value>(&self.body)
            .unwrap_or_else(|_| json!({ "text": "", "media": [] }));
        json!({
            "id": self.id,
            "user_id": self.user_id,
            "body": body,
            "parent_id": self.parent_id,
            "reshare_id": self.reshare_id,
            "hidden": self.hidden != 0,
            "created_at": self.created_at,
            "like_count": self.like_count,
            "liked_by_me": self.liked_by_me != 0,
            "reply_count": self.reply_count,
            "reshare_count": self.reshare_count,
            "author_name": self.author_name,
        })
    }
}

#[derive(sqlx::FromRow)]
struct NotificationRow {
    id: String,
    actor_id: String,
    post_id: Option<String>,
    #[sqlx(rename = "type")]
    type_: String,
    read: i64,
    created_at: String,
}

impl NotificationRow {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "actor_id": self.actor_id,
            "post_id": self.post_id,
            "type": self.type_,
            "read": self.read != 0,
            "created_at": self.created_at,
        })
    }
}

const POST_SELECT: &str = "
SELECT p.id, p.user_id, p.body, p.parent_id, p.reshare_id, p.hidden, p.created_at,
       (SELECT COUNT(*) FROM community_likes l WHERE l.post_id = p.id) AS like_count,
       (SELECT COUNT(*) FROM community_likes l WHERE l.post_id = p.id AND l.user_id = $1) AS liked_by_me,
       (SELECT COUNT(*) FROM community_posts r WHERE r.parent_id = p.id) AS reply_count,
       (SELECT COUNT(*) FROM community_posts r WHERE r.reshare_id = p.id) AS reshare_count,
       p.author_name
FROM community_posts p
";

const FEED_FILTER: &str = "
WHERE p.parent_id IS NULL AND p.hidden = 0
  AND NOT EXISTS (
      SELECT 1 FROM community_blocks b
      WHERE (b.blocker_id = $1 AND b.blocked_id = p.user_id)
         OR (b.blocker_id = p.user_id AND b.blocked_id = $1)
  )
";

/// POST /v1/community/graphql
pub async fn graphql(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let request: GraphqlRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let variables = request.variables.unwrap_or_else(|| json!({}));
    let operation = operation_name(&request.query);
    let user_id = auth_user.user_id.as_str();

    let community = &state.community_pool;
    let users = &state.pool;
    let result: Result<Value, String> = match operation.as_str() {
        "feed" => feed(community, user_id, &variables).await,
        "post" => post(community, user_id, &variables).await,
        "myPosts" => my_posts(community, user_id, &variables).await,
        "search" => search(community, user_id, &variables).await,
        "notifications" => notifications(community, user_id, &variables).await,
        "unreadNotificationCount" => unread_count(community, user_id).await,
        "markNotificationsRead" => mark_read(community, user_id, "markNotificationsRead").await,
        "markAllNotificationsRead" => {
            mark_read(community, user_id, "markAllNotificationsRead").await
        }
        "createPost" => create_post(community, users, user_id, &variables).await,
        "deletePost" => delete_post(community, users, user_id, &variables).await,
        "toggleLike" => toggle_like(community, user_id, &variables).await,
        "replyToPost" => reply_to_post(community, users, user_id, &variables).await,
        "resharePost" => reshare_post(community, users, user_id, &variables).await,
        "reportPost" => report_post(community, user_id, &variables).await,
        "blockUser" => block_user(community, user_id, &variables).await,
        "unblockUser" => unblock_user(community, user_id, &variables).await,
        "requestUploadUrl" => request_upload_url(users, &state.config, user_id, &variables).await,
        _ => Err(format!("unknown_operation: {operation}")),
    };

    let mut response = match result {
        Ok(data) => ok(data),
        Err(message) => gql_err(message),
    };
    media::sign_response(&mut response, &state.config);
    Ok(Json(response))
}

async fn feed(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let limit = limit_for(variables, 20);
    let sql = format!("{POST_SELECT}{FEED_FILTER} ORDER BY p.created_at DESC LIMIT $2");
    let rows = sqlx::query_as::<_, PostRow>(sqlx::AssertSqlSafe(sql))
        .bind(user_id)
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "feed": rows.iter().map(PostRow::to_json).collect::<Vec<_>>() }))
}

async fn post(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let post_id = var_str(variables, "id");
    if post_id.is_empty() {
        return Err("post_not_found".into());
    }
    let sql = format!("{POST_SELECT} WHERE p.id = $2 AND p.hidden = 0");
    let row = sqlx::query_as::<_, PostRow>(sqlx::AssertSqlSafe(sql))
        .bind(user_id)
        .bind(&post_id)
        .fetch_optional(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    let Some(row) = row else {
        return Err("post_not_found".into());
    };

    let replies_sql = format!(
        "{POST_SELECT} WHERE p.parent_id = $2 AND p.hidden = 0 ORDER BY p.created_at ASC LIMIT 50"
    );
    let replies = sqlx::query_as::<_, PostRow>(sqlx::AssertSqlSafe(replies_sql))
        .bind(user_id)
        .bind(&post_id)
        .fetch_all(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;

    Ok(json!({
        "post": row.to_json(),
        "replies": replies.iter().map(PostRow::to_json).collect::<Vec<_>>(),
    }))
}

async fn my_posts(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let limit = limit_for(variables, 20);
    let sql = format!(
        "{POST_SELECT} WHERE p.user_id = $1 AND p.parent_id IS NULL ORDER BY p.created_at DESC LIMIT $2"
    );
    let rows = sqlx::query_as::<_, PostRow>(sqlx::AssertSqlSafe(sql))
        .bind(user_id)
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "myPosts": rows.iter().map(PostRow::to_json).collect::<Vec<_>>() }))
}

async fn search(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let query = var_str(variables, "query");
    if query.trim().is_empty() {
        return Ok(json!({ "search": [] }));
    }
    let limit = limit_for(variables, 20);
    let sql = format!(
        "{POST_SELECT}{FEED_FILTER} AND (p.body::jsonb)->>'text' ILIKE '%' || $2 || '%' \
         ORDER BY p.created_at DESC LIMIT $3"
    );
    let rows = sqlx::query_as::<_, PostRow>(sqlx::AssertSqlSafe(sql))
        .bind(user_id)
        .bind(query.trim())
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "search": rows.iter().map(PostRow::to_json).collect::<Vec<_>>() }))
}

async fn notifications(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let limit = limit_for(variables, 20);
    let rows = sqlx::query_as::<_, NotificationRow>(
        "SELECT id, actor_id, post_id, type, read, created_at
         FROM community_notifications
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2",
    )
    .bind(user_id)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({
        "notifications": rows.iter().map(NotificationRow::to_json).collect::<Vec<_>>()
    }))
}

async fn unread_count(pool: &PgPool, user_id: &str) -> Result<Value, String> {
    let count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM community_notifications WHERE user_id = $1 AND read = 0",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "unreadNotificationCount": count }))
}

async fn mark_read(pool: &PgPool, user_id: &str, key: &str) -> Result<Value, String> {
    sqlx::query("UPDATE community_notifications SET read = 1 WHERE user_id = $1")
        .bind(user_id)
        .execute(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    let mut response = serde_json::Map::new();
    response.insert(key.to_string(), Value::Bool(true));
    Ok(Value::Object(response))
}

async fn author_name(users: &PgPool, user_id: &str) -> String {
    sqlx::query_scalar::<_, String>("SELECT name FROM users WHERE cf_access_sub = $1")
        .bind(user_id)
        .fetch_optional(users)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "User".to_string())
}

#[derive(sqlx::FromRow)]
struct MediaUpload {
    object_key: String,
    kind: String,
    content_type: String,
    size_bytes: i64,
}

const SHARE_CARD_KINDS: [&str; 7] = [
    "insight",
    "progress",
    "workout",
    "meal",
    "coach",
    "milestone",
    "text",
];

fn clean_card_str(value: Option<&Value>, max: usize) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(max).collect())
}

/// Validate a share card snapshot.
///
/// The card is rendered by the client, so the server only accepts known
/// variants and bounded plain-text fields. Links and markup never survive.
fn sanitize_card(value: Option<&Value>) -> Result<Option<Value>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let Some(card) = value.as_object() else {
        return Err("invalid_card".into());
    };
    let kind = card.get("kind").and_then(Value::as_str).unwrap_or("");
    if !SHARE_CARD_KINDS.contains(&kind) {
        return Err("invalid_card".into());
    }
    let title = clean_card_str(card.get("title"), 120).ok_or_else(|| "invalid_card".to_string())?;
    let mut clean = json!({ "kind": kind, "title": title });
    for (field, max) in [
        ("subtitle", 160usize),
        ("body", 800),
        ("footnote", 120),
        ("date", 40),
    ] {
        if let Some(text) = clean_card_str(card.get(field), max) {
            clean[field] = json!(text);
        }
    }
    if let Some(stats) = card.get("stats").and_then(Value::as_array) {
        let mut clean_stats = Vec::new();
        for stat in stats.iter().take(6) {
            let label = clean_card_str(stat.get("label"), 40);
            let value = clean_card_str(stat.get("value"), 40);
            if let (Some(label), Some(value)) = (label, value) {
                clean_stats.push(json!({ "label": label, "value": value }));
            }
        }
        if !clean_stats.is_empty() {
            clean["stats"] = json!(clean_stats);
        }
    }
    Ok(Some(clean))
}

/// Build the stored body from text plus server-verified media keys.
///
/// Clients never send URLs: every key must belong to the caller and exist in
/// `media_uploads`, and the canonical metadata is read back from that row.
async fn build_body(users: &PgPool, user_id: &str, variables: &Value) -> Result<String, String> {
    let text = var_str(variables, "text").trim().to_string();
    let card = sanitize_card(variables.get("card"))?;
    let requested = media_for(variables);
    let items = requested.as_array().cloned().unwrap_or_default();
    if items.len() > 4 {
        return Err("too_many_media".into());
    }

    let mut media = Vec::with_capacity(items.len());
    for item in &items {
        let key = item.get("key").and_then(Value::as_str).unwrap_or("");
        if key.is_empty() {
            return Err("invalid_media".into());
        }
        let row = sqlx::query_as::<_, MediaUpload>(
            "SELECT object_key, kind, content_type, size_bytes
             FROM media_uploads
             WHERE object_key = $1 AND user_id = $2 AND status IN ('pending', 'claimed')",
        )
        .bind(key)
        .bind(user_id)
        .fetch_optional(users)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
        let Some(row) = row else {
            return Err("media_not_found".into());
        };

        let mut entry = json!({
            "key": row.object_key,
            "kind": row.kind,
            "content_type": row.content_type,
            "size": row.size_bytes,
        });
        for field in ["width", "height", "duration"] {
            if let Some(value) = item.get(field) {
                entry[field] = value.clone();
            }
        }
        media.push(entry);
    }

    if text.is_empty() && media.is_empty() && card.is_none() {
        return Err("empty_post".into());
    }
    if text.chars().count() > 2000 {
        return Err("post_too_long".into());
    }
    // Older clients only know `text`. A card-only post therefore keeps a
    // readable caption so it still makes sense outside this build.
    let text = if text.is_empty() {
        card.as_ref()
            .and_then(|value| value.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    } else {
        text
    };
    let mut body = json!({ "text": text, "media": media });
    if let Some(card) = card {
        body["card"] = card;
    }
    Ok(body.to_string())
}

/// Mark the media referenced by a post as claimed.
///
/// Errors are logged rather than failing the post: the post already exists,
/// and the daily cleanup treats an unclaimed object as orphaned.
async fn claim_media(users: &PgPool, user_id: &str, post_id: &str, body: &str) {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return;
    };
    let Some(items) = value.get("media").and_then(Value::as_array) else {
        return;
    };
    for item in items {
        let Some(key) = item.get("key").and_then(Value::as_str) else {
            continue;
        };
        if let Err(error) = sqlx::query(
            "UPDATE media_uploads
             SET status = 'claimed', post_id = $1, claimed_at = now()
             WHERE object_key = $2 AND user_id = $3 AND status = 'pending'",
        )
        .bind(post_id)
        .bind(key)
        .bind(user_id)
        .execute(users)
        .await
        {
            tracing::warn!(%error, key, "failed to claim media upload");
        }
    }
}

async fn request_upload_url(
    users: &PgPool,
    config: &Config,
    user_id: &str,
    variables: &Value,
) -> Result<Value, String> {
    let Some(store) = media::R2::from_config(config) else {
        return Err("media_not_configured".into());
    };

    let content_type = var_str(variables, "contentType")
        .trim()
        .to_ascii_lowercase();
    let kind = var_str(variables, "kind");
    let size = variables.get("size").and_then(Value::as_i64).unwrap_or(0);
    let duration = variables.get("duration").and_then(Value::as_i64);
    media::validate_upload(&kind, &content_type, size, duration)?;
    let kind = media::kind_for(&content_type).unwrap_or("image");

    let (daily_count, _daily_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0)::BIGINT
         FROM media_uploads
         WHERE user_id = $1 AND created_at > now() - INTERVAL '1 day'",
    )
    .bind(user_id)
    .fetch_one(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    if daily_count >= media::DAILY_UPLOAD_LIMIT {
        return Err("upload_daily_limit".into());
    }

    let stored_bytes = sqlx::query_scalar::<_, i64>(
        "SELECT COALESCE(SUM(size_bytes), 0)::BIGINT
         FROM media_uploads
         WHERE user_id = $1 AND status <> 'deleted'",
    )
    .bind(user_id)
    .fetch_one(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    if stored_bytes.saturating_add(size) > media::TOTAL_STORAGE_BYTES {
        return Err("storage_limit".into());
    }

    let key = media::object_key(user_id, &content_type);
    sqlx::query(
        "INSERT INTO media_uploads (object_key, user_id, kind, content_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(&key)
    .bind(user_id)
    .bind(kind)
    .bind(&content_type)
    .bind(size)
    .execute(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;

    let upload_url = store.presign_put(&key, &content_type, media::PUT_TTL_SECONDS);
    Ok(json!({
        "requestUploadUrl": {
            "uploadUrl": upload_url,
            "key": key,
            "kind": kind,
            "expiresIn": media::PUT_TTL_SECONDS,
            "headers": { "Content-Type": content_type },
        }
    }))
}

#[allow(clippy::too_many_arguments)]
fn build_row(
    id: String,
    user_id: &str,
    body: String,
    parent_id: Option<String>,
    reshare_id: Option<String>,
    created_at: String,
    author_name: String,
    reply_count: i64,
    reshare_count: i64,
) -> PostRow {
    PostRow {
        id,
        user_id: user_id.to_string(),
        body,
        parent_id,
        reshare_id,
        hidden: 0,
        created_at,
        like_count: 0,
        liked_by_me: 0,
        reply_count,
        reshare_count,
        author_name,
    }
}

async fn notify(
    pool: &PgPool,
    user_id: &str,
    actor_id: &str,
    post_id: &str,
    notification_type: &str,
) -> Result<(), String> {
    if user_id == actor_id {
        return Ok(());
    }
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO community_notifications (id, user_id, actor_id, post_id, type, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(user_id)
    .bind(actor_id)
    .bind(post_id)
    .bind(notification_type)
    .bind(crate::db::now_text())
    .execute(pool)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    Ok(())
}

async fn create_post(
    community: &PgPool,
    users: &PgPool,
    user_id: &str,
    variables: &Value,
) -> Result<Value, String> {
    let body = build_body(users, user_id, variables).await?;
    let author = author_name(users, user_id).await;
    let id = Uuid::new_v4().to_string();
    let created_at = crate::db::now_text();
    retry_on_occ(&OCCRetryConfig::default(), || async {
        sqlx::query(
            "INSERT INTO community_posts (id, user_id, author_name, body, created_at)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&author)
        .bind(&body)
        .bind(&created_at)
        .execute(community)
        .await
    })
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    claim_media(users, user_id, &id, &body).await;

    let row = build_row(id, user_id, body, None, None, created_at, author, 0, 0);
    Ok(json!({ "createPost": row.to_json() }))
}

async fn delete_post(
    pool: &PgPool,
    users: &PgPool,
    user_id: &str,
    variables: &Value,
) -> Result<Value, String> {
    let post_id = var_str(variables, "id");
    let result = sqlx::query("DELETE FROM community_posts WHERE id = $1 AND user_id = $2")
        .bind(&post_id)
        .bind(user_id)
        .execute(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;

    // Bytes are purged by the daily cleanup after signed GET URLs expire.
    // A reshare has its own post id, so this only touches the post's own
    // uploads and never the original post's media.
    if result.rows_affected() > 0 {
        if let Err(error) = sqlx::query(
            "UPDATE media_uploads
             SET status = 'deleted', deleted_at = now()
             WHERE post_id = $1 AND user_id = $2 AND status = 'claimed'",
        )
        .bind(&post_id)
        .bind(user_id)
        .execute(users)
        .await
        {
            tracing::warn!(%error, %post_id, "failed to release media for deleted post");
        }
    }

    Ok(json!({ "deletePost": result.rows_affected() > 0 }))
}

async fn toggle_like(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let post_id = var_str(variables, "postId");
    if post_id.is_empty() {
        return Err("post_not_found".into());
    }
    let liked = sqlx::query_scalar::<_, i64>(
        "SELECT 1 FROM community_likes WHERE post_id = $1 AND user_id = $2",
    )
    .bind(&post_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .map_err(|error| format!("query_failed: {error}"))?
    .is_some();

    if liked {
        sqlx::query("DELETE FROM community_likes WHERE post_id = $1 AND user_id = $2")
            .bind(&post_id)
            .bind(user_id)
            .execute(pool)
            .await
            .map_err(|error| format!("query_failed: {error}"))?;
    } else {
        sqlx::query(
            "INSERT INTO community_likes (post_id, user_id, created_at) VALUES ($1, $2, $3)",
        )
        .bind(&post_id)
        .bind(user_id)
        .bind(crate::db::now_text())
        .execute(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;

        if let Some(author) = sqlx::query_scalar::<_, String>(
            "SELECT user_id FROM community_posts WHERE id = $1 AND hidden = 0",
        )
        .bind(&post_id)
        .fetch_optional(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?
        {
            notify(pool, &author, user_id, &post_id, "like").await?;
        }
    }

    let count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM community_likes WHERE post_id = $1")
            .bind(&post_id)
            .fetch_one(pool)
            .await
            .map_err(|error| format!("query_failed: {error}"))?;

    Ok(json!({ "toggleLike": { "liked": !liked, "count": count } }))
}

async fn reply_to_post(
    community: &PgPool,
    users: &PgPool,
    user_id: &str,
    variables: &Value,
) -> Result<Value, String> {
    let parent_id = var_str(variables, "postId");
    if parent_id.is_empty() {
        return Err("post_not_found".into());
    }
    let parent_author = sqlx::query_scalar::<_, String>(
        "SELECT user_id FROM community_posts WHERE id = $1 AND hidden = 0",
    )
    .bind(&parent_id)
    .fetch_optional(community)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    let Some(parent_author) = parent_author else {
        return Err("post_not_found".into());
    };

    let body = build_body(users, user_id, variables).await?;
    let author = author_name(users, user_id).await;
    let id = Uuid::new_v4().to_string();
    let created_at = crate::db::now_text();
    retry_on_occ(&OCCRetryConfig::default(), || async {
        sqlx::query(
            "INSERT INTO community_posts (id, user_id, author_name, body, parent_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&author)
        .bind(&body)
        .bind(&parent_id)
        .bind(&created_at)
        .execute(community)
        .await
    })
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    claim_media(users, user_id, &id, &body).await;

    notify(community, &parent_author, user_id, &parent_id, "reply").await?;

    let row = build_row(
        id,
        user_id,
        body,
        Some(parent_id),
        None,
        created_at,
        author,
        0,
        0,
    );
    Ok(json!({ "replyToPost": row.to_json() }))
}

#[derive(sqlx::FromRow)]
struct OriginalPost {
    body: String,
    user_id: String,
}

async fn reshare_post(
    community: &PgPool,
    users: &PgPool,
    user_id: &str,
    variables: &Value,
) -> Result<Value, String> {
    let original_id = var_str(variables, "postId");
    if original_id.is_empty() {
        return Err("post_not_found".into());
    }
    let original = sqlx::query_as::<_, OriginalPost>(
        "SELECT body, user_id FROM community_posts WHERE id = $1 AND hidden = 0",
    )
    .bind(&original_id)
    .fetch_optional(community)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    let Some(original) = original else {
        return Err("post_not_found".into());
    };

    let author = author_name(users, user_id).await;
    let id = Uuid::new_v4().to_string();
    let created_at = crate::db::now_text();
    retry_on_occ(&OCCRetryConfig::default(), || async {
        sqlx::query(
            "INSERT INTO community_posts (id, user_id, author_name, body, reshare_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&author)
        .bind(&original.body)
        .bind(&original_id)
        .bind(&created_at)
        .execute(community)
        .await
    })
    .await
    .map_err(|error| format!("query_failed: {error}"))?;

    notify(
        community,
        &original.user_id,
        user_id,
        &original_id,
        "reshare",
    )
    .await?;

    let row = build_row(
        id,
        user_id,
        original.body,
        None,
        Some(original_id),
        created_at,
        author,
        0,
        0,
    );
    Ok(json!({ "resharePost": row.to_json() }))
}

async fn report_post(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let post_id = var_str(variables, "postId");
    let reason = var_str(variables, "reason");
    if post_id.is_empty() || reason.is_empty() {
        return Err("missing_post_or_reason".into());
    }
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO community_reports (id, reporter_id, post_id, reason, created_at)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(user_id)
    .bind(post_id)
    .bind(reason)
    .bind(crate::db::now_text())
    .execute(pool)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "reportPost": true }))
}

async fn block_user(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let blocked_id = var_str(variables, "userId");
    if blocked_id.is_empty() || blocked_id == user_id {
        return Err("invalid_user".into());
    }
    sqlx::query(
        "INSERT INTO community_blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (blocker_id, blocked_id) DO NOTHING",
    )
    .bind(user_id)
    .bind(blocked_id)
    .bind(crate::db::now_text())
    .execute(pool)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "blockUser": true }))
}

async fn unblock_user(pool: &PgPool, user_id: &str, variables: &Value) -> Result<Value, String> {
    let blocked_id = var_str(variables, "userId");
    sqlx::query("DELETE FROM community_blocks WHERE blocker_id = $1 AND blocked_id = $2")
        .bind(user_id)
        .bind(blocked_id)
        .execute(pool)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    Ok(json!({ "unblockUser": true }))
}

#[derive(sqlx::FromRow)]
struct BackfillPost {
    id: String,
    user_id: String,
    author_name: String,
    body: String,
    parent_id: Option<String>,
    reshare_id: Option<String>,
    hidden: i64,
    created_at: String,
}

/// Copy community rows from CockroachDB into DSQL.
///
/// Idempotent: existing ids are skipped and self-references are only filled
/// in when still null, so the endpoint can be run again after a partial copy.
pub async fn backfill(users: &PgPool, community: &PgPool) -> Result<Value, String> {
    let posts = sqlx::query_as::<_, BackfillPost>(
        "SELECT id, user_id, author_name, body, parent_id, reshare_id, hidden, created_at
         FROM community_posts ORDER BY created_at ASC",
    )
    .fetch_all(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;

    let mut posts_written = 0usize;
    for post in &posts {
        let result = sqlx::query(
            "INSERT INTO community_posts (id, user_id, author_name, body, hidden, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&post.id)
        .bind(&post.user_id)
        .bind(&post.author_name)
        .bind(&post.body)
        .bind(post.hidden)
        .bind(&post.created_at)
        .execute(community)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
        posts_written += result.rows_affected() as usize;
    }

    // Insert every row before linking replies/reshares: the self-referencing
    // foreign keys then resolve regardless of creation order.
    for post in &posts {
        if let Some(parent_id) = &post.parent_id {
            sqlx::query(
                "UPDATE community_posts SET parent_id = $1
                 WHERE id = $2 AND parent_id IS NULL",
            )
            .bind(parent_id)
            .bind(&post.id)
            .execute(community)
            .await
            .map_err(|error| format!("query_failed: {error}"))?;
        }
        if let Some(reshare_id) = &post.reshare_id {
            sqlx::query(
                "UPDATE community_posts SET reshare_id = $1
                 WHERE id = $2 AND reshare_id IS NULL",
            )
            .bind(reshare_id)
            .bind(&post.id)
            .execute(community)
            .await
            .map_err(|error| format!("query_failed: {error}"))?;
        }
    }

    let likes = sqlx::query_as::<_, (String, String, String)>(
        "SELECT post_id, user_id, created_at FROM community_likes",
    )
    .fetch_all(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    let mut likes_written = 0usize;
    for (post_id, user_id, created_at) in &likes {
        let result = sqlx::query(
            "INSERT INTO community_likes (post_id, user_id, created_at)
             VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        )
        .bind(post_id)
        .bind(user_id)
        .bind(created_at)
        .execute(community)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
        likes_written += result.rows_affected() as usize;
    }

    let notifications =
        sqlx::query_as::<_, (String, String, String, Option<String>, String, i64, String)>(
            "SELECT id, user_id, actor_id, post_id, type, read, created_at
         FROM community_notifications",
        )
        .fetch_all(users)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
    let mut notifications_written = 0usize;
    for (id, user_id, actor_id, post_id, kind, read, created_at) in &notifications {
        let result = sqlx::query(
            "INSERT INTO community_notifications
                (id, user_id, actor_id, post_id, type, read, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(id)
        .bind(user_id)
        .bind(actor_id)
        .bind(post_id)
        .bind(kind)
        .bind(read)
        .bind(created_at)
        .execute(community)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
        notifications_written += result.rows_affected() as usize;
    }

    let reports = sqlx::query_as::<_, (String, String, String, String, String)>(
        "SELECT id, reporter_id, post_id, reason, created_at FROM community_reports",
    )
    .fetch_all(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    let mut reports_written = 0usize;
    for (id, reporter_id, post_id, reason, created_at) in &reports {
        let result = sqlx::query(
            "INSERT INTO community_reports (id, reporter_id, post_id, reason, created_at)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(id)
        .bind(reporter_id)
        .bind(post_id)
        .bind(reason)
        .bind(created_at)
        .execute(community)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
        reports_written += result.rows_affected() as usize;
    }

    let blocks = sqlx::query_as::<_, (String, String, String)>(
        "SELECT blocker_id, blocked_id, created_at FROM community_blocks",
    )
    .fetch_all(users)
    .await
    .map_err(|error| format!("query_failed: {error}"))?;
    let mut blocks_written = 0usize;
    for (blocker_id, blocked_id, created_at) in &blocks {
        let result = sqlx::query(
            "INSERT INTO community_blocks (blocker_id, blocked_id, created_at)
             VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        )
        .bind(blocker_id)
        .bind(blocked_id)
        .bind(created_at)
        .execute(community)
        .await
        .map_err(|error| format!("query_failed: {error}"))?;
        blocks_written += result.rows_affected() as usize;
    }

    Ok(json!({
        "posts": posts_written,
        "likes": likes_written,
        "notifications": notifications_written,
        "reports": reports_written,
        "blocks": blocks_written,
    }))
}

#[cfg(test)]
mod tests {
    use super::sanitize_card;
    use serde_json::json;

    #[test]
    fn card_requires_a_known_kind_and_title() {
        assert!(sanitize_card(Some(&json!({ "kind": "progress" }))).is_err());
        assert!(sanitize_card(Some(&json!({ "kind": "hack", "title": "no" }))).is_err());
        assert!(sanitize_card(Some(&json!({ "kind": "progress", "title": "Week" }))).is_ok());
    }

    #[test]
    fn card_is_bounded_and_keeps_only_plain_fields() {
        let stats: Vec<_> = (0..9)
            .map(|_| json!({ "label": "L".repeat(80), "value": "V".repeat(80) }))
            .collect();
        let clean = sanitize_card(Some(&json!({
            "kind": "meal",
            "title": "T".repeat(200),
            "subtitle": "S".repeat(300),
            "body": "B".repeat(2000),
            "footnote": "F".repeat(300),
            "date": "D".repeat(80),
            "stats": stats,
            "url": "https://evil.example",
            "html": "<script>alert(1)</script>",
        })))
        .unwrap()
        .unwrap();

        assert_eq!(clean["title"].as_str().unwrap().chars().count(), 120);
        assert_eq!(clean["subtitle"].as_str().unwrap().chars().count(), 160);
        assert_eq!(clean["body"].as_str().unwrap().chars().count(), 800);
        assert_eq!(clean["footnote"].as_str().unwrap().chars().count(), 120);
        assert_eq!(clean["date"].as_str().unwrap().chars().count(), 40);
        assert_eq!(clean["stats"].as_array().unwrap().len(), 6);
        assert_eq!(
            clean["stats"][0]["label"].as_str().unwrap().chars().count(),
            40
        );
        assert!(clean.get("url").is_none());
        assert!(clean.get("html").is_none());
    }

    #[test]
    fn null_card_is_absent() {
        assert!(sanitize_card(Some(&json!(null))).unwrap().is_none());
        assert!(sanitize_card(None).unwrap().is_none());
    }
}
