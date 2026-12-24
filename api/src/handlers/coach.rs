//! Coach sessions, messages, and chat.
//!
//! Messages live in `chat_messages` as rows for bounded cross-session recall.
//! `chat_sessions.messages` is still written as a
//! JSON mirror for older clients; reads prefer the rows and fall back to the
//! blob for sessions that predate the table.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::{user_partition, DynamoStore};
use crate::dynamo_coach;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::handlers::{planner, quota, vision};
use crate::memory;
use crate::models::ProfileRow;

fn json_resp(value: Value) -> Json<Value> {
    Json(value)
}

fn coach_error() -> ApiError {
    ApiError::Internal("coach storage failed".into())
}

async fn insert_messages(
    state: &AppState,
    session_id: &str,
    user_id: &str,
    items: &[(String, String)],
) -> Result<(), ApiError> {
    if items.is_empty() {
        return Ok(());
    }

    dynamo_coach::insert_messages(&state.dynamo, user_id, session_id, items)
        .await
        .map_err(|_| coach_error())
}

pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let rows = dynamo_coach::sessions(store, &auth_user.user_id)
        .await
        .map_err(|_| coach_error())?;
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let count = dynamo_coach::messages(store, &row.user_id, &row.id)
            .await
            .map_err(|_| coach_error())?
            .len();
        items.push(json!({
            "id": row.id,
            "title": row.title,
            "message_count": count,
            "created_at": row.created_at,
        }));
    }
    Ok(json_resp(Value::Array(items)))
}

pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("New Chat")
        .to_string();

    let id = dynamo_coach::create_session(&state.dynamo, &auth_user.user_id, &title)
        .await
        .map_err(|_| coach_error())?;
    Ok(json_resp(json!({ "id": id })))
}

pub async fn get(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let store = &state.dynamo;
    let (row, _) = dynamo_coach::session(store, &auth_user.user_id, &id)
        .await
        .map_err(|_| coach_error())?
        .ok_or(ApiError::NotFound)?;
    let messages = dynamo_coach::messages(store, &row.user_id, &row.id)
        .await
        .map_err(|_| coach_error())?;
    Ok(json_resp(json!({
        "id": row.id,
        "user_id": row.user_id,
        "title": row.title,
        "messages": messages,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    })))
}

pub async fn delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;

    let deleted = dynamo_coach::delete_session(&state.dynamo, &auth_user.user_id, &id)
        .await
        .map_err(|_| coach_error())?;
    if !deleted {
        return Err(ApiError::NotFound);
    }
    Ok(json_resp(json!({ "ok": true })))
}

/// PATCH /v1/coach/sessions/:id — replaces the GraphQL `updateCoachSessionTitle`.
pub async fn rename(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let title = body
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let clean: String = title.chars().take(40).collect();
    if clean.is_empty() {
        return Err(ApiError::BadRequest("Title cannot be empty".into()));
    }

    let store = &state.dynamo;
    let row = dynamo_coach::update_session(store, &auth_user.user_id, &id, Some(&clean), None)
        .await
        .map_err(|_| coach_error())?
        .ok_or(ApiError::NotFound)?;
    let messages = dynamo_coach::messages(store, &row.user_id, &row.id)
        .await
        .map_err(|_| coach_error())?;
    Ok(json_resp(json!({
        "id": row.id,
        "user_id": row.user_id,
        "title": row.title,
        "messages": messages,
    })))
}

/// POST /v1/coach/context — memory block for the web path, which builds its
/// own prompt in the Pages worker.
pub async fn context(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let session_id = body.get("session_id").and_then(Value::as_str).unwrap_or("");
    let message = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();

    if message.is_empty() {
        return Ok(json_resp(json!({ "context": "" })));
    }

    let recall = memory::load(&state, &auth_user.user_id, session_id, message).await;

    Ok(json_resp(json!({ "context": memory::render(&recall) })))
}

