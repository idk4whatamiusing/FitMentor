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

fn votes_partition(post_id: &str) -> String {
    entity_partition("community_votes", "POST", post_id)
}

fn votes_by_user_partition(user_id: &str) -> String {
    user_partition("community_votes_by_user", user_id)
}

fn poll_votes_partition(post_id: &str) -> String {
    entity_partition("community_poll_votes", "POST", post_id)
}

fn posts_community_partition(slug: &str) -> String {
    entity_partition("community_posts", "COMMUNITY", slug)
}

fn communities_partition() -> String {
    table_partition("communities")
}

fn community_members_by_user_partition(user_id: &str) -> String {
    user_partition("community_members", user_id)
}

fn community_members_by_community_partition(slug: &str) -> String {
    entity_partition("community_members", "COMMUNITY", slug)
}

fn follows_by_user_partition(user_id: &str) -> String {
    user_partition("community_follows", user_id)
}

fn followers_by_user_partition(user_id: &str) -> String {
    user_partition("community_followers", user_id)
}

fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    out.trim_end_matches('-').to_string()
}

fn parse_dt(text: &str) -> Option<chrono::NaiveDateTime> {
    let normalized = text.replace(' ', "T");
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&normalized) {
        return Some(dt.naive_utc());
    }
    // Stored timestamps end in offsets like "+00" that RFC 3339 parsing
    // rejects; normalize "+HH"/"+HHMM" to "+HH:00"/"+HH:MM", then retry.
    let trimmed = normalized.trim_end_matches('Z');
    let fixed = match trimmed.rfind('+') {
        Some(pos) if pos > 10 => {
            let offset = &trimmed[pos + 1..];
            let digits: String = offset.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.len() == 2 && offset.len() == 2 {
                format!("{trimmed}:00")
            } else if digits.len() == 4 && offset.len() == 4 {
                format!("{}+{}:{}", &trimmed[..pos], &digits[..2], &digits[2..])
            } else {
                trimmed.to_string()
            }
        }
        _ => trimmed.to_string(),
    };
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&fixed) {
        return Some(dt.naive_utc());
    }
    let naive_text = fixed
        .rfind('+')
        .filter(|pos| *pos > 10)
        .map_or(fixed.as_str(), |pos| &fixed[..pos]);
    chrono::NaiveDateTime::parse_from_str(naive_text, "%Y-%m-%dT%H:%M:%S%.f")
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(naive_text, "%Y-%m-%dT%H:%M:%S"))
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S%.f"))
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S"))
        .ok()
}

fn parse_ts(text: &str) -> i64 {
    parse_dt(text)
        .map(|dt| dt.and_utc().timestamp())
        .unwrap_or(0)
}

