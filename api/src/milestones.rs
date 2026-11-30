//! Milestones are earned from CockroachDB logs and stored once.
//!
//! Community posts share a snapshot card, so nothing here is queried when a
//! post is read. Awarding is idempotent: the unique key plus
//! `ON CONFLICT DO NOTHING` makes concurrent log writes safe.

use chrono::{Duration, NaiveDate, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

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
    sleep: i64,
    steps: i64,
    protein_g: i64,
    workout_done: i64,
    weight_kg: Option<f64>,
}

/// Compute the same streak the API exposes, plus all-time totals.
pub async fn stats(pool: &PgPool, user_id: &str) -> Result<MilestoneStats, sqlx::Error> {
    let rows = sqlx::query_as::<_, StatRow>(
        "SELECT date, water, sleep, steps, protein_g, workout_done, weight_kg
         FROM daily_logs
         WHERE user_id = $1
         ORDER BY date DESC
         LIMIT 400",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let mut out = MilestoneStats::default();
    for row in &rows {
        if row.workout_done != 0 {
            out.workouts += 1;
        }
        if row.water > 0
            || row.sleep > 0
            || row.steps > 0
            || row.protein_g > 0
            || row.workout_done != 0
            || row.weight_kg.is_some()
        {
            out.logged_days += 1;
        }
    }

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