/// POST /v1/coach/log — web path: the reply was generated by the Pages worker.
pub async fn log(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let reply = body.get("reply").and_then(Value::as_str).unwrap_or("");
    let user_message = body
        .get("user_message")
        .and_then(Value::as_str)
        .unwrap_or("");
    let session_id = body
        .get("session_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if session_id.is_empty() {
        return Ok(json_resp(json!({ "ok": true })));
    }

    let store = &state.dynamo;
    let owned: Option<String> = dynamo_coach::session(store, &auth_user.user_id, &session_id)
        .await
        .map_err(|_| coach_error())?
        .map(|(row, _)| row.id);
    if owned.is_none() {
        return Err(ApiError::NotFound);
    }

    let last = dynamo_coach::messages(store, &auth_user.user_id, &session_id)
        .await
        .map_err(|_| coach_error())?
        .last()
        .map(|item| {
            (
                item["role"].as_str().unwrap_or("").to_string(),
                item["content"].as_str().unwrap_or("").to_string(),
            )
        });

    // Retries resend the same pair; don't duplicate either half.
    let already_stored = last
        .as_ref()
        .map(|(role, content)| role == "assistant" && content == reply)
        .unwrap_or(false);
    let user_already_stored = last
        .as_ref()
        .map(|(role, content)| role == "user" && content == user_message)
        .unwrap_or(false);

    if !already_stored {
        let mut items: Vec<(String, String)> = Vec::new();
        if !user_message.is_empty() && !user_already_stored {
            items.push(("user".to_string(), user_message.to_string()));
        }
        if !reply.is_empty() {
            items.push(("assistant".to_string(), reply.to_string()));
        }

        if !items.is_empty() {
            insert_messages(&state, &session_id, &auth_user.user_id, &items).await?;
        }

        let mut messages: Vec<Value> = body
            .get("messages")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if !reply.is_empty() {
            messages.push(json!({ "role": "assistant", "content": reply }));
        }
        let encoded = serde_json::to_string(&messages).unwrap_or_else(|_| "[]".into());
        let _ = dynamo_coach::update_session(
            store,
            &auth_user.user_id,
            &session_id,
            None,
            Some(&encoded),
        )
        .await;
    }

    Ok(json_resp(json!({ "ok": true })))
}

fn chat_system_prompt(profile: Option<&ProfileRow>) -> String {
    let mut system = String::from(
        "You are FitMentor, a concise fitness coach for Indian beginners.\n\
         Rules: reply in at most 120 words using short bullets or short paragraphs; simple words; only suggest exercises and meals that fit the user's stated time, equipment, place and diet in this conversation; affordable Indian foods (dal, eggs, paneer, soya, milk, chicken, rice, roti); INR/kg/cm; no extreme diets or unsafe lifts; advise a doctor for medical issues; don't push supplements; end with one next step for today.\n",
    );
    if let Some(profile) = profile {
        system.push_str(&format!(
            "User: name={}, age={:?}, gender={}, height={:?}cm, weight={:?}kg, goal={}, experience={}, place={}, days={}/week, diet={}, budget=INR{:?}/day, health={}.\n",
            profile.name.as_deref().unwrap_or("Friend"),
            profile.age,
            profile.gender.as_deref().unwrap_or("unknown"),
            profile.height_cm,
            profile.weight_kg,
            profile.goal.as_deref().unwrap_or("general"),
            profile.experience.as_deref().unwrap_or("beginner"),
            profile.place.as_deref().unwrap_or("gym"),
            profile.days_per_week.unwrap_or(4),
            profile.diet.as_deref().unwrap_or("veg"),
            profile.budget_per_day.unwrap_or(150),
            profile.health_conditions.as_deref().unwrap_or("[]"),
        ));
    }
    system
}

/// Keep the whole prompt comfortably inside the inference service's
/// 2,048-token context alongside the system/memory block and max_tokens=320.
const PROMPT_MAX_CHARS: usize = 2_300;

fn chat_prompt_budget(messages: &[Value], message: &str, prompt_max_chars: usize) -> String {
    let header = "Conversation so far:\n";
    let tail = format!("user: {message}\nassistant:");
    let fixed = header.chars().count() + tail.chars().count();
    let budget = prompt_max_chars.saturating_sub(fixed);
    let mut selected: Vec<String> = Vec::new();
    let mut used = 0usize;

    for item in messages.iter().rev() {
        let role = item.get("role").and_then(Value::as_str).unwrap_or("user");
        let content = item.get("content").and_then(Value::as_str).unwrap_or("");
        let line = format!("{role}: {content}\n");
        let length = line.chars().count();
        if used + length > budget {
            break;
        }
        used += length;
        selected.push(line);
        if used >= budget {
            break;
        }
    }
    selected.reverse();

    let mut prompt = String::with_capacity(prompt_max_chars.min(fixed + used + 64));
    prompt.push_str(header);
    for line in selected {
        prompt.push_str(&line);
    }
    prompt.push_str(&tail);
    prompt
}

