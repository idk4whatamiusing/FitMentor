//! Admin analytics + test-data cleanup.
//!
//! Access model: `/v1/admin/overview` requires any signed-in user and only
//! returns aggregate counts (no emails/user rows). User-level details and
//! cleanup require the caller to be on the owner allowlist
//! (`ADMIN_EMAILS` / `ADMIN_USER_IDS`). Metrics always exclude test
//! accounts (`@example.test`) and non-real accounts (`account_kind` !=
//! "real", e.g. official team accounts).

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::{entity_partition, table_partition, user_partition, DynamoRow, DynamoStore};
use crate::error::{ApiError, ApiResult};
use crate::handlers::{community_dynamo, quota};

fn field<'a>(row: &'a DynamoRow, name: &str) -> &'a str {
    row.payload.get(name).and_then(Value::as_str).unwrap_or("")
}

fn num(row: &DynamoRow, name: &str) -> i64 {
    row.payload.get(name).and_then(Value::as_i64).unwrap_or(0)
}

fn internal_error() -> ApiError {
    ApiError::Internal("admin storage failed".into())
}

fn is_admin(state: &AppState, auth_user: &auth::AuthUser) -> bool {
    let email = auth_user.email.to_lowercase();
    state.config.admin_emails.iter().any(|e| e == &email)
        || state
            .config
            .admin_user_ids
            .iter()
            .any(|id| id == &auth_user.user_id)
}

fn require_admin(state: &AppState, auth_user: &auth::AuthUser) -> ApiResult<()> {
    if is_admin(state, auth_user) {
        Ok(())
    } else {
        Err(ApiError::Forbidden)
    }
}

#[derive(Clone)]
struct AdminUser {
    id: String,
    sub: String,
    email: String,
    name: String,
    created_at: String,
    kind: String,
}

impl AdminUser {
    fn is_real(&self) -> bool {
        self.kind == "real" && !self.email.to_lowercase().ends_with("@example.test")
    }
    fn is_test(&self) -> bool {
        self.email.to_lowercase().ends_with("@example.test")
    }
}

async fn all_users(store: &DynamoStore) -> Result<Vec<AdminUser>, ApiError> {
    let rows = store
        .query(&table_partition("users"))
        .await
        .map_err(|_| internal_error())?;
    Ok(rows
        .iter()
        .map(|row| AdminUser {
            id: field(row, "id").to_string(),
            sub: field(row, "cf_access_sub").to_string(),
            email: field(row, "email").to_string(),
            name: field(row, "name").to_string(),
            created_at: field(row, "created_at").to_string(),
            kind: {
                let kind = field(row, "account_kind");
                if kind.is_empty() {
                    "real".to_string()
                } else {
                    kind.to_string()
                }
            },
        })
        .filter(|user| !user.id.is_empty())
        .collect())
}

