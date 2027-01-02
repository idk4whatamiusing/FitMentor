//! Admin analytics + test-data cleanup.
//!
//! Access model: every `/v1/admin/*` data endpoint requires either an owner
//! account on the allowlist (`ADMIN_EMAILS` / `ADMIN_USER_IDS`) or a short
//! lived admin-console token obtained via the password + TOTP unlock flow.
//! Metrics always exclude test accounts (`@example.test`) and non-real
//! accounts (`account_kind` != "real", e.g. official team accounts).

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::{Datelike, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::dynamo::{entity_partition, table_partition, user_partition, DynamoRow, DynamoStore};
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::handlers::{community_dynamo, quota};
use crate::media;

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

/// Rejects banned accounts. Lookup failures fail open (a transient storage
/// error must never lock every user out); missing user rows are allowed
/// (synthetic header-auth test users may not have rows yet).
pub(crate) async fn ensure_not_banned(store: &DynamoStore, sub: &str) -> Result<(), ApiError> {
    match dynamo_user::find_user_row_fresh(store, sub).await {
        Ok(Some((_, row))) => {
            if row.payload.get("banned").and_then(Value::as_bool) == Some(true) {
                Err(ApiError::Forbidden)
            } else {
                Ok(())
            }
        }
        _ => Ok(()),
    }
}

async fn audit(store: &DynamoStore, admin_sub: &str, action: &str, target: &str, details: Value) {
    let id = Uuid::new_v4().to_string();
    let _ = store
        .put(
            &table_partition("admin_audit"),
            &DynamoStore::key_for_id(&id),
            &json!({
                "id": id,
                "admin_sub": admin_sub,
                "action": action,
                "target": target,
                "details": details,
                "created_at": crate::db::now_text(),
            }),
            None,
        )
        .await;
}

fn admin_token_valid(state: &AppState, headers: &HeaderMap) -> bool {
    let Some(token) = headers
        .get("x-admin-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
    else {
        return false;
    };
    auth::verify_token_subject(&state.config, token).as_deref() == Some("admin-console")
}

fn require_admin(
    state: &AppState,
    auth_user: &auth::AuthUser,
    headers: &HeaderMap,
) -> ApiResult<()> {
    if is_admin(state, auth_user) || admin_token_valid(state, headers) {
        Ok(())
    } else {
        Err(ApiError::Forbidden)
    }
}

/// Kill-switch defaults. Stored flags (admin_flags table, RECORD row) merge
/// over these; anything absent means "on".
pub(crate) fn default_flags() -> Value {
    json!({
        "signupsEnabled": true,
        "coachEnabled": true,
        "visionEnabled": true,
        "communityEnabled": true,
    })
}

pub(crate) async fn flags_value(store: &DynamoStore) -> Value {
    let mut flags = default_flags();
    if let Ok(Some(row)) = store.get(&table_partition("admin_flags"), "RECORD").await {
        if let Some(stored) = row.payload.get("flags").and_then(Value::as_object) {
            if let Some(target) = flags.as_object_mut() {
                for (key, value) in stored {
                    target.insert(key.clone(), value.clone());
                }
            }
        }
    }
    flags
}

/// GET /v1/admin/flags — owner-only kill switches.
pub async fn get_flags(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    Ok(Json(json!({ "flags": flags_value(&state.dynamo).await })))
}

/// PUT /v1/admin/flags — owner-only; only known boolean switches are stored.
pub async fn update_flags(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let parsed: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let incoming = parsed
        .get("flags")
        .and_then(Value::as_object)
        .ok_or_else(|| ApiError::BadRequest("flags object required".into()))?;
    const KNOWN: [&str; 4] = [
        "signupsEnabled",
        "coachEnabled",
        "visionEnabled",
        "communityEnabled",
    ];
    let mut merged = flags_value(&state.dynamo).await;
    if let Some(target) = merged.as_object_mut() {
        for key in KNOWN {
            if let Some(value) = incoming.get(key).and_then(Value::as_bool) {
                target.insert(key.to_string(), json!(value));
            }
        }
    }
    let pk = table_partition("admin_flags");
    let old = state.dynamo.get(&pk, "RECORD").await.ok().flatten();
    state
        .dynamo
        .put(
            &pk,
            "RECORD",
            &json!({ "flags": merged, "updated_at": crate::db::now_text() }),
            old.as_ref().map(|row| row.raw_payload.as_str()),
        )
        .await
        .map_err(|_| internal_error())?;
    audit(
        &state.dynamo,
        &auth_user.user_id,
        "update_flags",
        "flags",
        parsed.get("flags").cloned().unwrap_or(json!({})),
    )
    .await;
    Ok(Json(json!({ "flags": flags_value(&state.dynamo).await })))
}

#[derive(Clone)]
struct AdminUser {
    id: String,
    sub: String,
    email: String,
    name: String,
    created_at: String,
    kind: String,
    banned: bool,
    passkey_count: usize,
    totp_enabled: bool,
    signup_source: String,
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
            banned: row.payload.get("banned").and_then(Value::as_bool) == Some(true),
            passkey_count: row
                .payload
                .get("passkeys")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0),
            totp_enabled: row.payload.get("totp_enabled").and_then(Value::as_bool) == Some(true),
            signup_source: field(row, "signup_source").to_string(),
        })
        .filter(|user| !user.id.is_empty())
        .collect())
}

