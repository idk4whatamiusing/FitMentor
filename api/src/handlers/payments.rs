//! Polar.sh payments: checkout sessions, subscription lookup, webhooks.

use aws_sdk_dynamodb::types::{AttributeValue, Delete, Put, TransactWriteItem};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use base64::Engine as _;
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;

use crate::app::AppState;
use crate::auth;
use crate::config::Config;
use crate::dynamo::{user_partition, DynamoStore};
use crate::dynamo_user;
use crate::error::{ApiError, ApiResult};

type HmacSha256 = Hmac<Sha256>;

fn tier_for(config: &Config, product_id: &str, price_id: &str) -> &'static str {
    let unlimited = (!config.polar_unlimited_product_id.is_empty()
        && product_id == config.polar_unlimited_product_id)
        || (!config.polar_unlimited_price_id.is_empty()
            && price_id == config.polar_unlimited_price_id);
    if unlimited {
        return "unlimited";
    }
    let premium = (!config.polar_premium_product_id.is_empty()
        && product_id == config.polar_premium_product_id)
        || (!config.polar_premium_price_id.is_empty() && price_id == config.polar_premium_price_id);
    if premium {
        return "premium";
    }
    let pro = (!config.polar_pro_product_id.is_empty()
        && product_id == config.polar_pro_product_id)
        || (!config.polar_pro_price_id.is_empty() && price_id == config.polar_pro_price_id);
    if pro {
        return "pro";
    }
    "free"
}

/// POST /v1/subscriptions/checkout
pub async fn checkout(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    // Checkout metadata is keyed by the account subject; make sure the
    // account actually exists before creating a Polar checkout.
    let (account, _) = dynamo_user::find_user(&state.dynamo, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .ok_or(ApiError::Unauthorized)?;
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;

    let tier = body.get("tier").and_then(Value::as_str).unwrap_or("");
    let product_id = match tier {
        "unlimited" => state.config.polar_unlimited_product_id.as_str(),
        "premium" => state.config.polar_premium_product_id.as_str(),
        "pro" => state.config.polar_pro_product_id.as_str(),
        _ => {
            return Err(ApiError::BadRequest(
                "Invalid tier. Must be 'unlimited', 'premium' or 'pro'.".into(),
            ))
        }
    };

    if state.config.polar_access_token.is_empty() || product_id.is_empty() {
        return Err(ApiError::BadRequest(
            "Polar is not configured. Set POLAR_ACCESS_TOKEN and product IDs.".into(),
        ));
    }

    // Return the user to the page they started checkout from (paywall popup
    // lives on landing/settings/coach/home) — allowlisted paths only.
    let return_to = body
        .get("returnTo")
        .and_then(Value::as_str)
        .unwrap_or("/settings");
    let return_to = match return_to {
        "/" | "/settings" | "/coach" | "/home" => return_to,
        _ => "/settings",
    };
    let anchor = match return_to {
        "/settings" => "#plan",
        "/" => "#pricing",
        _ => "",
    };
    let success_url = format!(
        "{}{}?checkout=success{}",
        state.config.app_url.trim_end_matches('/'),
        return_to,
        anchor
    );
    let mut payload = json!({
        "products": [product_id],
        "success_url": success_url,
        "customer_external_id": account.cf_access_sub,
        "metadata": {
            "user_id": account.cf_access_sub,
            "tier": tier,
        },
    });
    if !auth_user.email.is_empty() {
        payload["customer_email"] = json!(auth_user.email);
    }

    let url = format!(
        "{}/v1/checkouts/",
        state.config.polar_api_base.trim_end_matches('/')
    );
    let response = state
        .http
        .post(url)
        .bearer_auth(&state.config.polar_access_token)
        .json(&payload)
        .send()
        .await
        .map_err(|error| ApiError::Internal(format!("Polar request failed: {error}")))?;

    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        // Do not echo the provider's error body back to the client; it can
        // contain account/configuration details.
        tracing::error!(%status, "Polar checkout failed");
        return Err(ApiError::ServiceUnavailable(
            "Checkout is temporarily unavailable. Please try again.".into(),
        ));
    }

    let data: Value = serde_json::from_str(&text)
        .map_err(|_| ApiError::Internal("Failed to parse Polar response".into()))?;
    let checkout_url = data
        .get("url")
        .and_then(Value::as_str)
        .or_else(|| data.get("checkout_url").and_then(Value::as_str))
        .ok_or_else(|| ApiError::Internal("No checkout URL in Polar response".into()))?;

    Ok(Json(json!({ "checkout_url": checkout_url })))
}

