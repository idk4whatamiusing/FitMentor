//! Access to the staged DynamoDB row store.
//!
//! Rows retain their original PostgreSQL payload until each API domain has
//! been ported. The table uses `TABLE#name` / `KEY#[primary key values]`.

use aws_sdk_dynamodb::types::{AttributeValue, TransactWriteItem};
use aws_sdk_dynamodb::Client;
use serde_json::Value;

#[derive(Clone)]
pub struct DynamoStore {
    client: Client,
    table: String,
}

pub struct DynamoRow {
    pub key: String,
    pub payload: Value,
    pub raw_payload: String,
}

impl DynamoStore {
    pub fn new(client: Client, table: String) -> Self {
        Self { client, table }
    }

    pub fn key_for_id(id: &str) -> String {
        format!("KEY#{}", serde_json::json!([id]))
    }

    pub fn key_for_pair(first: &str, second: &str) -> String {
        format!("KEY#{}", serde_json::json!([first, second]))
    }

    pub fn table_name(&self) -> &str {
        &self.table
    }

    pub async fn get(&self, pk: &str, sk: &str) -> Result<Option<DynamoRow>, String> {
        let result = self
            .client
            .get_item()
            .table_name(&self.table)
            .key("pk", AttributeValue::S(pk.to_owned()))
            .key("sk", AttributeValue::S(sk.to_owned()))
            .consistent_read(true)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        result.item().map(parse_row).transpose()
    }

    pub async fn transact(&self, actions: Vec<TransactWriteItem>) -> Result<(), String> {
        self.client
            .transact_write_items()
            .set_transact_items(Some(actions))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub async fn list(&self, source_table: &str) -> Result<Vec<DynamoRow>, String> {
        let mut rows = Vec::new();
        let mut next = None;
        loop {
            let mut request = self
                .client
                .query()
                .table_name(&self.table)
                .consistent_read(true)
                .key_condition_expression("pk = :pk")
                .expression_attribute_values(
                    ":pk",
                    AttributeValue::S(format!("TABLE#{source_table}")),
                );
            if let Some(key) = next {
                request = request.set_exclusive_start_key(Some(key));
            }
            let response = request.send().await.map_err(|error| error.to_string())?;
            for item in response.items() {
                rows.push(parse_row(item)?);
            }
            next = response.last_evaluated_key().cloned();
            if next.is_none() {
                return Ok(rows);
            }
        }
    }

    /// Compare-and-swap protects an existing row against lost updates.
    /// New rows use deterministic keys in their caller to avoid duplicates.
    pub async fn put(
        &self,
        source_table: &str,
        key: &str,
        payload: &Value,
        expected_old: Option<&str>,
    ) -> Result<(), String> {
        let serialized = serde_json::to_string(payload).map_err(|error| error.to_string())?;
        let mut request = self
            .client
            .put_item()
            .table_name(&self.table)
            .item("pk", AttributeValue::S(format!("TABLE#{source_table}")))
            .item("sk", AttributeValue::S(key.to_owned()))
            .item("payload", AttributeValue::S(serialized));
        if source_table == "google_auth_states" {
            let expires = payload
                .get("expires_at")
                .and_then(Value::as_i64)
                .ok_or("auth state has no expiry")?;
            request = request.item("ttl", AttributeValue::N(expires.to_string()));
        }
        request = match expected_old {
            Some(old) => request
                .condition_expression("payload = :old")
                .expression_attribute_values(":old", AttributeValue::S(old.to_owned())),
            None => request.condition_expression("attribute_not_exists(pk)"),
        };
        request.send().await.map_err(|error| error.to_string())?;
        Ok(())
    }

    pub async fn delete_if_unchanged(
        &self,
        source_table: &str,
        key: &str,
        old_payload: &str,
    ) -> Result<(), String> {
        self.client
            .delete_item()
            .table_name(&self.table)
            .key("pk", AttributeValue::S(format!("TABLE#{source_table}")))
            .key("sk", AttributeValue::S(key.to_owned()))
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(old_payload.to_owned()))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn parse_row(
    item: &std::collections::HashMap<String, AttributeValue>,
) -> Result<DynamoRow, String> {
    let key = item
        .get("sk")
        .and_then(|value| value.as_s().ok())
        .ok_or("DynamoDB row has no sort key")?
        .to_owned();
    let raw_payload = item
        .get("payload")
        .and_then(|value| value.as_s().ok())
        .ok_or("DynamoDB row has no payload")?
        .to_owned();
    let payload = serde_json::from_str(&raw_payload)
        .map_err(|error| format!("invalid DynamoDB row payload: {error}"))?;
    Ok(DynamoRow {
        key,
        payload,
        raw_payload,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_matches_neon_copy_format() {
        assert_eq!(DynamoStore::key_for_id("abc"), "KEY#[\"abc\"]");
    }
}
