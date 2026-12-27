//! Self-hosted, single-model llama.cpp inference service for AWS Lambda.
//!
//! The Lambda container runs a persistent `llama-server` child process on
//! loopback. This adapter exposes three routes through a Lambda Function URL:
//!
//! - `GET /health`
//! - `POST /api/ai/complete` — FitMentor-compatible `{system, prompt, max_tokens}`
//! - `POST /v1/chat/completions` — non-streaming OpenAI-compatible chat
//!
//! Requests authenticate with a per-project key and consume atomic monthly
//! counters in DynamoDB before reaching the model. Prompt and completion text
//! is never logged; only usage counts and timings are recorded.

#![recursion_limit = "256"]

use std::collections::HashMap;
use std::env;
use std::io;
use std::pin::Pin;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use futures_util::{Stream, StreamExt};
use http_body::Frame;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, StreamBody};

use aws_sdk_dynamodb::error::SdkError;
use aws_sdk_dynamodb::operation::transact_write_items::TransactWriteItemsError;
use aws_sdk_dynamodb::types::{AttributeValue, TransactWriteItem, Update};
use aws_sdk_dynamodb::Client as DynamoClient;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::Utc;
use http::{header, HeaderMap, Method, Request, Response, StatusCode};
use lambda_http::{service_fn, Body};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_SYSTEM_CHARS: usize = 8_000;
const MAX_PROMPT_CHARS: usize = 32_000;
const DEFAULT_COMPLETE_MAX_TOKENS: u32 = 256;
const DEFAULT_CHAT_MAX_TOKENS: u32 = 256;
const MAX_MEDIA_ITEMS: usize = 4;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_AUDIO_BYTES: usize = 16 * 1024 * 1024;

type LambdaRequest = Request<Body>;
type LambdaResponse = Response<UnsyncBoxBody<Bytes, io::Error>>;
type SharedState = Arc<AppState>;

#[derive(Clone, Debug)]
pub struct Config {
    pub api_keys: HashMap<String, String>,
    pub table_name: String,
    pub global_monthly_limit: i64,
    pub key_monthly_limit: i64,
    pub model_path: String,
    pub mmproj_path: String,
    pub model_alias: String,
    pub llama_server_bin: String,
    pub listen_port: u16,
    pub context_size: u32,
    pub threads: u32,
    pub max_output_tokens: u32,
    pub load_mode: String,
    pub startup_timeout: Duration,
    pub request_timeout: Duration,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let api_keys_raw = env::var("INFERENCE_API_KEYS")
            .map_err(|_| "INFERENCE_API_KEYS is not set".to_string())?;
        let api_keys: HashMap<String, String> = serde_json::from_str(&api_keys_raw)
            .map_err(|error| format!("INFERENCE_API_KEYS must be a JSON object: {error}"))?;
        if api_keys.is_empty()
            || api_keys
                .iter()
                .any(|(project, key)| project.trim().is_empty() || key.trim().is_empty())
        {
            return Err("INFERENCE_API_KEYS needs at least one non-empty project key".into());
        }

        let table_name = env_or("INFERENCE_USAGE_TABLE", "inference-usage");
        let global_monthly_limit = env_parse("INFERENCE_GLOBAL_MONTHLY_LIMIT", 10_000_i64);
        let key_monthly_limit = env_parse("INFERENCE_KEY_MONTHLY_LIMIT", 10_000_i64);
        if global_monthly_limit < 1 || key_monthly_limit < 1 {
            return Err("inference monthly limits must be positive".into());
        }

        let load_mode = env_or("INFERENCE_LOAD_MODE", "none");
        if !matches!(
            load_mode.as_str(),
            "auto" | "none" | "mmap" | "mlock" | "mmap+mlock" | "dio"
        ) {
            return Err(format!("unsupported INFERENCE_LOAD_MODE: {load_mode}"));
        }

        let listen_port = env_parse("INFERENCE_PORT", 8090_u16);
        let context_size = env_parse("INFERENCE_CTX_SIZE", 2048_u32);
        let threads = env_parse("INFERENCE_THREADS", 2_u32);
        let max_output_tokens = env_parse("INFERENCE_MAX_OUTPUT_TOKENS", 1024_u32);
        if listen_port == 0
            || context_size < 256
            || threads == 0
            || max_output_tokens < DEFAULT_COMPLETE_MAX_TOKENS
        {
            return Err("invalid inference server configuration".into());
        }

        Ok(Self {
            api_keys,
            table_name,
            global_monthly_limit,
            key_monthly_limit,
            model_path: env_or(
                "INFERENCE_MODEL_PATH",
                "/opt/models/Qwen2.5-Omni-3B-Q4_K_M.gguf",
            ),
            mmproj_path: env_or("INFERENCE_MMPROJ_PATH", ""),
            model_alias: env_or("INFERENCE_MODEL_ALIAS", "qwen2.5-omni-3b"),
            llama_server_bin: env_or("INFERENCE_LLAMA_SERVER", "/opt/bin/llama-server"),
            listen_port,
            context_size,
            threads,
            max_output_tokens,
            load_mode,
            startup_timeout: Duration::from_secs(env_parse(
                "INFERENCE_STARTUP_TIMEOUT_SECS",
                120_u64,
            )),
            request_timeout: Duration::from_secs(env_parse(
                "INFERENCE_REQUEST_TIMEOUT_SECS",
                600_u64,
            )),
        })
    }
}