async fn create_customer_portal_session(
    state: &AppState,
    payload: Value,
) -> Result<String, ApiError> {
    let url = format!(
        "{}/v1/customer-sessions/",
        state.config.polar_api_base.trim_end_matches('/')
    );
    let response = state
        .http
        .post(url)
        .bearer_auth(&state.config.polar_access_token)
        .json(&payload)
        .send()
        .await
        .map_err(|error| ApiError::Internal(format!("Polar request failed: {error}")))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        tracing::error!(%status, "Polar customer session failed");
        return Err(ApiError::ServiceUnavailable(
            "Billing portal is temporarily unavailable. Please try again.".into(),
        ));
    }
    let data: Value = serde_json::from_str(&text)
        .map_err(|_| ApiError::Internal("Failed to parse Polar response".into()))?;
    data.get("customer_portal_url")
        .and_then(Value::as_str)
        .filter(|url| url.starts_with("https://"))
        .map(str::to_owned)
        .ok_or_else(|| ApiError::Internal("No customer portal URL in Polar response".into()))
}

/// POST /v1/subscriptions/portal-session — creates a short-lived Polar
/// customer-portal session for the signed-in user so they can manage or
/// cancel billing without hunting for a receipt email.
pub async fn portal_session(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    if state.config.polar_access_token.is_empty() {
        return Err(ApiError::ServiceUnavailable(
            "Billing portal is not configured".into(),
        ));
    }
    let return_url = format!(
        "{}/settings#plan",
        state.config.app_url.trim_end_matches('/')
    );
    // Preferred: the customer Polar linked via customer_external_id at checkout.
    match create_customer_portal_session(
        &state,
        json!({
            "external_customer_id": auth_user.user_id,
            "return_url": return_url,
        }),
    )
    .await
    {
        Ok(url) => return Ok(Json(json!({ "portal_url": url }))),
        Err(error) => {
            if auth_user.email.trim().is_empty() {
                return Err(error);
            }
        }
    }
    // Fallback for customers created before external IDs were sent: look the
    // Polar customer up by the account email (unique within the organization).
    let list_url = format!(
        "{}/v1/customers/",
        state.config.polar_api_base.trim_end_matches('/')
    );
    let response = state
        .http
        .get(list_url)
        .query(&[("email", auth_user.email.as_str()), ("limit", "10")])
        .bearer_auth(&state.config.polar_access_token)
        .send()
        .await
        .map_err(|error| ApiError::Internal(format!("Polar request failed: {error}")))?;
    if !response.status().is_success() {
        return Err(ApiError::ServiceUnavailable(
            "Billing portal is temporarily unavailable. Please try again.".into(),
        ));
    }
    let data: Value = response
        .json()
        .await
        .map_err(|_| ApiError::Internal("Failed to parse Polar response".into()))?;
    let customer_id = data
        .get("items")
        .and_then(Value::as_array)
        .and_then(|items| {
            items.iter().find(|item| {
                item.get("email")
                    .and_then(Value::as_str)
                    .is_some_and(|email| email.eq_ignore_ascii_case(&auth_user.email))
            })
        })
        .and_then(|item| item.get("id"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| {
            ApiError::ServiceUnavailable("No Polar customer found for this account".into())
        })?;
    let url = create_customer_portal_session(
        &state,
        json!({ "customer_id": customer_id, "return_url": return_url }),
    )
    .await?;
    Ok(Json(json!({ "portal_url": url })))
}

#[derive(serde::Deserialize)]
struct SubscriptionRow {
    tier: String,
    status: String,
    current_period_start: Option<String>,
    current_period_end: Option<String>,
    cancel_at_period_end: i64,
}

/// GET /v1/user/subscription
pub async fn get_subscription(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let auth_user = auth::require_user(&state, &headers).await?;
    let store = &state.dynamo;
    let user_id = dynamo_user::find_user(store, &auth_user.user_id)
        .await
        .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        .map(|(user, _)| user.id);
    let Some(user_id) = user_id else {
        return Ok(Json(json!({ "data": { "subscription": null } })));
    };
    let mut rows = store
        .query(&user_partition("subscriptions", &user_id))
        .await
        .map_err(|_| ApiError::Internal("subscription lookup failed".into()))?;
    rows.retain(|row| row.payload.get("user_id").and_then(Value::as_str) == Some(&user_id));
    rows.sort_by(|a, b| {
        b.payload["updated_at"]
            .as_str()
            .cmp(&a.payload["updated_at"].as_str())
    });
    let row: Option<SubscriptionRow> = rows
        .first()
        .map(|row| serde_json::from_value(row.payload.clone()))
        .transpose()
        .map_err(|_| ApiError::Internal("subscription data is invalid".into()))?;
    match row {
        Some(row) => Ok(Json(json!({
            "data": { "subscription": {
                "tier": row.tier,
                "status": row.status,
                "currentPeriodStart": row.current_period_start,
                "currentPeriodEnd": row.current_period_end,
                "cancelAtPeriodEnd": row.cancel_at_period_end != 0,
            }}
        }))),
        None => Ok(Json(json!({ "data": { "subscription": null } }))),
    }
}

/// POST /v1/webhooks/polar
pub async fn webhook(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let secret = &state.config.polar_webhook_secret;
    if secret.is_empty() {
        return Err(ApiError::Internal(
            "Polar webhook secret is not configured".into(),
        ));
    }
    let Some(verified) = verify_webhook(&headers, &body, secret, Utc::now().timestamp()) else {
        return Err(ApiError::Unauthorized);
    };

    let payload: Value =
        serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest("invalid json".into()))?;
    let event_type = payload
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let data = payload.get("data").cloned().unwrap_or(Value::Null);

    // Polar (Standard Webhooks) retries with the same webhook-id. Claim it
    // before processing so duplicate deliveries are acknowledged without
    // re-applying subscription state.
    let dedupe_id = verified.event_id.as_deref();
    if let Some(id) = dedupe_id {
        if !claim_webhook_event(&state.dynamo, id, event_type).await? {
            tracing::info!(event_type, "duplicate Polar webhook ignored");
            return Ok(Json(json!({ "received": true })));
        }
    } else {
        tracing::warn!(
            "legacy Polar webhook signature without webhook-id; replay protection is limited"
        );
    }
    tracing::info!(event_type, "Polar webhook received");

    if let Err(error) = process_webhook_event(&state, event_type, &data).await {
        // Release the claim so a retried delivery can succeed.
        if let Some(id) = dedupe_id {
            release_webhook_event(&state.dynamo, id).await;
        }
        return Err(error);
    }

    Ok(Json(json!({ "received": true })))
}

