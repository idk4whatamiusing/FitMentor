//! Daily planner.
//!
//! Runs hourly on an EventBridge schedule over all users, or on demand for
//! one user via `POST /v1/planner/generate` (x-api-key).
//!
//! Meal, workout, BMI-advice and sleep-advice plans come from deterministic
//! templates in [`crate::templates`]. Only the coach chat uses the self-hosted
//! inference service through [`call_ai`].

use chrono::{Datelike, Duration as ChronoDuration, Utc};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;

use crate::app::AppState;
use crate::dynamo::{table_partition, user_date_partition};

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
        .header("x-api-key", &state.config.ai_shared_secret)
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

#[derive(serde::Deserialize)]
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
    let store = &state.dynamo;
    let (user, _) = crate::dynamo_user::find_user(store, cf_sub).await.ok()??;
    let (profile, _) = crate::dynamo_user::find_profile(store, &user.id)
        .await
        .ok()??;
    serde_json::from_value(serde_json::to_value(profile).ok()?).ok()
}

async fn ensure_plan_dynamo(
    state: &AppState,
    user_id: &str,
    date: &str,
    table: &str,
    plan: &Value,
) -> Result<bool, String> {
    if !usable_plan(table, plan) {
        return Ok(false);
    }
    let store = &state.dynamo;
    let partition = user_date_partition(table, user_id, date);
    for _ in 0..4 {
        let old = store.query(&partition).await?.into_iter().find(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("date").and_then(Value::as_str) == Some(date)
        });
        if old
            .as_ref()
            .and_then(|row| row.payload.get("plan").and_then(Value::as_str))
            .and_then(parse_plan)
            .is_some_and(|value| usable_plan(table, &value))
        {
            return Ok(true);
        }
        let now = crate::db::now_text();
        let id = old
            .as_ref()
            .and_then(|row| row.payload.get("id").and_then(Value::as_str))
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{user_id}:{date}"));
        let created_at = old
            .as_ref()
            .and_then(|row| row.payload.get("created_at"))
            .cloned()
            .unwrap_or_else(|| json!(now));
        let payload = json!({
            "id": id,
            "user_id": user_id,
            "date": date,
            "plan": plan.to_string(),
            "created_at": created_at,
            "updated_at": now,
        });
        let key = old
            .as_ref()
            .map(|row| row.key.clone())
            .unwrap_or_else(|| crate::dynamo::DynamoStore::key_for_id(&id));
        if store
            .put(
                &partition,
                &key,
                &payload,
                old.as_ref().map(|row| row.raw_payload.as_str()),
            )
            .await
            .is_ok()
        {
            return Ok(true);
        }
    }
    Err("planner could not persist plan".into())
}

/// Generate the meal, workout, BMI, and sleep plans for one user.
pub async fn run_for_user(state: &AppState, cf_sub: &str) {
    let Some(profile) = profile_for(state, cf_sub).await else {
        return;
    };

    let diet = profile.diet.unwrap_or_else(|| "veg".into());
    let budget = profile.budget_per_day.unwrap_or(150);
    let goal = profile.goal.unwrap_or_else(|| "muscle_gain".into());
    let place = profile.place.unwrap_or_else(|| "gym".into());
    let experience = profile.experience.unwrap_or_else(|| "beginner".into());
    let days = profile.days_per_week.unwrap_or(4);
    let health: Vec<String> = profile
        .health_conditions
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    let bmi = match (profile.weight_kg, profile.height_cm) {
        (Some(weight), Some(height)) if height > 0 => {
            let meters = height as f64 / 100.0;
            (weight as f64 / (meters * meters) * 10.0).round() / 10.0
        }
        _ => 21.0,
    };

    let week_date = meal_week();
    let today_date = today();
    let meal_plan = crate::templates::meal_week(&week_date, &diet, budget, &health);
    let workout_plan = crate::templates::workout_plan(&goal, &place, &experience, days, &health);
    let bmi_plan = crate::templates::bmi_advice(bmi, &goal, &diet, &place, &health);
    let sleep_plan = crate::templates::sleep_advice(&goal, &experience, &health);

    let plans = [
        ("meal_plans", week_date.as_str(), &meal_plan),
        ("workout_plans", today_date.as_str(), &workout_plan),
        ("bmi_advice", today_date.as_str(), &bmi_plan),
        ("sleep_advice", today_date.as_str(), &sleep_plan),
    ];
    for (table, date, plan) in plans {
        match ensure_plan_dynamo(state, cf_sub, date, table, plan).await {
            Ok(true) => {}
            Ok(false) => tracing::warn!(table, "planner template was not usable"),
            Err(_) => tracing::warn!(table, "planner could not persist plan"),
        }
    }
}

/// Cron: iterate every user.
pub async fn run_batch(state: &AppState) {
    match state.dynamo.query(&table_partition("users")).await {
        Ok(users) => {
            for row in users {
                if let Some(subject) = row.payload.get("cf_access_sub").and_then(Value::as_str) {
                    run_for_user(state, subject).await;
                }
            }
        }
        Err(_) => tracing::error!("planner: failed to list users"),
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