fn env_or(name: &str, default: &str) -> String {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_parse<T: FromStr>(name: &str, default: T) -> T {
    env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<T>().ok())
        .unwrap_or(default)
}

pub struct AppState {
    pub config: Config,
    ddb: DynamoClient,
    http: reqwest::Client,
    llama: Mutex<Option<Child>>,
}

impl AppState {
    pub async fn from_config(config: Config) -> Result<Self, String> {
        if !std::path::Path::new(&config.model_path).is_file() {
            return Err(format!("model file is missing: {}", config.model_path));
        }
        if !config.mmproj_path.is_empty() && !std::path::Path::new(&config.mmproj_path).is_file() {
            return Err(format!("mmproj file is missing: {}", config.mmproj_path));
        }
        if !std::path::Path::new(&config.llama_server_bin).is_file() {
            return Err(format!(
                "llama-server binary is missing: {}",
                config.llama_server_bin
            ));
        }
        let sdk_config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
        let ddb = DynamoClient::new(&sdk_config);
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(config.request_timeout)
            .build()
            .map_err(|error| format!("HTTP client failed: {error}"))?;
        Ok(Self {
            config,
            ddb,
            http,
            llama: Mutex::new(None),
        })
    }
}

/// Start the runtime and serve Lambda invocations.
pub async fn run() -> Result<(), lambda_http::Error> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .try_init();

    let config = Config::from_env().map_err(|error| -> lambda_http::Error {
        tracing::error!(error = %error, "invalid inference configuration");
        error.into()
    })?;
    let state = Arc::new(AppState::from_config(config).await.map_err(
        |error| -> lambda_http::Error {
            tracing::error!(error = %error, "could not initialize inference service");
            error.into()
        },
    )?);

    lambda_http::run_with_streaming_response(service_fn(move |request: LambdaRequest| {
        let state = state.clone();
        async move { handle_request(request, state).await }
    }))
    .await
}

/// Lambda entry point. Kept public for local tests and embedders.
pub async fn handle_request(
    request: LambdaRequest,
    state: SharedState,
) -> Result<LambdaResponse, lambda_http::Error> {
    let method = request.method().clone();
    let path = normalize_path(request.uri().path());

    let response = match (method, path.as_str()) {
        (Method::GET, "/health") => json_response(
            StatusCode::OK,
            &json!({ "status": "ok", "service": "inference" }),
        ),
        (Method::POST, "/api/ai/complete") => complete(request, state).await,
        (Method::POST, "/warm") => warm(request, state).await,
        (Method::POST, "/v1/chat/completions") => chat_completions(request, state).await,
        (_, "/health" | "/warm" | "/api/ai/complete" | "/v1/chat/completions") => error_response(
            StatusCode::METHOD_NOT_ALLOWED,
            "method_not_allowed",
            "Method not allowed",
        ),
        _ => error_response(StatusCode::NOT_FOUND, "not_found", "Not found"),
    };
    Ok(response)
}

fn normalize_path(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

fn boxed_body(bytes: Vec<u8>) -> UnsyncBoxBody<Bytes, io::Error> {
    Full::new(Bytes::from(bytes))
        .map_err(|err| match err {})
        .boxed_unsync()
}

fn json_response(status: StatusCode, value: &Value) -> LambdaResponse {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .body(boxed_body(value.to_string().into_bytes()))
        .unwrap_or_else(|_| {
            let mut fallback = Response::new(boxed_body(
                "{\"error\":{\"code\":\"internal\",\"message\":\"response error\"}}"
                    .as_bytes()
                    .to_vec(),
            ));
            *fallback.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
            fallback
        })
}

fn error_response(status: StatusCode, code: &str, message: &str) -> LambdaResponse {
    json_response(
        status,
        &json!({ "error": { "code": code, "message": message } }),
    )
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// Resolve the caller's project from `Authorization: Bearer <key>` or
/// `x-api-key`. Returns `None` for missing or invalid credentials.
pub fn authenticate(headers: &HeaderMap, keys: &HashMap<String, String>) -> Option<String> {
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, token)| token.trim())
        .filter(|token| !token.is_empty());
    let api_key = headers
        .get("x-api-key")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|token| !token.is_empty());
    let credential = bearer.or(api_key)?;

    keys.iter()
        .find(|(_, key)| constant_time_eq(credential.as_bytes(), key.as_bytes()))
        .map(|(project, _)| project.clone())
}

fn unauthorized() -> LambdaResponse {
    error_response(StatusCode::UNAUTHORIZED, "unauthorized", "Unauthorized")
}

fn read_body(request: LambdaRequest) -> Result<Vec<u8>, LambdaResponse> {
    let body = request.into_body();
    let bytes = body.as_ref().to_vec();
    if bytes.len() > MAX_BODY_BYTES {
        return Err(error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload_too_large",
            "Request body is too large",
        ));
    }
    Ok(bytes)
}

