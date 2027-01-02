//! Multimodal AI attachments: transient uploads, vision review, and the
//! shared attachment resolution used by coach chat.
//!
//! Flow: the client requests a presigned PUT (`request_upload`), uploads the
//! file straight to the private S3 bucket, then references the returned key.
//! Keys are scoped to the owning user, presigned GET URLs are handed to the
//! self-hosted omni inference service, and the objects are deleted after
//! processing. PDFs never reach the model as bytes — their text is extracted
//! in [`crate::pdf_text`] and only a bounded excerpt enters the prompt.

use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::error::{ApiError, ApiResult};
use crate::handlers::{admin, planner, quota};
use crate::media::{self, MediaStore};
use crate::pdf_text;

const DISCLAIMER: &str = "AI output can be wrong. Check the original photo, document or prescription yourself. FitMentor does not provide diagnosis or medical clearance.";
const MAX_ATTACHMENTS: usize = 4;
const PDF_EXCERPT_CHARS: usize = 1500;

/// One attached file as sent by clients: a declared kind plus the S3 object
/// key returned by [`request_upload`].
#[derive(Debug, Clone)]
pub struct AttachmentInput {
    pub kind: String,
    pub key: String,
}

pub fn attachments_from_value(value: &Value) -> Result<Vec<AttachmentInput>, ApiError> {
    let Some(items) = value.as_array() else {
        return Err(ApiError::BadRequest("attachments must be an array".into()));
    };
    if items.len() > MAX_ATTACHMENTS {
        return Err(ApiError::BadRequest("too many attachments".into()));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let kind = item
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let key = item
            .get("key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !matches!(kind.as_str(), "image" | "audio" | "pdf") || key.is_empty() || key.len() > 300
        {
            return Err(ApiError::BadRequest("invalid attachment".into()));
        }
        out.push(AttachmentInput { kind, key });
    }
    Ok(out)
}

fn kind_for_key(key: &str) -> Option<&'static str> {
    let ext = key.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "heic" | "heif" => Some("image"),
        "wav" | "mp3" | "ogg" | "weba" | "m4a" => Some("audio"),
        "pdf" => Some("pdf"),
        _ => None,
    }
}

/// Attachments resolved for one model call: presigned media URLs split by
/// kind, plus extracted PDF text (already excerpted).
pub struct ResolvedAttachments {
    pub image_urls: Vec<String>,
    pub audio_urls: Vec<String>,
    pub pdf_excerpt: String,
    pub keys: Vec<String>,
}

pub async fn resolve_attachments(
    state: &AppState,
    user_id: &str,
    attachments: &[AttachmentInput],
    query: &str,
) -> Result<ResolvedAttachments, ApiError> {
    let store = MediaStore::from_config(&state.config).ok_or_else(|| {
        ApiError::ServiceUnavailable("AI media uploads are not configured".into())
    })?;
    let mut image_urls = Vec::new();
    let mut audio_urls = Vec::new();
    let mut excerpts = Vec::new();
    let mut keys = Vec::with_capacity(attachments.len());
    for attachment in attachments {
        if !media::ai_key_belongs_to(&attachment.key, user_id) {
            return Err(ApiError::BadRequest("invalid media key".into()));
        }
        let ext_kind = kind_for_key(&attachment.key)
            .ok_or_else(|| ApiError::BadRequest("unsupported media type".into()))?;
        if ext_kind != attachment.kind {
            return Err(ApiError::BadRequest("media kind mismatch".into()));
        }
        // Verify the actual stored size, not the client-declared one from
        // presign time, before handing the object to inference.
        let max_bytes = match attachment.kind.as_str() {
            "image" => media::MAX_IMAGE_BYTES as u64,
            "audio" => media::MAX_AUDIO_BYTES as u64,
            _ => media::MAX_PDF_BYTES as u64,
        };
        match store.object_size(&attachment.key).await {
            Some(size) if size <= max_bytes => {}
            Some(_) => return Err(ApiError::BadRequest("uploaded file is too large".into())),
            None => return Err(ApiError::BadRequest("could not read uploaded media".into())),
        }
        keys.push(attachment.key.clone());
        if attachment.kind == "pdf" {
            let bytes = store
                .download_object(&attachment.key, media::MAX_PDF_BYTES as usize)
                .await
                .map_err(|_| ApiError::BadRequest("could not read uploaded PDF".into()))?;
            let text = pdf_text::extract_text_capped(&bytes).map_err(ApiError::BadRequest)?;
            if text.trim().is_empty() {
                return Err(ApiError::BadRequest(
                    "PDF has no readable text layer; upload photos of its pages instead".into(),
                ));
            }
            excerpts.push(pdf_text::excerpt_for_query(&text, query, PDF_EXCERPT_CHARS));
        } else if attachment.kind == "image" {
            image_urls.push(store.presign_get(&attachment.key, 900));
        } else {
            audio_urls.push(store.presign_get(&attachment.key, 900));
        }
    }
    Ok(ResolvedAttachments {
        image_urls,
        audio_urls,
        pdf_excerpt: excerpts.join("\n\n"),
        keys,
    })
}