fn parse_ts_millis(text: &str) -> i64 {
    parse_dt(text)
        .map(|dt| dt.and_utc().timestamp_millis())
        .unwrap_or(0)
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

#[allow(clippy::too_many_arguments)]
async fn decorated(
    store: &DynamoStore,
    row: &DynamoRow,
    viewer: &str,
    author_karma: i64,
    author_avatar_key: Option<String>,
    author_avatar_style: Option<String>,
    author_avatar_seed: Option<String>,
    author_avatar_color: Option<String>,
    author_account_kind: String,
) -> Result<Value, String> {
    let p = &row.payload;
    let id = s(p, "id");
    let mut body = serde_json::from_str::<Value>(s(p, "body"))
        .unwrap_or_else(|_| json!({ "text": "", "media": [] }));
    let author_name = if s(p, "author_name").is_empty() {
        match dynamo_user::find_user(store, s(p, "user_id")).await {
            Ok(Some((user, _))) => user.name.unwrap_or_else(|| "User".into()),
            _ => "User".into(),
        }
    } else {
        s(p, "author_name").to_string()
    };
    let (up_count, down_count, my_vote) = vote_counts(store, id, viewer).await?;
    let score = up_count - down_count;
    if let Some(poll) = body.get_mut("poll").filter(|v| v.is_object()) {
        let option_count = poll
            .get("options")
            .and_then(Value::as_array)
            .map(|options| options.len())
            .unwrap_or(0);
        let (counts, total, my_choice) = poll_counts(store, id, viewer, option_count).await?;
        poll["counts"] = json!(counts);
        poll["total_votes"] = json!(total);
        poll["my_choice"] = json!(my_choice);
    }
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
    let root_id = root_id_of(store, row).await;
    Ok(json!({
        "id": id,
        "user_id": s(p, "user_id"),
        "body": body,
        "parent_id": p.get("parent_id"),
        "reshare_id": p.get("reshare_id"),
        "community_id": p.get("community_id"),
        "flair": p.get("flair"),
        "root_id": root_id,
        "hidden": n(p, "hidden") != 0,
        "created_at": s(p, "created_at"),
        "score": score,
        "up_count": up_count,
        "down_count": down_count,
        "my_vote": my_vote,
        "like_count": up_count,
        "liked_by_me": my_vote == 1,
        "reply_count": reply_count,
        "reshare_count": reshare_count,
        "author_name": author_name,
        "author_karma": author_karma,
        "author_avatar_key": author_avatar_key,
        "author_avatar_style": author_avatar_style,
        "author_avatar_seed": author_avatar_seed,
        "author_avatar_color": author_avatar_color,
        "author_account_kind": author_account_kind,
    }))
}

async fn decorated_for(
    store: &DynamoStore,
    row: &DynamoRow,
    viewer: &str,
) -> Result<Value, String> {
    let author_id = s(&row.payload, "user_id").to_string();
    let (post_karma, comment_karma) = user_karma(store, &author_id).await.unwrap_or((0, 0));
    let (avatar_key, avatar_style, avatar_seed, avatar_color) =
        author_avatar_fields(store, &author_id).await;
    let account_kind = account_kind_of(store, &author_id).await;
    decorated(
        store,
        row,
        viewer,
        post_karma + comment_karma,
        avatar_key,
        avatar_style,
        avatar_seed,
        avatar_color,
        account_kind,
    )
    .await
}

async fn decorate_many(
    store: &DynamoStore,
    selected: Vec<DynamoRow>,
    viewer: &str,
) -> Result<Vec<Value>, String> {
    type AuthorCacheEntry = (i64, AvatarFields, String);
    let mut karma_cache: HashMap<String, AuthorCacheEntry> = HashMap::new();
    let mut result = Vec::with_capacity(selected.len());
    for row in &selected {
        let author_id = s(&row.payload, "user_id").to_string();
        let (karma, avatar_fields, account_kind) = match karma_cache.get(&author_id) {
            Some(value) => value.clone(),
            None => {
                let (post_karma, comment_karma) =
                    user_karma(store, &author_id).await.unwrap_or((0, 0));
                let total = post_karma + comment_karma;
                let avatar_fields = author_avatar_fields(store, &author_id).await;
                let account_kind = account_kind_of(store, &author_id).await;
                karma_cache.insert(
                    author_id,
                    (total, avatar_fields.clone(), account_kind.clone()),
                );
                (total, avatar_fields, account_kind)
            }
        };
        let (avatar_key, avatar_style, avatar_seed, avatar_color) = avatar_fields;
        result.push(
            decorated(
                store,
                row,
                viewer,
                karma,
                avatar_key,
                avatar_style,
                avatar_seed,
                avatar_color,
                account_kind,
            )
            .await?,
        );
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
    let prefs = match dynamo_user::find_user(store, recipient).await {
        Ok(Some((user, _))) => dynamo_user::find_profile(store, &user.id)
            .await
            .ok()
            .flatten()
            .and_then(|(profile, _)| profile.notification_prefs),
        _ => None,
    };
    let enabled = prefs
        .as_ref()
        .and_then(|value| value.get(kind))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !enabled {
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

fn sanitize_poll(value: Option<&Value>, fallback_question: &str) -> Result<Option<Value>, String> {
    let Some(poll) = value.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let question = clean_string(poll.get("question"), 200)
        .unwrap_or_else(|| fallback_question.trim().chars().take(200).collect());
    if question.is_empty() {
        return Err("invalid_poll".into());
    }
    let Some(options) = poll.get("options").and_then(Value::as_array) else {
        return Err("invalid_poll".into());
    };
    let options: Vec<String> = options
        .iter()
        .take(4)
        .filter_map(|option| clean_string(Some(option), 80))
        .collect();
    if options.len() < 2 {
        return Err("invalid_poll".into());
    }
    Ok(Some(json!({ "question": question, "options": options })))
}

fn sanitize_string_array(value: Option<&Value>, max_items: usize, max_len: usize) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(max_items)
                .filter_map(|item| clean_string(Some(item), max_len))
                .collect()
        })
        .unwrap_or_default()
}

fn string_array(payload: &Value, field: &str) -> Vec<String> {
    payload
        .get(field)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .filter(|item| !item.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn community_mods(payload: &Value) -> Vec<String> {
    let stored = string_array(payload, "mods");
    if !stored.is_empty() {
        return stored;
    }
    let creator = s(payload, "creator_id");
    if !creator.is_empty() && creator != "system" {
        vec![creator.to_string()]
    } else {
        Vec::new()
    }
}

fn is_mod(payload: &Value, user_id: &str) -> bool {
    community_mods(payload).iter().any(|id| id == user_id)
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
    let poll = sanitize_poll(vars.get("poll"), text)?;
    if text.is_empty() && media_items.is_empty() && card.is_none() && poll.is_none() {
        return Err("empty_post".into());
    }
    let caption = if text.is_empty() {
        card.as_ref()
            .map(|v| s(v, "title"))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| poll.as_ref().map(|v| s(v, "question")).unwrap_or(""))
    } else {
        text
    };
    let mut body = json!({ "text": caption, "media": media_items });
    if let Some(card) = card {
        body["card"] = card;
    }
    if let Some(poll) = poll {
        body["poll"] = poll;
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
        // Reshares never carry poll state; votes belong to the original post.
        Some(value) => serde_json::from_str::<Value>(&value)
            .map(|mut parsed| {
                if let Some(object) = parsed.as_object_mut() {
                    object.remove("poll");
                }
                parsed.to_string()
            })
            .unwrap_or(value),
        None => build_body(store, user_id, vars).await?,
    };
    let mut community_slug = String::new();
    let mut community_flairs: Vec<String> = Vec::new();
    if parent.is_none() {
        if let Some(original_id) = reshare.as_deref() {
            if let Ok(Some(original)) = get_post(store, original_id).await {
                community_slug = s(&original.payload, "community_id").to_string();
            }
        } else {
            community_slug = arg(vars, "communityId").trim().to_string();
        }
        if !community_slug.is_empty() {
            let Some(row) = store
                .get(
                    &communities_partition(),
                    &DynamoStore::key_for_id(&community_slug),
                )
                .await
                .map_err(failure)?
            else {
                return Err("community_not_found".into());
            };
            community_flairs = string_array(&row.payload, "flairs");
        }
    }
    let flair: String = if parent.is_none() && reshare.is_none() {
        arg(vars, "flair").trim().chars().take(30).collect()
    } else {
        String::new()
    };
    if !flair.is_empty()
        && !community_flairs.is_empty()
        && !community_flairs.iter().any(|allowed| allowed == &flair)
    {
        return Err("invalid_flair".into());
    }
    let id = Uuid::new_v4().to_string();
    let root_id = match parent.as_deref() {
        None => id.clone(),
        Some(parent_id) => match get_post(store, parent_id).await {
            Ok(Some(parent_row)) => root_id_of(store, &parent_row).await,
            _ => parent_id.to_string(),
        },
    };
    let payload = json!({ "id": id, "user_id": user_id, "author_name": author(store,user_id).await,
        "body": body, "parent_id": parent, "reshare_id": reshare, "hidden": 0, "created_at": now_text(),
        "community_id": if community_slug.is_empty() { Value::Null } else { json!(community_slug) },
        "flair": if flair.is_empty() { Value::Null } else { json!(flair) },
        "root_id": root_id });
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
        // Per-author index also covers replies so profiles/karma can list them.
        actions.push(
            store
                .put_item(&posts_user_partition(user_id), &key, &payload, None, None)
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
        if !community_slug.is_empty() {
            actions.push(
                store
                    .put_item(
                        &posts_community_partition(&community_slug),
                        &key,
                        &payload,
                        None,
                        None,
                    )
                    .map_err(failure)?,
            );
        }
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

pub(crate) async fn delete_post_tree(store: &DynamoStore, root: &DynamoRow) -> Result<(), String> {
    let rows = collect_post_tree(store, clone_row(root)).await?;
    let removed: HashSet<String> = rows
        .iter()
        .map(|row| s(&row.payload, "id").to_string())
        .collect();

    for id in &removed {
        let likes_pk = likes_partition(id);
        for row in store.query(&likes_pk).await.map_err(failure)? {
            let liker = s(&row.payload, "user_id").to_string();
            store
                .delete_if_unchanged(&likes_pk, &row.key, &row.raw_payload)
                .await
                .map_err(failure)?;
            if !liker.is_empty() {
                let mirror_pk = likes_by_user_partition(&liker);
                if let Ok(Some(mirror)) = store
                    .get(&mirror_pk, &DynamoStore::key_for_pair(&liker, id))
                    .await
                {
                    let _ = store
                        .delete_if_unchanged(&mirror_pk, &mirror.key, &mirror.raw_payload)
                        .await;
                }
            }
        }
        let votes_pk = votes_partition(id);
        for row in store.query(&votes_pk).await.map_err(failure)? {
            let voter = s(&row.payload, "user_id").to_string();
            store
                .delete_if_unchanged(&votes_pk, &row.key, &row.raw_payload)
                .await
                .map_err(failure)?;
            if !voter.is_empty() {
                let mirror_pk = votes_by_user_partition(&voter);
                if let Ok(Some(mirror)) = store
                    .get(&mirror_pk, &DynamoStore::key_for_pair(&voter, id))
                    .await
                {
                    let _ = store
                        .delete_if_unchanged(&mirror_pk, &mirror.key, &mirror.raw_payload)
                        .await;
                }
            }
        }
        let poll_pk = poll_votes_partition(id);
        for row in store.query(&poll_pk).await.map_err(failure)? {
            store
                .delete_if_unchanged(&poll_pk, &row.key, &row.raw_payload)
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
            if let Some(community_id) = updated
                .get("community_id")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                let community_pk = posts_community_partition(community_id);
                if let Some(index_row) = store
                    .get(&community_pk, &DynamoStore::key_for_id(reshare_post_id))
                    .await
                    .map_err(failure)?
                {
                    actions.push(
                        store
                            .put_item(
                                &community_pk,
                                &index_row.key,
                                &updated,
                                Some(&index_row.raw_payload),
                                None,
                            )
                            .map_err(failure)?,
                    );
                }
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
            let community_id = s(&row.payload, "community_id");
            if !community_id.is_empty() {
                let community_pk = posts_community_partition(community_id);
                if let Some(index_row) = store
                    .get(&community_pk, &DynamoStore::key_for_id(id))
                    .await
                    .map_err(failure)?
                {
                    store
                        .delete_if_unchanged(&community_pk, &index_row.key, &index_row.raw_payload)
                        .await
                        .map_err(failure)?;
                }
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
        pk: row.pk.clone(),
        key: row.key.clone(),
        payload: row.payload.clone(),
        raw_payload: row.raw_payload.clone(),
    }
}

const SEED_COMMUNITIES: [(&str, &str, &str); 3] = [
    (
        "workout-form-checks",
        "Workout Form Checks",
        "Post your lifts and get form feedback from the community.",
    ),
    (
        "meal-wins",
        "Meal Wins",
        "Share meals that hit your protein and budget goals.",
    ),
    (
        "beginners",
        "Beginners",
        "New to training? Ask questions and share small wins.",
    ),
];

fn seed_rules(slug: &str) -> Vec<&'static str> {
    match slug {
        "workout-form-checks" => vec![
            "One form check per post — state the exercise and weight.",
            "Be specific: mention the cue you want checked.",
            "No medical advice; when in doubt, see a physio.",
        ],
        "meal-wins" => vec![
            "Include rough protein and cost when you can.",
            "Home-cooked or hostel food both count.",
            "Keep it real — no staged ads.",
        ],
        "beginners" => vec![
            "No question is too small.",
            "Celebrate small wins.",
            "Be kind — everyone was a beginner once.",
        ],
        _ => Vec::new(),
    }
}

fn seed_flairs(slug: &str) -> Vec<&'static str> {
    match slug {
        "workout-form-checks" => vec!["Form check", "PR", "Question"],
        "meal-wins" => vec!["High protein", "Budget", "Meal prep"],
        "beginners" => vec!["Question", "Small win"],
        _ => Vec::new(),
    }
}

async fn ensure_seed_communities(store: &DynamoStore) -> Result<(), String> {
    for (slug, name, description) in SEED_COMMUNITIES {
        let pk = communities_partition();
        let key = DynamoStore::key_for_id(slug);
        match store.get(&pk, &key).await.map_err(failure)? {
            None => {
                let _ = store
                    .put(
                        &pk,
                        &key,
                        &json!({
                            "id": slug, "name": name, "description": description,
                            "creator_id": "system", "creator_name": "FitMentor",
                            "created_at": now_text(),
                            "rules": seed_rules(slug), "flairs": seed_flairs(slug),
                            "mods": [], "sticky_post_id": Value::Null,
                        }),
                        None,
                    )
                    .await;
            }
            Some(row) if row.payload.get("rules").is_none() => {
                let mut updated = row.payload.clone();
                updated["rules"] = json!(seed_rules(slug));
                updated["flairs"] = json!(seed_flairs(slug));
                if updated.get("mods").is_none() {
                    updated["mods"] = json!([]);
                }
                let _ = store
                    .put(&pk, &row.key, &updated, Some(&row.raw_payload))
                    .await;
            }
            Some(_) => {}
        }
    }
    Ok(())
}

async fn community_meta(
    store: &DynamoStore,
    payload: &Value,
    viewer: &str,
) -> Result<Value, String> {
    let slug = s(payload, "id").to_string();
    let member_count = store
        .query(&community_members_by_community_partition(&slug))
        .await
        .map_err(failure)?
        .iter()
        .filter(|r| s(&r.payload, "community_id") == slug)
        .count();
    let joined = store
        .query(&community_members_by_user_partition(viewer))
        .await
        .map_err(failure)?
        .iter()
        .any(|r| s(&r.payload, "community_id") == slug && s(&r.payload, "user_id") == viewer);
    let posts = store
        .query(&posts_community_partition(&slug))
        .await
        .map_err(failure)?;
    let cutoff = Utc::now().timestamp() - 7 * 86_400;
    let mut post_count = 0usize;
    let mut week_post_count = 0usize;
    for row in &posts {
        if is_top_level(&row.payload) && n(&row.payload, "hidden") == 0 {
            post_count += 1;
            if parse_ts(s(&row.payload, "created_at")) >= cutoff {
                week_post_count += 1;
            }
        }
    }
    let mods = community_mods(payload);
    Ok(json!({
        "id": slug, "slug": slug, "name": s(payload, "name"),
        "description": s(payload, "description"), "creator_id": s(payload, "creator_id"),
        "creator_name": s(payload, "creator_name"), "member_count": member_count,
        "joined_by_me": joined, "post_count": post_count, "week_post_count": week_post_count,
        "created_at": s(payload, "created_at"),
        "rules": string_array(payload, "rules"),
        "flairs": string_array(payload, "flairs"),
        "mods": mods,
        "is_mod_by_me": mods.iter().any(|id| id == viewer),
        "sticky_post_id": payload.get("sticky_post_id"),
    }))
}

async fn following_ids(store: &DynamoStore, user_id: &str) -> Result<HashSet<String>, String> {
    let mut ids = HashSet::new();
    for row in store
        .query(&follows_by_user_partition(user_id))
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "follower_id") == user_id {
            let followee = s(&row.payload, "followee_id");
            if !followee.is_empty() {
                ids.insert(followee.to_string());
            }
        }
    }
    Ok(ids)
}

async fn follower_count(store: &DynamoStore, target: &str) -> Result<usize, String> {
    Ok(store
        .query(&followers_by_user_partition(target))
        .await
        .map_err(failure)?
        .iter()
        .filter(|r| s(&r.payload, "followee_id") == target)
        .count())
}

async fn following_count(store: &DynamoStore, target: &str) -> Result<usize, String> {
    Ok(store
        .query(&follows_by_user_partition(target))
        .await
        .map_err(failure)?
        .iter()
        .filter(|r| s(&r.payload, "follower_id") == target)
        .count())
}

/// (up, down, viewer's vote) for a post. Legacy likes count as upvotes for
/// users who have not voted yet, so old rows keep contributing to scores
/// until `apply_vote` migrates them on first interaction.
async fn vote_counts(
    store: &DynamoStore,
    post_id: &str,
    viewer: &str,
) -> Result<(i64, i64, i64), String> {
    let votes = store
        .query(&votes_partition(post_id))
        .await
        .map_err(failure)?;
    let mut voters: HashSet<String> = HashSet::new();
    let (mut up, mut down, mut my_vote) = (0i64, 0i64, 0i64);
    for row in &votes {
        if s(&row.payload, "post_id") != post_id {
            continue;
        }
        let voter = s(&row.payload, "user_id");
        if !voter.is_empty() {
            voters.insert(voter.to_string());
        }
        match n(&row.payload, "direction") {
            1 => {
                up += 1;
                if voter == viewer {
                    my_vote = 1;
                }
            }
            -1 => {
                down += 1;
                if voter == viewer {
                    my_vote = -1;
                }
            }
            _ => {}
        }
    }
    for row in store
        .query(&likes_partition(post_id))
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "post_id") != post_id {
            continue;
        }
        let liker = s(&row.payload, "user_id");
        if !liker.is_empty() && !voters.contains(liker) {
            up += 1;
            if liker == viewer && my_vote == 0 {
                my_vote = 1;
            }
        }
    }
    Ok((up, down, my_vote))
}

async fn vote_score_only(store: &DynamoStore, post_id: &str) -> Result<i64, String> {
    let (up, down, _) = vote_counts(store, post_id, "").await?;
    Ok(up - down)
}

/// Score excluding one user's own vote (used for karma: self-votes earn none).
async fn vote_score_excluding(
    store: &DynamoStore,
    post_id: &str,
    exclude: &str,
) -> Result<i64, String> {
    let votes = store
        .query(&votes_partition(post_id))
        .await
        .map_err(failure)?;
    let mut voters: HashSet<String> = HashSet::new();
    let (mut up, mut down) = (0i64, 0i64);
    for row in &votes {
        if s(&row.payload, "post_id") != post_id {
            continue;
        }
        let voter = s(&row.payload, "user_id");
        if !voter.is_empty() {
            voters.insert(voter.to_string());
        }
        if voter == exclude {
            continue;
        }
        match n(&row.payload, "direction") {
            1 => up += 1,
            -1 => down += 1,
            _ => {}
        }
    }
    for row in store
        .query(&likes_partition(post_id))
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "post_id") != post_id {
            continue;
        }
        let liker = s(&row.payload, "user_id");
        if !liker.is_empty() && liker != exclude && !voters.contains(liker) {
            up += 1;
        }
    }
    Ok(up - down)
}

async fn poll_counts(
    store: &DynamoStore,
    post_id: &str,
    viewer: &str,
    option_count: usize,
) -> Result<(Vec<i64>, i64, i64), String> {
    let mut counts = vec![0i64; option_count];
    let mut total = 0i64;
    let mut my_choice = -1i64;
    for row in store
        .query(&poll_votes_partition(post_id))
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "post_id") != post_id {
            continue;
        }
        let choice = n(&row.payload, "option_index");
        if choice >= 0 && (choice as usize) < counts.len() {
            counts[choice as usize] += 1;
            total += 1;
            if s(&row.payload, "user_id") == viewer {
                my_choice = choice;
            }
        }
    }
    Ok((counts, total, my_choice))
}