/// (date, workout_done) pairs from a user's daily_logs partition.
async fn log_rows(store: &DynamoStore, internal_id: &str) -> Vec<(String, bool)> {
    match store
        .query(&user_partition("daily_logs", internal_id))
        .await
    {
        Ok(rows) => rows
            .iter()
            .filter_map(|row| {
                let date = field(row, "date");
                let date = if date.is_empty() {
                    row.payload
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .rsplit(':')
                        .next()
                        .unwrap_or("")
                } else {
                    date
                };
                if date.len() < 10 {
                    return None;
                }
                let workout = num(row, "workout_done") != 0
                    || row.payload.get("workoutDone").and_then(Value::as_bool) == Some(true);
                Some((date[..10].to_string(), workout))
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

async fn log_dates(store: &DynamoStore, internal_id: &str) -> Vec<String> {
    log_rows(store, internal_id)
        .await
        .into_iter()
        .map(|(date, _)| date)
        .collect()
}

#[derive(Deserialize)]
pub struct AdminOverviewQuery {
    pub days: Option<i64>,
}

/// GET /v1/admin/overview — aggregate counts for any signed-in user.
/// Never returns emails or per-user rows.
pub async fn overview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminOverviewQuery>,
) -> ApiResult {
    let range_days = query.days.unwrap_or(30).clamp(7, 90);
    let auth_user = auth::require_user(&state, &headers).await?;
    let admin = is_admin(&state, &auth_user) || admin_token_valid(&state, &headers);
    if !admin {
        return Err(ApiError::Forbidden);
    }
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
    // (created date, active dates, current tier, signup source) per real user.
    type ActivityEntry = (chrono::NaiveDate, HashSet<String>, String, String);
    let mut user_activity: Vec<ActivityEntry> = Vec::new();
    let mut adoption_passkey = 0i64;
    let mut adoption_totp = 0i64;
    let mut first_workout_days: Vec<i64> = Vec::new();
    let mut first_chat_days: Vec<i64> = Vec::new();
    let mut top_ai: Vec<(i64, String, String, String)> = Vec::new();
    let mut streak_buckets: [i64; 4] = [0, 0, 0, 0];
    let mut lifecycle_new_by_tier: HashMap<String, i64> = HashMap::new();
    let mut lifecycle_canceled = 0i64;
    let mut lifecycle_past_due_now = 0i64;
    let mut lifecycle_active_paid = 0i64;
    let mut signups_by_source_range: HashMap<String, i64> = HashMap::new();
    let month_bucket = format!("m:{}", now.format("%Y-%m"));
    let mut plan_counts: HashMap<String, i64> = HashMap::new();
    let mut funnel_profile = 0i64;
    let mut funnel_workout = 0i64;
    let mut funnel_chat = 0i64;
    for user in &real {
        let log_list = log_rows(store, &user.id).await;
        if log_list.iter().any(|(_, done)| *done) {
            funnel_workout += 1;
            if user.created_at.len() >= 10 {
                if let (Ok(created), Some(first)) = (
                    chrono::NaiveDate::parse_from_str(&user.created_at[..10], "%Y-%m-%d"),
                    log_list
                        .iter()
                        .filter(|(_, done)| *done)
                        .map(|(d, _)| d.as_str())
                        .min(),
                ) {
                    if let Ok(first_date) = chrono::NaiveDate::parse_from_str(first, "%Y-%m-%d") {
                        first_workout_days.push((first_date - created).num_days());
                    }
                }
            }
        }
        if let Ok(Some((profile, _))) = dynamo_user::find_profile(store, &user.id).await {
            if profile
                .name
                .as_deref()
                .is_some_and(|name| !name.trim().is_empty() && name != "Friend")
            {
                funnel_profile += 1;
            }
        }
        let chat_rows = store
            .query(&user_partition("chat_sessions", &user.sub))
            .await
            .unwrap_or_default();
        if !chat_rows.is_empty() {
            funnel_chat += 1;
            if user.created_at.len() >= 10 {
                if let Ok(created) =
                    chrono::NaiveDate::parse_from_str(&user.created_at[..10], "%Y-%m-%d")
                {
                    let first_chat = chat_rows
                        .iter()
                        .filter_map(|r| field(r, "created_at").get(..10).map(|d| d.to_string()))
                        .min();
                    if let Some(first) = first_chat {
                        if let Ok(first_date) =
                            chrono::NaiveDate::parse_from_str(&first, "%Y-%m-%d")
                        {
                            first_chat_days.push((first_date - created).num_days());
                        }
                    }
                }
            }
        }
        let tier = quota::tier_for_user(store, &user.sub)
            .await
            .unwrap_or_else(|_| "free".to_string());
        *plan_counts.entry(tier.clone()).or_insert(0) += 1;
        if user.passkey_count > 0 {
            adoption_passkey += 1;
        }
        if user.totp_enabled {
            adoption_totp += 1;
        }
        if in_window(&user.created_at, range_days) {
            let src = if user.signup_source.trim().is_empty() {
                "Unknown".to_string()
            } else {
                user.signup_source.trim().to_string()
            };
            *signups_by_source_range.entry(src).or_insert(0) += 1;
        }
        if let Ok(subs) = store
            .query(&user_partition("subscriptions", &user.id))
            .await
        {
            let mut user_active_paid = false;
            let mut user_past_due = false;
            for row in &subs {
                let st = field(row, "status");
                let stier = field(row, "tier");
                if matches!(st, "active" | "past_due") {
                    user_active_paid = true;
                }
                if st == "past_due" {
                    user_past_due = true;
                }
                if in_window(field(row, "created_at"), range_days)
                    && matches!(stier, "pro" | "premium" | "unlimited")
                {
                    *lifecycle_new_by_tier.entry(stier.to_string()).or_insert(0) += 1;
                }
                if matches!(st, "canceled" | "revoked")
                    && in_window(field(row, "updated_at"), range_days)
                {
                    lifecycle_canceled += 1;
                }
            }
            if user_active_paid {
                lifecycle_active_paid += 1;
            }
            if user_past_due {
                lifecycle_past_due_now += 1;
            }
        }
        let workout_dates: Vec<String> = log_list
            .iter()
            .filter(|(_, done)| *done)
            .map(|(date, _)| date.clone())
            .collect();
        {
            let set: HashSet<&str> = workout_dates.iter().map(|d| d.as_str()).collect();
            let mut streak = 0i64;
            let mut day = now.date_naive();
            loop {
                let key = day.format("%Y-%m-%d").to_string();
                if set.contains(key.as_str()) {
                    streak += 1;
                    day -= Duration::days(1);
                } else {
                    break;
                }
            }
            let bucket = if streak == 0 {
                0
            } else if streak <= 6 {
                1
            } else if streak <= 29 {
                2
            } else {
                3
            };
            streak_buckets[bucket] += 1;
        }
        let dates: Vec<String> = log_list.into_iter().map(|(date, _)| date).collect();
        if user.created_at.len() >= 10 {
            if let Ok(created_date) =
                chrono::NaiveDate::parse_from_str(&user.created_at[..10], "%Y-%m-%d")
            {
                let source = if user.signup_source.trim().is_empty() {
                    "Unknown".to_string()
                } else {
                    user.signup_source.trim().to_string()
                };
                user_activity.push((
                    created_date,
                    dates.iter().cloned().collect::<HashSet<String>>(),
                    tier.clone(),
                    source,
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
        let mut user_month_used = 0i64;
        if let Ok(rows) = store.query(&user_partition("ai_quota_v2", &user.sub)).await {
            for row in &rows {
                if field(row, "bucket") == month_bucket {
                    user_month_used += num(row, "used");
                    ai_actions_month += num(row, "used");
                }
            }
        }
        top_ai.push((
            user_month_used,
            user.name.clone(),
            user.email.clone(),
            tier.clone(),
        ));
    }

    let signups_by_date: HashMap<String, i64> = real.iter().fold(HashMap::new(), |mut map, u| {
        if u.created_at.len() >= 10 {
            *map.entry(u.created_at[..10].to_string()).or_insert(0) += 1;
        }
        map
    });

    let feed_rows = store
        .query(&table_partition("community_posts"))
        .await
        .map_err(|_| internal_error())?;
    let visible_posts: Vec<&DynamoRow> = feed_rows
        .iter()
        .filter(|row| {
            row.payload.get("parent_id").is_none_or(Value::is_null)
                && num(row, "hidden") == 0
                && !field(row, "id").is_empty()
        })
        .collect();
    let total_posts = visible_posts.len();
    let mut open_reports = 0i64;
    for post in &visible_posts {
        let post_id = field(post, "id");
        if post_id.is_empty() {
            continue;
        }
        if let Ok(rows) = store
            .query(&entity_partition("community_reports", "POST", post_id))
            .await
        {
            open_reports += rows.iter().filter(|r| num(r, "reviewed") == 0).count() as i64;
        }
    }
    let mut posts_by_date: HashMap<String, i64> = HashMap::new();
    for row in &visible_posts {
        let created = field(row, "created_at");
        if created.len() >= 10 {
            *posts_by_date.entry(created[..10].to_string()).or_insert(0) += 1;
        }
    }

    // AI usage per day + per feature over the selected range (+ previous
    // range for deltas), plus product analytics counters (analytics_day).
    let mut ai_by_date: HashMap<String, i64> = HashMap::new();
    let mut feature_totals: HashMap<String, i64> = HashMap::new();
    let mut feature_prev: HashMap<String, i64> = HashMap::new();
    let mut ai_denials_range = 0i64;
    for offset in 0..range_days * 2 {
        let in_current = offset < range_days;
        let date = (now.date_naive() - Duration::days(offset))
            .format("%Y-%m-%d")
            .to_string();
        if let Ok(rows) = store
            .query(&entity_partition("ai_stats_day", "DAY", &date))
            .await
        {
            for row in &rows {
                let key = field(row, "key");
                let used = num(row, "used");
                match key {
                    "total" => {
                        if in_current {
                            ai_by_date.insert(date.clone(), used);
                        }
                    }
                    "denied" => {
                        if in_current {
                            ai_denials_range += used;
                        }
                    }
                    "" => {}
                    other => {
                        if in_current {
                            *feature_totals.entry(other.to_string()).or_insert(0) += used;
                        } else {
                            *feature_prev.entry(other.to_string()).or_insert(0) += used;
                        }
                    }
                }
            }
        }
    }
    let mut visits_by_date: HashMap<String, i64> = HashMap::new();
    let mut visits_by_source: HashMap<String, i64> = HashMap::new();
    let mut gate_block_totals: HashMap<String, i64> = HashMap::new();
    let mut action_counters: HashMap<String, i64> = HashMap::new();
    let mut visits_total = 0i64;
    for offset in 0..range_days {
        let date = (now.date_naive() - Duration::days(offset))
            .format("%Y-%m-%d")
            .to_string();
        if let Ok(rows) = store
            .query(&entity_partition("analytics_day", "DAY", &date))
            .await
        {
            for row in &rows {
                let key = field(row, "key");
                let used = num(row, "used");
                if key == "visits" {
                    *visits_by_date.entry(date.clone()).or_insert(0) += used;
                    visits_total += used;
                } else if let Some(src) = key.strip_prefix("visit_src:") {
                    *visits_by_source.entry(src.to_string()).or_insert(0) += used;
                } else if let Some(f) = key.strip_prefix("gate_block:") {
                    *gate_block_totals.entry(f.to_string()).or_insert(0) += used;
                } else if !key.is_empty() {
                    *action_counters.entry(key.to_string()).or_insert(0) += used;
                }
            }
        }
    }

    let activity: Vec<Value> = (0..range_days)
        .map(|i| {
            let date = (now.date_naive() - Duration::days(range_days - 1 - i))
                .format("%Y-%m-%d")
                .to_string();
            json!({
                "date": date,
                "signups": signups_by_date.get(&date).copied().unwrap_or(0),
                "active": active_by_date.get(&date).copied().unwrap_or(0),
                "ai": ai_by_date.get(&date).copied().unwrap_or(0),
                "posts": posts_by_date.get(&date).copied().unwrap_or(0),
                "visits": visits_by_date.get(&date).copied().unwrap_or(0),
            })
        })
        .collect();

    // Retention: share of a signup cohort active again in a later window
    // (days 6–13 after signup ≈ week-1 return; days 27–34 ≈ week-5 return).
    let retention_for = |users: &[ActivityEntry], start: i64, end: i64| -> Value {
        let mut eligible = 0i64;
        let mut retained = 0i64;
        for (created_date, dates, ..) in users {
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
    let retention_week1 = retention_for(&user_activity, 6, 13);
    let retention_week5 = retention_for(&user_activity, 27, 34);

    // Signup-week cohorts for the retention heatmap.
    let mut by_week: HashMap<String, Vec<ActivityEntry>> = HashMap::new();
    for (created_date, dates, tier, source) in &user_activity {
        let monday =
            *created_date - Duration::days(created_date.weekday().num_days_from_monday() as i64);
        by_week
            .entry(monday.format("%Y-%m-%d").to_string())
            .or_default()
            .push((*created_date, dates.clone(), tier.clone(), source.clone()));
    }
    let mut cohort_keys: Vec<String> = by_week.keys().cloned().collect();
    cohort_keys.sort_by(|a, b| b.cmp(a));
    let cohorts: Vec<Value> = cohort_keys
        .iter()
        .take(12)
        .map(|key| {
            let group = &by_week[key];
            json!({
                "weekStart": key,
                "signups": group.len(),
                "week1": retention_for(group, 6, 13),
                "week5": retention_for(group, 27, 34),
            })
        })
        .collect();

    // Deltas vs the previous equal-length window.
    let change_pct = |current: i64, previous: i64| -> Value {
        if previous <= 0 {
            Value::Null
        } else {
            serde_json::json!(
                ((current - previous) as f64 / previous as f64 * 1000.0).round() / 10.0
            )
        }
    };
    let signup_current = real
        .iter()
        .filter(|u| in_window(&u.created_at, range_days))
        .count() as i64;
    let signup_previous = real
        .iter()
        .filter(|u| {
            crate::db::parse_timestamp(&u.created_at).is_some_and(|when| {
                when > now - Duration::days(range_days * 2)
                    && when <= now - Duration::days(range_days)
            })
        })
        .count() as i64;
    let window_bounds = |end_offset: i64| -> (String, String) {
        let end = now.date_naive() - Duration::days(end_offset);
        let start = end - Duration::days(range_days - 1);
        (
            start.format("%Y-%m-%d").to_string(),
            end.format("%Y-%m-%d").to_string(),
        )
    };
    let active_in = |start: &str, end: &str| -> i64 {
        user_activity
            .iter()
            .filter(|(_, dates, ..)| {
                dates
                    .iter()
                    .any(|d| d.as_str() >= start && d.as_str() <= end)
            })
            .count() as i64
    };
    let (cur_start, cur_end) = window_bounds(0);
    let (prev_start, prev_end) = window_bounds(range_days);
    let active_current = active_in(&cur_start, &cur_end);
    let active_previous = active_in(&prev_start, &prev_end);

    let plan_count = |tier: &str| plan_counts.get(tier).copied().unwrap_or(0);
    let mrr = plan_count("pro") * 99 + plan_count("premium") * 299 + plan_count("unlimited") * 999;

    // All-users AI actions this month (budget headroom) + estimated cost.
    let mut actions_all = ai_actions_month;
    for user in users.iter().filter(|u| !u.is_real()) {
        if let Ok(rows) = store.query(&user_partition("ai_quota_v2", &user.sub)).await {
            for row in &rows {
                if field(row, "bucket") == month_bucket {
                    actions_all += num(row, "used");
                }
            }
        }
    }
    let unit_cost = state.config.ai_cost_per_action_inr;
    let estimated_cost = (actions_all as f64 * unit_cost * 100.0).round() / 100.0;
    let cost_per_user = if real.is_empty() {
        0.0
    } else {
        (estimated_cost / real.len() as f64 * 100.0).round() / 100.0
    };
    let budget_used_pct = if state.config.global_ai_budget_month > 0 {
        (actions_all as f64 / state.config.global_ai_budget_month as f64 * 1000.0).round() / 10.0
    } else {
        0.0
    };
    let mut ai_by_feature: Vec<Value> = feature_totals
        .into_iter()
        .map(|(feature, total)| {
            let previous = feature_prev.get(&feature).copied().unwrap_or(0);
            json!({
                "feature": feature,
                "total": total,
                "previous": previous,
                "changePct": change_pct(total, previous),
            })
        })
        .collect();
    ai_by_feature.sort_by(|a, b| {
        b.get("total")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .cmp(&a.get("total").and_then(Value::as_i64).unwrap_or(0))
    });

    fn median_days(values: &mut [i64]) -> Option<i64> {
        if values.is_empty() {
            return None;
        }
        values.sort_unstable();
        let n = values.len();
        Some(if n % 2 == 1 {
            values[n / 2]
        } else {
            (values[n / 2 - 1] + values[n / 2]) / 2
        })
    }
    let mut fw_median_input = first_workout_days.clone();
    let mut fc_median_input = first_chat_days.clone();
    let median_days_to_workout = median_days(&mut fw_median_input);
    let median_days_to_chat = median_days(&mut fc_median_input);

    let mut retention_by_plan = serde_json::Map::new();
    for tier in ["free", "pro", "premium", "unlimited"] {
        let group: Vec<ActivityEntry> = user_activity
            .iter()
            .filter(|e| e.2 == tier)
            .cloned()
            .collect();
        retention_by_plan.insert(
            tier.to_string(),
            json!({
                "week1": retention_for(&group, 6, 13),
                "week5": retention_for(&group, 27, 34),
            }),
        );
    }
    let mut by_source_groups: HashMap<String, Vec<ActivityEntry>> = HashMap::new();
    for entry in &user_activity {
        by_source_groups
            .entry(entry.3.clone())
            .or_default()
            .push(entry.clone());
    }
    let mut retention_by_source: Vec<Value> = by_source_groups
        .into_iter()
        .map(|(source, group)| {
            json!({
                "source": source,
                "total": group.len(),
                "week1": retention_for(&group, 6, 13),
                "week5": retention_for(&group, 27, 34),
            })
        })
        .collect();
    retention_by_source.sort_by(|a, b| {
        b.get("total")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .cmp(&a.get("total").and_then(Value::as_i64).unwrap_or(0))
    });

    let mut source_keys: std::collections::HashSet<String> = std::collections::HashSet::new();
    source_keys.extend(visits_by_source.keys().cloned());
    source_keys.extend(signups_by_source_range.keys().cloned());
    let mut sources: Vec<Value> = source_keys
        .into_iter()
        .map(|source| {
            let visits = visits_by_source.get(&source).copied().unwrap_or(0);
            let signups = signups_by_source_range.get(&source).copied().unwrap_or(0);
            json!({
                "source": source,
                "visits": visits,
                "signups": signups,
                "conversionPct": if visits > 0 {
                    json!((signups as f64 / visits as f64 * 1000.0).round() / 10.0)
                } else {
                    Value::Null
                },
            })
        })
        .collect();
    sources.sort_by(|a, b| {
        b.get("visits")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .cmp(&a.get("visits").and_then(Value::as_i64).unwrap_or(0))
    });

    let pct_of = |part: i64, total: i64| -> Value {
        if total > 0 {
            json!((part as f64 / total as f64 * 1000.0).round() / 10.0)
        } else {
            Value::Null
        }
    };
    let new_paid_total: i64 = lifecycle_new_by_tier.values().sum();
    let churn_base = lifecycle_active_paid + lifecycle_canceled;
    let mut top_ai_sorted = top_ai.clone();
    top_ai_sorted.sort_by_key(|e| std::cmp::Reverse(e.0));
    let top_ai_users: Vec<Value> = top_ai_sorted
        .into_iter()
        .take(10)
        .map(|(used, name, email, plan)| {
            json!({ "name": name, "email": email, "used": used, "plan": plan })
        })
        .collect();
    let mut gate_blocks: Vec<Value> = gate_block_totals
        .into_iter()
        .map(|(feature, count)| json!({ "feature": feature, "count": count }))
        .collect();
    gate_blocks.sort_by(|a, b| {
        b.get("count")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .cmp(&a.get("count").and_then(Value::as_i64).unwrap_or(0))
    });
    let comments_in_range = feed_rows
        .iter()
        .filter(|row| {
            matches!(row.payload.get("parent_id"), Some(Value::String(s)) if !s.is_empty())
                && num(row, "hidden") == 0
                && in_window(field(row, "created_at"), range_days)
        })
        .count() as i64;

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
        "openReports": open_reports,
        "aiActionsMonth": ai_actions_month,
        "retentionWeek1": retention_week1,
        "retentionWeek5": retention_week5,
        "activity": activity,
        "rangeDays": range_days,
        "deltas": {
            "signups": {
                "current": signup_current,
                "previous": signup_previous,
                "changePct": change_pct(signup_current, signup_previous),
            },
            "active": {
                "current": active_current,
                "previous": active_previous,
                "changePct": change_pct(active_current, active_previous),
            },
        },
        "planCounts": {
            "free": plan_count("free"),
            "pro": plan_count("pro"),
            "premium": plan_count("premium"),
            "unlimited": plan_count("unlimited"),
        },
        "mrr": mrr,
        "funnel": {
            "signedUp": real.len(),
            "profileComplete": funnel_profile,
            "firstWorkout": funnel_workout,
            "firstChat": funnel_chat,
            "retained7": retention_week1.get("retained").cloned().unwrap_or(json!(0)),
        },
        "cohorts": cohorts,
        "aiByFeature": ai_by_feature,
        "aiDenialsRange": ai_denials_range,
        "estimatedAiCostMonth": estimated_cost,
        "costPerUserInr": cost_per_user,
        "budgetUsedPct": budget_used_pct,
        "unitCostInr": unit_cost,
        "visits": visits_total,
        "visitSignupPct": if visits_total > 0 {
            json!((signup_current as f64 / visits_total as f64 * 1000.0).round() / 10.0)
        } else {
            Value::Null
        },
        "sources": sources,
        "retentionByPlan": Value::Object(retention_by_plan),
        "retentionBySource": retention_by_source,
        "lifecycle": {
            "newByTier": {
                "pro": lifecycle_new_by_tier.get("pro").copied().unwrap_or(0),
                "premium": lifecycle_new_by_tier.get("premium").copied().unwrap_or(0),
                "unlimited": lifecycle_new_by_tier.get("unlimited").copied().unwrap_or(0),
            },
            "newPaidTotal": new_paid_total,
            "canceled": lifecycle_canceled,
            "pastDueNow": lifecycle_past_due_now,
            "activePaid": lifecycle_active_paid,
        },
        "churnPct": pct_of(lifecycle_canceled, churn_base),
        "adoption": {
            "passkeyUsers": adoption_passkey,
            "passkeyPct": pct_of(adoption_passkey, real.len() as i64),
            "totpUsers": adoption_totp,
            "totpPct": pct_of(adoption_totp, real.len() as i64),
            "totalReal": real.len(),
        },
        "platformLogins": {
            "web": action_counters.get("login:web").copied().unwrap_or(0),
            "native": action_counters.get("login:native").copied().unwrap_or(0),
            "unknown": action_counters.get("login:unknown").copied().unwrap_or(0),
        },
        "productActions": {
            "dmSent": action_counters.get("dm_sent").copied().unwrap_or(0),
            "passkeyAdded": action_counters.get("passkey_added").copied().unwrap_or(0),
            "totpEnabled": action_counters.get("totp_enabled").copied().unwrap_or(0),
            "comments": comments_in_range,
        },
        "gateBlocks": gate_blocks,
        "topAiUsers": top_ai_users,
        "medianDaysToWorkout": median_days_to_workout,
        "medianDaysToChat": median_days_to_chat,
        "streakBuckets": {
            "zero": streak_buckets[0],
            "oneToSix": streak_buckets[1],
            "sevenTo29": streak_buckets[2],
            "thirtyPlus": streak_buckets[3],
        },
        "stickinessPct": pct_of(active_today, active_30d),
    })))
}

#[derive(Deserialize)]
pub struct AdminUsersQuery {
    pub q: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub sort: Option<String>,
    pub plan: Option<String>,
    pub kind: Option<String>,
}

struct UserSummary {
    user: AdminUser,
    tier: String,
    post_count: usize,
    last_active: Option<String>,
}

/// GET /v1/admin/users — user list for any signed-in user (search/filter/
/// sort/paginate). Emails and subs are stripped for non-owners; actions in
/// the UI are owner-only and enforced by their own endpoints.
pub async fn users(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminUsersQuery>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let admin = is_admin(&state, &auth_user) || admin_token_valid(&state, &headers);
    if !admin {
        return Err(ApiError::Forbidden);
    }
    let store = &state.dynamo;
    // Who the viewer has personally blocked (for Block/Unblock buttons).
    let viewer_blocks: HashSet<String> = store
        .query(&user_partition("community_blocks", &auth_user.user_id))
        .await
        .map(|rows| {
            rows.iter()
                .filter(|r| field(r, "blocker_id") == auth_user.user_id)
                .map(|r| field(r, "blocked_id").to_string())
                .collect()
        })
        .unwrap_or_default();
    let needle = query.q.unwrap_or_default().to_lowercase();
    let limit = query.limit.unwrap_or(20).clamp(1, 200) as usize;
    let offset = query.offset.unwrap_or(0).max(0) as usize;
    let sort = query.sort.unwrap_or_default().to_lowercase();
    let plan_filter = query.plan.unwrap_or_default().to_lowercase();
    let kind_filter = query.kind.unwrap_or_default().to_lowercase();

    let mut users = all_users(store).await?;
    users.retain(|u| {
        needle.is_empty()
            || u.name.to_lowercase().contains(&needle)
            || (admin && u.email.to_lowercase().contains(&needle))
    });

    let mut summaries: Vec<UserSummary> = Vec::new();
    for user in users {
        let kind_ok = match kind_filter.as_str() {
            "real" => user.is_real(),
            "team" => user.kind != "real" && !user.is_test(),
            "test" => user.is_test(),
            _ => true,
        };
        if !kind_ok {
            continue;
        }
        let tier = quota::tier_for_user(store, &user.sub)
            .await
            .unwrap_or_else(|_| "free".to_string());
        if !plan_filter.is_empty() && plan_filter != "all" && tier != plan_filter {
            continue;
        }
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
        summaries.push(UserSummary {
            user,
            tier,
            post_count,
            last_active,
        });
    }

    match sort.as_str() {
        "name" => summaries.sort_by_cached_key(|a| a.user.name.to_lowercase()),
        "posts" => summaries.sort_by_key(|a| std::cmp::Reverse(a.post_count)),
        "lastActive" => summaries.sort_by(|a, b| {
            b.last_active
                .cmp(&a.last_active)
                .then_with(|| b.user.created_at.cmp(&a.user.created_at))
        }),
        _ => summaries.sort_by(|a, b| b.user.created_at.cmp(&a.user.created_at)),
    }

    let total = summaries.len();
    let out: Vec<Value> = summaries
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|s| {
            json!({
                "id": s.user.id,
                "sub": s.user.sub,
                "email": if admin { s.user.email.clone() } else { String::new() },
                "banned": s.user.banned,
                "blockedByMe": viewer_blocks.contains(&s.user.sub),
                "name": s.user.name,
                "createdAt": s.user.created_at,
                "accountKind": s.user.kind,
                "plan": s.tier,
                "postCount": s.post_count,
                "lastActive": s.last_active,
            })
        })
        .collect();
    Ok(Json(json!({ "users": out, "total": total })))
}

async fn load_target(store: &DynamoStore, id: &str) -> Result<AdminUser, ApiError> {
    all_users(store)
        .await?
        .into_iter()
        .find(|u| u.id == id || u.sub == id)
        .ok_or(ApiError::NotFound)
}

async fn user_row(store: &DynamoStore, internal_id: &str) -> Option<DynamoRow> {
    store
        .get(
            &table_partition("users"),
            &DynamoStore::key_for_id(internal_id),
        )
        .await
        .ok()
        .flatten()
}

/// GET /v1/admin/users/{id} — owner-only single-user detail.
pub async fn user_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    let tier = quota::tier_for_user(store, &target.sub)
        .await
        .unwrap_or_else(|_| "free".to_string());
    let profile = dynamo_user::find_profile(store, &target.id)
        .await
        .ok()
        .flatten()
        .map(|(row, _)| row.to_json());
    let subscription = store
        .query(&user_partition("subscriptions", &target.id))
        .await
        .map(|rows| {
            rows.iter()
                .max_by_key(|r| field(r, "updated_at").to_string())
                .map(|r| {
                    json!({
                        "tier": field(r, "tier"),
                        "status": field(r, "status"),
                        "currentPeriodEnd": field(r, "current_period_end"),
                        "paymentMethod": field(r, "payment_method"),
                    })
                })
        })
        .ok()
        .flatten();
    let quota_result = quota::peek_dynamo(store, &target.sub, &tier).await.ok();
    let post_rows = store
        .query(&user_partition("community_posts", &target.sub))
        .await
        .unwrap_or_default();
    let post_count = post_rows
        .iter()
        .filter(|r| r.payload.get("parent_id").is_none_or(Value::is_null))
        .count();
    let comment_count = post_rows.len().saturating_sub(post_count);
    let mut recent: Vec<&DynamoRow> = post_rows
        .iter()
        .filter(|r| r.payload.get("parent_id").is_none_or(Value::is_null))
        .collect();
    recent.sort_by(|a, b| field(b, "created_at").cmp(field(a, "created_at")));
    let recent_posts: Vec<Value> = recent
        .iter()
        .take(5)
        .map(|row| {
            let body: Value =
                serde_json::from_str(field(row, "body")).unwrap_or(Value::Null);
            json!({
                "id": field(row, "id"),
                "created_at": field(row, "created_at"),
                "community_id": row.payload.get("community_id"),
                "text": body.get("text").and_then(Value::as_str).unwrap_or("").chars().take(160).collect::<String>(),
            })
        })
        .collect();
    let logs = log_rows(store, &target.id).await;
    let workout_days_30 = logs
        .iter()
        .filter(|(date, done)| {
            *done
                && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
                    .map(|day| (Utc::now().date_naive() - day).num_days() < 30)
                    .unwrap_or(false)
        })
        .count();
    let banned = user_row(store, &target.id)
        .await
        .and_then(|row| row.payload.get("banned").and_then(Value::as_bool))
        .unwrap_or(false);

    let mut value = json!({
        "user": {
            "id": target.id,
            "sub": target.sub,
            "email": target.email,
            "name": target.name,
            "createdAt": target.created_at,
            "accountKind": target.kind,
            "banned": banned,
            "plan": tier,
        },
        "profile": profile,
        "subscription": subscription,
        "quota": quota_result
            .as_ref()
            .map(|q| json!({ "used": q.used, "limit": q.limit, "windows": q.windows })),
        "postCount": post_count,
        "commentCount": comment_count,
        "workoutDays30": workout_days_30,
        "lastActive": logs.iter().map(|(d, _)| d.clone()).max(),
        "recentPosts": recent_posts,
    });
    media::sign_response(&mut value, &state.config);
    Ok(Json(value))
}

async fn set_banned(
    store: &DynamoStore,
    target: &AdminUser,
    banned: bool,
    reason: &str,
) -> Result<(), ApiError> {
    let pk = table_partition("users");
    let row = user_row(store, &target.id)
        .await
        .ok_or(ApiError::NotFound)?;
    let mut updated = row.payload.clone();
    updated["banned"] = json!(banned);
    if banned {
        updated["banned_reason"] = json!(reason);
        updated["banned_at"] = json!(crate::db::now_text());
    }
    store
        .put(&pk, &row.key, &updated, Some(&row.raw_payload))
        .await
        .map_err(|_| internal_error())
}

/// POST /v1/admin/users/{id}/ban — owner-only platform ban.
pub async fn ban_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let reason = parsed
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(200)
        .collect::<String>();
    set_banned(store, &target, true, &reason).await?;
    audit(
        store,
        &auth_user.user_id,
        "ban_user",
        &target.id,
        json!({ "reason": reason }),
    )
    .await;
    Ok(Json(json!({ "ok": true, "banned": true })))
}

/// POST /v1/admin/users/{id}/unban — owner-only.
pub async fn unban_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    set_banned(store, &target, false, "").await?;
    audit(
        store,
        &auth_user.user_id,
        "unban_user",
        &target.id,
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true, "banned": false })))
}