#[derive(Deserialize)]
struct CompleteRequest {
    #[serde(default)]
    system: Option<String>,
    prompt: String,
    #[serde(default)]
    max_tokens: Option<u32>,
    #[serde(default)]
    stream: bool,
    #[serde(default)]
    media: Vec<MediaRequest>,
}

/// One attached image or audio clip. `url` is a short-lived presigned S3 GET
/// URL issued by the FitMentor API (or a base64 data URL for local tests);
/// bytes are downloaded here and never logged.
#[derive(Deserialize)]
struct MediaRequest {
    kind: String,
    url: String,
}

struct ResolvedMedia {
    kind: String,
    mime: String,
    bytes: Vec<u8>,
}

/// Only presigned S3 HTTPS URLs (and inline data URLs) may be fetched, which
/// keeps the adapter from becoming an SSRF path to instance metadata or
/// arbitrary hosts.
fn media_url_allowed(url: &str) -> bool {
    if url.starts_with("data:image/") || url.starts_with("data:audio/") {
        return true;
    }
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    host.ends_with(".amazonaws.com") && host.contains(".s3.")
}

fn audio_format(mime: &str) -> &'static str {
    match mime.trim().to_ascii_lowercase().as_str() {
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/ogg" => "ogg",
        "audio/webm" => "webm",
        "audio/mp4" | "audio/aac" | "audio/x-m4a" | "audio/m4a" => "m4a",
        _ => "wav",
    }
}

/// Transcode browser-recorded audio (webm/opus, m4a, ogg) to 16 kHz WAV for
/// llama.cpp's audio loader, which rejects webm. Requires `ffmpeg` in the
/// runtime image (ASR variant); errors are surfaced, never silently ignored.
async fn transcode_to_wav(bytes: &[u8], format: &str) -> Result<Vec<u8>, LambdaResponse> {
    let unavailable = || {
        error_response(
            StatusCode::BAD_GATEWAY,
            "media_unavailable",
            "audio transcoding unavailable",
        )
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stem = format!("fitmentor-audio-{}-{nanos}", std::process::id());
    let dir = std::env::temp_dir();
    let input = dir.join(format!("{stem}.{format}"));
    let output = dir.join(format!("{stem}.wav"));
    tokio::fs::write(&input, bytes)
        .await
        .map_err(|_| unavailable())?;

    let result = tokio::time::timeout(
        Duration::from_secs(120),
        Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-y",
                "-i",
                &input.to_string_lossy(),
                "-ar",
                "16000",
                "-ac",
                "1",
                "-f",
                "wav",
                &output.to_string_lossy(),
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status(),
    )
    .await;

    let transcoded = match result {
        Ok(Ok(status)) if status.success() => {
            tokio::fs::read(&output).await.map_err(|_| unavailable())
        }
        _ => Err(unavailable()),
    };
    let _ = tokio::fs::remove_file(&input).await;
    let _ = tokio::fs::remove_file(&output).await;
    transcoded
}

async fn resolve_media(
    state: &AppState,
    items: &[MediaRequest],
) -> Result<Vec<ResolvedMedia>, LambdaResponse> {
    let bad = |message: &str| error_response(StatusCode::BAD_REQUEST, "invalid_request", message);
    if items.len() > MAX_MEDIA_ITEMS {
        return Err(bad("too many media attachments"));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let cap = match item.kind.as_str() {
            "image" => MAX_IMAGE_BYTES,
            "audio" => MAX_AUDIO_BYTES,
            _ => return Err(bad("unsupported media kind")),
        };
        if item.url.is_empty() || item.url.len() > 4096 || !media_url_allowed(&item.url) {
            return Err(bad("media url not allowed"));
        }
        if let Some(data_url) = item.url.strip_prefix("data:") {
            let Some((header, payload)) = data_url.split_once(',') else {
                return Err(bad("invalid media data url"));
            };
            let mime = header.trim_end_matches(";base64").trim().to_string();
            let bytes = BASE64
                .decode(payload)
                .map_err(|_| bad("invalid media data url"))?;
            if bytes.len() > cap {
                return Err(error_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "payload_too_large",
                    "media attachment is too large",
                ));
            }
            out.push(ResolvedMedia {
                kind: item.kind.clone(),
                mime,
                bytes,
            });
            continue;
        }
        let response = match state
            .http
            .get(&item.url)
            .timeout(Duration::from_secs(60))
            .send()
            .await
        {
            Ok(response) => response,
            Err(_) => {
                return Err(error_response(
                    StatusCode::BAD_GATEWAY,
                    "media_unavailable",
                    "media download failed",
                ))
            }
        };
        if !response.status().is_success() {
            return Err(error_response(
                StatusCode::BAD_GATEWAY,
                "media_unavailable",
                "media download failed",
            ));
        }
        if response
            .content_length()
            .is_some_and(|len| len > cap as u64)
        {
            return Err(error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "media attachment is too large",
            ));
        }
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.split(';').next().unwrap_or("").trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                if item.kind == "image" {
                    "image/jpeg".to_string()
                } else {
                    "audio/wav".to_string()
                }
            });
        let bytes = match response.bytes().await {
            Ok(bytes) => bytes.to_vec(),
            Err(_) => {
                return Err(error_response(
                    StatusCode::BAD_GATEWAY,
                    "media_unavailable",
                    "media download failed",
                ))
            }
        };
        let mut mime = mime;
        let mut bytes = bytes;
        if item.kind == "audio" && matches!(audio_format(&mime), "webm" | "m4a" | "ogg") {
            bytes = transcode_to_wav(&bytes, audio_format(&mime)).await?;
            mime = "audio/wav".to_string();
        }
        if bytes.len() > cap {
            return Err(error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "media attachment is too large",
            ));
        }
        out.push(ResolvedMedia {
            kind: item.kind.clone(),
            mime,
            bytes,
        });
    }
    Ok(out)
}