async fn user_karma_from_rows(
    store: &DynamoStore,
    rows: &[DynamoRow],
    target: &str,
) -> Result<(i64, i64), String> {
    let (mut post_karma, mut comment_karma) = (0i64, 0i64);
    for row in rows {
        if s(&row.payload, "user_id") != target || n(&row.payload, "hidden") != 0 {
            continue;
        }
        let score = vote_score_excluding(store, s(&row.payload, "id"), target).await?;
        if is_top_level(&row.payload) {
            post_karma += score;
        } else {
            comment_karma += score;
        }
    }
    Ok((post_karma, comment_karma))
}

async fn user_rows(store: &DynamoStore, target: &str) -> Result<Vec<DynamoRow>, String> {
    let mut rows = store
        .query(&posts_user_partition(target))
        .await
        .map_err(failure)?;
    rows.retain(|row| s(&row.payload, "user_id") == target);
    Ok(rows)
}

async fn user_karma(store: &DynamoStore, target: &str) -> Result<(i64, i64), String> {
    if target.is_empty() {
        return Ok((0, 0));
    }
    let rows = user_rows(store, target).await?;
    user_karma_from_rows(store, &rows, target).await
}

async fn apply_vote(
    store: &DynamoStore,
    user_id: &str,
    post_id: &str,
    desired: i64,
) -> Result<(i64, i64, i64, i64), String> {
    if ![-1, 0, 1].contains(&desired) {
        return Err("invalid_direction".into());
    }
    let vote_pk = votes_partition(post_id);
    let mirror_pk = votes_by_user_partition(user_id);
    let key = DynamoStore::key_for_pair(post_id, user_id);
    let mirror_key = DynamoStore::key_for_pair(user_id, post_id);
    let like_pk = likes_partition(post_id);
    let like_mirror_pk = likes_by_user_partition(user_id);
    let existing = store.get(&vote_pk, &key).await.map_err(failure)?;
    let legacy = store.get(&like_pk, &key).await.map_err(failure)?;
    let current = match &existing {
        Some(row) => n(&row.payload, "direction"),
        None if legacy.is_some() => 1,
        None => 0,
    };
    if desired != current || existing.is_some() {
        if desired == 0 {
            if let Some(row) = &existing {
                store
                    .delete_if_unchanged(&vote_pk, &row.key, &row.raw_payload)
                    .await
                    .map_err(failure)?;
            }
            if let Ok(Some(mirror)) = store.get(&mirror_pk, &mirror_key).await {
                let _ = store
                    .delete_if_unchanged(&mirror_pk, &mirror.key, &mirror.raw_payload)
                    .await;
            }
        } else {
            let payload = json!({
                "post_id": post_id, "user_id": user_id,
                "direction": desired, "created_at": now_text(),
            });
            match &existing {
                Some(row) => {
                    store
                        .put(&vote_pk, &row.key, &payload, Some(&row.raw_payload))
                        .await
                        .map_err(failure)?;
                }
                None => {
                    store
                        .put(&vote_pk, &key, &payload, None)
                        .await
                        .map_err(failure)?;
                }
            }
            let _ = match store.get(&mirror_pk, &mirror_key).await {
                Ok(Some(mirror)) => {
                    store
                        .put(&mirror_pk, &mirror.key, &payload, Some(&mirror.raw_payload))
                        .await
                }
                _ => store.put(&mirror_pk, &mirror_key, &payload, None).await,
            };
        }
    }
    // Migrate/clear any legacy like for this user once a vote row governs.
    if let Some(row) = &legacy {
        let _ = store
            .delete_if_unchanged(&like_pk, &row.key, &row.raw_payload)
            .await;
        if let Ok(Some(mirror)) = store.get(&like_mirror_pk, &mirror_key).await {
            let _ = store
                .delete_if_unchanged(&like_mirror_pk, &mirror.key, &mirror.raw_payload)
                .await;
        }
    }
    let (up, down, my_vote) = vote_counts(store, post_id, user_id).await?;
    Ok((my_vote, up - down, up, down))
}

fn hot_score(score: i64, created_ts: i64) -> f64 {
    let order = (score.abs() as f64).max(1.0).log10();
    let sign = if score > 0 {
        1.0
    } else if score < 0 {
        -1.0
    } else {
        0.0
    };
    order + sign * (created_ts - 1_134_028_003) as f64 / 45_000.0
}

fn sort_mode(vars: &Value, default: &str) -> String {
    let mode = arg(vars, "sort").trim().to_ascii_lowercase();
    if ["best", "hot", "new", "top", "rising", "controversial"].contains(&mode.as_str()) {
        mode
    } else {
        default.to_string()
    }
}

async fn sort_rows(
    store: &DynamoStore,
    rows: &mut Vec<DynamoRow>,
    vars: &Value,
    default_mode: &str,
) -> Result<(), String> {
    let mode = sort_mode(vars, default_mode);
    let now = Utc::now().timestamp();
    let top_cutoff = match arg(vars, "window").trim() {
        "day" => now - 86_400,
        "month" => now - 30 * 86_400,
        "all" => 0,
        _ => now - 7 * 86_400,
    };
    struct Scored {
        row: DynamoRow,
        score: i64,
        engagement: i64,
        ts: i64,
        ts_ms: i64,
    }
    let mut scored: Vec<Scored> = Vec::with_capacity(rows.len());
    for row in rows.drain(..) {
        let ts = parse_ts(s(&row.payload, "created_at"));
        if mode == "top" && top_cutoff > 0 && ts < top_cutoff {
            continue;
        }
        if mode == "rising" && ts < now - 86_400 {
            continue;
        }
        let id = s(&row.payload, "id").to_string();
        let score = vote_score_only(store, &id).await?;
        let replies = store
            .query(&posts_parent_partition(&id))
            .await
            .map_err(failure)?
            .iter()
            .filter(|r| s(&r.payload, "parent_id") == id)
            .count() as i64;
        let reshares = store
            .query(&posts_reshare_partition(&id))
            .await
            .map_err(failure)?
            .iter()
            .filter(|r| !s(&r.payload, "id").is_empty())
            .count() as i64;
        let ts_ms = parse_ts_millis(s(&row.payload, "created_at"));
        scored.push(Scored {
            row,
            score,
            engagement: replies * 3 + reshares * 5,
            ts,
            ts_ms,
        });
    }
    scored.sort_by(|a, b| {
        let key = |item: &Scored| -> (f64, i64, i64) {
            match mode.as_str() {
                "hot" => (hot_score(item.score, item.ts), item.score, item.ts_ms),
                "rising" => {
                    let age_hours = ((now - item.ts).max(0) as f64) / 3600.0;
                    (
                        item.score as f64 / (age_hours + 2.0),
                        item.score,
                        item.ts_ms,
                    )
                }
                "new" => (item.ts_ms as f64, item.score, item.ts_ms),
                "top" => (item.score as f64, item.engagement, item.ts_ms),
                _ => (item.score as f64, item.engagement, item.ts_ms),
            }
        };
        let (ka, kb) = (key(a), key(b));
        kb.0.partial_cmp(&ka.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| kb.1.cmp(&ka.1))
            .then_with(|| kb.2.cmp(&ka.2))
    });
    *rows = scored.into_iter().map(|item| item.row).collect();
    Ok(())
}

async fn sort_comment_rows(
    store: &DynamoStore,
    rows: &mut Vec<DynamoRow>,
    mode: &str,
) -> Result<(), String> {
    struct Scored {
        row: DynamoRow,
        up: i64,
        down: i64,
        children: i64,
        ts: i64,
    }
    let mut scored: Vec<Scored> = Vec::with_capacity(rows.len());
    for row in rows.drain(..) {
        let id = s(&row.payload, "id").to_string();
        let (up, down, _) = vote_counts(store, &id, "").await?;
        let children = store
            .query(&posts_parent_partition(&id))
            .await
            .map_err(failure)?
            .iter()
            .filter(|r| s(&r.payload, "parent_id") == id)
            .count() as i64;
        let ts = parse_ts_millis(s(&row.payload, "created_at"));
        scored.push(Scored {
            row,
            up,
            down,
            children,
            ts,
        });
    }
    scored.sort_by(|a, b| {
        let key = |item: &Scored| -> (i64, i64, i64) {
            match mode {
                "new" => (item.ts, item.up - item.down, item.children),
                "controversial" => (
                    item.up.min(item.down) * 2 + (item.up + item.down).abs(),
                    item.up + item.down,
                    item.ts,
                ),
                "best" => (
                    item.up - item.down + item.children,
                    item.up - item.down,
                    item.ts,
                ),
                _ => (item.up - item.down, item.children, item.ts),
            }
        };
        let (ka, kb) = (key(a), key(b));
        kb.cmp(&ka)
    });
    *rows = scored.into_iter().map(|item| item.row).collect();
    Ok(())
}

async fn root_id_of(store: &DynamoStore, row: &DynamoRow) -> String {
    let stored = s(&row.payload, "root_id");
    if !stored.is_empty() {
        return stored.to_string();
    }
    let own_id = s(&row.payload, "id").to_string();
    if is_top_level(&row.payload) {
        return own_id;
    }
    let mut current = row
        .payload
        .get("parent_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    for _ in 0..25 {
        if current.is_empty() {
            return own_id;
        }
        match get_post(store, &current).await {
            Ok(Some(parent)) => {
                let parent_root = s(&parent.payload, "root_id");
                if !parent_root.is_empty() {
                    return parent_root.to_string();
                }
                if is_top_level(&parent.payload) {
                    return s(&parent.payload, "id").to_string();
                }
                current = s(&parent.payload, "parent_id").to_string();
            }
            _ => return own_id,
        }
    }
    own_id
}

async fn post_depth(store: &DynamoStore, id: &str) -> Result<i64, String> {
    let mut depth = 0i64;
    let mut current_id = id.to_string();
    for _ in 0..25 {
        let Some(row) = get_post(store, &current_id).await? else {
            break;
        };
        if is_top_level(&row.payload) {
            break;
        }
        depth += 1;
        current_id = s(&row.payload, "parent_id").to_string();
        if current_id.is_empty() {
            break;
        }
    }
    Ok(depth)
}

const MAX_COMMENT_DEPTH: i64 = 5;

async fn score_row(store: &DynamoStore, row: &DynamoRow) -> Result<i64, String> {
    let id = s(&row.payload, "id").to_string();
    let score = vote_score_only(store, &id).await?;
    let replies = store
        .query(&posts_parent_partition(&id))
        .await
        .map_err(failure)?
        .iter()
        .filter(|r| s(&r.payload, "parent_id") == id)
        .count() as i64;
    let reshares = store
        .query(&posts_reshare_partition(&id))
        .await
        .map_err(failure)?
        .iter()
        .filter(|r| !s(&r.payload, "id").is_empty())
        .count() as i64;
    Ok(score * 2 + replies * 3 + reshares * 5)
}

async fn upvoted_posts(
    store: &DynamoStore,
    owner: &str,
    viewer: &str,
    take: usize,
) -> Result<Vec<DynamoRow>, String> {
    // Vote mirrors first (newest vote first), then legacy like mirrors for
    // anything not yet migrated.
    let hidden = hidden_authors(store, viewer).await?;
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<DynamoRow> = Vec::new();
    let mut mirrors = store
        .query(&votes_by_user_partition(owner))
        .await
        .map_err(failure)?;
    mirrors.retain(|row| s(&row.payload, "user_id") == owner && n(&row.payload, "direction") == 1);
    mirrors.sort_by(|a, b| s(&b.payload, "created_at").cmp(s(&a.payload, "created_at")));
    let mut legacy = store
        .query(&likes_by_user_partition(owner))
        .await
        .map_err(failure)?;
    legacy.retain(|row| s(&row.payload, "user_id") == owner);
    legacy.sort_by(|a, b| s(&b.payload, "created_at").cmp(s(&a.payload, "created_at")));
    for mirror in mirrors.into_iter().chain(legacy) {
        if out.len() >= take {
            break;
        }
        let post_id = s(&mirror.payload, "post_id").to_string();
        if post_id.is_empty() || !seen.insert(post_id.clone()) {
            continue;
        }
        if let Ok(Some(post)) = get_post(store, &post_id).await {
            if n(&post.payload, "hidden") == 0 && !hidden.contains(s(&post.payload, "user_id")) {
                out.push(post);
            }
        }
    }
    Ok(out)
}

