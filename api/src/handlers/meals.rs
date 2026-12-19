//! Account-owned meal entries with private R2 photos.

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use base64::Engine as _;
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::app::AppState;
use crate::auth;
use crate::error::{ApiError, ApiResult};

#[derive(Deserialize)]
pub struct DateQuery {
    date: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MealInput {
    id: String,
    date: String,
    name: String,
    calories: i64,
    protein: i64,
    carbs: i64,
    fat: i64,
    photo_thumbnail: Option<String>,
    #[serde(default)]
    imported: bool,
}

#[derive(sqlx::FromRow)]
struct MealRow {
    id: String,
    date: String,
    name: String,
    calories: i64,
    protein_g: i64,
    carbs_g: i64,
    fat_g: i64,
    photo_thumbnail: Option<String>,
}

impl MealRow {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "date": self.date,
            "name": self.name,
            "calories": self.calories,
            "protein": self.protein_g,
            "carbs": self.carbs_g,
            "fat": self.fat_g,
            "photoUrl": self.photo_thumbnail,
        })
    }
}

async fn user_id_for(pool: &PgPool, cf_sub: &str) -> ApiResult<String> {
    sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE cf_access_sub = $1")
        .bind(cf_sub)
        .fetch_optional(pool)
        .await?
        .ok_or(ApiError::Unauthorized)
}

fn valid_date(value: &str) -> ApiResult<()> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| ApiError::BadRequest("invalid meal date".into()))?;
    if (date - Utc::now().date_naive()).num_days().abs() > 1 {
        return Err(ApiError::BadRequest("meal date is outside today".into()));
    }
    Ok(())
}

fn valid_preview(photo: &str) -> bool {
    let Some(payload) = photo.strip_prefix("data:image/jpeg;base64,") else {
        return false;
    };
    if photo.len() > 100_000 || payload.is_empty() {
        return false;
    }
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(payload) else {
        return false;
    };
    bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9])
}

const COLUMNS: &str = "id, date, name, calories, protein_g, carbs_g, fat_g, photo_thumbnail";

pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<DateQuery>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;
    let date = query
        .date
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    valid_date(&date)?;
    let rows = sqlx::query_as::<_, MealRow>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM meal_entries WHERE user_id = $1 AND date = $2 ORDER BY created_at, id LIMIT 12"
    )))
    .bind(&uid)
    .bind(&date)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(
        json!({ "data": { "meals": rows.iter().map(MealRow::to_json).collect::<Vec<_>>() } }),
    ))
}

pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;
    let input: MealInput =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid meal".into()))?;
    valid_date(&input.date)?;
    if Uuid::parse_str(&input.id).is_err()
        || input.name.trim().is_empty()
        || input.name.chars().count() > 120
        || !(1..=6000).contains(&input.calories)
        || !(0..=400).contains(&input.protein)
        || !(0..=900).contains(&input.carbs)
        || !(0..=500).contains(&input.fat)
        || input
            .photo_thumbnail
            .as_ref()
            .is_some_and(|photo| !valid_preview(photo))
    {
        return Err(ApiError::BadRequest("invalid meal amounts".into()));
    }

    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("meal:{uid}:{}", input.date))
        .execute(&mut *tx)
        .await?;
    let existing = sqlx::query_as::<_, MealRow>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM meal_entries WHERE id = $1 AND user_id = $2"
    )))
    .bind(&input.id)
    .bind(&uid)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(row) = existing {
        return Ok(Json(json!({ "data": { "meal": row.to_json() } })));
    }
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM meal_entries WHERE user_id = $1 AND date = $2")
            .bind(&uid)
            .bind(&input.date)
            .fetch_one(&mut *tx)
            .await?;
    if count >= 12 {
        return Err(ApiError::BadRequest("today's meal log is full".into()));
    }
    sqlx::query(
        "INSERT INTO meal_entries (id, user_id, date, name, calories, protein_g, carbs_g, fat_g, photo_thumbnail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(&input.id)
    .bind(&uid)
    .bind(&input.date)
    .bind(input.name.trim())
    .bind(input.calories)
    .bind(input.protein)
    .bind(input.carbs)
    .bind(input.fat)
    .bind(&input.photo_thumbnail)
    .execute(&mut *tx)
    .await?;
    if !input.imported {
        sqlx::query(
            "INSERT INTO daily_logs (id, user_id, date, protein_g) VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, date) DO UPDATE SET protein_g = daily_logs.protein_g + EXCLUDED.protein_g, updated_at = now()::text",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&uid)
        .bind(&input.date)
        .bind(input.protein)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    let row = MealRow {
        id: input.id,
        date: input.date,
        name: input.name.trim().to_string(),
        calories: input.calories,
        protein_g: input.protein,
        carbs_g: input.carbs,
        fat_g: input.fat,
        photo_thumbnail: input.photo_thumbnail,
    };
    Ok(Json(json!({ "data": { "meal": row.to_json() } })))
}

pub async fn delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let uid = user_id_for(&state.pool, &auth_user.user_id).await?;
    let mut tx = state.pool.begin().await?;
    let removed = sqlx::query_as::<_, (String, i64)>(
        "DELETE FROM meal_entries WHERE id = $1 AND user_id = $2 RETURNING date, protein_g",
    )
    .bind(&id)
    .bind(&uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    sqlx::query("UPDATE daily_logs SET protein_g = GREATEST(0, protein_g - $1), updated_at = now()::text WHERE user_id = $2 AND date = $3")
        .bind(removed.1)
        .bind(&uid)
        .bind(&removed.0)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::valid_preview;

    #[test]
    fn meal_preview_accepts_only_small_jpegs() {
        assert!(valid_preview("data:image/jpeg;base64,/9j/2Q=="));
        assert!(!valid_preview("data:image/png;base64,/9j/2Q=="));
        assert!(!valid_preview("data:image/jpeg;base64,AAAA"));
        assert!(!valid_preview(&format!(
            "data:image/jpeg;base64,{}",
            "A".repeat(100_000)
        )));
    }
}