/// Build the upstream user message: a plain string for text-only calls, or an
/// OpenAI-style content-parts array when media is attached.
fn user_content(prompt: &str, media: &[ResolvedMedia]) -> Value {
    if media.is_empty() {
        return json!(prompt);
    }
    let mut parts = vec![json!({ "type": "text", "text": prompt })];
    for item in media {
        let encoded = BASE64.encode(&item.bytes);
        if item.kind == "image" {
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": format!("data:{};base64,{}", item.mime, encoded) },
            }));
        } else {
            parts.push(json!({
                "type": "input_audio",
                "input_audio": { "data": encoded, "format": audio_format(&item.mime) },
            }));
        }
    }
    Value::Array(parts)
}

/// Keep-warm ping: loads the model child process without consuming quota or
/// generating. Authenticated like other routes; called every few minutes by
/// the planner Lambda so user requests avoid the cold model-load latency.
async fn warm(request: LambdaRequest, state: SharedState) -> LambdaResponse {
    if authenticate(request.headers(), &state.config.api_keys).is_none() {
        return unauthorized();
    }
    match ensure_llama(&state).await {
        Ok(()) => json_response(StatusCode::OK, &json!({ "status": "warm" })),
        Err(error) => {
            tracing::error!(error = %error, "warm-up failed");
            UpstreamError::Unavailable.into_response()
        }
    }
}

async fn complete(request: LambdaRequest, state: SharedState) -> LambdaResponse {
    let Some(project) = authenticate(request.headers(), &state.config.api_keys) else {
        return unauthorized();
    };
    const ENDPOINT: &str = "/api/ai/complete";
    let body = match read_body(request) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let parsed: CompleteRequest = match serde_json::from_slice(&body) {
        Ok(parsed) => parsed,
        Err(_) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Invalid JSON body",
            )
        }
    };
    let system = parsed.system.unwrap_or_default();
    if parsed.prompt.trim().is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "prompt is required",
        );
    }
    if system.chars().count() > MAX_SYSTEM_CHARS || parsed.prompt.chars().count() > MAX_PROMPT_CHARS
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Request is too large",
        );
    }
    let max_tokens = parsed.max_tokens.unwrap_or(DEFAULT_COMPLETE_MAX_TOKENS);
    if max_tokens == 0 || max_tokens > state.config.max_output_tokens {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            &format!(
                "max_tokens must be between 1 and {}",
                state.config.max_output_tokens
            ),
        );
    }

    if !parsed.media.is_empty() && state.config.mmproj_path.is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "multimodal media is not configured",
        );
    }
    let media = match resolve_media(&state, &parsed.media).await {
        Ok(media) => media,
        Err(response) => return response,
    };

    if let Err(response) = enforce_quota(&state, &project, ENDPOINT).await {
        return response;
    }

    let mut messages = Vec::with_capacity(2);
    if !system.trim().is_empty() {
        messages.push(json!({ "role": "system", "content": system }));
    }
    messages.push(json!({ "role": "user", "content": user_content(&parsed.prompt, &media) }));
    let payload = json!({
        "model": state.config.model_alias,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.3,
        "stream": parsed.stream,
    });

    if parsed.stream {
        return upstream_stream(&state, payload, ENDPOINT, &project).await;
    }

    match upstream_chat(&state, payload, ENDPOINT, &project).await {
        Ok(value) => {
            let Some(result) = value
                .pointer("/choices/0/message/content")
                .and_then(Value::as_str)
            else {
                tracing::warn!(
                    endpoint = ENDPOINT,
                    project = %project,
                    "inference upstream response had no message content"
                );
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    "invalid_upstream_response",
                    "Inference server returned an invalid response",
                );
            };
            json_response(StatusCode::OK, &json!({ "result": result }))
        }
        Err(error) => error.into_response(),
    }
}

