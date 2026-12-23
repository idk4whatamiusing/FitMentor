//! Milestones are earned from daily logs and stored once.
//!
//! Community posts share a snapshot card, so nothing here is queried when a
//! post is read. Awarding is idempotent: the unique key plus
//! `ON CONFLICT DO NOTHING` makes concurrent log writes safe.

use chrono::{Duration, NaiveDate, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::dynamo::DynamoStore;

pub const STREAK_THRESHOLDS: [i64; 7] = [3, 7, 14, 30, 60, 100, 365];
pub const WORKOUT_THRESHOLDS: [i64; 7] = [1, 10, 25, 50, 100, 250, 500];
pub const LOGGED_DAY_THRESHOLDS: [i64; 4] = [7, 30, 100, 365];

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct MilestoneAward {
    pub kind: String,
    pub threshold: i64,
    pub awarded_at: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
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

#[derive(sqlx::FromRow)]
struct StatRow {
    date: String,
    water: i64,
    protein_g: i64,
    workout_done: i64,
}

/// Compute the same streak the API exposes, plus all-time totals.
///
/// Totals come from SQL rather than the streak scan so a user with more than
/// 400 days of logs still reaches the long workout thresholds. The streak
/// needs only the recent consecutive window.
pub async fn stats(pool: &PgPool, user_id: &str) -> Result<MilestoneStats, sqlx::Error> {
    let (workouts, logged_days) = sqlx::query_as::<_, (i64, i64)>(
        "SELECT
           COALESCE(SUM(CASE WHEN workout_done <> 0 THEN 1 ELSE 0 END), 0)::BIGINT,
           COALESCE(SUM(CASE WHEN water > 0
                              OR sleep > 0
                              OR steps > 0
                              OR protein_g > 0
                              OR workout_done <> 0
                              OR weight_kg IS NOT NULL
                         THEN 1 ELSE 0 END), 0)::BIGINT
         FROM daily_logs
         WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;

    let rows = sqlx::query_as::<_, StatRow>(
        "SELECT date, water, protein_g, workout_done
         FROM daily_logs
         WHERE user_id = $1
         ORDER BY date DESC
         LIMIT 400",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let mut out = MilestoneStats {
        workouts,
        logged_days,
        ..MilestoneStats::default()
    };
    let mut expected = Utc::now().format("%Y-%m-%d").to_string();
    for row in &rows {
        if row.date != expected {
            break;
        }
        if row.workout_done != 0 || row.water >= 6 || row.protein_g > 0 {
            out.streak += 1;
            if let Ok(parsed) = NaiveDate::parse_from_str(&expected, "%Y-%m-%d") {
                expected = (parsed - Duration::days(1)).format("%Y-%m-%d").to_string();
            }
        } else {
            break;
        }
    }

    Ok(out)
}

/// Insert every threshold the user has reached. Returns only new awards.
pub async fn award(pool: &PgPool, user_id: &str) -> Result<Vec<MilestoneAward>, sqlx::Error> {
    let stats = stats(pool, user_id).await?;
    let existing = sqlx::query_as::<_, (String, i64)>(
        "SELECT kind, threshold FROM milestones WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect::<std::collections::HashSet<_>>();
    let mut awarded = Vec::new();

    for (kind, value, thresholds) in [
        ("streak", stats.streak, &STREAK_THRESHOLDS[..]),
        ("workouts", stats.workouts, &WORKOUT_THRESHOLDS[..]),
        ("logged_days", stats.logged_days, &LOGGED_DAY_THRESHOLDS[..]),
    ] {
        for &threshold in thresholds {
            if value < threshold || existing.contains(&(kind.to_string(), threshold)) {
                continue;
            }
            let awarded_at = crate::db::now_text();
            let result = sqlx::query(
                "INSERT INTO milestones (id, user_id, kind, threshold, awarded_at)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (user_id, kind, threshold) DO NOTHING",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(user_id)
            .bind(kind)
            .bind(threshold)
            .bind(&awarded_at)
            .execute(pool)
            .await?;

            if result.rows_affected() > 0 {
                awarded.push(MilestoneAward {
                    kind: kind.to_string(),
                    threshold,
                    awarded_at,
                });
            }
        }
    }

    Ok(awarded)
}

pub async fn list(pool: &PgPool, user_id: &str) -> Result<Vec<MilestoneRow>, sqlx::Error> {
    sqlx::query_as::<_, MilestoneRow>(
        "SELECT kind, threshold, awarded_at
         FROM milestones
         WHERE user_id = $1
         ORDER BY awarded_at DESC, threshold DESC",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await
}

pub async fn stats_dynamo(store: &DynamoStore, user_id: &str) -> Result<MilestoneStats, String> {
    let mut logs: Vec<Value> = store
        .list("daily_logs")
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
    let existing = store.list("milestones").await?;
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
            if store.put("milestones", &key, &payload, None).await.is_ok() {
                awarded.push(MilestoneAward {
                    kind: kind.into(),
                    threshold,
                    awarded_at,
                });
            } else if store.get("TABLE#milestones", &key).await?.is_none() {
                return Err("milestone write failed".into());
            }
        }
    }
    Ok(awarded)
}

pub async fn list_dynamo(store: &DynamoStore, user_id: &str) -> Result<Vec<MilestoneRow>, String> {
    let mut rows: Vec<MilestoneRow> = store
        .list("milestones")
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
