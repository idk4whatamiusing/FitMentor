//! Daily planner.
//!
//! Runs hourly on an EventBridge schedule over all users, or on demand for
//! one user via `POST /v1/planner/generate` (x-api-key).
//!
//! AI calls go to the Cloudflare Pages worker (`/api/ai/complete`), which holds
//! the Workers AI binding.

use chrono::{Datelike, Duration as ChronoDuration, Utc};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;
use uuid::Uuid;

use crate::app::AppState;

fn today() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

fn meal_week() -> String {
    let date = Utc::now().date_naive();
    (date - ChronoDuration::days(date.weekday().num_days_from_monday() as i64))
        .format("%Y-%m-%d")
        .to_string()
}

pub async fn call_ai(
    state: &AppState,
    system: &str,
    prompt: &str,
    max_tokens: i64,
) -> Option<String> {
    call_ai_request(state, system, prompt, max_tokens, Duration::from_secs(120)).await
}

async fn call_ai_request(
    state: &AppState,
    system: &str,
    prompt: &str,
    max_tokens: i64,
    timeout: Duration,
) -> Option<String> {
    let url = state.config.ai_worker_url.trim();
    if url.is_empty() {
        return None;
    }

    let response = match state
        .http
        .post(url)
        .timeout(timeout)
        .header("x-api-key", &state.config.api_shared_secret)
        .json(&json!({
            "system": system,
            "prompt": prompt,
            "max_tokens": max_tokens,
        }))
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            tracing::warn!(status = %response.status(), "planner AI request failed");
            return None;
        }
        Err(error) => {
            tracing::warn!(
                timeout = error.is_timeout(),
                "planner AI request unavailable"
            );
            return None;
        }
    };

    let value: Value = response.json().await.ok()?;
    value
        .get("result")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn parse_plan(raw: &str) -> Option<Value> {
    let raw = raw.trim();
    let raw = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .unwrap_or(raw);
    serde_json::from_str(raw.trim_end_matches("```").trim()).ok()
}

fn usable_plan(table: &str, value: &Value) -> bool {
    match table {
        "meal_plans" => value.as_array().is_some_and(|days| {
            days.len() == 7 && {
                let mut menus = HashSet::new();
                days.iter().all(|day| {
                    let Some(meals) = day.get("meals").and_then(Value::as_array) else {
                        return false;
                    };
                    if meals.len() != 4
                        || !meals.iter().all(|meal| {
                            ["name", "items"].into_iter().all(|key| {
                                meal.get(key)
                                    .and_then(Value::as_str)
                                    .is_some_and(|text| !text.trim().is_empty())
                            }) && ["kcal", "protein"].into_iter().all(|key| {
                                meal.get(key)
                                    .and_then(Value::as_f64)
                                    .is_some_and(|value| value >= 0.0)
                            })
                        })
                    {
                        return false;
                    }
                    let menu = meals
                        .iter()
                        .filter_map(|meal| meal.get("items").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("|");
                    menus.insert(menu)
                })
            }
        }),
        "workout_plans" => value.as_array().is_some_and(|days| {
            !days.is_empty()
                && days.iter().all(|day| {
                    day.get("exercises")
                        .and_then(Value::as_array)
                        .is_some_and(|items| !items.is_empty())
                })
        }),
        _ => value.as_array().is_some_and(|tips| {
            !tips.is_empty()
                && tips
                    .iter()
                    .all(|tip| tip.as_str().is_some_and(|text| !text.trim().is_empty()))
        }),
    }
}

struct PlanRequest<'a> {
    table: &'static str,
    system: &'a str,
    prompt: String,
    max_tokens: i64,
}