async fn chat_completions(request: LambdaRequest, state: SharedState) -> LambdaResponse {
    let Some(project) = authenticate(request.headers(), &state.config.api_keys) else {
        return unauthorized();
    };
    const ENDPOINT: &str = "/v1/chat/completions";
    let body = match read_body(request) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let mut payload: Value = match serde_json::from_slice(&body) {
        Ok(payload) => payload,
        Err(_) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Invalid JSON body",
            )
        }
    };
    let Some(object) = payload.as_object_mut() else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Request body must be a JSON object",
        );
    };
    if object.get("stream").and_then(Value::as_bool) == Some(true) {
        return error_response(
            StatusCode::BAD_REQUEST,
            "streaming_not_supported",
            "Streaming is not supported",
        );
    }
    let Some(messages) = object.get("messages").and_then(Value::as_array) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "messages must be a non-empty array",
        );
    };
    if messages.is_empty() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "messages must be a non-empty array",
        );
    }
    if object
        .get("n")
        .and_then(Value::as_u64)
        .is_some_and(|n| n != 1)
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Only n=1 is supported",
        );
    }

    let mut requested_tokens: Option<u32> = None;
    for key in ["max_tokens", "max_completion_tokens"] {
        if let Some(value) = object.get(key) {
            let Some(tokens) = value.as_u64().filter(|value| *value > 0) else {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_request",
                    "max_tokens must be a positive integer",
                );
            };
            if tokens > u64::from(state.config.max_output_tokens) {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_request",
                    &format!(
                        "max_tokens must be at most {}",
                        state.config.max_output_tokens
                    ),
                );
            }
            requested_tokens = Some(tokens as u32);
        }
    }
    let max_tokens = requested_tokens.unwrap_or(DEFAULT_CHAT_MAX_TOKENS);
    object.remove("max_completion_tokens");
    object.remove("stream_options");
    object.insert("max_tokens".into(), json!(max_tokens));
    object.insert("stream".into(), json!(false));
    object.insert("model".into(), json!(state.config.model_alias));

    if let Err(response) = enforce_quota(&state, &project, ENDPOINT).await {
        return response;
    }

    match upstream_chat(&state, payload, ENDPOINT, &project).await {
        Ok(value) => json_response(StatusCode::OK, &value),
        Err(error) => error.into_response(),
    }
}

enum QuotaFailure {
    Limit { message: String },
    Unavailable,
}

async fn enforce_quota(
    state: &AppState,
    project: &str,
    endpoint: &'static str,
) -> Result<(), LambdaResponse> {
    match consume_quota(state, project).await {
        Ok(()) => Ok(()),
        Err(QuotaFailure::Limit { message }) => {
            tracing::warn!(
                endpoint,
                project = %project,
                "inference monthly quota reached"
            );
            Err(error_response(
                StatusCode::TOO_MANY_REQUESTS,
                "monthly_limit_reached",
                &message,
            ))
        }
        Err(QuotaFailure::Unavailable) => Err(error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "quota_unavailable",
            "Inference quota service is unavailable",
        )),
    }
}

async fn consume_quota(state: &AppState, project: &str) -> Result<(), QuotaFailure> {
    let month = Utc::now().format("%Y-%m").to_string();
    let pk = format!("month#{month}");
    let ttl = Utc::now().timestamp() + 62 * 86_400;
    let table = &state.config.table_name;

    let global = counter_update(table, &pk, "GLOBAL", state.config.global_monthly_limit, ttl)
        .map_err(|_| QuotaFailure::Unavailable)?;
    let key = counter_update(
        table,
        &pk,
        &format!("KEY#{project}"),
        state.config.key_monthly_limit,
        ttl,
    )
    .map_err(|_| QuotaFailure::Unavailable)?;

    let result = state
        .ddb
        .transact_write_items()
        .set_transact_items(Some(vec![
            TransactWriteItem::builder().update(global).build(),
            TransactWriteItem::builder().update(key).build(),
        ]))
        .send()
        .await;

    match result {
        Ok(_) => Ok(()),
        Err(SdkError::ServiceError(service_error)) => match service_error.err() {
            TransactWriteItemsError::TransactionCanceledException(canceled) => {
                let reasons = canceled.cancellation_reasons();
                let global_failed = reasons
                    .first()
                    .and_then(|reason| reason.code())
                    .is_some_and(|code| code == "ConditionalCheckFailed");
                let key_failed = reasons
                    .get(1)
                    .and_then(|reason| reason.code())
                    .is_some_and(|code| code == "ConditionalCheckFailed");
                if global_failed {
                    Err(QuotaFailure::Limit {
                        message: format!(
                            "Monthly AI request limit reached ({} requests per month).",
                            state.config.global_monthly_limit
                        ),
                    })
                } else if key_failed {
                    Err(QuotaFailure::Limit {
                        message: format!(
                            "Monthly AI request limit reached for this API key ({} requests per month).",
                            state.config.key_monthly_limit
                        ),
                    })
                } else {
                    tracing::error!("inference quota transaction was cancelled");
                    Err(QuotaFailure::Unavailable)
                }
            }
            other => {
                tracing::error!(error = %other, "inference quota update failed");
                Err(QuotaFailure::Unavailable)
            }
        },
        Err(error) => {
            tracing::error!(error = %error, "inference quota request failed");
            Err(QuotaFailure::Unavailable)
        }
    }
}

fn counter_update(
    table: &str,
    pk: &str,
    sk: &str,
    limit: i64,
    ttl: i64,
) -> Result<Update, aws_sdk_dynamodb::error::BuildError> {
    Update::builder()
        .table_name(table)
        .key("pk", AttributeValue::S(pk.to_string()))
        .key("sk", AttributeValue::S(sk.to_string()))
        .update_expression(
            "SET #count = if_not_exists(#count, :zero) + :one, #ttl = if_not_exists(#ttl, :ttl)",
        )
        .condition_expression("attribute_not_exists(#count) OR #count < :limit")
        .expression_attribute_names("#count", "count")
        .expression_attribute_names("#ttl", "ttl")
        .expression_attribute_values(":zero", AttributeValue::N("0".into()))
        .expression_attribute_values(":one", AttributeValue::N("1".into()))
        .expression_attribute_values(":limit", AttributeValue::N(limit.to_string()))
        .expression_attribute_values(":ttl", AttributeValue::N(ttl.to_string()))
        .build()
}