/// POST /v1/admin/users/{id}/reset-quota — clear all quota windows.
pub async fn reset_quota(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    delete_all(store, &user_partition("ai_quota_v2", &target.sub)).await;
    audit(
        store,
        &auth_user.user_id,
        "reset_quota",
        &target.id,
        json!({}),
    )
    .await;
    let tier = quota::tier_for_user(store, &target.sub)
        .await
        .unwrap_or_else(|_| "free".to_string());
    let result = quota::peek_dynamo(store, &target.sub, &tier)
        .await
        .map_err(|_| internal_error())?;
    Ok(Json(
        serde_json::to_value(&result).unwrap_or_else(|_| json!({})),
    ))
}

/// POST /v1/admin/users/{id}/grant-quota {amount} — reduce current usage.
pub async fn grant_quota(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    let parsed: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let amount = parsed
        .get("amount")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .clamp(1, 10_000);
    let pk = user_partition("ai_quota_v2", &target.sub);
    if let Ok(rows) = store.query(&pk).await {
        for row in &rows {
            let mut updated = row.payload.clone();
            let used = updated.get("used").and_then(Value::as_i64).unwrap_or(0);
            updated["used"] = json!((used - amount).max(0));
            let _ = store
                .put(&pk, &row.key, &updated, Some(&row.raw_payload))
                .await;
        }
    }
    audit(
        store,
        &auth_user.user_id,
        "grant_quota",
        &target.id,
        json!({ "amount": amount }),
    )
    .await;
    let tier = quota::tier_for_user(store, &target.sub)
        .await
        .unwrap_or_else(|_| "free".to_string());
    let result = quota::peek_dynamo(store, &target.sub, &tier)
        .await
        .map_err(|_| internal_error())?;
    Ok(Json(
        serde_json::to_value(&result).unwrap_or_else(|_| json!({})),
    ))
}