/// Best-effort deletion of transient AI uploads after processing.
pub async fn delete_ai_keys(state: &AppState, keys: &[String]) {
    if let Some(store) = MediaStore::from_config(&state.config) {
        for key in keys {
            let _ = store.delete_object(key).await;
        }
    }
}

/// Text extracted from attachments (vision descriptions, ASR transcripts,
/// PDF excerpts) ready to enter a text-model prompt.
pub struct AttachmentContext {
    pub text: String,
    pub transcript: String,
    pub keys: Vec<String>,
}

/// Which worker handles an extracted-media call: the main inference Lambda
/// when it runs the multimodal model (`AI_MAIN_MULTIMODAL`), otherwise the
/// dedicated vision/ASR Lambda for that modality.
fn media_worker_url<'a>(state: &'a AppState, dedicated: &'a str) -> &'a str {
    if state.config.ai_main_multimodal {
        &state.config.ai_worker_url
    } else {
        dedicated
    }
}

async fn describe_images(
    state: &AppState,
    image_urls: &[String],
    prompt: &str,
) -> Result<Vec<String>, ApiError> {
    if image_urls.is_empty() {
        return Ok(Vec::new());
    }
    let base = media_worker_url(state, &state.config.ai_vision_url).trim();
    if base.is_empty() {
        return Err(ApiError::ServiceUnavailable(
            "Image analysis is unavailable.".into(),
        ));
    }
    let mut out = Vec::with_capacity(image_urls.len());
    for (index, url) in image_urls.iter().enumerate() {
        let media = vec![json!({ "kind": "image", "url": url })];
        let reply = planner::call_ai_media_at(
            state,
            base,
            "You describe images for a fitness app. Be factual and specific about visible foods, portions, text, posture or objects. Do not estimate calories and do not give medical advice.",
            prompt,
            512,
            &media,
            Duration::from_secs(300),
        )
        .await
        .ok_or_else(|| {
            ApiError::ServiceUnavailable("Image analysis is unavailable right now. Please try again.".into())
        })?;
        let reply = reply.trim();
        if reply.is_empty() {
            return Err(ApiError::ServiceUnavailable(
                "Image analysis returned nothing. Please try another photo.".into(),
            ));
        }
        out.push(format!("[Image {}] {}", index + 1, truncated(reply, 800)));
    }
    Ok(out)
}

async fn transcribe_audios(
    state: &AppState,
    audio_urls: &[String],
) -> Result<Vec<String>, ApiError> {
    if audio_urls.is_empty() {
        return Ok(Vec::new());
    }
    let base = media_worker_url(state, &state.config.ai_asr_url).trim();
    if base.is_empty() {
        return Err(ApiError::ServiceUnavailable(
            "Voice transcription is unavailable.".into(),
        ));
    }
    let mut out = Vec::with_capacity(audio_urls.len());
    for (index, url) in audio_urls.iter().enumerate() {
        let media = vec![json!({ "kind": "audio", "url": url })];
        let reply = planner::call_ai_media_at(
            state,
            base,
            "Transcribe the audio exactly as spoken. Reply with only the transcript, no commentary.",
            "Transcribe this audio.",
            512,
            &media,
            Duration::from_secs(300),
        )
        .await
        .ok_or_else(|| {
            ApiError::ServiceUnavailable("Voice transcription is unavailable right now. Please try again.".into())
        })?;
        let reply = reply.trim();
        if reply.is_empty() {
            return Err(ApiError::ServiceUnavailable(
                "Voice transcription returned nothing. Please try another recording.".into(),
            ));
        }
        out.push(format!(
            "[Audio {} transcript] {}",
            index + 1,
            truncated(reply, 1500)
        ));
    }
    Ok(out)
}

