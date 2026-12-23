//! Milestones are earned from daily logs and stored once.
//!
//! Community posts share a snapshot card, so nothing here is queried when a
//! post is read. Awarding is idempotent: the unique key plus
//! `ON CONFLICT DO NOTHING` makes concurrent log writes safe.

use chrono::{Duration, NaiveDate, Utc};
use serde::Serialize;
use serde_json::{json, Value};

use crate::dynamo::{user_partition, DynamoStore};

pub const STREAK_THRESHOLDS: [i64; 7] = [3, 7, 14, 30, 60, 100, 365];
pub const WORKOUT_THRESHOLDS: [i64; 7] = [1, 10, 25, 50, 100, 250, 500];
pub const LOGGED_DAY_THRESHOLDS: [i64; 4] = [7, 30, 100, 365];

#[derive(Debug, Clone, Serialize)]
pub struct MilestoneAward {
    pub kind: String,
    pub threshold: i64,
    pub awarded_at: String,
}

#[derive(Debug, Clone)]
pub struct MilestoneRow {
    pub kind: String,
    pub threshold: i64,
    pub awarded_at: String,
}

#[derive(Debug, Clone, Default)]
pub struct MilestoneStats {
    pub streak: i64,
    pub workouts: i64,
    pub logged_days: i64,
}

pub async fn stats_dynamo(store: &DynamoStore, user_id: &str) -> Result<MilestoneStats, String> {
    let mut logs: Vec<Value> = store
        .query(&user_partition("daily_logs", user_id))
        .await?
        .into_iter()
        .filter(|row| row.payload.get("user_id").and_then(Value::as_str) == Some(user_id))
        .map(|row| row.payload)
        .collect();
    logs.sort_by(|a, b| b["date"].as_str().cmp(&a["date"].as_str()));
    let mut out = MilestoneStats::default();
    for log in &logs {
        let number = |name: &str| log.get(name).and_then(Value::as_i64).unwrap_or(0);
        let done = number("workout_done") != 0;
        if done {
            out.workouts += 1;
        }
        if number("water") > 0
            || number("sleep") > 0
            || number("steps") > 0
            || number("protein_g") > 0
            || done
            || log.get("weight_kg").is_some_and(|value| !value.is_null())
        {
            out.logged_days += 1;
        }
    }
    let mut expected = Utc::now().format("%Y-%m-%d").to_string();
    for log in &logs {
        if log.get("date").and_then(Value::as_str) != Some(expected.as_str()) {
            break;
        }
        let number = |name: &str| log.get(name).and_then(Value::as_i64).unwrap_or(0);
        if number("workout_done") != 0 || number("water") >= 6 || number("protein_g") > 0 {
            out.streak += 1;
            if let Ok(date) = NaiveDate::parse_from_str(&expected, "%Y-%m-%d") {
                expected = (date - Duration::days(1)).format("%Y-%m-%d").to_string();
            }
        } else {
            break;
        }
    }
    Ok(out)
}

pub async fn award_dynamo(
    store: &DynamoStore,
    user_id: &str,
) -> Result<Vec<MilestoneAward>, String> {
    let stats = stats_dynamo(store, user_id).await?;
    let partition = user_partition("milestones", user_id);
    let existing = store.query(&partition).await?;
    let mut awarded = Vec::new();
    for (kind, value, thresholds) in [
        ("streak", stats.streak, &STREAK_THRESHOLDS[..]),
        ("workouts", stats.workouts, &WORKOUT_THRESHOLDS[..]),
        ("logged_days", stats.logged_days, &LOGGED_DAY_THRESHOLDS[..]),
    ] {
        for &threshold in thresholds {
            if value < threshold
                || existing.iter().any(|row| {
                    row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                        && row.payload.get("kind").and_then(Value::as_str) == Some(kind)
                        && row.payload.get("threshold").and_then(Value::as_i64) == Some(threshold)
                })
            {
                continue;
            }
            let id = format!("{user_id}:{kind}:{threshold}");
            let key = DynamoStore::key_for_id(&id);
            let awarded_at = crate::db::now_text();
            let payload = json!({
                "id": id,
                "user_id": user_id,
                "kind": kind,
                "threshold": threshold,
                "awarded_at": awarded_at,
            });
            if store.put(&partition, &key, &payload, None).await.is_ok() {
                awarded.push(MilestoneAward {
                    kind: kind.into(),
                    threshold,
                    awarded_at,
                });
            } else if store.get(&partition, &key).await?.is_none() {
                return Err("milestone write failed".into());
            }
        }
    }
    Ok(awarded)
}

pub async fn list_dynamo(store: &DynamoStore, user_id: &str) -> Result<Vec<MilestoneRow>, String> {
    let mut rows: Vec<MilestoneRow> = store
        .query(&user_partition("milestones", user_id))
        .await?
        .into_iter()
        .filter(|row| row.payload.get("user_id").and_then(Value::as_str) == Some(user_id))
        .map(|row| {
            Ok(MilestoneRow {
                kind: row.payload["kind"]
                    .as_str()
                    .ok_or("milestone kind missing")?
                    .into(),
                threshold: row.payload["threshold"]
                    .as_i64()
                    .ok_or("milestone threshold missing")?,
                awarded_at: row.payload["awarded_at"]
                    .as_str()
                    .ok_or("milestone date missing")?
                    .into(),
            })
        })
        .collect::<Result<_, String>>()?;
    rows.sort_by(|a, b| {
        b.awarded_at
            .cmp(&a.awarded_at)
            .then(b.threshold.cmp(&a.threshold))
    });
    Ok(rows)
}