async fn log_dates(store: &DynamoStore, internal_id: &str) -> Vec<String> {
    match store
        .query(&user_partition("daily_logs", internal_id))
        .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| {
                let date = field(row, "date");
                if date.is_empty() {
                    row.payload
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .rsplit(':')
                        .next()
                        .unwrap_or("")
                        .to_string()
                } else {
                    date.to_string()
                }
            })
            .filter(|date| date.len() >= 10)
            .map(|date| date[..10].to_string())
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// GET /v1/admin/overview — aggregate counts for any signed-in user.
/// Never returns emails or per-user rows.
pub async fn overview(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let admin = is_admin(&state, &auth_user);
    let store = &state.dynamo;
    let users = all_users(store).await?;
    let real: Vec<&AdminUser> = users.iter().filter(|u| u.is_real()).collect();
    let team_accounts = users
        .iter()
        .filter(|u| u.kind != "real" && !u.is_test())
        .count();

    let now = Utc::now();
    let today = now.format("%Y-%m-%d").to_string();
    let in_window = |created_at: &str, days: i64| -> bool {
        crate::db::parse_timestamp(created_at).is_some_and(|when| when > now - Duration::days(days))
    };

    let mut active_by_date: HashMap<String, i64> = HashMap::new();
    let mut active_today = 0i64;
    let mut active_7d = 0i64;
    let mut active_30d = 0i64;
    let mut ai_actions_month = 0i64;
    // (created date, set of active dates) per real user, for retention.
    let mut user_activity: Vec<(chrono::NaiveDate, HashSet<String>)> = Vec::new();
    let month_bucket = format!("m:{}", now.format("%Y-%m"));
    for user in &real {
        let dates = log_dates(store, &user.id).await;
        if user.created_at.len() >= 10 {
            if let Ok(created_date) =
                chrono::NaiveDate::parse_from_str(&user.created_at[..10], "%Y-%m-%d")
            {
                user_activity.push((
                    created_date,
                    dates.iter().cloned().collect::<HashSet<String>>(),
                ));
            }
        }
        let mut seen: HashSet<&str> = HashSet::new();
        for date in &dates {
            if !seen.insert(date.as_str()) {
                continue;
            }
            *active_by_date.entry(date.clone()).or_insert(0) += 1;
            if date.as_str() == today.as_str() {
                active_today += 1;
            }
            if let Ok(day) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") {
                let age = (now.date_naive() - day).num_days();
                if age < 7 {
                    active_7d += 1;
                }
                if age < 30 {
                    active_30d += 1;
                }
            }
        }
        if let Ok(rows) = store.query(&user_partition("ai_quota_v2", &user.sub)).await {
            for row in &rows {
                if field(row, "bucket") == month_bucket {
                    ai_actions_month += num(row, "used");
                }
            }
        }
    }

    let signups_by_date: HashMap<String, i64> = real.iter().fold(HashMap::new(), |mut map, u| {
        if u.created_at.len() >= 10 {
            *map.entry(u.created_at[..10].to_string()).or_insert(0) += 1;
        }
        map
    });

    let activity: Vec<Value> = (0..30)
        .map(|days_ago| {
            let date = (now.date_naive() - Duration::days(29 - days_ago))
                .format("%Y-%m-%d")
                .to_string();
            json!({
                "date": date,
                "signups": signups_by_date.get(&date).copied().unwrap_or(0),
                "active": active_by_date.get(&date).copied().unwrap_or(0),
            })
        })
        .collect();

    // Retention: share of a signup cohort active again in a later window
    // (days 6–13 after signup ≈ week-1 return; days 27–34 ≈ week-5 return).
    let retention = |start: i64, end: i64| -> Value {
        let mut eligible = 0i64;
        let mut retained = 0i64;
        for (created_date, dates) in &user_activity {
            let signup_age = (now.date_naive() - *created_date).num_days();
            if signup_age < end {
                continue;
            }
            eligible += 1;
            let returned = dates.iter().any(|date| {
                chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
                    .map(|day| {
                        let age = (day - *created_date).num_days();
                        (start..=end).contains(&age)
                    })
                    .unwrap_or(false)
            });
            if returned {
                retained += 1;
            }
        }
        json!({
            "eligible": eligible,
            "retained": retained,
            "rate": if eligible > 0 {
                serde_json::json!((retained as f64 / eligible as f64 * 1000.0).round() / 10.0)
            } else {
                Value::Null
            },
        })
    };
    let retention_week1 = retention(6, 13);
    let retention_week5 = retention(27, 34);

    let feed_rows = store
        .query(&table_partition("community_posts"))
        .await
        .map_err(|_| internal_error())?;
    let total_posts = feed_rows
        .iter()
        .filter(|row| {
            row.payload.get("parent_id").is_none_or(Value::is_null)
                && num(row, "hidden") == 0
                && !field(row, "id").is_empty()
        })
        .count();

    Ok(Json(json!({
        "isAdmin": admin,
        "totalUsers": real.len(),
        "teamAccounts": team_accounts,
        "signupsToday": real.iter().filter(|u| in_window(&u.created_at, 1)).count(),
        "signups7d": real.iter().filter(|u| in_window(&u.created_at, 7)).count(),
        "signups30d": real.iter().filter(|u| in_window(&u.created_at, 30)).count(),
        "activeToday": active_today,
        "active7d": active_7d,
        "active30d": active_30d,
        "totalPosts": total_posts,
        "aiActionsMonth": ai_actions_month,
        "retentionWeek1": retention_week1,
        "retentionWeek5": retention_week5,
        "activity": activity,
    })))
}

#[derive(Deserialize)]
pub struct AdminUsersQuery {
    pub q: Option<String>,
    pub limit: Option<i64>,
}