async fn ensure_plan(
    state: &AppState,
    user_id: &str,
    date: &str,
    request: PlanRequest<'_>,
    normalize: impl Fn(Value) -> Value,
) -> Result<bool, sqlx::Error> {
    let table = request.table;
    let select = format!("SELECT plan FROM {table} WHERE user_id = $1 AND date = $2");
    let old = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(select))
        .bind(user_id)
        .bind(date)
        .fetch_optional(&state.pool)
        .await?;
    if old
        .as_deref()
        .and_then(parse_plan)
        .is_some_and(|plan| usable_plan(table, &plan))
    {
        return Ok(true);
    }
    for _ in 0..3 {
        let Some(plan) = call_ai_request(
            state,
            request.system,
            &request.prompt,
            request.max_tokens,
            Duration::from_secs(20),
        )
        .await
        .as_deref()
        .and_then(parse_plan)
        .map(&normalize)
        .filter(|plan| usable_plan(table, plan)) else {
            continue;
        };
        let id = Uuid::new_v4().to_string();
        let insert = format!(
            "INSERT INTO {table} (id, user_id, date, plan) VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, date) DO UPDATE SET plan = excluded.plan, updated_at = now()::text
             WHERE {table}.plan = $5"
        );
        sqlx::query(sqlx::AssertSqlSafe(insert))
            .bind(id)
            .bind(user_id)
            .bind(date)
            .bind(plan.to_string())
            .bind(old)
            .execute(&state.pool)
            .await?;
        return Ok(true);
    }
    Ok(false)
}

#[derive(sqlx::FromRow)]
struct Profile {
    diet: Option<String>,
    budget_per_day: Option<i64>,
    goal: Option<String>,
    place: Option<String>,
    experience: Option<String>,
    days_per_week: Option<i64>,
    health_conditions: Option<String>,
    weight_kg: Option<i64>,
    height_cm: Option<i64>,
}

async fn profile_for(state: &AppState, cf_sub: &str) -> Option<Profile> {
    sqlx::query_as::<_, Profile>(
        "SELECT p.diet, p.budget_per_day, p.goal, p.place, p.experience,
                p.days_per_week, p.health_conditions, p.weight_kg, p.height_cm
         FROM profiles p JOIN users u ON u.id = p.user_id
         WHERE u.cf_access_sub = $1",
    )
    .bind(cf_sub)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()
}

/// Generate all six plans for one user.
pub async fn run_for_user(state: &AppState, cf_sub: &str) {
    let Some(profile) = profile_for(state, cf_sub).await else {
        return;
    };

    let diet = profile.diet.clone().unwrap_or_else(|| "veg".into());
    let budget = profile.budget_per_day.unwrap_or(150);
    let goal = profile.goal.clone().unwrap_or_else(|| "muscle_gain".into());
    let place = profile.place.clone().unwrap_or_else(|| "gym".into());
    let exp = profile
        .experience
        .clone()
        .unwrap_or_else(|| "beginner".into());
    let days = profile.days_per_week.unwrap_or(4);
    let health = profile
        .health_conditions
        .clone()
        .unwrap_or_else(|| "[]".into());

    let bmi = match (profile.weight_kg, profile.height_cm) {
        (Some(w), Some(h)) if h > 0 => {
            let m = h as f64 / 100.0;
            (w as f64 / (m * m) * 10.0).round() / 10.0
        }
        _ => 21.0,
    };
    let workout_system = format!("You are a fitness coach for Indian beginners. Generate a JSON workout plan ({days} days). Each day has title, focus, exercises[]. Each exercise has name (string), sets (number), reps (string), rest (string), muscles (string[]), tips (string), alt (string). Return ONLY the JSON array. Be very concise.");
    let requests = [
        PlanRequest {
            table: "meal_plans",
            system: "You are a meal planner for Indian beginners. Return ONLY a concise JSON array of exactly 7 objects, ordered Monday through Sunday. Each object has a meals array of exactly 4 items: Breakfast, Lunch, Snack, Dinner. Each meal has name (string), items (string), kcal (number), protein (number). Give every day a distinct menu; vary the actual foods, not just the meal labels. No markdown.",
            prompt: format!("Diet: {diet}, budget: INR {budget}/day, health: {health}. Respect dietary restrictions and keep each day near the budget."),
            max_tokens: 4096,
        },
        PlanRequest {
            table: "workout_plans", system: &workout_system,
            prompt: format!("Goal: {goal}, place: {place}, experience: {exp}, health: {health}"),
            max_tokens: 4096,
        },
        PlanRequest {
            table: "bmi_advice",
            system: "You are a fitness and nutrition coach. Give 3-4 specific tips. Return ONLY a JSON array of strings.",
            prompt: format!("BMI: {bmi}, Goal: {goal}, Diet: {diet}, Place: {place}"),
            max_tokens: 1024,
        },
        PlanRequest {
            table: "sleep_advice",
            system: "You are a sleep coach. Give 3 specific tips. Return ONLY a JSON array of strings.",
            prompt: format!("Goal: {goal}, experience: {exp}. Give general sleep advice for recovery."),
            max_tokens: 1024,
        },
        PlanRequest {
            table: "injury_advice",
            system: "You are a physio therapist. Give general injury prevention advice. Return ONLY a JSON array of strings.",
            prompt: format!("Experience: {exp}, Place: {place}, Goal: {goal}. Give 3 tips."),
            max_tokens: 1024,
        },
        PlanRequest {
            table: "form_advice",
            system: "You are a strength coach. Give general exercise form advice. Return ONLY a JSON array of strings.",
            prompt: format!("Experience: {exp}, Place: {place}, Goal: {goal}. Give 3 tips."),
            max_tokens: 1024,
        },
    ];
    for request in requests {
        let table = request.table;
        let date = if table == "meal_plans" {
            meal_week()
        } else {
            today()
        };
        let normalize = |plan: Value| {
            if table == "meal_plans" {
                const WEEKDAYS: [&str; 7] = [
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                    "Sunday",
                ];
                return match plan {
                    Value::Array(days) => Value::Array(
                        days.into_iter()
                            .enumerate()
                            .map(|(index, day)| {
                                json!({
                                    "id": format!("plan-{date}-{index}"),
                                    "title": WEEKDAYS.get(index).copied().unwrap_or("Day"),
                                    "weekday": index,
                                    "budgetPerDay": budget,
                                    "diet": diet,
                                    "meals": day.get("meals"),
                                })
                            })
                            .collect(),
                    ),
                    other => other,
                };
            }
            plan
        };
        match ensure_plan(state, cf_sub, &date, request, normalize).await {
            Ok(true) => {}
            Ok(false) => tracing::warn!(table, "planner returned no usable result"),
            Err(error) => {
                tracing::warn!(table, code = ?error.as_database_error().and_then(|error| error.code()), "planner could not persist plan")
            }
        }
    }
}