/// Resolve attachments and extract their content as prompt text: images via
/// the vision worker, audio via the ASR worker, PDFs via text extraction.
/// The text model then reasons over the extracted content — it never
/// receives media it cannot see, so it cannot fabricate from missing inputs.
pub async fn attachment_context(
    state: &AppState,
    user_id: &str,
    attachments: &[AttachmentInput],
    query: &str,
    describe_prompt: &str,
) -> Result<AttachmentContext, ApiError> {
    let resolved = resolve_attachments(state, user_id, attachments, query).await?;
    let mut sections = describe_images(state, &resolved.image_urls, describe_prompt).await?;
    let audio_sections = transcribe_audios(state, &resolved.audio_urls).await?;
    sections.extend(audio_sections.iter().cloned());
    if !resolved.pdf_excerpt.is_empty() {
        sections.push(format!("[PDF excerpt]\n{}", resolved.pdf_excerpt));
    }
    let text = truncated(&sections.join("\n\n"), 6000);
    let transcript = audio_sections
        .iter()
        .map(|section| {
            section
                .split_once("] ")
                .map(|(_, rest)| rest)
                .unwrap_or(section.as_str())
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(AttachmentContext {
        text,
        transcript,
        keys: resolved.keys,
    })
}

async fn user_tier(state: &AppState, auth_user_id: &str) -> Result<String, ApiError> {
    quota::tier_for_user(&state.dynamo, auth_user_id).await
}

/// POST /v1/ai/uploads — issue a presigned PUT URL for a transient AI file.
pub async fn request_upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let content_type = body
        .get("content_type")
        .or_else(|| body.get("contentType"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let size = body.get("size").and_then(Value::as_i64).unwrap_or(0);
    let duration = body.get("duration").and_then(Value::as_i64);
    media::validate_upload("", &content_type, size, duration).map_err(ApiError::BadRequest)?;

    let store = MediaStore::from_config(&state.config).ok_or_else(|| {
        ApiError::ServiceUnavailable("AI media uploads are not configured".into())
    })?;
    let key = media::ai_object_key(&auth_user.user_id, &content_type);
    Ok(Json(json!({
        "uploadUrl": store.presign_put(&key, &content_type, media::PUT_TTL_SECONDS),
        "key": key,
        "kind": media::kind_for(&content_type),
        "expiresIn": media::PUT_TTL_SECONDS,
        "headers": { "Content-Type": content_type },
    })))
}

/// DELETE /v1/ai/uploads — delete one transient AI upload owned by the caller.
pub async fn delete_upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let key = body.get("key").and_then(Value::as_str).unwrap_or("").trim();
    if !media::ai_key_belongs_to(key, &auth_user.user_id) {
        return Err(ApiError::BadRequest("invalid media key".into()));
    }
    let store = MediaStore::from_config(&state.config).ok_or_else(|| {
        ApiError::ServiceUnavailable("AI media uploads are not configured".into())
    })?;
    store
        .delete_object(key)
        .await
        .map_err(|_| ApiError::Internal("could not delete upload".into()))?;
    Ok(Json(json!({ "ok": true })))
}

fn purpose_prompt(purpose: &str, user_prompt: &str, pdf_excerpt: &str) -> (String, String, i64) {
    let (system, default_prompt, max_tokens) = match purpose {
        "meal" => (
            "You are FitMentor's meal estimator. Reply with ONLY valid JSON (no markdown): \
             {\"name\":\"...\",\"items\":\"...\",\"kcal\":450,\"protein\":20,\"carbs\":50,\"fat\":15,\"note\":\"...\"}. \
             Estimate the visible food and portions conservatively. Numbers must be realistic; if unsure, estimate a typical serving."
                .to_string(),
            "Estimate the meal in this photo.",
            256,
        ),
        "prescription" => (
            "You are FitMentor's prescription reader. Reply with ONLY valid JSON (no markdown): \
             {\"extracted_text\":\"...\",\"restrictions\":[\"...\"],\"warnings\":[\"...\"]}. \
             Transcribe only what is legible in the image; never invent doses or instructions. \
             List activity restrictions (lifting, running, bending, driving) in restrictions and anything unclear in warnings."
                .to_string(),
            "Read this prescription image and list activity restrictions.",
            512,
        ),
        "form" => (
            "You are FitMentor's exercise form reviewer. The images are frames from one exercise clip, in order. \
             Reply with ONLY valid JSON (no markdown): \
             {\"summary\":\"...\",\"observations\":[{\"frame\":1,\"issue\":\"...\",\"tip\":\"...\"}]}. \
             Describe only visible posture/movement issues; give one practical tip each. No medical diagnosis."
                .to_string(),
            "Review the form in these frames.",
            512,
        ),
        _ => (
            "You are FitMentor. Reply with ONLY valid JSON (no markdown): \
             {\"summary\":\"...\",\"details\":[\"...\"]}. Answer about the attached image, audio or PDF excerpt."
                .to_string(),
            "Describe what you can see or hear in this attachment.",
            320,
        ),
    };
    let mut prompt = if user_prompt.is_empty() {
        default_prompt.to_string()
    } else {
        user_prompt.to_string()
    };
    if !pdf_excerpt.is_empty() {
        prompt.push_str("\n\nAttached PDF text excerpt:\n");
        prompt.push_str(pdf_excerpt);
    }
    (system, prompt, max_tokens)
}

fn truncated(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn string_list(value: Option<&Value>, max_items: usize, max_len: usize) -> Option<Vec<String>> {
    let items = value?.as_array()?;
    if items.len() > max_items {
        return None;
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let text = item.as_str()?.trim();
        if text.is_empty() {
            return None;
        }
        out.push(truncated(text, max_len));
    }
    Some(out)
}

fn validate_result(purpose: &str, value: &Value) -> Option<Value> {
    match purpose {
        "meal" => {
            let name = value.get("name")?.as_str()?.trim();
            if name.is_empty() {
                return None;
            }
            let number = |key: &str| value.get(key).and_then(Value::as_f64);
            let kcal = number("kcal")?;
            let protein = number("protein")?;
            if !(1.0..=2000.0).contains(&kcal) || !(1.0..=300.0).contains(&protein) {
                return None;
            }
            let optional = |key: &str, max: f64| -> Option<u64> {
                match value.get(key) {
                    None => Some(0),
                    Some(v) => {
                        let n = v.as_f64()?;
                        (0.0..=max).contains(&n).then(|| n.round() as u64)
                    }
                }
            };
            Some(json!({
                "name": truncated(name, 120),
                "items": truncated(value.get("items").and_then(Value::as_str).unwrap_or(name), 300),
                "kcal": kcal.round() as u64,
                "protein": protein.round() as u64,
                "carbs": optional("carbs", 1000.0)?,
                "fat": optional("fat", 500.0)?,
                "note": truncated(value.get("note").and_then(Value::as_str).unwrap_or(""), 300),
            }))
        }
        "prescription" => {
            let extracted = value.get("extracted_text")?.as_str()?.trim();
            if extracted.is_empty() {
                return None;
            }
            Some(json!({
                "extracted_text": truncated(extracted, 2000),
                "restrictions": string_list(value.get("restrictions"), 10, 300).unwrap_or_default(),
                "warnings": string_list(value.get("warnings"), 10, 300).unwrap_or_default(),
            }))
        }
        "form" => {
            let summary = value.get("summary")?.as_str()?.trim();
            let observations = value.get("observations")?.as_array()?;
            if summary.is_empty() || observations.is_empty() || observations.len() > 8 {
                return None;
            }
            let mut out = Vec::with_capacity(observations.len());
            for (index, item) in observations.iter().enumerate() {
                let tip = item.get("tip")?.as_str()?.trim();
                if tip.is_empty() {
                    return None;
                }
                let frame = item
                    .get("frame")
                    .and_then(Value::as_i64)
                    .filter(|n| (1..=99).contains(n))
                    .unwrap_or(index as i64 + 1);
                out.push(json!({
                    "frame": frame,
                    "issue": truncated(item.get("issue").and_then(Value::as_str).unwrap_or(""), 300),
                    "tip": truncated(tip, 300),
                }));
            }
            Some(json!({ "summary": truncated(summary, 500), "observations": out }))
        }
        _ => {
            let summary = value.get("summary")?.as_str()?.trim();
            if summary.is_empty() {
                return None;
            }
            Some(json!({
                "summary": truncated(summary, 2000),
                "details": string_list(value.get("details"), 10, 500).unwrap_or_default(),
            }))
        }
    }
}

/// POST /v1/vision/review — multimodal review of uploaded images, audio or
/// PDFs. Body: `{purpose, prompt?, attachments?|media_keys?}`.
pub async fn analyze(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let purpose = body
        .get("purpose")
        .and_then(Value::as_str)
        .unwrap_or("generic")
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        purpose.as_str(),
        "meal" | "prescription" | "form" | "generic"
    ) {
        return Err(ApiError::BadRequest("invalid purpose".into()));
    }
    let user_prompt = body
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if user_prompt.chars().count() > 1000 {
        return Err(ApiError::BadRequest("prompt is too long".into()));
    }

    let attachments = if let Some(value) = body.get("attachments") {
        attachments_from_value(value)?
    } else if let Some(keys) = body.get("media_keys").and_then(Value::as_array) {
        if keys.len() > MAX_ATTACHMENTS {
            return Err(ApiError::BadRequest("too many attachments".into()));
        }
        let mut out = Vec::with_capacity(keys.len());
        for key in keys {
            let key = key.as_str().unwrap_or("").trim().to_string();
            let kind = kind_for_key(&key)
                .ok_or_else(|| ApiError::BadRequest("unsupported media type".into()))?;
            out.push(AttachmentInput {
                kind: kind.to_string(),
                key,
            });
        }
        out
    } else {
        Vec::new()
    };
    if attachments.is_empty() && purpose != "generic" {
        return Err(ApiError::BadRequest("no media attached".into()));
    }

    let keys: Vec<String> = attachments.iter().map(|a| a.key.clone()).collect();
    let outcome = process_review(
        &state,
        &auth_user.user_id,
        &purpose,
        &user_prompt,
        &attachments,
    )
    .await;
    delete_ai_keys(&state, &keys).await;
    outcome
}

fn restriction_supported(restriction: &str, extracted: &str) -> bool {
    let words: Vec<String> = restriction
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() > 3)
        .map(|word| word.to_ascii_lowercase())
        .collect();
    if words.is_empty() {
        return true;
    }
    let haystack = extracted.to_ascii_lowercase();
    let hits = words
        .iter()
        .filter(|word| haystack.contains(word.as_str()))
        .count();
    hits as f64 / words.len() as f64 >= 0.4
}

async fn process_review(
    state: &AppState,
    auth_user_id: &str,
    purpose: &str,
    user_prompt: &str,
    attachments: &[AttachmentInput],
) -> ApiResult {
    admin::ensure_not_banned(&state.dynamo, auth_user_id).await?;
    if let Some(reason) =
        crate::handlers::auth_api::email_verification_block(&state.dynamo, auth_user_id).await
    {
        return Err(ApiError::BadRequest(reason));
    }
    if admin::flags_value(&state.dynamo)
        .await
        .get("visionEnabled")
        .and_then(serde_json::Value::as_bool)
        == Some(false)
    {
        return Err(ApiError::BadRequest(
            "Photo review is temporarily unavailable".into(),
        ));
    }
    let tier = user_tier(state, auth_user_id).await?;
    // Tier gates (checked before quota so blocked calls never burn actions):
    // meal photos need Plus+; posture/form, prescription, and generic photo
    // analysis are heavy vision work reserved for Pro+.
    let (required, feature_name) = match purpose {
        "meal" => ("pro", "Meal photo checks"),
        "form" => ("premium", "Posture & form checks"),
        "prescription" => ("premium", "Prescription reading"),
        _ => ("premium", "Photo analysis"),
    };
    if quota::tier_rank(&tier) < quota::tier_rank(required) {
        quota::bump_analytics_day(&state.dynamo, &format!("gate_block:{purpose}")).await;
        let plan_name = if required == "premium" { "Pro" } else { "Plus" };
        return Err(ApiError::BadRequest(format!(
            "{feature_name} is a {plan_name} feature — upgrade to unlock it."
        )));
    }
    let quota = quota::check_and_consume_dynamo(&state.dynamo, auth_user_id, &tier, purpose)
        .await
        .map_err(|_| ApiError::Internal("AI quota update failed".into()))?;
    if !quota.allowed {
        return Err(ApiError::BadRequest(quota::quota_error_message(&quota)));
    }

    let describe_prompt: String = match purpose {
        "meal" => "Describe every food and drink visible, the container type and approximate portion sizes. Do not estimate calories.".to_string(),
        "prescription" => "Transcribe all visible text exactly, line by line. Do not add anything.".to_string(),
        "form" => {
            if user_prompt.is_empty() {
                "Describe the person's posture, joint positions and movement in this frame in detail.".to_string()
            } else {
                format!("Describe the person's posture, joint positions and movement in this frame in detail, judged against correct form for the exercise. {user_prompt}")
            }
        }
        _ => {
            if user_prompt.is_empty() {
                "Describe this media in detail.".to_string()
            } else {
                user_prompt.to_string()
            }
        }
    };
    let context = attachment_context(
        state,
        auth_user_id,
        attachments,
        user_prompt,
        &describe_prompt,
    )
    .await?;
    if !attachments.is_empty() && context.text.trim().is_empty() {
        return Err(ApiError::ServiceUnavailable(
            "AI could not read the attached media. Please try another file.".into(),
        ));
    }

    let (system, base_prompt, max_tokens) = purpose_prompt(purpose, user_prompt, "");
    let prompt = if context.text.is_empty() {
        base_prompt
    } else {
        format!(
            "{base_prompt}\n\nAttachment content (extracted from the attached media):\n{}",
            context.text
        )
    };
    let reply = planner::call_ai_with_timeout(
        state,
        &system,
        &prompt,
        max_tokens,
        Duration::from_secs(180),
    )
    .await
    .ok_or_else(|| {
        ApiError::ServiceUnavailable("AI is unavailable right now. Please try again.".into())
    })?;
    let parsed = planner::parse_plan(&reply)
        .ok_or_else(|| ApiError::Internal("AI returned an invalid response".into()))?;
    let mut result = validate_result(purpose, &parsed)
        .ok_or_else(|| ApiError::Internal("AI returned an invalid response".into()))?;

    if purpose == "prescription" {
        let extracted = result["extracted_text"].as_str().unwrap_or("").to_string();
        if let Some(restrictions) = result.get_mut("restrictions").and_then(Value::as_array_mut) {
            restrictions.retain(|item| {
                item.as_str()
                    .is_some_and(|text| restriction_supported(text, &extracted))
            });
        }
    }

    Ok(Json(json!({
        "purpose": purpose,
        "result": result,
        "disclaimer": DISCLAIMER,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meal_result_validates_ranges() {
        let ok = json!({"name":"Dal bowl","kcal":450,"protein":18,"carbs":60,"fat":10});
        let validated = validate_result("meal", &ok).expect("valid meal");
        assert_eq!(validated["kcal"], 450);
        assert_eq!(validated["carbs"], 60);

        let absurd = json!({"name":"Dal bowl","kcal":99999,"protein":18});
        assert!(validate_result("meal", &absurd).is_none());
        let missing = json!({"kcal":450,"protein":18});
        assert!(validate_result("meal", &missing).is_none());
    }

    #[test]
    fn prescription_result_requires_text() {
        assert!(validate_result(
            "prescription",
            &json!({"extracted_text":"no lifting >5kg","restrictions":["no lifting"]})
        )
        .is_some());
        assert!(validate_result("prescription", &json!({"restrictions":[]})).is_none());
    }

    #[test]
    fn restrictions_must_overlap_extracted_text() {
        let extracted = "No running for 2 weeks. No lifting over 5 kg. Walk 20 minutes daily.";
        assert!(restriction_supported("No running for 2 weeks", extracted));
        assert!(restriction_supported("no lifting over 5 kg", extracted));
        assert!(!restriction_supported("swim 500m daily", extracted));
    }

    #[test]
    fn attachments_parse_shapes() {
        let parsed = attachments_from_value(&json!([{"kind":"image","key":"ai/x/a.jpg"}])).unwrap();
        assert_eq!(parsed.len(), 1);
        assert!(attachments_from_value(&json!([{"kind":"video","key":"ai/x/a.mp4"}])).is_err());
        assert!(attachments_from_value(&json!("nope")).is_err());
    }
}
