//! Coach sessions, messages, and chat.
//!
//! Messages live in `chat_messages` as rows for bounded cross-session recall.
//! `chat_sessions.messages` is still written as a
//! JSON mirror for older clients; reads prefer the rows and fall back to the
//! blob for sessions that predate the table.

use std::pin::Pin;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::Json;
use bytes::Bytes as ByteBytes;
use futures_util::{Stream, StreamExt};
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::dynamo::DynamoStore;
use crate::dynamo_coach;
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};
use crate::handlers::{admin, planner, quota, vision};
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
pub async fn chat(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response<axum::body::Body>, ApiError> {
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
    let stream = body.get("stream").and_then(Value::as_bool).unwrap_or(false);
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

    // Attachments run heavy vision/audio analysis before quota — Pro+ only,
    // so posture/form photos can't bypass the tier gates via chat.
    if !attachments.is_empty() {
        let attach_tier = quota::tier_for_user(store, &auth_user.user_id).await?;
        if quota::tier_rank(&attach_tier) < quota::tier_rank("premium") {
            quota::bump_analytics_day(store, "gate_block:coach_attach").await;
            let keys: Vec<String> = attachments.iter().map(|a| a.key.clone()).collect();
            vision::delete_ai_keys(&state, &keys).await;
            return Err(ApiError::BadRequest(
                "Photo attachments are a Pro feature — upgrade to unlock it.".into(),
            ));
        }
    }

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

    admin::ensure_not_banned(store, &auth_user.user_id).await?;
    if let Some(reason) =
        crate::handlers::auth_api::email_verification_block(store, &auth_user.user_id).await
    {
        return Err(ApiError::BadRequest(reason));
    }
    if admin::flags_value(store)
        .await
        .get("coachEnabled")
        .and_then(serde_json::Value::as_bool)
        == Some(false)
    {
        return Err(ApiError::BadRequest(
            "The AI coach is temporarily unavailable".into(),
        ));
    }
    let (user_id, tier) = quota::user_and_tier(store, &auth_user.user_id).await?;

    let quota = quota::check_and_consume_dynamo(store, &auth_user.user_id, &tier, "chat")
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    if !quota.allowed {
        if let Some(context) = &context {
            vision::delete_ai_keys(&state, &context.keys).await;
        }
        return Err(ApiError::BadRequest(quota::quota_error_message(&quota)));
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
            if attachments.iter().any(|a| a.kind == "audio") {
                text.push_str(
                    "\nIf the user asks you to transcribe the voice note, output the transcript exactly as written in the attachment content above before anything else.",
                );
            }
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

    // A literal "transcribe" request is answered with the ASR transcript
    // verbatim instead of asking the coach model to paraphrase it.
    let direct_reply = if message.to_ascii_lowercase().contains("transcrib") {
        context
            .as_ref()
            .map(|c| c.transcript.trim().to_string())
            .filter(|t| !t.is_empty())
    } else {
        None
    };

    let stored_message = if message.is_empty() {
        let mut labels: Vec<&str> = Vec::new();
        for attachment in &attachments {
            let label = match attachment.kind.as_str() {
                "audio" => "Voice note",
                "image" => "Photo",
                "pdf" => "PDF",
                _ => "Attachment",
            };
            if !labels.contains(&label) {
                labels.push(label);
            }
        }
        if labels.len() == 1 {
            labels[0].to_string()
        } else if labels.len() == 2 {
            format!("{} + {}", labels[0], labels[1])
        } else if labels.is_empty() {
            "[sent an attachment]".to_string()
        } else {
            format!("{} attachments", attachments.len())
        }
    } else {
        message.to_string()
    };
    let title = if row.title == "New Chat" {
        let from_message: String = message.chars().take(40).collect();
        if from_message.is_empty() {
            stored_message.clone()
        } else {
            from_message
        }
    } else {
        row.title.clone()
    };

    if stream {
        if let Some(reply_text) = &direct_reply {
            insert_messages(
                &state,
                session_id,
                &auth_user.user_id,
                &[("user".to_string(), stored_message.clone())],
            )
            .await?;
            if let Some(context) = &context {
                vision::delete_ai_keys(&state, &context.keys).await;
            }
            persist_streamed_reply(
                &state,
                session_id,
                &auth_user.user_id,
                &messages,
                &stored_message,
                &title,
                reply_text,
            )
            .await;
            let events = vec![
                Ok::<ByteBytes, std::io::Error>(ByteBytes::from(format!(
                    "data: {}\n\n",
                    json!({ "delta": reply_text })
                ))),
                Ok(ByteBytes::from(format!(
                    "data: {}\n\n",
                    json!({ "done": true, "used": quota.used, "limit": quota.limit, "windows": quota.windows, "resetAt": quota.reset_at })
                ))),
            ];
            let mut response = Response::new(axum::body::Body::from_stream(
                futures_util::stream::iter(events),
            ));
            response
                .headers_mut()
                .insert(header::CONTENT_TYPE, "text/event-stream".parse().unwrap());
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, "no-cache".parse().unwrap());
            return Ok(response);
        }
        // Open the upstream stream first: if the worker cannot stream
        // (e.g. an older adapter answering buffered JSON), fail before
        // persisting anything so clients can safely fall back to buffered.
        let Some(upstream) =
            planner::call_ai_stream(&state, &system, &prompt, 320, Duration::from_secs(300)).await
        else {
            if let Some(context) = &context {
                vision::delete_ai_keys(&state, &context.keys).await;
            }
            return Err(ApiError::Internal(
                "AI is unavailable right now. Please try again.".into(),
            ));
        };
        // Persist the user turn up front so the conversation survives a
        // disconnected stream; the assistant turn is saved on completion
        // inside the stream state machine below.
        insert_messages(
            &state,
            session_id,
            &auth_user.user_id,
            &[("user".to_string(), stored_message.clone())],
        )
        .await?;
        let mut mirrored_early = messages.clone();
        mirrored_early.push(json!({ "role": "user", "content": stored_message }));
        if let Ok(encoded_early) = serde_json::to_string(&mirrored_early) {
            let _ = dynamo_coach::update_session(
                store,
                &auth_user.user_id,
                session_id,
                Some(&title),
                Some(&encoded_early),
            )
            .await;
        }
        if let Some(context) = &context {
            vision::delete_ai_keys(&state, &context.keys).await;
        }
        let stream_state = CoachStreamState {
            inner: Box::pin(upstream.bytes_stream()),
            buffer: String::new(),
            full: String::new(),
            pending_done: false,
            finished: false,
            state: state.clone(),
            session_id: session_id.to_string(),
            auth_user_id: auth_user.user_id.clone(),
            base_messages: messages.clone(),
            stored_message,
            title,
            used: quota.used,
            limit: quota.limit,
            windows: quota.windows.clone(),
        };
        let stream = futures_util::stream::unfold(stream_state, coach_stream_step);
        let mut response = Response::new(axum::body::Body::from_stream(stream));
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, "text/event-stream".parse().unwrap());
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, "no-cache".parse().unwrap());
        return Ok(response);
    }

    let reply = match direct_reply {
        Some(text) => Some(text),
        None => planner::call_ai(&state, &system, &prompt, 320).await,
    };
    if let Some(context) = &context {
        vision::delete_ai_keys(&state, &context.keys).await;
    }
    let Some(reply) = reply else {
        return Err(ApiError::Internal(
            "AI is unavailable right now. Please try again.".into(),
        ));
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
        "windows": quota.windows,
        "resetAt": quota.reset_at,
    }))
    .into_response())
}