/// Cron: iterate every user.
pub async fn run_batch(state: &AppState) {
    let rows = match sqlx::query_scalar::<_, String>("SELECT cf_access_sub FROM users")
        .fetch_all(&state.pool)
        .await
    {
        Ok(rows) => rows,
        Err(error) => {
            tracing::error!(%error, "planner: failed to list users");
            return;
        }
    };

    for cf_sub in rows {
        run_for_user(state, &cf_sub).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_fenced_tips_and_rejects_empty_or_invalid_plans() {
        let tips = parse_plan("```json\n[\"Set a consistent bedtime\"]\n```").unwrap();
        assert!(usable_plan("sleep_advice", &tips));
        assert!(!usable_plan("sleep_advice", &json!([])));
        assert!(!usable_plan("meal_plans", &json!([{"meals": []}])));
        assert!(!usable_plan(
            "meal_plans",
            &json!([{"meals": [{"name": "Meal", "items": "Rice", "kcal": "0", "protein": 5}]}])
        ));
    }

    #[test]
    fn weekly_meals_need_seven_distinct_complete_days() {
        let days: Vec<Value> = (0..7)
            .map(|day| {
                let meals: Vec<Value> = ["Breakfast", "Lunch", "Snack", "Dinner"]
                    .into_iter()
                    .map(|name| {
                        json!({
                            "name": name,
                            "items": format!("{name} option {day}"),
                            "kcal": 400,
                            "protein": 20
                        })
                    })
                    .collect();
                json!({ "meals": meals })
            })
            .collect();
        assert!(usable_plan("meal_plans", &Value::Array(days.clone())));
        assert!(!usable_plan(
            "meal_plans",
            &Value::Array(days[..6].to_vec())
        ));
        let mut repeated = days;
        repeated[1] = repeated[0].clone();
        assert!(!usable_plan("meal_plans", &Value::Array(repeated)));
    }
}