enum UpstreamError {
    Timeout,
    Unavailable,
    BadRequest,
    Failed,
}

impl UpstreamError {
    fn into_response(self) -> LambdaResponse {
        match self {
            UpstreamError::Timeout => error_response(
                StatusCode::GATEWAY_TIMEOUT,
                "inference_timeout",
                "Inference request timed out",
            ),
            UpstreamError::Unavailable => error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "inference_unavailable",
                "Inference service is unavailable",
            ),
            UpstreamError::BadRequest => error_response(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "The model rejected the request. Check prompt length and parameters.",
            ),
            UpstreamError::Failed => error_response(
                StatusCode::BAD_GATEWAY,
                "inference_failed",
                "Inference request failed",
            ),
        }
    }
}

async fn ensure_llama(state: &AppState) -> Result<(), String> {
    let mut guard = state.llama.lock().await;
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(None) => return Ok(()),
            Ok(Some(status)) => {
                tracing::warn!(%status, "llama-server exited; restarting");
                *guard = None;
            }
            Err(error) => {
                tracing::warn!(error = %error, "could not inspect llama-server; restarting");
                *guard = None;
            }
        }
    }

    let child = spawn_llama(state).await?;
    *guard = Some(child);
    Ok(())
}

/// llama-server arguments for the configured model. The multimodal projector
/// is only passed when configured, keeping text-only deployments unchanged.
fn llama_args(config: &Config) -> Vec<String> {
    let mut args = vec![
        "--model".to_string(),
        config.model_path.clone(),
        "--alias".to_string(),
        config.model_alias.clone(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        config.listen_port.to_string(),
        "--ctx-size".to_string(),
        config.context_size.to_string(),
        "--parallel".to_string(),
        "1".to_string(),
        "--threads".to_string(),
        config.threads.to_string(),
        "--no-warmup".to_string(),
        "--no-context-shift".to_string(),
        "--no-ui".to_string(),
        "--metrics".to_string(),
        "--log-disable".to_string(),
        "--load-mode".to_string(),
        config.load_mode.clone(),
    ];
    if !config.mmproj_path.is_empty() {
        args.push("--mmproj".to_string());
        args.push(config.mmproj_path.clone());
        args.push("--no-mmproj-offload".to_string());
    }
    args
}

async fn spawn_llama(state: &AppState) -> Result<Child, String> {
    let config = &state.config;
    tracing::info!(
        model = %config.model_path,
        alias = %config.model_alias,
        ctx = config.context_size,
        threads = config.threads,
        load_mode = %config.load_mode,
        "starting llama-server"
    );
    let mut command = Command::new(&config.llama_server_bin);
    command
        .args(llama_args(config))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    let mut child = command
        .spawn()
        .map_err(|error| format!("could not start llama-server: {error}"))?;
    let health_url = format!("http://127.0.0.1:{}/health", config.listen_port);
    let deadline = Instant::now() + config.startup_timeout;

    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("could not inspect llama-server: {error}"))?
        {
            return Err(format!("llama-server exited during startup ({status})"));
        }
        if let Ok(response) = state
            .http
            .get(&health_url)
            .timeout(Duration::from_secs(2))
            .send()
            .await
        {
            if response.status().is_success() {
                tracing::info!("llama-server is ready");
                return Ok(child);
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill().await;
            return Err("llama-server startup timed out".into());
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

async fn upstream_chat(
    state: &AppState,
    payload: Value,
    endpoint: &'static str,
    project: &str,
) -> Result<Value, UpstreamError> {
    let started = Instant::now();
    if let Err(error) = ensure_llama(state).await {
        tracing::error!(
            endpoint,
            project = %project,
            error = %error,
            "inference model startup failed"
        );
        return Err(UpstreamError::Unavailable);
    }

    let url = format!(
        "http://127.0.0.1:{}/v1/chat/completions",
        state.config.listen_port
    );
    let response = state.http.post(&url).json(&payload).send().await;
    let latency_ms = started.elapsed().as_millis() as u64;
    match response {
        Ok(response) => {
            let status = response.status();
            if !status.is_success() {
                tracing::warn!(
                    endpoint,
                    project = %project,
                    status = status.as_u16(),
                    latency_ms,
                    "inference upstream returned an error"
                );
                return Err(if status == reqwest::StatusCode::BAD_REQUEST {
                    UpstreamError::BadRequest
                } else {
                    UpstreamError::Failed
                });
            }
            match response.json::<Value>().await {
                Ok(value) => {
                    log_usage(endpoint, project, latency_ms, &value);
                    Ok(value)
                }
                Err(_) => {
                    tracing::warn!(
                        endpoint,
                        project = %project,
                        latency_ms,
                        "inference upstream returned invalid JSON"
                    );
                    Err(UpstreamError::Failed)
                }
            }
        }
        Err(error) => {
            tracing::warn!(
                endpoint,
                project = %project,
                timeout = error.is_timeout(),
                latency_ms,
                "inference upstream request failed"
            );
            if error.is_timeout() {
                Err(UpstreamError::Timeout)
            } else {
                Err(UpstreamError::Failed)
            }
        }
    }
}

/// Last SSE chunk carrying usage numbers (for stream completion logging).
fn usage_value(buffer: &str) -> Option<Value> {
    buffer.lines().rev().find_map(|line| {
        let data = line.strip_prefix("data:")?.trim();
        if data == "[DONE]" {
            return None;
        }
        let value: Value = serde_json::from_str(data).ok()?;
        value.get("usage")?;
        Some(value)
    })
}

struct StreamLogState {
    inner: Pin<Box<dyn Stream<Item = Result<Bytes, reqwest::Error>> + Send>>,
    buffer: String,
    logged: bool,
    finished: bool,
    endpoint: &'static str,
    project: String,
    started: Instant,
}

impl StreamLogState {
    fn log_usage_now(&mut self) {
        if self.logged {
            return;
        }
        self.logged = true;
        if let Some(value) = usage_value(&self.buffer) {
            log_usage(
                self.endpoint,
                &self.project,
                self.started.elapsed().as_millis() as u64,
                &value,
            );
        }
    }
}

/// Stream a completion through to the caller as SSE passthrough (llama.cpp
/// `data:` chunks), logging usage once the stream completes. Errors before
/// the first byte are returned as the usual JSON error envelope.
async fn upstream_stream(
    state: &AppState,
    payload: Value,
    endpoint: &'static str,
    project: &str,
) -> LambdaResponse {
    let started = Instant::now();
    if let Err(error) = ensure_llama(state).await {
        tracing::error!(
            endpoint,
            project = %project,
            error = %error,
            "inference model startup failed"
        );
        return UpstreamError::Unavailable.into_response();
    }
    let url = format!(
        "http://127.0.0.1:{}/v1/chat/completions",
        state.config.listen_port
    );
    let response = match state.http.post(&url).json(&payload).send().await {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(
                endpoint,
                project = %project,
                timeout = error.is_timeout(),
                "inference stream request failed"
            );
            let kind = if error.is_timeout() {
                UpstreamError::Timeout
            } else {
                UpstreamError::Failed
            };
            return kind.into_response();
        }
    };
    if !response.status().is_success() {
        let status = response.status();
        tracing::warn!(
            endpoint,
            project = %project,
            status = status.as_u16(),
            "inference upstream returned an error"
        );
        let kind = if status == reqwest::StatusCode::BAD_REQUEST {
            UpstreamError::BadRequest
        } else {
            UpstreamError::Failed
        };
        return kind.into_response();
    }

    let initial = StreamLogState {
        inner: Box::pin(response.bytes_stream()),
        buffer: String::new(),
        logged: false,
        finished: false,
        endpoint,
        project: project.to_string(),
        started,
    };
    let stream = futures_util::stream::unfold(initial, |mut st| async move {
        if st.finished {
            return None;
        }
        match st.inner.next().await {
            Some(Ok(bytes)) => {
                st.buffer.push_str(&String::from_utf8_lossy(&bytes));
                if st.buffer.len() > 262_144 {
                    let drain_to = st.buffer.len() - 65_536;
                    st.buffer.drain(..drain_to);
                }
                if st.buffer.contains("[DONE]") {
                    st.log_usage_now();
                }
                Some((Ok(Frame::data(bytes)), st))
            }
            Some(Err(error)) => {
                st.log_usage_now();
                st.finished = true;
                Some((
                    Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        error.to_string(),
                    )),
                    st,
                ))
            }
            None => {
                st.log_usage_now();
                None
            }
        }
    });

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(StreamBody::new(stream).boxed_unsync())
        .unwrap_or_else(|_| {
            let mut fallback = Response::new(boxed_body(Vec::new()));
            *fallback.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
            fallback
        })
}