async fn process_webhook_event(
    state: &AppState,
    event_type: &str,
    data: &Value,
) -> Result<(), ApiError> {
    match event_type {
        "subscription.created" | "subscription.active" | "subscription.updated" => {
            process_subscription(state, data, "active").await?;
        }
        "subscription.uncanceled" | "subscription.resumed" | "subscription.cycled" => {
            process_subscription(state, data, "active").await?;
        }
        "subscription.canceled" => {
            process_subscription(state, data, "canceled").await?;
        }
        "subscription.revoked" => {
            process_subscription(state, data, "revoked").await?;
        }
        "subscription.past_due" => {
            process_subscription(state, data, "past_due").await?;
        }
        "subscription.paused" => {
            process_subscription(state, data, "paused").await?;
        }
        "order.paid" => {
            if let Some(subscription) = data.get("subscription") {
                process_subscription(state, subscription, "active").await?;
            } else {
                tracing::info!("order.paid without embedded subscription; ignoring");
            }
        }
        _ => {}
    }
    Ok(())
}

const WEBHOOK_TIMESTAMP_TOLERANCE_SECS: i64 = 300;
const WEBHOOK_DEDUPE_TTL_SECS: i64 = 7 * 86_400;
const WEBHOOK_MAX_ID_LEN: usize = 256;

fn webhook_event_partition() -> String {
    crate::dynamo::table_partition("polar_webhook_events")
}

