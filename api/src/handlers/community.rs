//! Community feed, posts, likes, replies, reshares, notifications, reports,
//! and blocks.
//!
//! The front end sends lightweight "GraphQL" requests
//! (`{ query: "query feed(...)", variables: {...} }`). The old service only
//! dispatched on the operation name, so this module does the same and returns
//! `{ "data": ... }` / `{ "errors": [...] }`.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::app::AppState;
use crate::auth;
use crate::error::{ApiError, ApiResult};
use crate::media;

#[derive(Deserialize)]
struct GraphqlRequest {
    query: String,
    variables: Option<Value>,
}

fn operation_name(query: &str) -> String {
    let trimmed = query.trim_start();
    let rest = trimmed
        .strip_prefix("query")
        .or_else(|| trimmed.strip_prefix("mutation"))
        .unwrap_or("");
    rest.trim_start()
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect()
}

fn ok(data: Value) -> Value {
    json!({ "data": data })
}

fn gql_err(message: impl Into<String>) -> Value {
    json!({ "errors": [{ "message": message.into() }] })
}

/// POST /v1/community/graphql
pub async fn graphql(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&headers, &state.config)?;
    let request: GraphqlRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let variables = request.variables.unwrap_or_else(|| json!({}));
    let operation = operation_name(&request.query);
    let user_id = auth_user.user_id.as_str();

    let result = super::community_dynamo::execute(
        &state.dynamo,
        &state.config,
        user_id,
        &operation,
        &variables,
    )
    .await;
    let mut response = match result {
        Ok(data) => ok(data),
        Err(message) => gql_err(message),
    };
    media::sign_response(&mut response, &state.config);
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::super::community_dynamo::sanitize_card;
    use serde_json::json;

    #[test]
    fn card_requires_a_known_kind_and_title() {
        assert!(sanitize_card(Some(&json!({ "kind": "progress" }))).is_err());
        assert!(sanitize_card(Some(&json!({ "kind": "hack", "title": "no" }))).is_err());
        assert!(sanitize_card(Some(&json!({ "kind": "progress", "title": "Week" }))).is_ok());
    }

    #[test]
    fn card_is_bounded_and_keeps_only_plain_fields() {
        let stats: Vec<_> = (0..9)
            .map(|_| json!({ "label": "L".repeat(80), "value": "V".repeat(80) }))
            .collect();
        let clean = sanitize_card(Some(&json!({
            "kind": "meal",
            "title": "T".repeat(200),
            "subtitle": "S".repeat(300),
            "body": "B".repeat(2000),
            "footnote": "F".repeat(300),
            "date": "D".repeat(80),
            "stats": stats,
            "url": "https://evil.example",
            "html": "<script>alert(1)</script>",
        })))
        .unwrap()
        .unwrap();

        assert_eq!(clean["title"].as_str().unwrap().chars().count(), 120);
        assert_eq!(clean["subtitle"].as_str().unwrap().chars().count(), 160);
        assert_eq!(clean["body"].as_str().unwrap().chars().count(), 800);
        assert_eq!(clean["footnote"].as_str().unwrap().chars().count(), 120);
        assert_eq!(clean["date"].as_str().unwrap().chars().count(), 40);
        assert_eq!(clean["stats"].as_array().unwrap().len(), 6);
        assert_eq!(
            clean["stats"][0]["label"].as_str().unwrap().chars().count(),
            40
        );
        assert!(clean.get("url").is_none());
        assert!(clean.get("html").is_none());
    }

    #[test]
    fn null_card_is_absent() {
        assert!(sanitize_card(Some(&json!(null))).unwrap().is_none());
        assert!(sanitize_card(None).unwrap().is_none());
    }
}