/// GET /v1/admin/users — owner-only user list (search + plan + activity).
pub async fn users(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminUsersQuery>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    require_admin(&state, &auth_user)?;
    let store = &state.dynamo;
    let needle = query.q.unwrap_or_default().to_lowercase();
    let limit = query.limit.unwrap_or(100).clamp(1, 200) as usize;

    let mut users = all_users(store).await?;
    users.retain(|u| {
        needle.is_empty()
            || u.name.to_lowercase().contains(&needle)
            || u.email.to_lowercase().contains(&needle)
    });
    users.sort_by(|a, b| b.created_at.cmp(&a.created_at));

    let mut out = Vec::new();
    for user in users.iter().take(limit) {
        let tier = quota::tier_for_user(store, &user.sub)
            .await
            .unwrap_or_else(|_| "free".to_string());
        let post_count = store
            .query(&user_partition("community_posts", &user.sub))
            .await
            .map(|rows| {
                rows.iter()
                    .filter(|r| r.payload.get("parent_id").is_none_or(Value::is_null))
                    .count()
            })
            .unwrap_or(0);
        let last_active = log_dates(store, &user.id).await.into_iter().max();
        out.push(json!({
            "id": user.id,
            "sub": user.sub,
            "email": user.email,
            "name": user.name,
            "createdAt": user.created_at,
            "accountKind": user.kind,
            "plan": tier,
            "postCount": post_count,
            "lastActive": last_active,
        }));
    }
    Ok(Json(json!({ "users": out })))
}

async fn delete_row(store: &DynamoStore, pk: &str, row: &DynamoRow) {
    let _ = store
        .delete_if_unchanged(pk, &row.key, &row.raw_payload)
        .await;
}

async fn delete_all(store: &DynamoStore, pk: &str) -> usize {
    match store.query(pk).await {
        Ok(rows) => {
            let count = rows.len();
            for row in &rows {
                delete_row(store, pk, row).await;
            }
            count
        }
        Err(_) => 0,
    }
}

async fn delete_key(store: &DynamoStore, pk: &str, sk: &str) {
    if let Ok(Some(row)) = store.get(pk, sk).await {
        delete_row(store, pk, &row).await;
    }
}