fn webhook_event_key(id: &str) -> String {
    use sha2::Digest as _;
    let digest = hex::encode(Sha256::digest(id.as_bytes()));
    DynamoStore::key_for_id(&digest)
}

async fn claim_webhook_event(
    store: &DynamoStore,
    id: &str,
    event_type: &str,
) -> Result<bool, ApiError> {
    let pk = webhook_event_partition();
    let sk = webhook_event_key(id);
    let now = Utc::now().timestamp();
    let payload = json!({
        "webhook_id": id,
        "type": event_type,
        "received_at": now,
    });
    match store
        .put_with_ttl(
            &pk,
            &sk,
            &payload,
            None,
            Some(now + WEBHOOK_DEDUPE_TTL_SECS),
        )
        .await
    {
        Ok(()) => Ok(true),
        Err(_) => match store.get_fresh(&pk, &sk).await {
            Ok(Some(_)) => Ok(false),
            Ok(None) => Err(ApiError::Internal("webhook dedupe failed".into())),
            Err(_) => Err(ApiError::Internal("webhook dedupe failed".into())),
        },
    }
}

async fn release_webhook_event(store: &DynamoStore, id: &str) {
    let _ = store
        .delete(&webhook_event_partition(), &webhook_event_key(id))
        .await;
}

async fn process_subscription(
    state: &AppState,
    data: &Value,
    fallback_status: &str,
) -> Result<(), ApiError> {
    let polar_sub_id = data
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| data.get("subscription_id").and_then(Value::as_str))
        .unwrap_or("");
    if polar_sub_id.is_empty() {
        tracing::warn!("Polar subscription event without an id");
        return Ok(());
    }

    let status = data
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or(fallback_status);
    let product_id = data.get("product_id").and_then(Value::as_str).unwrap_or("");
    let price_id = data.get("price_id").and_then(Value::as_str).unwrap_or("");
    let period_start = data.get("current_period_start").and_then(Value::as_str);
    let period_end = data.get("current_period_end").and_then(Value::as_str);
    let cancel = data
        .get("cancel_at_period_end")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let customer_id = data
        .get("customer_id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| {
            data.get("customer")
                .and_then(|customer| customer.get("id"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        });

    let store = &state.dynamo;
    let resolved = resolve_user_dynamo(store, data).await?;
    let Some(user_id) = resolved else {
        tracing::warn!("Polar event could not resolve a FitMentor user");
        return Ok(());
    };

    let existing = store
        .query(&user_partition("subscriptions", &user_id))
        .await
        .map_err(|_| ApiError::Internal("subscription lookup failed".into()))?
        .into_iter()
        .find(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(&user_id)
                || row.payload.get("polar_sub_id").and_then(Value::as_str) == Some(polar_sub_id)
        })
        .map(|row| serde_json::from_value::<ExistingSubscription>(row.payload))
        .transpose()
        .map_err(|_| ApiError::Internal("subscription data is invalid".into()))?;

    let product_id = if product_id.is_empty() {
        existing
            .as_ref()
            .map(|row| row.polar_product_id.as_str())
            .unwrap_or("")
    } else {
        product_id
    };
    let price_id = if price_id.is_empty() {
        existing
            .as_ref()
            .map(|row| row.polar_price_id.as_str())
            .unwrap_or("")
    } else {
        price_id
    };
    let mut tier = tier_for(&state.config, product_id, price_id).to_string();
    if tier == "free" {
        if let Some(existing) = &existing {
            if existing.tier != "free" {
                tier = existing.tier.clone();
            }
        }
    }

    upsert_subscription_dynamo(
        store,
        &user_id,
        polar_sub_id,
        product_id,
        price_id,
        &tier,
        status,
        period_start,
        period_end,
        cancel,
        customer_id.as_deref(),
    )
    .await
}

#[derive(serde::Deserialize)]
struct ExistingSubscription {
    tier: String,
    polar_product_id: String,
    polar_price_id: String,
}