/// POST /v1/admin/users/{id}/comp-plan {tier, days?} — manual plan grant.
pub async fn comp_plan(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    let parsed: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let tier = parsed
        .get("tier")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if !["pro", "premium", "unlimited"].contains(&tier.as_str()) {
        return Err(ApiError::BadRequest("invalid tier".into()));
    }
    let days = parsed
        .get("days")
        .and_then(Value::as_i64)
        .unwrap_or(30)
        .clamp(1, 365);
    let pk = user_partition("subscriptions", &target.id);
    let existing = store
        .query(&pk)
        .await
        .map_err(|_| internal_error())?
        .into_iter()
        .max_by_key(|r| field(r, "updated_at").to_string());
    let now = Utc::now();
    let sub_id = existing
        .as_ref()
        .and_then(|r| {
            r.payload
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("subscription:{}", target.id));
    let created_at = existing
        .as_ref()
        .and_then(|r| r.payload.get("created_at").cloned())
        .unwrap_or_else(|| json!(crate::db::now_text()));
    let payload = json!({
        "id": sub_id,
        "user_id": target.id,
        "polar_sub_id": "",
        "polar_product_id": "",
        "polar_price_id": "",
        "tier": tier,
        "status": "active",
        "current_period_start": now.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        "current_period_end": (now + Duration::days(days)).format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        "cancel_at_period_end": 0,
        "payment_method": "admin_comp",
        "created_at": created_at,
        "updated_at": crate::db::now_text(),
    });
    let key = existing
        .as_ref()
        .map(|r| r.key.clone())
        .unwrap_or_else(|| DynamoStore::key_for_id(&sub_id));
    store
        .put(
            &pk,
            &key,
            &payload,
            existing.as_ref().map(|r| r.raw_payload.as_str()),
        )
        .await
        .map_err(|_| internal_error())?;
    audit(
        store,
        &auth_user.user_id,
        "comp_plan",
        &target.id,
        json!({ "tier": tier, "days": days }),
    )
    .await;
    Ok(Json(json!({ "ok": true, "tier": tier, "days": days })))
}

async fn payloads_of(store: &DynamoStore, pk: &str) -> Vec<Value> {
    store
        .query(pk)
        .await
        .map(|rows| {
            rows.iter()
                .map(|r| r.payload.clone())
                .collect::<Vec<Value>>()
        })
        .unwrap_or_default()
}

/// GET /v1/admin/users/{id}/export — full data export for one user.
pub async fn export_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    let logs = payloads_of(store, &user_partition("daily_logs", &target.id)).await;
    let posts = payloads_of(store, &user_partition("community_posts", &target.sub)).await;
    let subscriptions = payloads_of(store, &user_partition("subscriptions", &target.id)).await;
    let quota_rows = payloads_of(store, &user_partition("ai_quota_v2", &target.sub)).await;
    let profile = dynamo_user::find_profile(store, &target.id)
        .await
        .ok()
        .flatten()
        .map(|(row, _)| row.to_json());
    audit(
        store,
        &auth_user.user_id,
        "export_user_data",
        &target.id,
        json!({}),
    )
    .await;
    Ok(Json(json!({
        "exportedAt": crate::db::now_text(),
        "user": {
            "id": target.id, "sub": target.sub, "email": target.email,
            "name": target.name, "createdAt": target.created_at, "accountKind": target.kind,
        },
        "profile": profile,
        "logs": logs,
        "posts": posts,
        "subscriptions": subscriptions,
        "quotaCounters": quota_rows,
    })))
}