async fn build_comments(
    store: &DynamoStore,
    parent_id: &str,
    viewer: &str,
    depth: i64,
    mode: &str,
    hidden: &HashSet<String>,
    budget: &mut i32,
) -> Result<Vec<Value>, String> {
    let mut children = store
        .query(&posts_parent_partition(parent_id))
        .await
        .map_err(failure)?;
    children.retain(|row| {
        s(&row.payload, "parent_id") == parent_id
            && n(&row.payload, "hidden") == 0
            && !hidden.contains(s(&row.payload, "user_id"))
    });
    sort_comment_rows(store, &mut children, mode).await?;
    let mut out = Vec::with_capacity(children.len());
    for row in &children {
        if *budget <= 0 {
            break;
        }
        *budget -= 1;
        let mut node = decorated_for(store, row, viewer).await?;
        let child_id = s(&row.payload, "id").to_string();
        let kids = if depth < MAX_COMMENT_DEPTH {
            Box::pin(build_comments(
                store,
                &child_id,
                viewer,
                depth + 1,
                mode,
                hidden,
                budget,
            ))
            .await?
        } else {
            Vec::new()
        };
        node["children"] = json!(kids);
        node["depth"] = json!(depth);
        out.push(node);
    }
    Ok(out)
}

async fn community_row(store: &DynamoStore, slug: &str) -> Result<Option<DynamoRow>, String> {
    store
        .get(&communities_partition(), &DynamoStore::key_for_id(slug))
        .await
        .map_err(failure)
}