async fn resolve_user_dynamo(
    store: &DynamoStore,
    data: &Value,
) -> Result<Option<String>, ApiError> {
    let subject = data
        .get("metadata")
        .and_then(|metadata| metadata.get("user_id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if !subject.is_empty() {
        if let Some((user, _)) = dynamo_user::find_user(store, subject)
            .await
            .map_err(|_| ApiError::Internal("account lookup failed".into()))?
        {
            return Ok(Some(user.id));
        }
    }
    let email = data
        .get("customer")
        .and_then(|customer| customer.get("email"))
        .and_then(Value::as_str)
        .or_else(|| data.get("user_email").and_then(Value::as_str))
        .or_else(|| data.get("customer_email").and_then(Value::as_str))
        .unwrap_or("");
    if !email.is_empty() {
        return dynamo_user::find_user_by_email(store, email)
            .await
            .map(|user| user.map(|user| user.id))
            .map_err(|_| ApiError::Internal("account lookup failed".into()));
    }
    Ok(None)
}

fn polar_guard_put(
    store: &DynamoStore,
    polar_sub_id: &str,
    user_id: &str,
) -> Result<TransactWriteItem, ApiError> {
    let put = Put::builder()
        .table_name(store.table_name())
        .item("pk", AttributeValue::S(format!("POLAR#SUB#{polar_sub_id}")))
        .item("sk", AttributeValue::S("LOOKUP".into()))
        .item(
            "payload",
            AttributeValue::S(json!({ "user_id": user_id }).to_string()),
        )
        .condition_expression("attribute_not_exists(pk)")
        .build()
        .map_err(|_| ApiError::Internal("subscription update failed".into()))?;
    Ok(TransactWriteItem::builder().put(put).build())
}

fn subscription_put(
    store: &DynamoStore,
    partition: &str,
    key: &str,
    payload: &Value,
    old: Option<&str>,
) -> Result<TransactWriteItem, ApiError> {
    let mut put = Put::builder()
        .table_name(store.table_name())
        .item("pk", AttributeValue::S(partition.into()))
        .item("sk", AttributeValue::S(key.into()))
        .item("payload", AttributeValue::S(payload.to_string()));
    put = match old {
        Some(value) => put
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(value.into())),
        None => put.condition_expression("attribute_not_exists(pk) AND attribute_not_exists(sk)"),
    };
    Ok(TransactWriteItem::builder()
        .put(
            put.build()
                .map_err(|_| ApiError::Internal("subscription update failed".into()))?,
        )
        .build())
}