/// Pull complete `data:` delta lines out of the upstream SSE buffer,
/// leaving any partial trailing line for the next chunk.
fn drain_sse_deltas(buffer: &mut String) -> Vec<String> {
    let mut out = Vec::new();
    while let Some(pos) = buffer.find('\n') {
        let line: String = buffer.drain(..=pos).collect();
        let line = line.trim();
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        let data = data.trim();
        if data == "[DONE]" {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(data) {
            if let Some(text) = value
                .pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
            {
                out.push(text.to_string());
            }
        }
    }
    out
}

struct CoachStreamState {
    inner: Pin<Box<dyn Stream<Item = Result<ByteBytes, reqwest::Error>> + Send>>,
    buffer: String,
    full: String,
    pending_done: bool,
    finished: bool,
    state: AppState,
    session_id: String,
    auth_user_id: String,
    base_messages: Vec<Value>,
    stored_message: String,
    title: String,
    used: i64,
    limit: i64,
    windows: Vec<quota::WindowUsage>,
}

impl CoachStreamState {
    fn event_bytes(value: &Value) -> ByteBytes {
        ByteBytes::from(format!("data: {value}\n\n"))
    }
}

async fn persist_streamed_reply(
    state: &AppState,
    session_id: &str,
    auth_user_id: &str,
    base_messages: &[Value],
    stored_message: &str,
    title: &str,
    reply: &str,
) {
    let items = vec![("assistant".to_string(), reply.to_string())];
    if insert_messages(state, session_id, auth_user_id, &items)
        .await
        .is_err()
    {
        tracing::error!("streamed coach reply could not be saved");
        return;
    }
    let mut mirrored = base_messages.to_vec();
    mirrored.push(json!({ "role": "user", "content": stored_message }));
    mirrored.push(json!({ "role": "assistant", "content": reply }));
    if let Ok(encoded) = serde_json::to_string(&mirrored) {
        let _ = dynamo_coach::update_session(
            &state.dynamo,
            auth_user_id,
            session_id,
            Some(title),
            Some(&encoded),
        )
        .await;
    }
}

async fn coach_stream_step(
    mut st: CoachStreamState,
) -> Option<(Result<ByteBytes, std::io::Error>, CoachStreamState)> {
    if st.finished {
        return None;
    }
    if st.pending_done {
        st.pending_done = false;
        st.finished = true;
        persist_streamed_reply(
            &st.state,
            &st.session_id,
            &st.auth_user_id,
            &st.base_messages,
            &st.stored_message,
            &st.title,
            &st.full,
        )
        .await;
        let event =
            json!({ "done": true, "used": st.used, "limit": st.limit, "windows": st.windows });
        return Some((Ok(CoachStreamState::event_bytes(&event)), st));
    }
    loop {
        match st.inner.next().await {
            Some(Ok(bytes)) => {
                st.buffer.push_str(&String::from_utf8_lossy(&bytes));
                let saw_done = st.buffer.contains("[DONE]");
                let deltas = drain_sse_deltas(&mut st.buffer);
                let text: String = deltas.concat();
                st.full.push_str(&text);
                if saw_done {
                    if text.is_empty() {
                        st.finished = true;
                        persist_streamed_reply(
                            &st.state,
                            &st.session_id,
                            &st.auth_user_id,
                            &st.base_messages,
                            &st.stored_message,
                            &st.title,
                            &st.full,
                        )
                        .await;
                        let event = json!({ "done": true, "used": st.used, "limit": st.limit, "windows": st.windows });
                        return Some((Ok(CoachStreamState::event_bytes(&event)), st));
                    }
                    st.pending_done = true;
                }
                if !text.is_empty() {
                    let event = json!({ "delta": text });
                    return Some((Ok(CoachStreamState::event_bytes(&event)), st));
                }
                if saw_done {
                    // Handled above via pending_done/empty branch; keep pulling
                    // would block, so fall through to the pending path.
                    st.finished = true;
                    persist_streamed_reply(
                        &st.state,
                        &st.session_id,
                        &st.auth_user_id,
                        &st.base_messages,
                        &st.stored_message,
                        &st.title,
                        &st.full,
                    )
                    .await;
                    let event = json!({ "done": true, "used": st.used, "limit": st.limit, "windows": st.windows });
                    return Some((Ok(CoachStreamState::event_bytes(&event)), st));
                }
                // Partial chunk with no complete line yet: pull the next one.
            }
            Some(Err(_)) | None => {
                st.finished = true;
                let event = json!({ "error": "AI is unavailable right now. Please try again." });
                return Some((Ok(CoachStreamState::event_bytes(&event)), st));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{chat_system_prompt, drain_sse_deltas};

    #[test]
    fn system_prompt_keeps_answers_short_and_respects_constraints() {
        let prompt = chat_system_prompt(None);
        assert!(prompt.contains("at most 120 words"));
        assert!(prompt.contains("stated time, equipment, place and diet"));
    }

    #[test]
    fn drain_sse_deltas_handles_partial_lines() {
        let mut buffer =
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"lo".to_string();
        assert_eq!(drain_sse_deltas(&mut buffer), vec!["Hel".to_string()]);
        assert!(buffer.contains("lo"));
        buffer.push_str("\"}}]}\n\ndata: [DONE]\n\n");
        assert_eq!(drain_sse_deltas(&mut buffer), vec!["lo".to_string()]);
        assert!(drain_sse_deltas(&mut buffer).is_empty());
    }
}