/// POST /v1/admin/cleanup-test-data — owner-only removal of synthetic
/// `@example.test` accounts and everything they created. Dry-run by
/// default; pass `{ "dryRun": false, "confirm": "DELETE" }` to execute.
pub async fn cleanup_test_data(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    require_admin(&state, &auth_user)?;
    let store = &state.dynamo;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let dry_run = body.get("dryRun").and_then(Value::as_bool).unwrap_or(true);
    let confirmed = body.get("confirm").and_then(Value::as_str) == Some("DELETE");
    if !dry_run && !confirmed {
        return Err(ApiError::BadRequest(
            "Set confirm to DELETE to execute cleanup".into(),
        ));
    }

    let users = all_users(store).await?;
    let targets: Vec<&AdminUser> = users.iter().filter(|u| u.is_test()).collect();
    let target_subs: HashSet<String> = targets.iter().map(|u| u.sub.clone()).collect();

    let communities = store
        .query(&table_partition("communities"))
        .await
        .map_err(|_| internal_error())?;
    let target_communities: Vec<DynamoRow> = communities
        .iter()
        .filter(|row| target_subs.contains(field(row, "creator_id")))
        .cloned()
        .collect();
    let community_slugs: Vec<String> = target_communities
        .iter()
        .map(|row| field(row, "id").to_string())
        .collect();

    let mut post_ids: HashSet<String> = HashSet::new();
    for target in &targets {
        if let Ok(rows) = store
            .query(&user_partition("community_posts", &target.sub))
            .await
        {
            for row in &rows {
                let id = field(row, "id");
                if !id.is_empty() {
                    post_ids.insert(id.to_string());
                }
            }
        }
    }
    let report = json!({
        "dryRun": dry_run,
        "users": targets.iter().map(|u| u.email.clone()).collect::<Vec<_>>(),
        "communities": community_slugs,
        "posts": post_ids.len(),
    });
    if dry_run {
        return Ok(Json(report));
    }

    // Communities created by test accounts: posts, memberships, row.
    for community in &target_communities {
        let slug = field(community, "id").to_string();
        if let Ok(posts) = store
            .query(&entity_partition("community_posts", "COMMUNITY", &slug))
            .await
        {
            for post in &posts {
                let _ = community_dynamo::delete_post_tree(store, post).await;
            }
        }
        delete_all(
            store,
            &entity_partition("community_members", "COMMUNITY", &slug),
        )
        .await;
        delete_row(store, &table_partition("communities"), community).await;
    }

    for target in &targets {
        let sub = target.sub.clone();
        let internal = target.id.clone();

        // Posts (top-level trees first, then any leftover replies).
        if let Ok(rows) = store.query(&user_partition("community_posts", &sub)).await {
            let tops: Vec<DynamoRow> = rows
                .iter()
                .filter(|r| r.payload.get("parent_id").is_none_or(Value::is_null))
                .cloned()
                .collect();
            for row in &tops {
                let _ = community_dynamo::delete_post_tree(store, row).await;
            }
        }
        if let Ok(rows) = store.query(&user_partition("community_posts", &sub)).await {
            for row in &rows {
                let _ = community_dynamo::delete_post_tree(store, row).await;
            }
        }

        // Votes + legacy likes (main rows and by-user mirrors).
        for (by_user_table, main_table) in [
            ("community_votes_by_user", "community_votes"),
            ("community_likes_by_user", "community_likes"),
        ] {
            let pk = user_partition(by_user_table, &sub);
            if let Ok(rows) = store.query(&pk).await {
                for row in &rows {
                    let post_id = field(row, "post_id").to_string();
                    delete_row(store, &pk, row).await;
                    if !post_id.is_empty() {
                        let main_pk = entity_partition(main_table, "POST", &post_id);
                        delete_key(store, &main_pk, &DynamoStore::key_for_pair(&post_id, &sub))
                            .await;
                    }
                }
            }
        }

        // Poll votes left on other people's posts.
        if let Ok(feed) = store.query(&table_partition("community_posts")).await {
            for post in &feed {
                let post_id = field(post, "id").to_string();
                if post_id.is_empty() {
                    continue;
                }
                let pk = entity_partition("community_poll_votes", "POST", &post_id);
                if let Ok(rows) = store.query(&pk).await {
                    for row in &rows {
                        if field(row, "user_id") == sub {
                            delete_row(store, &pk, row).await;
                        }
                    }
                }
            }
        }

        // Follows both directions.
        let follows_pk = user_partition("community_follows", &sub);
        if let Ok(rows) = store.query(&follows_pk).await {
            for row in &rows {
                let followee = field(row, "followee_id").to_string();
                delete_row(store, &follows_pk, row).await;
                if !followee.is_empty() {
                    delete_key(
                        store,
                        &user_partition("community_followers", &followee),
                        &DynamoStore::key_for_pair(&sub, &followee),
                    )
                    .await;
                }
            }
        }
        let followers_pk = user_partition("community_followers", &sub);
        if let Ok(rows) = store.query(&followers_pk).await {
            for row in &rows {
                let follower = field(row, "follower_id").to_string();
                delete_row(store, &followers_pk, row).await;
                if !follower.is_empty() {
                    delete_key(
                        store,
                        &user_partition("community_follows", &follower),
                        &DynamoStore::key_for_pair(&follower, &sub),
                    )
                    .await;
                }
            }
        }

        // Blocks both directions.
        let blocks_pk = user_partition("community_blocks", &sub);
        if let Ok(rows) = store.query(&blocks_pk).await {
            for row in &rows {
                let blocked = field(row, "blocked_id").to_string();
                delete_row(store, &blocks_pk, row).await;
                if !blocked.is_empty() {
                    delete_key(
                        store,
                        &entity_partition("community_blocks", "TARGET", &blocked),
                        &DynamoStore::key_for_pair(&sub, &blocked),
                    )
                    .await;
                }
            }
        }
        let blocks_target_pk = entity_partition("community_blocks", "TARGET", &sub);
        if let Ok(rows) = store.query(&blocks_target_pk).await {
            for row in &rows {
                let blocker = field(row, "blocker_id").to_string();
                delete_row(store, &blocks_target_pk, row).await;
                if !blocker.is_empty() {
                    delete_key(
                        store,
                        &user_partition("community_blocks", &blocker),
                        &DynamoStore::key_for_pair(&blocker, &sub),
                    )
                    .await;
                }
            }
        }

        // Notifications, quota counters, community memberships (both mirrors).
        delete_all(store, &user_partition("community_notifications", &sub)).await;
        delete_all(store, &user_partition("ai_quota_v2", &sub)).await;
        let members_pk = user_partition("community_members", &sub);
        if let Ok(rows) = store.query(&members_pk).await {
            for row in &rows {
                let slug = field(row, "community_id").to_string();
                delete_row(store, &members_pk, row).await;
                if !slug.is_empty() {
                    delete_key(
                        store,
                        &entity_partition("community_members", "COMMUNITY", &slug),
                        &DynamoStore::key_for_pair(&sub, &slug),
                    )
                    .await;
                }
            }
        }

        // Subscriptions, logs, profile (keyed by internal id).
        delete_all(store, &user_partition("subscriptions", &internal)).await;
        delete_all(store, &user_partition("daily_logs", &internal)).await;
        delete_all(store, &user_partition("profiles", &internal)).await;

        // User row + identity lookups.
        delete_key(
            store,
            &table_partition("users"),
            &DynamoStore::key_for_id(&internal),
        )
        .await;
        delete_key(store, &format!("IDENTITY#SUB#{sub}"), "LOOKUP").await;
        let email = target.email.to_lowercase();
        delete_key(store, &format!("IDENTITY#EMAIL#{email}"), "LOOKUP").await;
    }

    Ok(Json(report))
}