#[allow(clippy::too_many_arguments)]
async fn upsert_subscription_dynamo(
    store: &DynamoStore,
    user_id: &str,
    polar_sub_id: &str,
    product_id: &str,
    price_id: &str,
    tier: &str,
    status: &str,
    period_start: Option<&str>,
    period_end: Option<&str>,
    cancel: bool,
    customer_id: Option<&str>,
) -> Result<(), ApiError> {
    let partition = user_partition("subscriptions", user_id);
    for _ in 0..5 {
        let rows = store
            .query(&partition)
            .await
            .map_err(|_| ApiError::Internal("subscription lookup failed".into()))?;
        let old = rows.into_iter().find(|row| {
            row.payload.get("user_id").and_then(Value::as_str) == Some(user_id)
                || row.payload.get("polar_sub_id").and_then(Value::as_str) == Some(polar_sub_id)
        });
        if old
            .as_ref()
            .is_some_and(|row| row.payload["user_id"].as_str() != Some(user_id))
        {
            return Err(ApiError::Unauthorized);
        }
        let id = old
            .as_ref()
            .and_then(|row| row.payload["id"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("subscription:{user_id}"));
        let now = crate::db::now_text();
        let created_at = old
            .as_ref()
            .and_then(|row| row.payload.get("created_at"))
            .cloned()
            .unwrap_or_else(|| json!(now));
        let payload = json!({
            "id": id,
            "user_id": user_id,
            "polar_sub_id": polar_sub_id,
            "polar_product_id": product_id,
            "polar_price_id": price_id,
            "tier": tier,
            "status": status,
            "current_period_start": period_start,
            "current_period_end": period_end,
            "cancel_at_period_end": i64::from(cancel),
            "polar_customer_id": customer_id
                .map(|value| json!(value))
                .or_else(|| {
                    old.as_ref()
                        .and_then(|row| row.payload.get("polar_customer_id").cloned())
                })
                .unwrap_or(Value::Null),
            "created_at": created_at,
            "updated_at": now,
        });
        let key = old
            .as_ref()
            .map(|row| row.key.clone())
            .unwrap_or_else(|| DynamoStore::key_for_id(&id));
        let previous_sub = old
            .as_ref()
            .and_then(|row| row.payload["polar_sub_id"].as_str());
        if previous_sub == Some(polar_sub_id) {
            let guard = store
                .get(&format!("POLAR#SUB#{polar_sub_id}"), "LOOKUP")
                .await
                .map_err(|_| ApiError::Internal("subscription lookup failed".into()))?
                .ok_or_else(|| ApiError::Internal("subscription lookup is missing".into()))?;
            if guard.payload["user_id"].as_str() != Some(user_id) {
                return Err(ApiError::Unauthorized);
            }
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
                return Ok(());
            }
            continue;
        }
        let mut actions = Vec::new();
        let existing_guard = store
            .get(&format!("POLAR#SUB#{polar_sub_id}"), "LOOKUP")
            .await
            .map_err(|_| ApiError::Internal("subscription lookup failed".into()))?;
        if let Some(guard) = existing_guard {
            if guard.payload["user_id"].as_str() != Some(user_id) {
                return Err(ApiError::Unauthorized);
            }
        } else {
            actions.push(polar_guard_put(store, polar_sub_id, user_id)?);
        }
        if let Some(previous_sub) = previous_sub {
            let guard = store
                .get(&format!("POLAR#SUB#{previous_sub}"), "LOOKUP")
                .await
                .map_err(|_| ApiError::Internal("subscription lookup failed".into()))?
                .ok_or_else(|| ApiError::Internal("subscription lookup is missing".into()))?;
            if guard.payload["user_id"].as_str() != Some(user_id) {
                return Err(ApiError::Internal("subscription lookup is invalid".into()));
            }
            let delete = Delete::builder()
                .table_name(store.table_name())
                .key("pk", AttributeValue::S(format!("POLAR#SUB#{previous_sub}")))
                .key("sk", AttributeValue::S("LOOKUP".into()))
                .condition_expression("payload = :old")
                .expression_attribute_values(":old", AttributeValue::S(guard.raw_payload))
                .build()
                .map_err(|_| ApiError::Internal("subscription update failed".into()))?;
            actions.push(TransactWriteItem::builder().delete(delete).build());
        }
        actions.push(subscription_put(
            store,
            &partition,
            &key,
            &payload,
            old.as_ref().map(|row| row.raw_payload.as_str()),
        )?);
        if store.transact(actions).await.is_ok() {
            return Ok(());
        }
    }
    Err(ApiError::Internal("subscription update failed".into()))
}

#[derive(Debug, PartialEq, Eq)]
struct VerifiedWebhook {
    event_id: Option<String>,
}

fn timestamp_within_tolerance(timestamp: &str, now: i64) -> bool {
    let Ok(parsed) = timestamp.trim().parse::<i64>() else {
        return false;
    };
    (now - parsed).abs() <= WEBHOOK_TIMESTAMP_TOLERANCE_SECS
}

fn verify_webhook(
    headers: &HeaderMap,
    body: &[u8],
    secret: &str,
    now: i64,
) -> Option<VerifiedWebhook> {
    // Standard Webhooks signature: `webhook-id`, `webhook-timestamp`,
    // `webhook-signature: v1,<base64>`. The timestamp must be recent so a
    // captured delivery cannot be replayed indefinitely.
    if let (Some(id), Some(timestamp), Some(signature)) = (
        headers
            .get("webhook-id")
            .and_then(|value| value.to_str().ok()),
        headers
            .get("webhook-timestamp")
            .and_then(|value| value.to_str().ok()),
        headers
            .get("webhook-signature")
            .and_then(|value| value.to_str().ok()),
    ) {
        if id.is_empty() || id.len() > WEBHOOK_MAX_ID_LEN {
            return None;
        }
        if !timestamp_within_tolerance(timestamp, now) {
            return None;
        }
        let key = secret.strip_prefix("whsec_").unwrap_or(secret);
        let key = base64::engine::general_purpose::STANDARD.decode(key).ok()?;
        let mut signed = Vec::with_capacity(id.len() + timestamp.len() + body.len() + 2);
        signed.extend_from_slice(id.as_bytes());
        signed.push(b'.');
        signed.extend_from_slice(timestamp.as_bytes());
        signed.push(b'.');
        signed.extend_from_slice(body);
        for part in signature.split(' ') {
            if let Some(expected) = part.strip_prefix("v1,") {
                if let Ok(expected) = base64::engine::general_purpose::STANDARD.decode(expected) {
                    if verify_hmac(&key, &signed, &expected) {
                        return Some(VerifiedWebhook {
                            event_id: Some(id.to_string()),
                        });
                    }
                }
            }
        }
        return None;
    }

    None
}

