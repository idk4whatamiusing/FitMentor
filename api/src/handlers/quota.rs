//! AI quota — unified rate limits across every AI feature (coach chat,
//! vision/prescription/form review, planner generation). One action costs
//! 1 unit everywhere. Three fixed windows are checked together and consumed
//! atomically: 5-hour, weekly (ISO week, Monday 00:00 UTC), and monthly
//! (calendar month, 1st 00:00 UTC). Limits are fixed per tier — the binding
//! ceiling is the monthly window, matching the monthly AWS allowance the
//! inference layer enforces globally.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::{entity_partition, user_partition, DynamoRow, DynamoStore};
use crate::error::{ApiError, ApiResult};

/// (5h, week, month) action limits per tier.
fn limits_for(tier: &str) -> (i64, i64, i64) {
    match tier {
        "unlimited" => (100, 500, 2_000),
        "premium" => (40, 200, 500),
        "pro" => (15, 75, 200),
        _ => (10, 50, 150),
    }
}

fn tier_key(tier: &str) -> &'static str {
    match tier {
        "unlimited" => "unlimited",
        "pro" => "pro",
        "premium" => "premium",
        _ => "free",
    }
}

#[derive(Debug, Clone)]
struct WindowSpec {
    window: &'static str,
    bucket: String,
    limit: i64,
    reset_at: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct WindowUsage {
    pub window: String,
    pub used: i64,
    pub limit: i64,
    pub reset_at: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaResult {
    pub allowed: bool,
    /// Tightest window's usage — kept for older clients.
    pub used: i64,
    pub limit: i64,
    pub windows: Vec<WindowUsage>,
    pub blocked_window: Option<String>,
    pub reset_at: Option<i64>,
}

fn windows_for(now: DateTime<Utc>, tier: &str) -> Vec<WindowSpec> {
    let (limit_5h, limit_week, limit_month) = limits_for(tier);
    let ts = now.timestamp();

    let iso = now.iso_week();
    let midnight = now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|dt| dt.and_utc().timestamp())
        .unwrap_or(ts);
    // 5-hour blocks aligned to the UTC day: 00–05, 05–10, …, 20–24.
    let block_5h = (ts - midnight).div_euclid(18_000);
    let reset_5h = midnight + ((block_5h + 1) * 18_000).min(86_400);
    let days_until_monday: i64 = match now.weekday().num_days_from_monday() {
        0 => 7,
        dow => 7 - dow as i64,
    };
    let reset_week = midnight + days_until_monday * 86_400;

    let (next_year, next_month) = if now.month() == 12 {
        (now.year() + 1, 1)
    } else {
        (now.year(), now.month() + 1)
    };
    let reset_month = NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .and_then(|date| date.and_hms_opt(0, 0, 0))
        .map(|dt| dt.and_utc().timestamp())
        .unwrap_or(ts + 30 * 86_400);

    vec![
        WindowSpec {
            window: "5h",
            bucket: format!("5h:{}:{block_5h}", now.format("%Y-%m-%d")),
            limit: limit_5h,
            reset_at: reset_5h,
        },
        WindowSpec {
            window: "week",
            bucket: format!("w:{}-W{:02}", iso.year(), iso.week()),
            limit: limit_week,
            reset_at: reset_week,
        },
        WindowSpec {
            window: "month",
            bucket: format!("m:{:04}-{:02}", now.year(), now.month()),
            limit: limit_month,
            reset_at: reset_month,
        },
    ]
}

fn tightest_index(windows: &[WindowUsage]) -> usize {
    windows
        .iter()
        .enumerate()
        .max_by(|(_, a), (_, b)| {
            let ra = a.used as f64 / a.limit.max(1) as f64;
            let rb = b.used as f64 / b.limit.max(1) as f64;
            ra.partial_cmp(&rb).unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(index, _)| index)
        .unwrap_or(0)
}

/// Latest active subscription tier for a signed-in user (`free` when none),
/// plus their internal user id.
pub(crate) async fn user_and_tier(
    store: &DynamoStore,
    auth_user_id: &str,
) -> Result<(String, String), ApiError> {
    let (user, _) = crate::dynamo_user::find_user(store, auth_user_id)
        .await
        .map_err(|_| ApiError::Internal("coach storage failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let mut subscriptions = store
        .query(&user_partition("subscriptions", &user.id))
        .await
        .map_err(|_| ApiError::Internal("coach storage failed".into()))?
        .into_iter()
        .filter(|row| {
            row.payload["user_id"].as_str() == Some(&user.id)
                && subscription_grants_tier(row.payload["status"].as_str())
        })
        .collect::<Vec<_>>();
    subscriptions.sort_by(|a, b| {
        b.payload["updated_at"]
            .as_str()
            .cmp(&a.payload["updated_at"].as_str())
    });
    let tier = subscriptions
        .first()
        .and_then(|row| row.payload["tier"].as_str())
        .unwrap_or("free")
        .to_string();
    Ok((user.id, tier_key(&tier).to_string()))
}

/// Only an actively paid subscription grants its tier. `past_due`, `paused`,
/// `canceled`, and `revoked` rows remain visible to the user and admin views
/// but drop entitlements back to free.
pub(crate) fn subscription_grants_tier(status: Option<&str>) -> bool {
    status == Some("active")
}

pub(crate) async fn tier_for_user(
    store: &DynamoStore,
    auth_user_id: &str,
) -> Result<String, ApiError> {
    Ok(user_and_tier(store, auth_user_id).await?.1)
}

/// free(0) < pro/Plus(1) < premium/Pro(2) < unlimited/Max(3).
pub(crate) fn tier_rank(tier: &str) -> i64 {
    match tier {
        "unlimited" => 3,
        "premium" => 2,
        "pro" => 1,
        _ => 0,
    }
}

/// Feature gate: the API enforces plan promises (UI locks are only a first
/// line). Returns the caller's tier when allowed, else an upgrade error.
pub(crate) async fn require_tier_at_least(
    store: &DynamoStore,
    auth_user_id: &str,
    min_tier: &str,
    feature: &str,
) -> Result<String, ApiError> {
    let tier = tier_for_user(store, auth_user_id).await?;
    if tier_rank(&tier) < tier_rank(min_tier) {
        let slug: String = feature
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        bump_analytics_day(store, &format!("gate_block:{slug}")).await;
        let plan_name = if min_tier == "premium" { "Pro" } else { "Plus" };
        return Err(ApiError::BadRequest(format!(
            "{feature} is a {plan_name} feature — upgrade to unlock it."
        )));
    }
    Ok(tier)
}

fn quota_partition(user_id: &str) -> String {
    user_partition("ai_quota_v2", user_id)
}

async fn read_windows(
    store: &DynamoStore,
    user_id: &str,
    tier: &str,
    now: DateTime<Utc>,
) -> Result<(Vec<WindowSpec>, Vec<Option<DynamoRow>>), String> {
    let specs = windows_for(now, tier);
    let rows = store.query(&quota_partition(user_id)).await?;
    let existing = specs
        .iter()
        .map(|spec| {
            rows.iter()
                .find(|row| {
                    row.payload.get("bucket").and_then(Value::as_str) == Some(spec.bucket.as_str())
                })
                .cloned()
        })
        .collect();
    Ok((specs, existing))
}

fn used_of(row: &Option<DynamoRow>) -> i64 {
    row.as_ref()
        .and_then(|row| row.payload.get("used"))
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

fn usages(specs: &[WindowSpec], existing: &[Option<DynamoRow>]) -> Vec<WindowUsage> {
    specs
        .iter()
        .zip(existing.iter())
        .map(|(spec, row)| WindowUsage {
            window: spec.window.to_string(),
            used: used_of(row),
            limit: spec.limit,
            reset_at: spec.reset_at,
        })
        .collect()
}

fn result_from(windows: Vec<WindowUsage>, allowed: bool) -> QuotaResult {
    let blocked = windows.iter().find(|w| w.used >= w.limit).cloned();
    let (used, limit, reset_at) = if let Some(blocked) = &blocked {
        (blocked.used, blocked.limit, Some(blocked.reset_at))
    } else if windows.is_empty() {
        (0, 0, None)
    } else {
        let tightest = &windows[tightest_index(&windows)];
        (tightest.used, tightest.limit, Some(tightest.reset_at))
    };
    QuotaResult {
        allowed,
        used,
        limit,
        blocked_window: blocked.map(|w| w.window),
        reset_at,
        windows,
    }
}

/// Read current window usage without consuming anything.
pub async fn peek_dynamo(
    store: &DynamoStore,
    user_id: &str,
    tier: &str,
) -> Result<QuotaResult, String> {
    let (specs, existing) = read_windows(store, user_id, tier, Utc::now()).await?;
    let windows = usages(&specs, &existing);
    let allowed = windows.iter().all(|w| w.used < w.limit);
    Ok(result_from(windows, allowed))
}

/// Referral reward: shave `amount` off every current window's used count
/// (floor 0). Best-effort — failures are swallowed by callers.
pub(crate) async fn grant_quota_reduction(store: &DynamoStore, user_id: &str, amount: i64) {
    if amount <= 0 {
        return;
    }
    let partition = quota_partition(user_id);
    for _ in 0..3 {
        let Ok((_, existing)) = read_windows(store, user_id, "free", Utc::now()).await else {
            return;
        };
        let mut all_ok = true;
        for row in existing.iter().flatten() {
            let used = used_of(&Some(row.clone()));
            if used <= 0 {
                continue;
            }
            let mut payload = row.payload.clone();
            payload["used"] = json!((used - amount).max(0));
            if store
                .put(&partition, &row.key, &payload, Some(&row.raw_payload))
                .await
                .is_err()
            {
                all_ok = false;
            }
        }
        if all_ok {
            return;
        }
    }
}

/// GET /v1/coach/quota — window usage for display (no consumption).
pub async fn peek(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let tier = tier_for_user(&state.dynamo, &auth_user.user_id).await?;
    let result = peek_dynamo(&state.dynamo, &auth_user.user_id, &tier)
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    let mut value = serde_json::to_value(&result).unwrap_or_else(|_| json!({}));
    value["tier"] = json!(tier);
    Ok(Json(value))
}

pub(crate) fn quota_error_message(result: &QuotaResult) -> String {
    if let Some(blocked) = result.windows.iter().find(|w| w.used >= w.limit) {
        let label = match blocked.window.as_str() {
            "5h" => "5-hour",
            "week" => "Weekly",
            "month" => "Monthly",
            other => other,
        };
        let reset = DateTime::from_timestamp(blocked.reset_at, 0)
            .map(|dt| dt.format("%d %b %H:%M UTC").to_string())
            .unwrap_or_else(|| "soon".into());
        return format!(
            "{label} AI limit reached ({}/{}) — resets {reset}.",
            blocked.used, blocked.limit
        );
    }
    format!("AI limit reached ({} / {}).", result.used, result.limit)
}

fn sanitize_feature(feature: &str) -> String {
    let cleaned: String = feature
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "api".to_string()
    } else {
        cleaned
    }
}

async fn bump_day_counter(store: &DynamoStore, day: &str, key: &str, expires_at: i64) {
    bump_counter(
        store,
        &entity_partition("ai_stats_day", "DAY", day),
        key,
        expires_at,
    )
    .await;
}

/// Bump a named product-analytics counter for today (analytics_day).
pub(crate) async fn bump_analytics_day(store: &DynamoStore, key: &str) {
    let day = Utc::now().format("%Y-%m-%d").to_string();
    bump_counter(
        store,
        &entity_partition("analytics_day", "DAY", &day),
        key,
        Utc::now().timestamp() + 90 * 86_400,
    )
    .await;
}

/// Increment a named counter row inside any partition (CAS loop).
pub(crate) async fn bump_counter(store: &DynamoStore, pk: &str, key: &str, expires_at: i64) {
    let sk = DynamoStore::key_for_id(key);
    for _ in 0..3 {
        let old: Option<DynamoRow> = store.get(pk, &sk).await.unwrap_or_default();
        let used = old
            .as_ref()
            .and_then(|row| row.payload.get("used"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let payload = json!({ "key": key, "used": used + 1, "expires_at": expires_at });
        let result = store
            .put(
                pk,
                &sk,
                &payload,
                old.as_ref().map(|row| row.raw_payload.as_str()),
            )
            .await;
        if result.is_ok() {
            return;
        }
    }
}

pub async fn check_and_consume_dynamo(
    store: &DynamoStore,
    user_id: &str,
    tier: &str,
    feature: &str,
) -> Result<QuotaResult, String> {
    let feature = sanitize_feature(feature);
    let partition = quota_partition(user_id);
    for _ in 0..5 {
        let now = Utc::now();
        let (specs, existing) = read_windows(store, user_id, tier, now).await?;
        let current = usages(&specs, &existing);
        if let Some(blocked) = current.iter().find(|w| w.used >= w.limit) {
            let day = now.format("%Y-%m-%d").to_string();
            bump_day_counter(store, &day, "denied", now.timestamp() + 35 * 86_400).await;
            return Ok(QuotaResult {
                allowed: false,
                used: blocked.used,
                limit: blocked.limit,
                blocked_window: Some(blocked.window.clone()),
                reset_at: Some(blocked.reset_at),
                windows: current,
            });
        }
        let mut actions = Vec::with_capacity(specs.len());
        for (spec, old) in specs.iter().zip(existing.iter()) {
            let payload = json!({
                "user_id": user_id,
                "window": spec.window,
                "bucket": spec.bucket,
                "used": used_of(old) + 1,
                "expires_at": spec.reset_at + 86_400,
            });
            actions.push(store.put_item(
                &partition,
                &DynamoStore::key_for_pair(user_id, &spec.bucket),
                &payload,
                old.as_ref().map(|row| row.raw_payload.as_str()),
                Some(spec.reset_at + 86_400),
            )?);
        }
        // Global per-day feature counters for admin analytics (best-effort
        // CAS inside the same transaction; a conflict retries everything).
        let day = now.format("%Y-%m-%d").to_string();
        let stats_pk = entity_partition("ai_stats_day", "DAY", &day);
        let stats_rows = store.query(&stats_pk).await?;
        let expires = now.timestamp() + 35 * 86_400;
        let mut stat_keys = vec![feature.as_str()];
        if feature != "total" {
            stat_keys.push("total");
        }
        for key in stat_keys {
            let sk = DynamoStore::key_for_id(key);
            let old = stats_rows.iter().find(|row| row.key == sk);
            let used = old
                .and_then(|row| row.payload.get("used"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let payload =
                json!({ "key": key, "day": day, "used": used + 1, "expires_at": expires });
            actions.push(store.put_item(
                &stats_pk,
                &sk,
                &payload,
                old.map(|row| row.raw_payload.as_str()),
                Some(expires),
            )?);
        }
        match store.transact(actions).await {
            Ok(()) => {
                let windows: Vec<WindowUsage> = current
                    .iter()
                    .map(|w| WindowUsage {
                        window: w.window.clone(),
                        used: w.used + 1,
                        limit: w.limit,
                        reset_at: w.reset_at,
                    })
                    .collect();
                return Ok(result_from(windows, true));
            }
            Err(_) => continue,
        }
    }
    Err("AI quota update failed".into())
}

pub async fn check_and_consume(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    // Never trust a caller-supplied tier: a signed-in user could otherwise
    // raise their own quota ceiling. Resolve the tier from the active
    // subscription record instead.
    let tier = tier_for_user(&state.dynamo, &auth_user.user_id).await?;

    let feature = body.get("feature").and_then(Value::as_str).unwrap_or("api");
    let result = check_and_consume_dynamo(&state.dynamo, &auth_user.user_id, &tier, feature)
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    Ok(Json(
        serde_json::to_value(&result).unwrap_or_else(|_| json!({})),
    ))
}

#[cfg(test)]
mod tests {
    use super::{limits_for, subscription_grants_tier, windows_for};

    fn at(text: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(text)
            .expect("valid timestamp")
            .with_timezone(&chrono::Utc)
    }

    #[test]
    fn only_active_subscriptions_grant_paid_tiers() {
        assert!(subscription_grants_tier(Some("active")));
        assert!(!subscription_grants_tier(Some("past_due")));
        assert!(!subscription_grants_tier(Some("paused")));
        assert!(!subscription_grants_tier(Some("canceled")));
        assert!(!subscription_grants_tier(Some("revoked")));
        assert!(!subscription_grants_tier(None));
    }

    #[test]
    fn limits_are_fixed_per_tier() {
        assert_eq!(limits_for("free"), (10, 50, 150));
        assert_eq!(limits_for("pro"), (15, 75, 200));
        assert_eq!(limits_for("premium"), (40, 200, 500));
        assert_eq!(limits_for("unlimited"), (100, 500, 2_000));
        assert_eq!(limits_for("unknown"), (10, 50, 150));
    }

    #[test]
    fn five_hour_bucket_resets_on_the_next_boundary() {
        // 14:30 UTC sits in the 10:00–15:00 bucket.
        let windows = windows_for(at("2026-12-27T14:30:00Z"), "free");
        assert_eq!(windows[0].bucket, "5h:2026-12-27:2");
        assert_eq!(windows[0].reset_at, at("2026-12-27T15:00:00Z").timestamp());
        // Exactly on a boundary belongs to the next bucket.
        let boundary = windows_for(at("2026-12-27T15:00:00Z"), "free");
        assert_eq!(boundary[0].reset_at, at("2026-12-27T20:00:00Z").timestamp());
    }

    #[test]
    fn weekly_window_resets_monday_midnight() {
        // Sunday 2026-12-27 → resets Monday 2026-12-28 00:00 UTC.
        let windows = windows_for(at("2026-12-27T14:30:00Z"), "free");
        assert_eq!(windows[1].reset_at, at("2026-12-28T00:00:00Z").timestamp());
        // Monday itself resets a full week later.
        let monday = windows_for(at("2026-12-28T00:00:00Z"), "free");
        assert_eq!(monday[1].reset_at, at("2027-01-04T00:00:00Z").timestamp());
    }

    #[test]
    fn monthly_window_resets_on_the_first() {
        let windows = windows_for(at("2026-12-27T14:30:00Z"), "free");
        assert_eq!(windows[2].bucket, "m:2026-12");
        assert_eq!(windows[2].reset_at, at("2027-01-01T00:00:00Z").timestamp());
        let november = windows_for(at("2026-11-30T23:59:00Z"), "free");
        assert_eq!(november[2].reset_at, at("2026-12-01T00:00:00Z").timestamp());
    }
}