fn slug_arg(vars: &Value) -> String {
    [arg(vars, "slug"), arg(vars, "communityId"), arg(vars, "id")]
        .into_iter()
        .find(|v| !v.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string()
}

async fn account_kind_of(store: &DynamoStore, subject: &str) -> String {
    match dynamo_user::find_user(store, subject).await {
        Ok(Some((user, _))) => user
            .account_kind
            .filter(|kind| !kind.is_empty())
            .unwrap_or_else(|| "real".to_string()),
        _ => "real".to_string(),
    }
}

async fn author_avatar_key(store: &DynamoStore, subject: &str) -> Option<String> {
    author_avatar_fields(store, subject).await.0
}

/// (key, style, seed, color) for generated-avatar rendering downstream.
type AvatarFields = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn author_avatar_fields(store: &DynamoStore, subject: &str) -> AvatarFields {
    let Some((user, _)) = dynamo_user::find_user(store, subject).await.ok().flatten() else {
        return (None, None, None, None);
    };
    let Some((profile, _)) = dynamo_user::find_profile(store, &user.id)
        .await
        .ok()
        .flatten()
    else {
        return (None, None, None, None);
    };
    (
        profile.avatar_key,
        profile.avatar_style,
        profile.avatar_seed,
        profile.avatar_color,
    )
}

async fn person_summary(
    store: &DynamoStore,
    viewer_following: &HashSet<String>,
    viewer_sub: &str,
    target: &str,
) -> Result<Value, String> {
    let rows: Vec<DynamoRow> = user_rows(store, target)
        .await?
        .into_iter()
        .filter(|row| n(&row.payload, "hidden") == 0)
        .collect();
    let post_count = rows.iter().filter(|r| is_top_level(&r.payload)).count();
    let comment_count = rows.len() - post_count;
    let (post_karma, comment_karma) = user_karma_from_rows(store, &rows, target).await?;
    let name = author(store, target).await;
    let (avatar_key, avatar_style, avatar_seed, avatar_color) =
        author_avatar_fields(store, target).await;
    Ok(json!({
        "user_id": target, "name": name, "author_name": name,
        "avatar_key": avatar_key,
        "avatar_style": avatar_style,
        "avatar_seed": avatar_seed,
        "avatar_color": avatar_color,
        "account_kind": account_kind_of(store, target).await,
        "post_count": post_count, "comment_count": comment_count,
        "follower_count": follower_count(store, target).await?,
        "following_count": following_count(store, target).await?,
        "followed_by_me": viewer_following.contains(target),
        "follows_me": following_ids(store, target).await.map(|ids| ids.contains(viewer_sub)).unwrap_or(false),
        "post_karma": post_karma, "comment_karma": comment_karma,
        "karma": post_karma + comment_karma,
    }))
}

// ── Streak leaderboard + mutual-follow DMs ────────────────────────────────

fn dm_pair_partition(a: &str, b: &str) -> String {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    entity_partition("dm_threads", "PAIR", &format!("{lo}|{hi}"))
}

async fn dm_is_mutual(store: &DynamoStore, me: &str, partner: &str) -> Result<bool, String> {
    if me == partner || partner.is_empty() {
        return Ok(false);
    }
    Ok(following_ids(store, me).await?.contains(partner)
        && following_ids(store, partner).await?.contains(me))
}

async fn dm_mutuals(store: &DynamoStore, me: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for partner in following_ids(store, me).await? {
        if following_ids(store, &partner).await?.contains(me) {
            out.push(partner);
        }
    }
    out.sort();
    Ok(out)
}

async fn dm_rows(store: &DynamoStore, me: &str, partner: &str) -> Result<Vec<DynamoRow>, String> {
    let mut rows = store
        .query(&dm_pair_partition(me, partner))
        .await
        .map_err(failure)?;
    rows.sort_by_key(|r| n(&r.payload, "ts_ms"));
    Ok(rows)
}

fn dm_message_json(row: &DynamoRow) -> Value {
    json!({
        "id": s(&row.payload, "id"),
        "sender_id": s(&row.payload, "sender_id"),
        "recipient_id": s(&row.payload, "recipient_id"),
        "text": s(&row.payload, "text"),
        "created_at": s(&row.payload, "created_at"),
        "ts_ms": n(&row.payload, "ts_ms"),
    })
}

async fn streak_leaderboard(
    store: &DynamoStore,
    viewer: &str,
) -> Result<(Vec<Value>, Option<usize>, i64), String> {
    use chrono::Duration;
    let users = store
        .query(&table_partition("users"))
        .await
        .map_err(failure)?;
    struct LbEntry {
        streak: i64,
        sub: String,
        name: String,
        avatar: AvatarFields,
    }
    let mut entries: Vec<LbEntry> = Vec::new();
    for row in &users {
        let internal_id = s(&row.payload, "id").to_string();
        let sub = s(&row.payload, "cf_access_sub").to_string();
        let email = s(&row.payload, "email").to_string();
        if internal_id.is_empty() || sub.is_empty() {
            continue;
        }
        let kind = {
            let k = s(&row.payload, "account_kind");
            if k.is_empty() {
                "real"
            } else {
                k
            }
        };
        if kind != "real" || email.to_lowercase().ends_with("@example.test") {
            continue;
        }
        let logs = store
            .query(&user_partition("daily_logs", &internal_id))
            .await
            .unwrap_or_default();
        let mut qualified: std::collections::HashSet<String> = std::collections::HashSet::new();
        for log in &logs {
            let mut date = s(&log.payload, "date").to_string();
            if date.len() < 10 {
                if let Some(id) = log.payload.get("id").and_then(Value::as_str) {
                    date = id.rsplit(':').next().unwrap_or("").to_string();
                }
            }
            if date.len() < 10 {
                continue;
            }
            let hit = n(&log.payload, "workout_done") != 0
                || log.payload.get("workoutDone").and_then(Value::as_bool) == Some(true)
                || n(&log.payload, "water") >= 6
                || n(&log.payload, "protein_g") > 0;
            if hit {
                qualified.insert(date[..10].to_string());
            }
        }
        let mut streak: i64 = 0;
        let mut day = Utc::now().date_naive();
        loop {
            if qualified.contains(&day.format("%Y-%m-%d").to_string()) {
                streak += 1;
                day -= Duration::days(1);
            } else {
                break;
            }
        }
        let name = author(store, &sub).await;
        let (avatar, avatar_style, avatar_seed, avatar_color) =
            author_avatar_fields(store, &sub).await;
        entries.push(LbEntry {
            streak,
            sub,
            name,
            avatar: (avatar, avatar_style, avatar_seed, avatar_color),
        });
    }
    entries.sort_by(|a, b| b.streak.cmp(&a.streak).then(a.name.cmp(&b.name)));
    let my_pos = entries.iter().position(|e| e.sub == viewer);
    let my_streak = my_pos.map(|i| entries[i].streak).unwrap_or(0);
    let my_rank = my_pos.map(|i| i + 1);
    let rows: Vec<Value> = entries
        .iter()
        .enumerate()
        .take(50)
        .map(|(i, entry)| {
            json!({
                "rank": i + 1,
                "user_id": entry.sub,
                "name": entry.name,
                "avatar_key": entry.avatar.0,
                "avatar_style": entry.avatar.1,
                "avatar_seed": entry.avatar.2,
                "avatar_color": entry.avatar.3,
                "streak": entry.streak,
                "is_me": entry.sub == viewer,
            })
        })
        .collect();
    Ok((rows, my_rank, my_streak))
}

pub async fn execute(
    store: &DynamoStore,
    config: &Config,
    user_id: &str,
    operation: &str,
    vars: &Value,
) -> Result<Value, String> {
    if crate::handlers::admin::ensure_not_banned(store, user_id)
        .await
        .is_err()
    {
        return Err("account_suspended".into());
    }
    // Posting surfaces require a verified email (email: accounts only —
    // Google accounts are verified by definition).
    if matches!(
        operation,
        "createPost" | "replyToPost" | "resharePost" | "createCommunity"
    ) {
        if let Some(reason) =
            crate::handlers::auth_api::email_verification_block(store, user_id).await
        {
            return Err(reason);
        }
        if crate::handlers::admin::flags_value(store)
            .await
            .get("communityEnabled")
            .and_then(Value::as_bool)
            == Some(false)
        {
            return Err("Community posting is temporarily unavailable".into());
        }
    }
    match operation {
        "feed" | "myPosts" | "myLikedPosts" | "myUpvotedPosts" | "search" => {
            let mut selected = if operation == "feed" {
                // Home: joined communities + followed people (+ own posts).
                // Falls back to the global feed before the user joins/follows.
                let following = following_ids(store, user_id).await?;
                let joined: HashSet<String> = store
                    .query(&community_members_by_user_partition(user_id))
                    .await
                    .map_err(failure)?
                    .iter()
                    .filter(|row| s(&row.payload, "user_id") == user_id)
                    .map(|row| s(&row.payload, "community_id").to_string())
                    .filter(|slug| !slug.is_empty())
                    .collect();
                let mut posts = visible_feed(store, user_id).await?;
                if !following.is_empty() || !joined.is_empty() {
                    let home: Vec<DynamoRow> = posts
                        .iter()
                        .filter(|row| {
                            let author = s(&row.payload, "user_id");
                            author == user_id
                                || following.contains(author)
                                || joined.contains(s(&row.payload, "community_id"))
                        })
                        .map(clone_row)
                        .collect();
                    // An empty Home (joined/followed people haven't posted)
                    // falls back to the global feed instead of a blank page.
                    if !home.is_empty() {
                        posts = home;
                    }
                }
                sort_rows(store, &mut posts, vars, "best").await?;
                posts
            } else if operation == "myLikedPosts" || operation == "myUpvotedPosts" {
                upvoted_posts(store, user_id, user_id, limit(vars).saturating_mul(3)).await?
            } else if operation == "myPosts" {
                let mut posts = store
                    .query(&posts_user_partition(user_id))
                    .await
                    .map_err(failure)?;
                posts.retain(|row| {
                    s(&row.payload, "user_id") == user_id
                        && is_top_level(&row.payload)
                        && n(&row.payload, "hidden") == 0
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
                sort_rows(store, &mut posts, vars, "best").await?;
                posts
            };
            selected.truncate(limit(vars));
            let key = match operation {
                "feed" => "feed",
                "myPosts" => "myPosts",
                "myLikedPosts" => "myLikedPosts",
                "myUpvotedPosts" => "myUpvotedPosts",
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
            let hidden = hidden_authors(store, user_id).await?;
            let mut replies = store
                .query(&posts_parent_partition(id))
                .await
                .map_err(failure)?;
            replies.retain(|r| {
                s(&r.payload, "parent_id") == id
                    && n(&r.payload, "hidden") == 0
                    && !hidden.contains(s(&r.payload, "user_id"))
            });
            let mode = sort_mode(vars, "best");
            sort_comment_rows(store, &mut replies, &mode).await?;
            replies.truncate(50);
            Ok(
                json!({"post": decorate_many(store,vec![post],user_id).await?.remove(0),
                "replies": decorate_many(store,replies,user_id).await? }),
            )
        }
        "thread" => {
            let id = arg(vars, "id");
            let Some(post) = get_post(store, id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            // Threads always open on the root post even if a comment id was given.
            let root = root_id_of(store, &post).await;
            let root_row = if root == id {
                post
            } else {
                get_post(store, &root)
                    .await?
                    .filter(|r| n(&r.payload, "hidden") == 0)
                    .ok_or("post_not_found")?
            };
            let hidden = hidden_authors(store, user_id).await?;
            let mode = sort_mode(vars, "best");
            let mut budget: i32 = 200;
            let comments = build_comments(
                store,
                s(&root_row.payload, "id"),
                user_id,
                1,
                &mode,
                &hidden,
                &mut budget,
            )
            .await?;
            let root_id = s(&root_row.payload, "id").to_string();
            Ok(json!({
                "post": decorate_many(store, vec![root_row], user_id).await?.remove(0),
                "comments": comments,
                "root_id": root_id,
            }))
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
            if post_depth(store, parent_id).await? >= MAX_COMMENT_DEPTH {
                return Err("thread_too_deep".into());
            }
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
            // Legacy shim: toggling now drives the vote row (no notification,
            // matching Reddit where upvotes are silent).
            let id = arg(vars, "postId").trim().to_string();
            let Some(_post) = get_post(store, &id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let (_, _, my_vote_before) = vote_counts(store, &id, user_id).await?;
            let desired = if my_vote_before == 1 { 0 } else { 1 };
            let (my_vote, _score, up, _down) = apply_vote(store, user_id, &id, desired).await?;
            Ok(json!({"toggleLike":{"liked":my_vote == 1,"count":up}}))
        }
        "setVote" => {
            let id = arg(vars, "postId").trim().to_string();
            let direction = vars
                .get("direction")
                .and_then(Value::as_i64)
                .ok_or("invalid_direction")?;
            let Some(_post) = get_post(store, &id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let (my_vote, score, up, down) = apply_vote(store, user_id, &id, direction).await?;
            Ok(json!({"setVote": {
                "post_id": id, "my_vote": my_vote, "score": score,
                "up_count": up, "down_count": down,
            }}))
        }
        "votePoll" => {
            let id = arg(vars, "postId").trim().to_string();
            let choice = vars
                .get("optionIndex")
                .and_then(Value::as_i64)
                .ok_or("invalid_poll_choice")?;
            let Some(post) = get_post(store, &id)
                .await?
                .filter(|r| n(&r.payload, "hidden") == 0)
            else {
                return Err("post_not_found".into());
            };
            let body: Value = serde_json::from_str(s(&post.payload, "body")).unwrap_or(Value::Null);
            let option_count = body
                .get("poll")
                .and_then(|poll| poll.get("options"))
                .and_then(Value::as_array)
                .map(|options| options.len() as i64)
                .unwrap_or(0);
            if option_count == 0 || choice < 0 || choice >= option_count {
                return Err("invalid_poll_choice".into());
            }
            let pk = poll_votes_partition(&id);
            let key = DynamoStore::key_for_pair(&id, user_id);
            let payload = json!({
                "post_id": id, "user_id": user_id,
                "option_index": choice, "created_at": now_text(),
            });
            match store.get(&pk, &key).await.map_err(failure)? {
                Some(row) => {
                    store
                        .put(&pk, &row.key, &payload, Some(&row.raw_payload))
                        .await
                        .map_err(failure)?;
                }
                None => {
                    store
                        .put(&pk, &key, &payload, None)
                        .await
                        .map_err(failure)?;
                }
            }
            let (counts, total, my_choice) =
                poll_counts(store, &id, user_id, option_count as usize).await?;
            Ok(json!({"votePoll": {
                "post_id": id, "my_choice": my_choice,
                "counts": counts, "total_votes": total,
            }}))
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
        "trendingPosts" => {
            let cutoff = Utc::now().timestamp() - 7 * 86_400;
            let mut scored: Vec<(i64, DynamoRow)> = Vec::new();
            for row in visible_feed(store, user_id).await? {
                if parse_ts(s(&row.payload, "created_at")) >= cutoff {
                    let score = score_row(store, &row).await?;
                    scored.push((score, row));
                }
            }
            scored.sort_by(|a, b| {
                b.0.cmp(&a.0)
                    .then_with(|| s(&b.1.payload, "created_at").cmp(s(&a.1.payload, "created_at")))
            });
            scored.truncate(limit(vars));
            let rows: Vec<DynamoRow> = scored.into_iter().map(|(_, row)| row).collect();
            Ok(json!({"trendingPosts": decorate_many(store, rows, user_id).await?}))
        }
        "postsByUser" => {
            let target = arg(vars, "userId").trim().to_string();
            if target.is_empty() {
                return Err("invalid_user".into());
            }
            let hidden = hidden_authors(store, user_id).await?;
            let blocked = target != user_id && hidden.contains(&target);
            let kind = arg(vars, "kind").trim().to_ascii_lowercase();
            let all_rows: Vec<DynamoRow> = if blocked {
                Vec::new()
            } else {
                user_rows(store, &target).await?
            };
            let visible_rows: Vec<DynamoRow> = all_rows
                .iter()
                .filter(|row| n(&row.payload, "hidden") == 0)
                .map(clone_row)
                .collect();
            let post_count = visible_rows
                .iter()
                .filter(|r| is_top_level(&r.payload))
                .count();
            let comment_count = visible_rows.len() - post_count;
            let (post_karma, comment_karma) = if blocked {
                (0, 0)
            } else {
                user_karma_from_rows(store, &visible_rows, &target).await?
            };
            let posts: Vec<DynamoRow> = if blocked {
                Vec::new()
            } else {
                match kind.as_str() {
                    "comments" => {
                        let mut comments: Vec<DynamoRow> = visible_rows
                            .iter()
                            .filter(|row| !is_top_level(&row.payload))
                            .map(clone_row)
                            .collect();
                        let mode = sort_mode(vars, "new");
                        sort_comment_rows(store, &mut comments, &mode).await?;
                        comments.truncate(limit(vars));
                        comments
                    }
                    "upvoted" => {
                        let mut upvoted =
                            upvoted_posts(store, &target, user_id, limit(vars).saturating_mul(3))
                                .await?;
                        if !arg(vars, "sort").trim().is_empty() {
                            sort_rows(store, &mut upvoted, vars, "new").await?;
                        }
                        upvoted.truncate(limit(vars));
                        upvoted
                    }
                    _ => {
                        let mut top: Vec<DynamoRow> = visible_rows
                            .iter()
                            .filter(|row| is_top_level(&row.payload))
                            .map(clone_row)
                            .collect();
                        sort_rows(store, &mut top, vars, "new").await?;
                        top.truncate(limit(vars));
                        top
                    }
                }
            };
            let name = if blocked {
                "User".to_string()
            } else {
                author(store, &target).await
            };
            let member_since = if blocked {
                String::new()
            } else {
                match dynamo_user::find_user(store, &target).await {
                    Ok(Some((user, _))) => user.created_at,
                    _ => String::new(),
                }
            };
            let followed_by_me = !blocked
                && target != user_id
                && following_ids(store, user_id).await?.contains(&target);
            let avatar_key = if blocked {
                None
            } else {
                author_avatar_key(store, &target).await
            };
            let account_kind = if blocked {
                "real".to_string()
            } else {
                account_kind_of(store, &target).await
            };
            Ok(json!({
                "postsByUser": decorate_many(store, posts, user_id).await?,
                "author": {
                    "user_id": target, "name": name, "author_name": name,
                    "followed_by_me": followed_by_me,
                    "follower_count": follower_count(store, &target).await?,
                    "following_count": following_count(store, &target).await?,
                    "post_count": post_count,
                    "comment_count": comment_count,
                    "post_karma": post_karma,
                    "comment_karma": comment_karma,
                    "karma": post_karma + comment_karma,
                    "member_since": member_since,
                    "avatar_key": avatar_key,
                    "account_kind": account_kind,
                },
            }))
        }
        "streakLeaderboard" => {
            let (rows, my_rank, my_streak) = streak_leaderboard(store, user_id).await?;
            Ok(json!({
                "streakLeaderboard": rows,
                "my_rank": my_rank,
                "my_streak": my_streak,
            }))
        }
        "dmConversations" => {
            let hidden = hidden_authors(store, user_id).await?;
            let mut out = Vec::new();
            for partner in dm_mutuals(store, user_id).await? {
                if hidden.contains(&partner) {
                    continue;
                }
                let rows = dm_rows(store, user_id, &partner).await?;
                let (last_text, last_at, unread) = match rows.last() {
                    Some(last) => {
                        let unread = rows
                            .iter()
                            .filter(|r| {
                                s(&r.payload, "sender_id") == partner
                                    && r.payload.get("read_at").is_none()
                            })
                            .count();
                        (
                            s(&last.payload, "text").to_string(),
                            n(&last.payload, "ts_ms"),
                            unread,
                        )
                    }
                    None => (String::new(), 0, 0),
                };
                out.push(json!({
                    "user_id": partner,
                    "name": author(store, &partner).await,
                    "avatar_key": author_avatar_fields(store, &partner).await.0,
                    "avatar_style": author_avatar_fields(store, &partner).await.1,
                    "avatar_seed": author_avatar_fields(store, &partner).await.2,
                    "avatar_color": author_avatar_fields(store, &partner).await.3,
                    "last_text": last_text,
                    "last_at": last_at,
                    "unread": unread,
                }));
            }
            out.sort_by_key(|v| {
                std::cmp::Reverse(v.get("last_at").and_then(Value::as_i64).unwrap_or(0))
            });
            Ok(json!({ "dmConversations": out }))
        }
        "dmThread" => {
            let partner = s(vars, "user_id").to_string();
            if partner.is_empty() || partner == user_id {
                return Err("invalid conversation".into());
            }
            let mutual = dm_is_mutual(store, user_id, &partner).await?;
            let rows = dm_rows(store, user_id, &partner).await?;
            let messages: Vec<Value> = rows.iter().map(dm_message_json).collect();
            Ok(json!({
                "messages": messages,
                "locked": !mutual,
                "partner_name": author(store, &partner).await,
                "partner_avatar_key": author_avatar_fields(store, &partner).await.0,
                "partner_avatar_style": author_avatar_fields(store, &partner).await.1,
                "partner_avatar_seed": author_avatar_fields(store, &partner).await.2,
                "partner_avatar_color": author_avatar_fields(store, &partner).await.3,
            }))
        }
        "dmSend" => {
            let partner = s(vars, "user_id").to_string();
            let text = s(vars, "text").trim().to_string();
            if partner.is_empty() || partner == user_id {
                return Err("invalid conversation".into());
            }
            if text.is_empty() || text.chars().count() > 1000 {
                return Err("Message must be 1–1000 characters".into());
            }
            if !dm_is_mutual(store, user_id, &partner).await? {
                return Err("You need to follow each other before chatting".into());
            }
            if hidden_authors(store, user_id).await?.contains(&partner) {
                return Err("You can't message this user".into());
            }
            if let Some(reason) =
                crate::handlers::auth_api::email_verification_block(store, user_id).await
            {
                return Err(reason);
            }
            let id = Uuid::new_v4().to_string();
            let now = Utc::now();
            let payload = json!({
                "id": id,
                "sender_id": user_id,
                "recipient_id": partner,
                "text": text,
                "created_at": crate::db::now_text(),
                "ts_ms": now.timestamp_millis(),
            });
            store
                .put(
                    &dm_pair_partition(user_id, &partner),
                    &DynamoStore::key_for_id(&id),
                    &payload,
                    None,
                )
                .await
                .map_err(failure)?;
            crate::handlers::quota::bump_analytics_day(store, "dm_sent").await;
            let _ = notify(store, &partner, user_id, "", "dm").await;
            Ok(json!({ "message": {
                "id": id,
                "sender_id": user_id,
                "recipient_id": partner,
                "text": payload.get("text").cloned().unwrap_or(Value::Null),
                "created_at": payload.get("created_at").cloned().unwrap_or(Value::Null),
                "ts_ms": payload.get("ts_ms").cloned().unwrap_or(json!(0)),
            }}))
        }
        "dmRead" => {
            let partner = s(vars, "user_id").to_string();
            let mut updated = 0usize;
            for row in dm_rows(store, user_id, &partner).await? {
                if s(&row.payload, "sender_id") == partner && row.payload.get("read_at").is_none() {
                    let mut payload = row.payload.clone();
                    payload["read_at"] = json!(crate::db::now_text());
                    if store
                        .put(
                            &dm_pair_partition(user_id, &partner),
                            &row.key,
                            &payload,
                            Some(&row.raw_payload),
                        )
                        .await
                        .is_ok()
                    {
                        updated += 1;
                    }
                }
            }
            Ok(json!({ "ok": true, "updated": updated }))
        }
        "suggestedUsers" => {
            let following = following_ids(store, user_id).await?;
            let mut agg: HashMap<String, (usize, i64)> = HashMap::new();
            for row in visible_feed(store, user_id).await? {
                let target = s(&row.payload, "user_id").to_string();
                if target.is_empty() || target == user_id || following.contains(&target) {
                    continue;
                }
                let entry = agg.entry(target).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += score_row(store, &row).await?;
            }
            let mut people: Vec<(usize, i64, String)> = agg
                .into_iter()
                .map(|(id, (posts, score))| (posts, score, id))
                .collect();
            people.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
            people.truncate(limit(vars).clamp(1, 20));
            let mut out = Vec::with_capacity(people.len());
            for (posts, _score, target) in people {
                let name = author(store, &target).await;
                let (post_karma, comment_karma) = user_karma(store, &target).await?;
                out.push(json!({
                    "user_id": target, "name": name, "author_name": name,
                    "post_count": posts,
                    "follower_count": follower_count(store, &target).await?,
                    "following_count": following_count(store, &target).await?,
                    "followed_by_me": false,
                    "post_karma": post_karma,
                    "comment_karma": comment_karma,
                    "karma": post_karma + comment_karma,
                }));
            }
            Ok(json!({"suggestedUsers": out}))
        }
        "toggleFollow" => {
            let target = arg(vars, "userId").trim().to_string();
            if target.is_empty() || target == user_id {
                return Err("invalid_user".into());
            }
            let follower_pk = follows_by_user_partition(user_id);
            let followee_pk = followers_by_user_partition(&target);
            let key = DynamoStore::key_for_pair(user_id, &target);
            let payload = json!({
                "follower_id": user_id, "followee_id": target, "created_at": now_text(),
            });
            let following =
                if let Some(row) = store.get(&follower_pk, &key).await.map_err(failure)? {
                    store
                        .delete_if_unchanged(&follower_pk, &row.key, &row.raw_payload)
                        .await
                        .map_err(failure)?;
                    if let Ok(Some(reverse)) = store.get(&followee_pk, &key).await {
                        let _ = store
                            .delete_if_unchanged(&followee_pk, &reverse.key, &reverse.raw_payload)
                            .await;
                    }
                    false
                } else {
                    store
                        .put(&follower_pk, &key, &payload, None)
                        .await
                        .map_err(failure)?;
                    let _ = store.put(&followee_pk, &key, &payload, None).await;
                    let _ = notify(store, &target, user_id, "", "follow").await;
                    true
                };
            Ok(json!({"toggleFollow": {
                "following": following, "followee_id": target,
                "follower_count": follower_count(store, &target).await?,
            }}))
        }
        "followingUsers" | "followersUsers" => {
            let target = arg(vars, "userId").trim().to_string();
            if target.is_empty() {
                return Err("invalid_user".into());
            }
            let viewer_following = following_ids(store, user_id).await?;
            let hidden = hidden_authors(store, user_id).await?;
            let partition = if operation == "followingUsers" {
                follows_by_user_partition(&target)
            } else {
                followers_by_user_partition(&target)
            };
            let mut mirrors = store.query(&partition).await.map_err(failure)?;
            if operation == "followingUsers" {
                mirrors.retain(|row| s(&row.payload, "follower_id") == target);
            } else {
                mirrors.retain(|row| s(&row.payload, "followee_id") == target);
            }
            mirrors.sort_by_cached_key(|row| {
                std::cmp::Reverse(s(&row.payload, "created_at").to_string())
            });
            let mut seen: HashSet<String> = HashSet::new();
            let mut out: Vec<Value> = Vec::new();
            for mirror in &mirrors {
                if out.len() >= limit(vars) {
                    break;
                }
                let person_id = if operation == "followingUsers" {
                    s(&mirror.payload, "followee_id")
                } else {
                    s(&mirror.payload, "follower_id")
                }
                .to_string();
                if person_id.is_empty()
                    || !seen.insert(person_id.clone())
                    || (person_id != user_id && hidden.contains(&person_id))
                {
                    continue;
                }
                out.push(person_summary(store, &viewer_following, user_id, &person_id).await?);
            }
            Ok(json!({ operation: out }))
        }
        "blockedUsers" => {
            let viewer_following = following_ids(store, user_id).await?;
            let mut mirrors = store
                .query(&blocks_partition(user_id))
                .await
                .map_err(failure)?;
            mirrors.retain(|row| s(&row.payload, "blocker_id") == user_id);
            mirrors.sort_by_cached_key(|row| {
                std::cmp::Reverse(s(&row.payload, "created_at").to_string())
            });
            let mut seen: HashSet<String> = HashSet::new();
            let mut out: Vec<Value> = Vec::new();
            for mirror in &mirrors {
                if out.len() >= limit(vars) {
                    break;
                }
                let person_id = s(&mirror.payload, "blocked_id").to_string();
                if person_id.is_empty() || !seen.insert(person_id.clone()) {
                    continue;
                }
                out.push(person_summary(store, &viewer_following, user_id, &person_id).await?);
            }
            Ok(json!({"blockedUsers": out}))
        }
        "followingFeed" => {
            let ids = following_ids(store, user_id).await?;
            let mut posts = visible_feed(store, user_id).await?;
            posts.retain(|row| ids.contains(s(&row.payload, "user_id")));
            sort_rows(store, &mut posts, vars, "best").await?;
            posts.truncate(limit(vars));
            Ok(json!({"followingFeed": decorate_many(store, posts, user_id).await?}))
        }
        "listCommunities" => {
            ensure_seed_communities(store).await?;
            let rows = store
                .query(&communities_partition())
                .await
                .map_err(failure)?;
            let mut out = Vec::with_capacity(rows.len());
            for row in &rows {
                if !s(&row.payload, "id").is_empty() {
                    out.push(community_meta(store, &row.payload, user_id).await?);
                }
            }
            Ok(json!({"communities": out}))
        }
        "getCommunity" => {
            ensure_seed_communities(store).await?;
            let slug = slug_arg(vars);
            if slug.is_empty() {
                return Err("community_not_found".into());
            }
            let Some(row) = community_row(store, &slug).await? else {
                return Err("community_not_found".into());
            };
            let mut meta = community_meta(store, &row.payload, user_id).await?;
            if let Some(sticky) = meta.get("sticky_post_id").and_then(Value::as_str) {
                let sticky = sticky.to_string();
                if !sticky.is_empty() {
                    let valid = match get_post(store, &sticky).await {
                        Ok(Some(post)) => {
                            n(&post.payload, "hidden") == 0
                                && s(&post.payload, "community_id") == slug
                        }
                        _ => false,
                    };
                    if !valid {
                        meta["sticky_post_id"] = Value::Null;
                    }
                }
            }
            let hidden = hidden_authors(store, user_id).await?;
            let mut posts = store
                .query(&posts_community_partition(&slug))
                .await
                .map_err(failure)?;
            posts.retain(|r| {
                is_top_level(&r.payload)
                    && n(&r.payload, "hidden") == 0
                    && !hidden.contains(s(&r.payload, "user_id"))
            });
            sort_rows(store, &mut posts, vars, "best").await?;
            posts.truncate(limit(vars));
            Ok(json!({
                "community": meta,
                "posts": decorate_many(store, posts, user_id).await?,
            }))
        }
        "createCommunity" => {
            let name = arg(vars, "name").trim();
            let name_chars: String = name.chars().take(60).collect();
            if name_chars.chars().count() < 2 {
                return Err("invalid_name".into());
            }
            let description: String = arg(vars, "description").trim().chars().take(240).collect();
            let base = slugify(&name_chars);
            if base.is_empty() {
                return Err("invalid_name".into());
            }
            ensure_seed_communities(store).await?;
            let creator_name = author(store, user_id).await;
            let mut created: Option<Value> = None;
            for suffix in 0..5 {
                let slug = if suffix == 0 {
                    base.clone()
                } else {
                    format!("{base}-{suffix}")
                };
                let payload = json!({
                    "id": slug, "name": name_chars, "description": description,
                    "creator_id": user_id, "creator_name": creator_name,
                    "created_at": now_text(),
                    "rules": [], "flairs": [], "mods": [user_id],
                    "sticky_post_id": Value::Null,
                });
                let member = json!({
                    "user_id": user_id, "community_id": slug, "created_at": now_text(),
                });
                let key = DynamoStore::key_for_pair(user_id, &slug);
                let actions = vec![
                    store
                        .put_item(
                            &communities_partition(),
                            &DynamoStore::key_for_id(&slug),
                            &payload,
                            None,
                            None,
                        )
                        .map_err(failure)?,
                    store
                        .put_item(
                            &community_members_by_user_partition(user_id),
                            &key,
                            &member,
                            None,
                            None,
                        )
                        .map_err(failure)?,
                    store
                        .put_item(
                            &community_members_by_community_partition(&slug),
                            &key,
                            &member,
                            None,
                            None,
                        )
                        .map_err(failure)?,
                ];
                if store.transact(actions).await.is_ok() {
                    created = Some(community_meta(store, &payload, user_id).await?);
                    break;
                }
            }
            match created {
                Some(meta) => Ok(json!({"createCommunity": meta})),
                None => Err(failure("community create failed".into())),
            }
        }
        "toggleCommunityMembership" => {
            let slug = [arg(vars, "communityId"), arg(vars, "slug"), arg(vars, "id")]
                .into_iter()
                .find(|v| !v.trim().is_empty())
                .unwrap_or("")
                .trim()
                .to_string();
            if slug.is_empty() {
                return Err("community_not_found".into());
            }
            let exists = store
                .get(&communities_partition(), &DynamoStore::key_for_id(&slug))
                .await
                .map_err(failure)?
                .is_some();
            if !exists {
                return Err("community_not_found".into());
            }
            let by_user_pk = community_members_by_user_partition(user_id);
            let by_community_pk = community_members_by_community_partition(&slug);
            let key = DynamoStore::key_for_pair(user_id, &slug);
            let joined = if let Some(row) = store.get(&by_user_pk, &key).await.map_err(failure)? {
                store
                    .delete_if_unchanged(&by_user_pk, &row.key, &row.raw_payload)
                    .await
                    .map_err(failure)?;
                if let Ok(Some(reverse)) = store.get(&by_community_pk, &key).await {
                    let _ = store
                        .delete_if_unchanged(&by_community_pk, &reverse.key, &reverse.raw_payload)
                        .await;
                }
                false
            } else {
                let member = json!({
                    "user_id": user_id, "community_id": slug, "created_at": now_text(),
                });
                store
                    .put(&by_user_pk, &key, &member, None)
                    .await
                    .map_err(failure)?;
                let _ = store.put(&by_community_pk, &key, &member, None).await;
                true
            };
            let member_count = store
                .query(&by_community_pk)
                .await
                .map_err(failure)?
                .iter()
                .filter(|r| s(&r.payload, "community_id") == slug)
                .count();
            Ok(json!({"toggleCommunityMembership": {
                "joined": joined, "community_id": slug, "member_count": member_count,
            }}))
        }
        "searchUsers" => {
            let q = arg(vars, "query").trim().to_lowercase();
            if q.is_empty() {
                return Ok(json!({"searchUsers": []}));
            }
            let following = following_ids(store, user_id).await?;
            let mut agg: HashMap<String, usize> = HashMap::new();
            for row in visible_feed(store, user_id).await? {
                let target = s(&row.payload, "user_id").to_string();
                if !target.is_empty() {
                    *agg.entry(target).or_insert(0) += 1;
                }
            }
            let mut people: Vec<(String, usize)> = agg.into_iter().collect();
            people.sort_by_key(|a| std::cmp::Reverse(a.1));
            let mut out = Vec::new();
            for (target, posts) in people {
                if out.len() >= limit(vars) {
                    break;
                }
                let name = author(store, &target).await;
                if !name.to_lowercase().contains(&q) {
                    continue;
                }
                let (post_karma, comment_karma) = user_karma(store, &target).await?;
                out.push(json!({
                    "user_id": target, "name": name, "author_name": name,
                    "post_count": posts,
                    "follower_count": follower_count(store, &target).await?,
                    "following_count": following_count(store, &target).await?,
                    "followed_by_me": following.contains(&target),
                    "post_karma": post_karma,
                    "comment_karma": comment_karma,
                    "karma": post_karma + comment_karma,
                }));
            }
            Ok(json!({"searchUsers": out}))
        }
        "searchCommunities" => {
            ensure_seed_communities(store).await?;
            let q = arg(vars, "query").trim().to_lowercase();
            if q.is_empty() {
                return Ok(json!({"searchCommunities": []}));
            }
            let rows = store
                .query(&communities_partition())
                .await
                .map_err(failure)?;
            let mut out = Vec::new();
            for row in &rows {
                let haystack = format!(
                    "{} {}",
                    s(&row.payload, "name").to_lowercase(),
                    s(&row.payload, "description").to_lowercase()
                );
                if s(&row.payload, "id").is_empty() || !haystack.contains(&q) {
                    continue;
                }
                out.push(community_meta(store, &row.payload, user_id).await?);
                if out.len() >= limit(vars) {
                    break;
                }
            }
            Ok(json!({"searchCommunities": out}))
        }
        "updateCommunitySettings" => {
            let slug = slug_arg(vars);
            let Some(row) = community_row(store, &slug).await? else {
                return Err("community_not_found".into());
            };
            if !is_mod(&row.payload, user_id) {
                return Err("not_a_mod".into());
            }
            let mut updated = row.payload.clone();
            if vars.get("rules").is_some() {
                updated["rules"] = json!(sanitize_string_array(vars.get("rules"), 10, 200));
            }
            if vars.get("flairs").is_some() {
                updated["flairs"] = json!(sanitize_string_array(vars.get("flairs"), 8, 30));
            }
            if let Some(description) = vars.get("description") {
                updated["description"] =
                    json!(clean_string(Some(description), 240).unwrap_or_default());
            }
            store
                .put(
                    &communities_partition(),
                    &row.key,
                    &updated,
                    Some(&row.raw_payload),
                )
                .await
                .map_err(failure)?;
            Ok(json!({
                "updateCommunitySettings": community_meta(store, &updated, user_id).await?,
            }))
        }
        "setStickyPost" => {
            let slug = slug_arg(vars);
            let Some(row) = community_row(store, &slug).await? else {
                return Err("community_not_found".into());
            };
            if !is_mod(&row.payload, user_id) {
                return Err("not_a_mod".into());
            }
            let post_id = arg(vars, "postId").trim().to_string();
            if !post_id.is_empty() {
                let Some(post) = get_post(store, &post_id)
                    .await?
                    .filter(|r| n(&r.payload, "hidden") == 0)
                else {
                    return Err("post_not_found".into());
                };
                if !is_top_level(&post.payload) || s(&post.payload, "community_id") != slug {
                    return Err("invalid_post".into());
                }
            }
            let mut updated = row.payload.clone();
            updated["sticky_post_id"] = if post_id.is_empty() {
                Value::Null
            } else {
                json!(post_id)
            };
            store
                .put(
                    &communities_partition(),
                    &row.key,
                    &updated,
                    Some(&row.raw_payload),
                )
                .await
                .map_err(failure)?;
            Ok(json!({
                "setStickyPost": community_meta(store, &updated, user_id).await?,
            }))
        }
        "modRemovePost" => {
            let id = arg(vars, "postId").trim().to_string();
            let Some(post) = get_post(store, &id).await? else {
                return Err("post_not_found".into());
            };
            let slug = s(&post.payload, "community_id").to_string();
            if slug.is_empty() {
                return Err("not_a_mod".into());
            }
            let Some(community) = community_row(store, &slug).await? else {
                return Err("community_not_found".into());
            };
            if !is_mod(&community.payload, user_id) {
                return Err("not_a_mod".into());
            }
            if n(&post.payload, "hidden") == 0 {
                let mut updated = post.payload.clone();
                updated["hidden"] = json!(1);
                let partition = post_partition(&post);
                store
                    .put(&partition, &post.key, &updated, Some(&post.raw_payload))
                    .await
                    .map_err(failure)?;
                let author_id = s(&post.payload, "user_id").to_string();
                let user_pk = posts_user_partition(&author_id);
                if let Ok(Some(index_row)) =
                    store.get(&user_pk, &DynamoStore::key_for_id(&id)).await
                {
                    let _ = store
                        .put(
                            &user_pk,
                            &index_row.key,
                            &updated,
                            Some(&index_row.raw_payload),
                        )
                        .await;
                }
                if is_top_level(&post.payload) {
                    let community_pk = posts_community_partition(&slug);
                    if let Ok(Some(index_row)) = store
                        .get(&community_pk, &DynamoStore::key_for_id(&id))
                        .await
                    {
                        let _ = store
                            .put(
                                &community_pk,
                                &index_row.key,
                                &updated,
                                Some(&index_row.raw_payload),
                            )
                            .await;
                    }
                }
            }
            Ok(json!({"modRemovePost": true}))
        }
        "modReportQueue" => {
            let slug = slug_arg(vars);
            let Some(community) = community_row(store, &slug).await? else {
                return Err("community_not_found".into());
            };
            if !is_mod(&community.payload, user_id) {
                return Err("not_a_mod".into());
            }
            let posts = store
                .query(&posts_community_partition(&slug))
                .await
                .map_err(failure)?;
            let mut reports: Vec<Value> = Vec::new();
            for post in posts.iter().take(30) {
                if !is_top_level(&post.payload) || n(&post.payload, "hidden") != 0 {
                    continue;
                }
                let post_id = s(&post.payload, "id").to_string();
                let body: Value =
                    serde_json::from_str(s(&post.payload, "body")).unwrap_or(Value::Null);
                let snippet: String = s(&body, "text").chars().take(140).collect();
                for report in store
                    .query(&reports_partition(&post_id))
                    .await
                    .map_err(failure)?
                {
                    if n(&report.payload, "reviewed") != 0 {
                        continue;
                    }
                    let p = &report.payload;
                    reports.push(json!({
                        "id": s(p, "id"), "post_id": post_id,
                        "reporter_id": s(p, "reporter_id"),
                        "reason": s(p, "reason"),
                        "created_at": s(p, "created_at"),
                        "post_text": snippet,
                        "author_name": s(&post.payload, "author_name"),
                        "author_id": s(&post.payload, "user_id"),
                    }));
                }
            }
            reports.sort_by(|a, b| s(b, "created_at").cmp(s(a, "created_at")));
            reports.truncate(limit(vars).max(20));
            Ok(json!({"modReportQueue": reports}))
        }
        "dismissReport" => {
            let post_id = arg(vars, "postId").trim().to_string();
            let report_id = arg(vars, "reportId").trim().to_string();
            let Some(post) = get_post(store, &post_id).await? else {
                return Err("post_not_found".into());
            };
            let slug = s(&post.payload, "community_id").to_string();
            let Some(community) = community_row(store, &slug).await? else {
                return Err("not_a_mod".into());
            };
            if !is_mod(&community.payload, user_id) {
                return Err("not_a_mod".into());
            }
            let pk = reports_partition(&post_id);
            if let Some(row) = store
                .get(&pk, &DynamoStore::key_for_id(&report_id))
                .await
                .map_err(failure)?
            {
                let mut updated = row.payload.clone();
                updated["reviewed"] = json!(1);
                store
                    .put(&pk, &row.key, &updated, Some(&row.raw_payload))
                    .await
                    .map_err(failure)?;
            }
            Ok(json!({"dismissReport": true}))
        }
        "requestUploadUrl" => request_upload(store, config, user_id, vars).await,
        _ => Err(format!("unknown_operation: {operation}")),
    }
}

async fn delete_pair_key(store: &DynamoStore, pk: &str, first: &str, second: &str) {
    let key = DynamoStore::key_for_pair(first, second);
    if let Ok(Some(row)) = store.get_fresh(pk, &key).await {
        let _ = store.delete_if_unchanged(pk, &row.key, &row.raw_payload).await;
    }
}

async fn purge_community_rows(store: &DynamoStore, community: &DynamoRow) -> Result<(), String> {
    let slug = s(&community.payload, "id").to_string();
    if slug.is_empty() {
        return Ok(());
    }
    let posts_pk = posts_community_partition(&slug);
    for post in store.query(&posts_pk).await.map_err(failure)? {
        if let Err(error) = delete_post_tree(store, &post).await {
            tracing::warn!(%error, %slug, "failed to delete community post during purge");
        }
    }
    // Fallback for index rows left behind if a CAS delete raced an edit.
    for post in store.query(&posts_pk).await.map_err(failure)? {
        let _ = store.delete(&posts_pk, &post.key).await;
    }
    let members_pk = community_members_by_community_partition(&slug);
    for member in store.query(&members_pk).await.map_err(failure)? {
        let member_sub = s(&member.payload, "user_id").to_string();
        let _ = store
            .delete_if_unchanged(&members_pk, &member.key, &member.raw_payload)
            .await;
        if !member_sub.is_empty() {
            delete_pair_key(
                store,
                &community_members_by_user_partition(&member_sub),
                &member_sub,
                &slug,
            )
            .await;
        }
    }
    let _ = store
        .delete_if_unchanged(&communities_partition(), &community.key, &community.raw_payload)
        .await;
    Ok(())
}

/// Complete sanitized export of a user's community, DM, upload, follow, and
/// notification data (subject-keyed partitions plus table-wide scans for
/// mixed partitions).
pub(crate) async fn export_account_data(
    store: &DynamoStore,
    subject: &str,
) -> Result<Value, String> {
    let posts = store
        .query(&posts_user_partition(subject))
        .await
        .map_err(failure)?;
    let votes = store
        .query(&votes_by_user_partition(subject))
        .await
        .map_err(failure)?;
    let likes = store
        .query(&likes_by_user_partition(subject))
        .await
        .map_err(failure)?;
    let follows = store
        .query(&follows_by_user_partition(subject))
        .await
        .map_err(failure)?;
    let followers = store
        .query(&followers_by_user_partition(subject))
        .await
        .map_err(failure)?;
    let blocks = store
        .query(&blocks_partition(subject))
        .await
        .map_err(failure)?;
    let memberships = store
        .query(&community_members_by_user_partition(subject))
        .await
        .map_err(failure)?;
    let notifications = store
        .query(&notifications_partition(subject))
        .await
        .map_err(failure)?;
    let uploads = store
        .query(&uploads_partition(subject))
        .await
        .map_err(failure)?;

    let poll_votes: Vec<DynamoRow> = store
        .scan_prefix("TABLE#community_poll_votes#POST#")
        .await
        .map_err(failure)?
        .into_iter()
        .filter(|row| s(&row.payload, "user_id") == subject)
        .collect();
    let reports: Vec<DynamoRow> = store
        .scan_prefix("TABLE#community_reports#POST#")
        .await
        .map_err(failure)?
        .into_iter()
        .filter(|row| s(&row.payload, "reporter_id") == subject)
        .collect();
    let direct_messages: Vec<DynamoRow> = store
        .scan_prefix("TABLE#dm_threads#PAIR#")
        .await
        .map_err(failure)?
        .into_iter()
        .filter(|row| {
            s(&row.payload, "sender_id") == subject
                || s(&row.payload, "recipient_id") == subject
        })
        .collect();

    let communities: Vec<Value> = store
        .query(&communities_partition())
        .await
        .map_err(failure)?
        .into_iter()
        .filter(|row| {
            s(&row.payload, "creator_id") == subject
                || community_mods(&row.payload).iter().any(|m| m == subject)
        })
        .map(|row| row.payload)
        .collect();

    let payloads = |rows: Vec<DynamoRow>| -> Vec<Value> {
        rows.into_iter().map(|row| row.payload).collect()
    };

    Ok(json!({
        "posts": payloads(posts),
        "votes": payloads(votes),
        "likes": payloads(likes),
        "pollVotes": payloads(poll_votes),
        "follows": payloads(follows),
        "followers": payloads(followers),
        "blocks": payloads(blocks),
        "memberships": payloads(memberships),
        "notifications": payloads(notifications),
        "reports": payloads(reports),
        "mediaUploads": payloads(uploads),
        "directMessages": payloads(direct_messages),
        "moderatedCommunities": communities,
    }))
}

/// Remove every community/DM/upload row owned by or referencing `subject`,
/// including posts/replies trees, hosted communities, mirrored social rows,
/// notifications where the user was the actor, reports they filed, and DMs.
pub(crate) async fn purge_account_data(
    store: &DynamoStore,
    subject: &str,
) -> Result<(), String> {
    let user_posts = store
        .query(&posts_user_partition(subject))
        .await
        .map_err(failure)?;
    let user_post_ids: HashSet<String> = user_posts
        .iter()
        .map(|row| s(&row.payload, "id").to_string())
        .filter(|id| !id.is_empty())
        .collect();

    // Communities hosted by this user are deleted as a whole; elsewhere the
    // user is removed from moderator lists and sticky references are cleared.
    for community in store
        .query(&communities_partition())
        .await
        .map_err(failure)?
    {
        let slug = s(&community.payload, "id").to_string();
        if slug.is_empty() {
            continue;
        }
        if s(&community.payload, "creator_id") == subject {
            purge_community_rows(store, &community).await?;
            continue;
        }
        let mods = community.payload.get("mods").and_then(Value::as_array);
        let had_mod = mods.is_some_and(|mods| mods.iter().any(|m| m.as_str() == Some(subject)));
        let sticky = s(&community.payload, "sticky_post_id");
        let sticky_matches = !sticky.is_empty() && user_post_ids.contains(sticky);
        if had_mod || sticky_matches {
            let mut updated = community.payload.clone();
            if let Some(mods) = mods {
                updated["mods"] = json!(mods
                    .iter()
                    .filter(|m| m.as_str() != Some(subject))
                    .cloned()
                    .collect::<Vec<_>>());
            }
            if sticky_matches {
                updated["sticky_post_id"] = Value::Null;
            }
            let _ = store
                .put(
                    &communities_partition(),
                    &community.key,
                    &updated,
                    Some(&community.raw_payload),
                )
                .await;
        }
    }

    // Delete the user's top-level posts first (removes reply trees), then any
    // remaining replies or index rows.
    let tops: Vec<DynamoRow> = user_posts
        .iter()
        .filter(|row| is_top_level(&row.payload))
        .cloned()
        .collect();
    for root in &tops {
        if let Err(error) = delete_post_tree(store, root).await {
            tracing::warn!(%error, "failed to delete user post tree during purge");
        }
    }
    let user_posts_pk = posts_user_partition(subject);
    for row in store.query(&user_posts_pk).await.map_err(failure)? {
        if let Err(error) = delete_post_tree(store, &row).await {
            tracing::warn!(%error, "failed to delete leftover user post during purge");
        }
        if let Ok(Some(current)) = store.get_fresh(&user_posts_pk, &row.key).await {
            let _ = store
                .delete_if_unchanged(&user_posts_pk, &current.key, &current.raw_payload)
                .await;
        }
    }

    // Votes and legacy likes (mirror + main post row).
    for (by_user_table, main_table) in [
        ("community_votes_by_user", "community_votes"),
        ("community_likes_by_user", "community_likes"),
    ] {
        let pk = user_partition(by_user_table, subject);
        for row in store.query(&pk).await.map_err(failure)? {
            let post_id = s(&row.payload, "post_id").to_string();
            let _ = store
                .delete_if_unchanged(&pk, &row.key, &row.raw_payload)
                .await;
            if !post_id.is_empty() {
                delete_pair_key(
                    store,
                    &entity_partition(main_table, "POST", &post_id),
                    &post_id,
                    subject,
                )
                .await;
            }
        }
    }

    for row in store
        .scan_prefix("TABLE#community_poll_votes#POST#")
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "user_id") == subject {
            let _ = store
                .delete_if_unchanged(&row.pk, &row.key, &row.raw_payload)
                .await;
        }
    }

    // Follows both directions.
    let follows_pk = follows_by_user_partition(subject);
    for row in store.query(&follows_pk).await.map_err(failure)? {
        let followee = s(&row.payload, "followee_id").to_string();
        let _ = store
            .delete_if_unchanged(&follows_pk, &row.key, &row.raw_payload)
            .await;
        if !followee.is_empty() {
            delete_pair_key(
                store,
                &followers_by_user_partition(&followee),
                subject,
                &followee,
            )
            .await;
        }
    }
    let followers_pk = followers_by_user_partition(subject);
    for row in store.query(&followers_pk).await.map_err(failure)? {
        let follower = s(&row.payload, "follower_id").to_string();
        let _ = store
            .delete_if_unchanged(&followers_pk, &row.key, &row.raw_payload)
            .await;
        if !follower.is_empty() {
            delete_pair_key(
                store,
                &follows_by_user_partition(&follower),
                &follower,
                subject,
            )
            .await;
        }
    }

    // Blocks both directions.
    let blocks_pk = blocks_partition(subject);
    for row in store.query(&blocks_pk).await.map_err(failure)? {
        let blocked = s(&row.payload, "blocked_id").to_string();
        let _ = store
            .delete_if_unchanged(&blocks_pk, &row.key, &row.raw_payload)
            .await;
        if !blocked.is_empty() {
            delete_pair_key(
                store,
                &blocks_target_partition(&blocked),
                subject,
                &blocked,
            )
            .await;
        }
    }
    let blocks_target_pk = blocks_target_partition(subject);
    for row in store.query(&blocks_target_pk).await.map_err(failure)? {
        let blocker = s(&row.payload, "blocker_id").to_string();
        let _ = store
            .delete_if_unchanged(&blocks_target_pk, &row.key, &row.raw_payload)
            .await;
        if !blocker.is_empty() {
            delete_pair_key(store, &blocks_partition(&blocker), &blocker, subject).await;
        }
    }

    // Community memberships (both mirrors).
    let members_pk = community_members_by_user_partition(subject);
    for row in store.query(&members_pk).await.map_err(failure)? {
        let slug = s(&row.payload, "community_id").to_string();
        let _ = store
            .delete_if_unchanged(&members_pk, &row.key, &row.raw_payload)
            .await;
        if !slug.is_empty() {
            delete_pair_key(
                store,
                &community_members_by_community_partition(&slug),
                subject,
                &slug,
            )
            .await;
        }
    }

    // Notifications addressed to the user, plus notifications where the user
    // was the actor in someone else's inbox, and their per-post indexes.
    let own_notifications_pk = notifications_partition(subject);
    for row in store.query(&own_notifications_pk).await.map_err(failure)? {
        let post_id = s(&row.payload, "post_id").to_string();
        let _ = store
            .delete_if_unchanged(&own_notifications_pk, &row.key, &row.raw_payload)
            .await;
        let _ = store
            .delete(&notifications_post_partition(&post_id), &row.key)
            .await;
    }
    for row in store
        .scan_prefix("TABLE#community_notifications#USER#")
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "actor_id") != subject {
            continue;
        }
        let recipient = s(&row.payload, "user_id").to_string();
        let post_id = s(&row.payload, "post_id").to_string();
        if !recipient.is_empty() {
            let recipient_pk = notifications_partition(&recipient);
            if let Ok(Some(current)) = store.get_fresh(&recipient_pk, &row.key).await {
                let _ = store
                    .delete_if_unchanged(&recipient_pk, &current.key, &current.raw_payload)
                    .await;
            }
        }
        let _ = store
            .delete(&notifications_post_partition(&post_id), &row.key)
            .await;
    }

    // Reports filed by the user on other posts.
    for row in store
        .scan_prefix("TABLE#community_reports#POST#")
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "reporter_id") == subject {
            let _ = store
                .delete_if_unchanged(&row.pk, &row.key, &row.raw_payload)
                .await;
        }
    }

    // Direct messages sent or received by the user.
    for row in store
        .scan_prefix("TABLE#dm_threads#PAIR#")
        .await
        .map_err(failure)?
    {
        if s(&row.payload, "sender_id") == subject
            || s(&row.payload, "recipient_id") == subject
        {
            let _ = store
                .delete_if_unchanged(&row.pk, &row.key, &row.raw_payload)
                .await;
        }
    }

    // Media upload rows (S3 objects are removed by the account layer).
    let uploads_pk = uploads_partition(subject);
    for row in store.query(&uploads_pk).await.map_err(failure)? {
        let _ = store
            .delete_if_unchanged(&uploads_pk, &row.key, &row.raw_payload)
            .await;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_score_rewards_recent_and_high_scores() {
        let base = 1_700_000_100;
        // Same score: newer wins.
        assert!(hot_score(10, base + 45_000) > hot_score(10, base));
        // Same time: higher score wins.
        assert!(hot_score(100, base) > hot_score(2, base));
        // Negative scores sink below zero-score posts of the same age.
        assert!(hot_score(0, base) > hot_score(-5, base));
    }

    #[test]
    fn poll_sanitize_requires_two_options() {
        let poll = sanitize_poll(
            Some(&json!({"question":"Cut or bulk?","options":["Cut","Bulk","Recomp"]})),
            "",
        )
        .expect("valid poll")
        .expect("present");
        assert_eq!(poll["options"].as_array().expect("options").len(), 3);
        assert!(sanitize_poll(Some(&json!({"question":"Q?","options":["Only"]})), "").is_err());
        assert!(sanitize_poll(None, "").expect("none").is_none());
    }

    #[test]
    fn community_mods_fall_back_to_creator() {
        assert_eq!(
            community_mods(&json!({"creator_id":"u1"})),
            vec!["u1".to_string()]
        );
        assert!(community_mods(&json!({"creator_id":"system"})).is_empty());
        assert_eq!(
            community_mods(&json!({"creator_id":"u1","mods":["u2","u3"]})),
            vec!["u2".to_string(), "u3".to_string()]
        );
    }

    #[test]
    fn parse_ts_handles_stored_formats() {
        // 2026-12-26 16:25:38 UTC == 1798302338
        assert_eq!(parse_ts("2026-12-26 16:25:38.367134+00"), 1_798_302_338);
        assert_eq!(parse_ts("2026-12-26T16:25:38+00:00"), 1_798_302_338);
        assert_eq!(parse_ts("2026-12-26 16:25:38+0000"), 1_798_302_338);
        assert_eq!(parse_ts("2026-12-26T16:25:38Z"), 1_798_302_338);
        assert_eq!(parse_ts("2026-12-26 16:25:38"), 1_798_302_338);
        assert_eq!(parse_ts("nonsense"), 0);
        // Millis keep same-second posts ordered for sort=new.
        assert!(
            parse_ts_millis("2026-12-26 16:25:38.500000+00")
                > parse_ts_millis("2026-12-26 16:25:38.100000+00")
        );
        assert_eq!(parse_ts_millis("2026-12-26 16:25:38.367134+00") % 1000, 367);
    }

    #[test]
    fn slugify_makes_url_safe_slugs() {
        assert_eq!(slugify("Workout Form Checks"), "workout-form-checks");
        assert_eq!(slugify("  Meal   Wins!! "), "meal-wins");
        assert_eq!(slugify("!!!"), "");
    }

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
