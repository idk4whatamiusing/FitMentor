//! Authenticated, bounded gateway to locally hosted llama.cpp model servers.
//! Bind to loopback and expose only through an HTTPS reverse proxy.

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use std::{env, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

type Failure = (StatusCode, Json<Value>);
type Result<T> = std::result::Result<T, Failure>;

#[derive(Clone)]
struct Gateway {
    client: reqwest::Client,
    secret: String,
    text_url: String,
    vision_url: String,
    text_model: String,
    vision_model: String,
    slots: Arc<Semaphore>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CompleteRequest {
    system: String,
    prompt: String,
    max_tokens: u32,
}

fn failure(status: StatusCode, message: &'static str) -> Failure {
    (status, Json(json!({ "error": message })))
}

fn authorized(headers: &HeaderMap, secret: &str) -> bool {
    let Some(value) = headers
        .get("x-api-key")
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    mac.update(value.as_bytes());
    let Ok(mut expected) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    expected.update(secret.as_bytes());
    mac.verify_slice(&expected.finalize().into_bytes()).is_ok()
}

async fn upstream(state: &Gateway, url: &str, payload: Value) -> Result<Value> {
    let _slot = state
        .slots
        .try_acquire()
        .map_err(|_| failure(StatusCode::TOO_MANY_REQUESTS, "Inference is busy"))?;
    let response = state
        .client
        .post(url)
        .json(&payload)
        .send()
        .await
        .map_err(|_| failure(StatusCode::BAD_GATEWAY, "Inference server unavailable"))?;
    if !response.status().is_success() {
        tracing::warn!(status = %response.status(), "local model request failed");
        return Err(failure(StatusCode::BAD_GATEWAY, "Inference server failed"));
    }
    response
        .json()
        .await
        .map_err(|_| failure(StatusCode::BAD_GATEWAY, "Invalid inference response"))
}

async fn complete(
    State(state): State<Gateway>,
    headers: HeaderMap,
    Json(request): Json<CompleteRequest>,
) -> Result<Json<Value>> {
    if !authorized(&headers, &state.secret) {
        return Err(failure(StatusCode::UNAUTHORIZED, "Unauthorized"));
    }
    if request.system.len() > 8_000
        || request.prompt.len() > 32_000
        || !(1..=4_096).contains(&request.max_tokens)
    {
        return Err(failure(StatusCode::BAD_REQUEST, "Request too large"));
    }
    let value = upstream(
        &state,
        &state.text_url,
        json!({
            "model": state.text_model,
            "messages": [
                { "role": "system", "content": request.system },
                { "role": "user", "content": request.prompt }
            ],
            "max_tokens": request.max_tokens,
            "temperature": 0.3,
            "stream": false
        }),
    )
    .await?;
    let result = value
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or_else(|| failure(StatusCode::BAD_GATEWAY, "Invalid inference response"))?;
    Ok(Json(json!({ "result": result })))
}

async fn vision(
    State(state): State<Gateway>,
    headers: HeaderMap,
    Json(mut request): Json<Value>,
) -> Result<Json<Value>> {
    if !authorized(&headers, &state.secret) {
        return Err(failure(StatusCode::UNAUTHORIZED, "Unauthorized"));
    }
    let messages = request
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| failure(StatusCode::BAD_REQUEST, "Invalid image request"))?;
    if messages.len() != 2
        || request
            .get("max_tokens")
            .and_then(Value::as_u64)
            .is_none_or(|value| value > 600)
    {
        return Err(failure(StatusCode::BAD_REQUEST, "Invalid image request"));
    }
    let object = request
        .as_object_mut()
        .ok_or_else(|| failure(StatusCode::BAD_REQUEST, "Invalid image request"))?;
    object.retain(|key, _| matches!(key.as_str(), "messages" | "temperature" | "max_tokens"));
    object.insert("model".into(), json!(state.vision_model));
    object.insert("response_format".into(), json!({ "type": "json_object" }));
    object.insert("stream".into(), json!(false));
    let response = upstream(&state, &state.vision_url, request).await?;
    if response
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .is_none()
    {
        return Err(failure(StatusCode::BAD_GATEWAY, "Invalid image response"));
    }
    Ok(Json(response))
}

fn env_required(name: &str) -> String {
    env::var(name).unwrap_or_else(|_| panic!("{name} must be set"))
}

fn router(state: Gateway) -> Router {
    Router::new()
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/api/ai/complete", post(complete))
        .route("/api/ai/vision", post(vision))
        .layer(DefaultBodyLimit::max(5 * 1024 * 1024))
        .with_state(state)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt::init();
    let secret = env_required("INFERENCE_SHARED_SECRET");
    assert!(
        secret.len() >= 32,
        "INFERENCE_SHARED_SECRET must be at least 32 characters"
    );
    let state = Gateway {
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .build()
            .expect("HTTP client"),
        secret,
        text_url: env_required("LOCAL_TEXT_URL"),
        vision_url: env_required("LOCAL_VISION_URL"),
        text_model: env_required("LOCAL_TEXT_MODEL"),
        vision_model: env_required("LOCAL_VISION_MODEL"),
        slots: Arc::new(Semaphore::new(2)),
    };
    let app = router(state);
    let bind = env::var("INFERENCE_BIND").unwrap_or_else(|_| "127.0.0.1:8088".into());
    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .expect("gateway bind");
    axum::serve(listener, app).await.expect("gateway serve");
}

#[cfg(test)]
mod tests {
    use super::{authorized, router, Gateway};
    use axum::http::{HeaderMap, HeaderValue, StatusCode};
    use axum::{routing::post, Json, Router};
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    #[test]
    fn auth_requires_exact_secret() {
        let mut headers = HeaderMap::new();
        assert!(!authorized(&headers, "long-enough-secret"));
        headers.insert("x-api-key", HeaderValue::from_static("wrong"));
        assert!(!authorized(&headers, "long-enough-secret"));
        headers.insert("x-api-key", HeaderValue::from_static("long-enough-secret"));
        assert!(authorized(&headers, "long-enough-secret"));
    }

    #[tokio::test]
    async fn text_and_vision_routes_translate_local_model_responses() {
        async fn completion(Json(request): Json<Value>) -> Json<Value> {
            assert!(request["model"] == "fm-text" || request["model"] == "fm-vision");
            Json(json!({ "choices": [{ "message": { "content": "{\"ok\":true}" } }] }))
        }
        let model = Router::new().route("/v1/chat/completions", post(completion));
        let model_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let model_addr = model_listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(model_listener, model).await.unwrap() });

        let state = Gateway {
            client: reqwest::Client::new(),
            secret: "test-secret".into(),
            text_url: format!("http://{model_addr}/v1/chat/completions"),
            vision_url: format!("http://{model_addr}/v1/chat/completions"),
            text_model: "fm-text".into(),
            vision_model: "fm-vision".into(),
            slots: Arc::new(Semaphore::new(2)),
        };
        let gateway_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let gateway_addr = gateway_listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(gateway_listener, router(state)).await.unwrap() });
        let client = reqwest::Client::new();
        let base = format!("http://{gateway_addr}/api/ai");
        let complete = client
            .post(format!("{base}/complete"))
            .header("x-api-key", "test-secret")
            .json(&json!({ "system": "s", "prompt": "p", "max_tokens": 20 }))
            .send()
            .await
            .unwrap();
        assert_eq!(complete.status(), StatusCode::OK);
        assert_eq!(
            complete.json::<Value>().await.unwrap()["result"],
            "{\"ok\":true}"
        );
        let vision = client.post(format!("{base}/vision"))
            .header("x-api-key", "test-secret")
            .json(&json!({ "messages": [{ "role": "system", "content": "s" }, { "role": "user", "content": "p" }], "max_tokens": 20 }))
            .send().await.unwrap();
        assert_eq!(vision.status(), StatusCode::OK);
        assert_eq!(
            vision.json::<Value>().await.unwrap()["choices"][0]["message"]["content"],
            "{\"ok\":true}"
        );
    }
}
