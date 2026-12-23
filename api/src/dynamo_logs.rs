//! Daily log storage for the DynamoDB backend.

use serde_json::{json, Value};

use crate::db::now_text;
use crate::dynamo::{user_partition, DynamoRow, DynamoStore};
use crate::models::DailyLogRow;

fn logs_pk(user_id: &str) -> String {
    user_partition("daily_logs", user_id)
}

pub async fn find(
    store: &DynamoStore,
    user_id: &str,
    date: &str,
) -> Result<Option<(DailyLogRow, DynamoRow)>, String> {
    store
        .query(&logs_pk(user_id))
        .await?
        .into_iter()
        .find(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row.payload.get("date").and_then(Value::as_str) == Some(date)
        })
        .map(|row| {
            let log =
                serde_json::from_value(row.payload.clone()).map_err(|error| error.to_string())?;
            Ok((log, row))
        })
        .transpose()
}

pub(crate) fn blank_log(user_id: &str, date: &str) -> Value {
    let now = now_text();
    json!({
        "id": format!("{user_id}:{date}"),
        "user_id": user_id,
        "date": date,
        "water": 0,
        "sleep": 0,
        "steps": 0,
        "protein_g": 0,
        "workout_done": 0,
        "weight_kg": null,
        "created_at": now,
        "updated_at": now,
    })
}

pub async fn upsert_partial(
    store: &DynamoStore,
    user_id: &str,
    date: &str,
    body: &Value,
) -> Result<DailyLogRow, String> {
    for _ in 0..5 {
        let old = find(store, user_id, date).await?;
        let mut payload = old
            .as_ref()
            .map(|(_, row)| row.payload.clone())
            .unwrap_or_else(|| blank_log(user_id, date));
        for (input, column) in [("water", "water"), ("steps", "steps")] {
            if let Some(value) = body.get(input).and_then(Value::as_i64) {
                payload[column] = json!(value);
            }
        }
        for (input, column) in [("sleep", "sleep"), ("proteinG", "protein_g")] {
            if let Some(value) = body.get(input).and_then(Value::as_f64) {
                payload[column] = json!(value.round() as i64);
            }
        }
        if let Some(value) = body.get("workoutDone").and_then(Value::as_bool) {
            payload["workout_done"] = json!(i64::from(value));
        }
        if let Some(value) = body.get("weightKg").and_then(Value::as_f64) {
            payload["weight_kg"] = json!(value);
        }
        payload["updated_at"] = json!(now_text());
        let key = old
            .as_ref()
            .map(|(_, row)| row.key.clone())
            .unwrap_or_else(|| DynamoStore::key_for_id(payload["id"].as_str().unwrap_or_default()));
        if store
            .put(
                &logs_pk(user_id),
                &key,
                &payload,
                old.as_ref().map(|(_, row)| row.raw_payload.as_str()),
            )
            .await
            .is_ok()
        {
            return serde_json::from_value(payload).map_err(|error| error.to_string());
        }
    }
    Err("daily log update failed".into())
}

pub async fn sync_one(
    store: &DynamoStore,
    user_id: &str,
    date: &str,
    body: &Value,
) -> Result<bool, String> {
    for _ in 0..5 {
        let old = find(store, user_id, date).await?;
        if let Some((log, _)) = &old {
            if log.water != 0
                || log.sleep != 0
                || log.steps != 0
                || log.protein_g != 0
                || log.workout_done != 0
                || log.weight_kg.is_some()
            {
                return Ok(false);
            }
        }
        let mut payload = blank_log(user_id, date);
        if let Some((_, row)) = &old {
            payload["id"] = row.payload["id"].clone();
            payload["created_at"] = row.payload["created_at"].clone();
        }
        payload["water"] = json!(body.get("water").and_then(Value::as_i64).unwrap_or(0));
        payload["sleep"] = json!(body
            .get("sleep")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .round() as i64);
        payload["steps"] = json!(body.get("steps").and_then(Value::as_i64).unwrap_or(0));
        payload["protein_g"] = json!(body
            .get("proteinG")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .round() as i64);
        payload["workout_done"] = json!(i64::from(
            body.get("workoutDone")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        ));
        payload["weight_kg"] = json!(body.get("weightKg").and_then(Value::as_f64));
        let key = old
            .as_ref()
            .map(|(_, row)| row.key.clone())
            .unwrap_or_else(|| DynamoStore::key_for_id(payload["id"].as_str().unwrap_or_default()));
        if store
            .put(
                &logs_pk(user_id),
                &key,
                &payload,
                old.as_ref().map(|(_, row)| row.raw_payload.as_str()),
            )
            .await
            .is_ok()
        {
            return Ok(true);
        }
    }
    Err("daily log sync failed".into())
}

pub async fn range(
    store: &DynamoStore,
    user_id: &str,
    from: &str,
    to: &str,
) -> Result<Vec<DailyLogRow>, String> {
    let mut rows: Vec<DailyLogRow> = store
        .query(&logs_pk(user_id))
        .await?
        .into_iter()
        .filter(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                && row
                    .payload
                    .get("date")
                    .and_then(Value::as_str)
                    .is_some_and(|date| date >= from && date <= to)
        })
        .map(|row| serde_json::from_value(row.payload).map_err(|error| error.to_string()))
        .collect::<Result<_, _>>()?;
    rows.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(rows)
}