fn log_usage(endpoint: &'static str, project: &str, latency_ms: u64, response: &Value) {
    let usage = response.get("usage");
    let token = |key: &str| {
        usage
            .and_then(|value| value.get(key))
            .and_then(Value::as_u64)
            .unwrap_or(0)
    };
    let timings = response.get("timings");
    let timing = |key: &str| {
        timings
            .and_then(|value| value.get(key))
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
    };
    let cached_tokens = usage
        .and_then(|value| value.pointer("/prompt_tokens_details/cached_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    tracing::info!(
        endpoint,
        project = %project,
        latency_ms,
        prompt_tokens = token("prompt_tokens"),
        completion_tokens = token("completion_tokens"),
        total_tokens = token("total_tokens"),
        cached_tokens,
        prompt_ms = timing("prompt_ms"),
        predicted_ms = timing("predicted_ms"),
        "inference request completed"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_accepts_bearer_or_api_key_for_configured_projects_only() {
        let mut keys = HashMap::new();
        keys.insert("fitmentor".to_string(), "secret-key".to_string());

        let mut headers = HeaderMap::new();
        assert_eq!(authenticate(&headers, &keys), None);
        headers.insert(header::AUTHORIZATION, "Bearer secret-key".parse().unwrap());
        assert_eq!(authenticate(&headers, &keys).as_deref(), Some("fitmentor"));
        headers.insert(header::AUTHORIZATION, "Bearer wrong".parse().unwrap());
        assert_eq!(authenticate(&headers, &keys), None);
        headers.insert("x-api-key", "secret-key".parse().unwrap());
        assert_eq!(authenticate(&headers, &keys), None);
        headers.remove(header::AUTHORIZATION);
        assert_eq!(authenticate(&headers, &keys).as_deref(), Some("fitmentor"));
        headers.remove("x-api-key");
        assert_eq!(authenticate(&headers, &keys), None);
    }

    #[test]
    fn paths_ignore_trailing_slashes() {
        assert_eq!(normalize_path("/health/"), "/health");
        assert_eq!(normalize_path("/"), "/");
        assert_eq!(
            normalize_path("/v1/chat/completions"),
            "/v1/chat/completions"
        );
    }

    #[test]
    fn counter_update_is_conditional_and_atomic() {
        let update = counter_update("inference-usage", "month#2026-01", "GLOBAL", 1500, 100)
            .expect("valid update");
        let expression = update.update_expression();
        assert!(expression.contains("if_not_exists"));
        assert!(expression.contains("#ttl"));
        assert!(update.condition_expression().is_some());
    }

    #[test]
    fn log_usage_handles_missing_usage_and_timings() {
        log_usage("/health-test", "test", 12, &json!({}));
        log_usage(
            "/health-test",
            "test",
            12,
            &json!({
                "usage": { "prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15 },
                "timings": { "prompt_ms": 2.5, "predicted_ms": 30.0 }
            }),
        );
    }

    #[test]
    fn usage_value_finds_final_usage_chunk() {
        let buffer = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5}}\n\ndata: [DONE]\n\n";
        let usage = usage_value(buffer).expect("usage chunk");
        assert_eq!(usage["usage"]["prompt_tokens"], 10);
        assert!(usage_value("data: [DONE]\n").is_none());
        assert!(usage_value("").is_none());
    }

    #[test]
    fn media_urls_are_restricted_to_s3_https_and_data_urls() {
        assert!(media_url_allowed(
            "https://fitmentor-media-1.s3.ap-south-1.amazonaws.com/ai/u/file.jpg?X-Amz-Signature=abc"
        ));
        assert!(media_url_allowed("data:image/jpeg;base64,/9j/abc"));
        assert!(media_url_allowed("data:audio/wav;base64,UklGRg=="));
        assert!(!media_url_allowed(
            "http://fitmentor-media-1.s3.ap-south-1.amazonaws.com/file.jpg"
        ));
        assert!(!media_url_allowed(
            "https://169.254.169.254/latest/meta-data/"
        ));
        assert!(!media_url_allowed("https://example.com/file.jpg"));
        assert!(!media_url_allowed("not a url"));
    }

    #[test]
    fn user_content_builds_text_image_and_audio_parts() {
        assert_eq!(user_content("hello", &[]), json!("hello"));
        let media = vec![
            ResolvedMedia {
                kind: "image".to_string(),
                mime: "image/jpeg".to_string(),
                bytes: vec![1, 2, 3],
            },
            ResolvedMedia {
                kind: "audio".to_string(),
                mime: "audio/webm".to_string(),
                bytes: vec![4, 5],
            },
        ];
        let content = user_content("describe this", &media);
        let parts = content.as_array().expect("content parts");
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0]["type"], "text");
        assert_eq!(parts[1]["type"], "image_url");
        assert_eq!(
            parts[1]["image_url"]["url"],
            format!("data:image/jpeg;base64,{}", BASE64.encode([1u8, 2, 3]))
        );
        assert_eq!(parts[2]["type"], "input_audio");
        assert_eq!(parts[2]["input_audio"]["format"], "webm");
    }

    fn test_config(mmproj_path: &str) -> Config {
        Config {
            api_keys: HashMap::new(),
            table_name: "inference-usage".to_string(),
            global_monthly_limit: 10_000,
            key_monthly_limit: 10_000,
            model_path: "/opt/models/model.gguf".to_string(),
            mmproj_path: mmproj_path.to_string(),
            model_alias: "qwen2.5-omni-3b".to_string(),
            llama_server_bin: "/opt/bin/llama-server".to_string(),
            listen_port: 8090,
            context_size: 4096,
            threads: 4,
            max_output_tokens: 1024,
            load_mode: "none".to_string(),
            startup_timeout: Duration::from_secs(120),
            request_timeout: Duration::from_secs(600),
        }
    }

    #[test]
    fn llama_args_include_mmproj_only_when_configured() {
        let text_args = llama_args(&test_config(""));
        assert!(!text_args.iter().any(|arg| arg == "--mmproj"));

        let omni_args = llama_args(&test_config("/opt/models/mmproj.gguf"));
        let pos = omni_args
            .iter()
            .position(|arg| arg == "--mmproj")
            .expect("mmproj arg");
        assert_eq!(omni_args[pos + 1], "/opt/models/mmproj.gguf");
        assert!(omni_args.iter().any(|arg| arg == "--no-mmproj-offload"));
    }
}