/// POST /v1/coach/chat — mobile chat turn (quota + self-hosted inference + memory).
pub async fn chat(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let session_id = body.get("session_id").and_then(Value::as_str).unwrap_or("");
    let message = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let attachments = vision::attachments_from_value(
        body.get("attachments").unwrap_or(&Value::Array(Vec::new())),
    )?;
    if session_id.is_empty() || (message.is_empty() && attachments.is_empty()) {
        return Err(ApiError::BadRequest("missing session_id or message".into()));
    }
    if message.chars().count() > 2000 {
        return Err(ApiError::BadRequest("message is too long".into()));
    }

    let store: &DynamoStore = &state.dynamo;
    let (row, _) = dynamo_coach::session(store, &auth_user.user_id, session_id)
        .await
        .map_err(|_| coach_error())?
        .ok_or(ApiError::NotFound)?;

    // Extract attachment content (vision descriptions, transcripts, PDF
    // text) before quota is consumed; the text model then reasons over it.
    let context = if attachments.is_empty() {
        None
    } else {
        let describe_prompt = if message.is_empty() {
            "Describe this attached media in detail.".to_string()
        } else {
            format!("The user asks: {message}\nDescribe the attached image(s) in detail relevant to the question.")
        };
        match vision::attachment_context(
            &state,
            &auth_user.user_id,
            &attachments,
            message,
            &describe_prompt,
        )
        .await
        {
            Ok(context) => Some(context),
            Err(error) => {
                let keys: Vec<String> = attachments.iter().map(|a| a.key.clone()).collect();
                vision::delete_ai_keys(&state, &keys).await;
                return Err(error);
            }
        }
    };

    let messages = dynamo_coach::messages(store, &row.user_id, session_id)
        .await
        .unwrap_or_default();

    let user_id = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| coach_error())?
        .map(|(user, _)| user.id)
        .ok_or(ApiError::Unauthorized)?;
    let mut subscriptions: Vec<_> = store
        .query(&user_partition("subscriptions", &user_id))
        .await
        .map_err(|_| coach_error())?
        .into_iter()
        .filter(|row| {
            row.payload["user_id"].as_str() == Some(&user_id)
                && matches!(row.payload["status"].as_str(), Some("active" | "past_due"))
        })
        .collect();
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

    let quota = quota::check_and_consume_dynamo(store, &auth_user.user_id, &tier)
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    if !quota.allowed {
        if let Some(context) = &context {
            vision::delete_ai_keys(&state, &context.keys).await;
        }
        return Err(ApiError::BadRequest(format!(
            "Daily AI limit reached ({} / {}).",
            quota.used, quota.limit
        )));
    }

    let profile = dynamo_user::find_profile(store, &user_id)
        .await
        .map_err(|_| coach_error())?
        .map(|(row, _)| row);

    let recall = memory::load(&state, &auth_user.user_id, session_id, message).await;

    let system = format!(
        "{}{}",
        chat_system_prompt(profile.as_ref()),
        memory::render(&recall)
    );
    let recent = memory::recent_messages(&messages);
    let effective_message = match &context {
        Some(context) if !context.text.is_empty() => {
            let mut text = if message.is_empty() {
                "Please look at the attached file.".to_string()
            } else {
                message.to_string()
            };
            text.push_str("\n\n[Attachment content]\n");
            text.push_str(&context.text);
            text
        }
        _ => message.to_string(),
    };
    let prompt_budget = if context.is_some() {
        1100
    } else {
        PROMPT_MAX_CHARS
    };
    let prompt = chat_prompt_budget(&recent, &effective_message, prompt_budget);
    let reply = planner::call_ai(&state, &system, &prompt, 320).await;
    if let Some(context) = &context {
        vision::delete_ai_keys(&state, &context.keys).await;
    }
    let Some(reply) = reply else {
        return Err(ApiError::Internal(
            "AI is unavailable right now. Please try again.".into(),
        ));
    };

    let stored_message = if message.is_empty() {
        "[sent an attachment]".to_string()
    } else {
        message.to_string()
    };
    let items = vec![
        ("user".to_string(), stored_message.clone()),
        ("assistant".to_string(), reply.clone()),
    ];
    insert_messages(&state, session_id, &auth_user.user_id, &items).await?;

    // JSON mirror for clients that still read chat_sessions.messages.
    let mut mirrored = messages;
    mirrored.push(json!({ "role": "user", "content": stored_message }));
    mirrored.push(json!({ "role": "assistant", "content": reply }));
    let encoded = serde_json::to_string(&mirrored)
        .map_err(|error| ApiError::Internal(format!("Could not save chat: {error}")))?;
    let title = if row.title == "New Chat" {
        let from_message: String = message.chars().take(40).collect();
        if from_message.is_empty() {
            "Attachment".to_string()
        } else {
            from_message
        }
    } else {
        row.title.clone()
    };

    dynamo_coach::update_session(
        store,
        &auth_user.user_id,
        session_id,
        Some(&title),
        Some(&encoded),
    )
    .await
    .map_err(|_| coach_error())?
    .ok_or(ApiError::NotFound)?;

    Ok(Json(json!({
        "reply": reply,
        "used": quota.used,
        "limit": quota.limit,
    })))
}

#[cfg(test)]
mod tests {
    use super::chat_system_prompt;

    #[test]
    fn system_prompt_keeps_answers_short_and_respects_constraints() {
        let prompt = chat_system_prompt(None);
        assert!(prompt.contains("at most 120 words"));
        assert!(prompt.contains("stated time, equipment, place and diet"));
    }
}