async fn purge_community(store: &DynamoStore, community: &DynamoRow) {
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

/// DELETE /v1/admin/users/{id} — permanently delete one account + its data.
pub async fn delete_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let target = load_target(store, &id).await?;
    if target.sub == auth_user.user_id {
        return Err(ApiError::BadRequest(
            "cannot delete your own account".into(),
        ));
    }
    if let Ok(communities) = store.query(&table_partition("communities")).await {
        for community in &communities {
            if field(community, "creator_id") == target.sub {
                purge_community(store, community).await;
            }
        }
    }
    purge_user_data(store, &target).await;
    audit(
        store,
        &auth_user.user_id,
        "delete_user",
        &target.id,
        json!({ "email": target.email }),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

/// POST /v1/admin/users/{id}/preview — audit-logged read-only preview start.
pub async fn preview_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let target = load_target(&state.dynamo, &id).await?;
    audit(
        &state.dynamo,
        &auth_user.user_id,
        "preview_user",
        &target.id,
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

/// GET /v1/admin/audit — owner-only recent admin actions.
pub async fn audit_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminUsersQuery>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let limit = query.limit.unwrap_or(50).clamp(1, 200) as usize;
    let mut rows = state
        .dynamo
        .query(&table_partition("admin_audit"))
        .await
        .map_err(|_| internal_error())?;
    rows.sort_by(|a, b| field(b, "created_at").cmp(field(a, "created_at")));
    let out: Vec<Value> = rows
        .iter()
        .take(limit)
        .map(|row| {
            json!({
                "id": field(row, "id"),
                "adminSub": field(row, "admin_sub"),
                "action": field(row, "action"),
                "target": field(row, "target"),
                "details": row.payload.get("details"),
                "createdAt": field(row, "created_at"),
            })
        })
        .collect();
    Ok(Json(json!({ "audit": out })))
}

fn broadcast_row_json(row: &DynamoRow) -> Value {
    json!({
        "id": field(row, "id"),
        "text": field(row, "text"),
        "active": row.payload.get("active").and_then(Value::as_bool).unwrap_or(false),
        "createdAt": field(row, "created_at"),
        "expiresAt": num(row, "expires_at"),
    })
}

/// POST /v1/admin/broadcasts — owner-only announcement to signed-in users.
pub async fn create_broadcast(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let parsed: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let text = parsed
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(280)
        .collect::<String>();
    if text.is_empty() {
        return Err(ApiError::BadRequest("text is required".into()));
    }
    let hours = parsed
        .get("expiresInHours")
        .and_then(Value::as_i64)
        .unwrap_or(24 * 7)
        .clamp(1, 24 * 30);
    let id = Uuid::new_v4().to_string();
    let payload = json!({
        "id": id,
        "text": text,
        "active": true,
        "created_at": crate::db::now_text(),
        "expires_at": Utc::now().timestamp() + hours * 3600,
    });
    store
        .put(
            &table_partition("admin_broadcasts"),
            &DynamoStore::key_for_id(&id),
            &payload,
            None,
        )
        .await
        .map_err(|_| internal_error())?;
    audit(
        store,
        &auth_user.user_id,
        "create_broadcast",
        &id,
        json!({ "text": text }),
    )
    .await;
    Ok(Json(json!({ "broadcast": broadcast_row_json(&DynamoRow {
        key: DynamoStore::key_for_id(&id),
        payload,
        raw_payload: String::new(),
    }) })))
}

/// GET /v1/admin/broadcasts — owner-only recent broadcasts.
pub async fn list_broadcasts(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let mut rows = state
        .dynamo
        .query(&table_partition("admin_broadcasts"))
        .await
        .map_err(|_| internal_error())?;
    rows.sort_by(|a, b| field(b, "created_at").cmp(field(a, "created_at")));
    let out: Vec<Value> = rows.iter().take(10).map(broadcast_row_json).collect();
    Ok(Json(json!({ "broadcasts": out })))
}

/// POST /v1/admin/broadcasts/{id}/cancel — owner-only.
pub async fn cancel_broadcast(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
    let store = &state.dynamo;
    let pk = table_partition("admin_broadcasts");
    let row = store
        .get(&pk, &DynamoStore::key_for_id(&id))
        .await
        .map_err(|_| internal_error())?
        .ok_or(ApiError::NotFound)?;
    let mut updated = row.payload.clone();
    updated["active"] = json!(false);
    store
        .put(&pk, &row.key, &updated, Some(&row.raw_payload))
        .await
        .map_err(|_| internal_error())?;
    audit(
        store,
        &auth_user.user_id,
        "cancel_broadcast",
        &id,
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

/// GET /v1/broadcasts/latest — newest active, unexpired broadcast (any user).
pub async fn latest_broadcast(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _auth_user = auth::require_user(&state, &headers).await?;
    let store = &state.dynamo;
    let mut rows = store
        .query(&table_partition("admin_broadcasts"))
        .await
        .map_err(|_| internal_error())?;
    let now = Utc::now().timestamp();
    rows.retain(|row| {
        row.payload.get("active").and_then(Value::as_bool) == Some(true)
            && num(row, "expires_at") > now
    });
    rows.sort_by(|a, b| field(b, "created_at").cmp(field(a, "created_at")));
    let broadcast = rows.first().map(broadcast_row_json);
    Ok(Json(json!({ "broadcast": broadcast })))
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

async fn purge_user_data(store: &DynamoStore, target: &AdminUser) {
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
                    delete_key(store, &main_pk, &DynamoStore::key_for_pair(&post_id, &sub)).await;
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

/// POST /v1/admin/cleanup-test-data — owner-only removal of synthetic
/// `@example.test` accounts and everything they created. Dry-run by
/// default; pass `{ "dryRun": false, "confirm": "DELETE" }` to execute.

// ── Admin username/password unlock (+ optional TOTP) ─────────────────────

#[derive(Deserialize)]
struct AdminUnlockRequest {
    username: String,
    password: String,
}

#[derive(Deserialize)]
struct AdminUnlockVerifyRequest {
    code: String,
    challenge: String,
}

const ADMIN_TOKEN_TTL_SECS: i64 = 2 * 3600;
const ADMIN_CHALLENGE_TTL_SECS: i64 = 300;

/// Admin unlock endpoints are only callable by the Pages server (shared API
/// key) or a signed-in owner account — never by arbitrary signed-in users.
async fn require_unlock_caller(state: &AppState, headers: &HeaderMap) -> ApiResult<()> {
    if auth::require_api_key(headers, &state.config).is_ok() {
        return Ok(());
    }
    let auth_user = auth::require_user(state, headers).await?;
    if is_admin(state, &auth_user) {
        Ok(())
    } else {
        Err(ApiError::Forbidden)
    }
}

/// POST /v1/admin/unlock — step 1: username + password. Always returns a
/// short-lived single-use TOTP challenge; the admin token is only minted in
/// step 2 after the authenticator code verifies.
pub async fn admin_unlock(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    require_unlock_caller(&state, &headers).await?;
    if state.config.admin_password_hash.is_empty() || state.config.admin_totp_secret.is_empty() {
        return Err(ApiError::ServiceUnavailable("admin_not_configured".into()));
    }
    let request: AdminUnlockRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let key = format!("admin:{}", request.username.trim().to_lowercase());
    if crate::handlers::auth_api::attempt_count(&state.dynamo, &key).await >= 10 {
        return Err(ApiError::BadRequest(
            "Too many attempts. Try again in an hour.".into(),
        ));
    }
    let username_ok = request.username.trim() == state.config.admin_username;
    let password_ok = crate::handlers::auth_api::verify_password_value(
        &request.password,
        &state.config.admin_password_hash,
    );
    if !username_ok || !password_ok {
        crate::handlers::auth_api::bump_attempts(&state.dynamo, &key).await;
        return Err(ApiError::BadRequest("Invalid username or password".into()));
    }
    crate::handlers::auth_api::clear_attempts(&state.dynamo, &key).await;
    let challenge = crate::handlers::auth_api::issue_challenge(
        &state,
        "admin-challenge",
        "admin",
        "admin-console",
        "",
        ADMIN_CHALLENGE_TTL_SECS,
    )
    .await?;
    Ok(Json(json!({
        "requiresTotp": true,
        "challenge": challenge,
    })))
}

/// POST /v1/admin/unlock/verify — step 2: TOTP code for the challenge.
pub async fn admin_unlock_verify(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    require_unlock_caller(&state, &headers).await?;
    if state.config.admin_totp_secret.is_empty() {
        return Err(ApiError::ServiceUnavailable("admin_not_configured".into()));
    }
    let request: AdminUnlockVerifyRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let expired = || ApiError::BadRequest("Session expired — sign in again".into());
    let Some(record) =
        crate::handlers::auth_api::load_challenge(&state, &request.challenge, "admin").await
    else {
        return Err(expired());
    };
    if record.owner != "admin-console" {
        return Err(expired());
    }
    let subject = auth::verify_token_subject(&state.config, &request.challenge)
        .ok_or_else(expired)?;
    if subject != "admin-challenge" {
        return Err(expired());
    }
    let limit_key = "admin-verify";
    if crate::handlers::auth_api::attempt_count(&state.dynamo, limit_key).await >= 10 {
        return Err(ApiError::BadRequest(
            "Too many attempts. Try again in an hour.".into(),
        ));
    }
    let Some(counter) = crate::handlers::auth_api::totp_verify(
        &state.config.admin_totp_secret,
        &request.code,
        Utc::now().timestamp(),
    ) else {
        crate::handlers::auth_api::bump_attempts(&state.dynamo, limit_key).await;
        let _ = crate::handlers::auth_api::record_challenge_failure(&state, record).await;
        return Err(ApiError::BadRequest("Invalid code".into()));
    };
    if !crate::handlers::auth_api::totp_consume(&state.dynamo, "admin-console", counter).await {
        crate::handlers::auth_api::bump_attempts(&state.dynamo, limit_key).await;
        let _ = crate::handlers::auth_api::record_challenge_failure(&state, record).await;
        return Err(ApiError::BadRequest(
            "Code already used — try a fresh one".into(),
        ));
    }
    if !crate::handlers::auth_api::consume_challenge(&state, &record).await {
        return Err(expired());
    }
    crate::handlers::auth_api::clear_attempts(&state.dynamo, limit_key).await;
    let token =
        auth::issue_token_with_ttl(&state.config, "admin-console", "", ADMIN_TOKEN_TTL_SECS, 0)?;
    Ok(Json(json!({ "token": token })))
}

/// POST /v1/admin/unlock/status — is the presented admin token still valid?
pub async fn admin_unlock_status(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_unlock_caller(&state, &headers).await?;
    Ok(Json(
        json!({ "valid": admin_token_valid(&state, &headers) }),
    ))
}

pub async fn cleanup_test_data(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    require_admin(&state, &auth_user, &headers)?;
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
        purge_user_data(store, target).await;
    }

    Ok(Json(report))
}