fn verify_hmac(key: &[u8], data: &[u8], expected: &[u8]) -> bool {
    let Ok(mut mac) = HmacSha256::new_from_slice(key) else {
        return false;
    };
    mac.update(data);
    let actual = mac.finalize().into_bytes();
    constant_time_eq(actual.as_slice(), expected)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn standard_signature(secret: &str, id: &str, timestamp: &str, body: &[u8]) -> String {
        let key = secret.strip_prefix("whsec_").unwrap_or(secret);
        let key = base64::engine::general_purpose::STANDARD
            .decode(key)
            .expect("valid key");
        let mut signed = Vec::new();
        signed.extend_from_slice(id.as_bytes());
        signed.push(b'.');
        signed.extend_from_slice(timestamp.as_bytes());
        signed.push(b'.');
        signed.extend_from_slice(body);
        let mut mac = HmacSha256::new_from_slice(&key).expect("hmac key");
        mac.update(&signed);
        format!(
            "v1,{}",
            base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
        )
    }

    fn headers_with(pairs: &[(&'static str, String)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(*name, HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    #[test]
    fn standard_webhook_signature_accepts_fresh_and_rejects_stale() {
        let secret = "whsec_dGVzdC1zZWNyZXQ=";
        let body = br#"{"type":"subscription.active"}"#;
        let id = "msg_123";
        let timestamp = "1767225600";
        let signature = standard_signature(secret, id, timestamp, body);
        let headers = headers_with(&[
            ("webhook-id", id.to_string()),
            ("webhook-timestamp", timestamp.to_string()),
            ("webhook-signature", signature.clone()),
        ]);
        assert_eq!(
            verify_webhook(&headers, body, secret, 1_767_225_600),
            Some(VerifiedWebhook {
                event_id: Some(id.to_string())
            })
        );
        // Still valid inside the 5-minute tolerance.
        assert!(verify_webhook(&headers, body, secret, 1_767_225_899).is_some());
        // Stale or future-dated deliveries are rejected.
        assert!(verify_webhook(&headers, body, secret, 1_767_225_901).is_none());
        assert!(verify_webhook(&headers, body, secret, 1_767_225_299).is_none());
        // Tampered body is rejected.
        assert!(verify_webhook(&headers, b"{}", secret, 1_767_225_600).is_none());
        // Tampered id is rejected.
        let mut tampered = headers.clone();
        tampered.insert("webhook-id", HeaderValue::from_static("msg_other"));
        assert!(verify_webhook(&tampered, body, secret, 1_767_225_600).is_none());
    }

    #[test]
    fn legacy_webhook_signature_without_id_or_timestamp_is_rejected() {
        let secret = "legacy-secret";
        let body = br#"{"type":"order.paid"}"#;
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(body);
        let signature = hex::encode(mac.finalize().into_bytes());
        let headers = headers_with(&[("polar-signature", signature)]);
        assert!(verify_webhook(&headers, body, secret, 1_767_225_600).is_none());
        assert!(verify_webhook(&headers, b"{}", secret, 1_767_225_600).is_none());
    }

    #[test]
    fn timestamp_tolerance_rejects_malformed_values() {
        assert!(timestamp_within_tolerance("1767225600", 1_767_225_600));
        assert!(!timestamp_within_tolerance("not-a-number", 1_767_225_600));
        assert!(!timestamp_within_tolerance("", 1_767_225_600));
    }

    #[test]
    fn webhook_event_key_is_deterministic_and_does_not_expose_the_id() {
        let a = webhook_event_key("event-123");
        let b = webhook_event_key("event-123");
        let c = webhook_event_key("event-124");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(!a.contains("event-123"));
    }
}
