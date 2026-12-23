//! Access to the DynamoDB row store.
//!
//! Rows are JSON payloads addressed by `pk` / `sk`. Sort keys stay
//! `KEY#<json primary key values>`; partition keys are scoped by domain and
//! owner/entity so user reads do not scan every user's rows:
//!
//! - `TABLE#<domain>`: intentionally global domains only (`users`, community
//!   top-level feed).
//! - `TABLE#<domain>#USER#<user_id>`: rows owned by one user.
//! - `TABLE#<domain>#USER#<user_id>#DATE#<date>` / `#DAY#<day>`: dated rows.
//! - `TABLE#<domain>#<KIND>#<id>`: per-entity partitions (posts, likes,
//!   replies, identity lookups, etc.).

use aws_sdk_dynamodb::types::{AttributeValue, Delete, Put, TransactWriteItem};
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

pub fn table_partition(source_table: &str) -> String {
    format!("TABLE#{source_table}")
}

pub fn scope_partition(source_table: &str, scope: &str) -> String {
    format!("TABLE#{source_table}#{scope}")
}

pub fn user_partition(source_table: &str, user_id: &str) -> String {
    scope_partition(source_table, &format!("USER#{user_id}"))
}

pub fn user_date_partition(source_table: &str, user_id: &str, date: &str) -> String {
    scope_partition(source_table, &format!("USER#{user_id}#DATE#{date}"))
}

pub fn user_day_partition(source_table: &str, user_id: &str, day: &str) -> String {
    scope_partition(source_table, &format!("USER#{user_id}#DAY#{day}"))
}

pub fn day_partition(source_table: &str, day: &str) -> String {
    scope_partition(source_table, &format!("DAY#{day}"))
}

pub fn entity_partition(source_table: &str, kind: &str, id: &str) -> String {
    scope_partition(source_table, &format!("{kind}#{id}"))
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

    /// Query one partition. Callers must use a scoped partition for per-user
    /// or per-entity data; `TABLE#users` and the community feed are the only
    /// intentionally global partitions.
    pub async fn query(&self, pk: &str) -> Result<Vec<DynamoRow>, String> {
        let mut rows = Vec::new();
        let mut next = None;
        loop {
            let mut request = self
                .client
                .query()
                .table_name(&self.table)
                .consistent_read(true)
                .key_condition_expression("pk = :pk")
                .expression_attribute_values(":pk", AttributeValue::S(pk.to_owned()));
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
        pk: &str,
        sk: &str,
        payload: &Value,
        expected_old: Option<&str>,
    ) -> Result<(), String> {
        self.put_with_ttl(pk, sk, payload, expected_old, None).await
    }

    pub async fn put_with_ttl(
        &self,
        pk: &str,
        sk: &str,
        payload: &Value,
        expected_old: Option<&str>,
        ttl: Option<i64>,
    ) -> Result<(), String> {
        let serialized = serde_json::to_string(payload).map_err(|error| error.to_string())?;
        let mut request = self
            .client
            .put_item()
            .table_name(&self.table)
            .item("pk", AttributeValue::S(pk.to_owned()))
            .item("sk", AttributeValue::S(sk.to_owned()))
            .item("payload", AttributeValue::S(serialized));
        if let Some(ttl) = ttl {
            request = request.item("ttl", AttributeValue::N(ttl.to_string()));
        }
        request = match expected_old {
            Some(old) => request
                .condition_expression("payload = :old")
                .expression_attribute_values(":old", AttributeValue::S(old.to_owned())),
            None => request
                .condition_expression("attribute_not_exists(pk) AND attribute_not_exists(sk)"),
        };
        request.send().await.map_err(|error| error.to_string())?;
        Ok(())
    }

    pub async fn delete_if_unchanged(
        &self,
        pk: &str,
        sk: &str,
        old_payload: &str,
    ) -> Result<(), String> {
        self.client
            .delete_item()
            .table_name(&self.table)
            .key("pk", AttributeValue::S(pk.to_owned()))
            .key("sk", AttributeValue::S(sk.to_owned()))
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(old_payload.to_owned()))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn put_item(
        &self,
        pk: &str,
        sk: &str,
        payload: &Value,
        expected_old: Option<&str>,
        ttl: Option<i64>,
    ) -> Result<TransactWriteItem, String> {
        let serialized = serde_json::to_string(payload).map_err(|error| error.to_string())?;
        let mut put = Put::builder()
            .table_name(&self.table)
            .item("pk", AttributeValue::S(pk.to_owned()))
            .item("sk", AttributeValue::S(sk.to_owned()))
            .item("payload", AttributeValue::S(serialized));
        if let Some(ttl) = ttl {
            put = put.item("ttl", AttributeValue::N(ttl.to_string()));
        }
        put = match expected_old {
            Some(old) => put
                .condition_expression("payload = :old")
                .expression_attribute_values(":old", AttributeValue::S(old.to_owned())),
            None => {
                put.condition_expression("attribute_not_exists(pk) AND attribute_not_exists(sk)")
            }
        };
        Ok(TransactWriteItem::builder()
            .put(put.build().map_err(|error| error.to_string())?)
            .build())
    }

    pub fn delete_item(
        &self,
        pk: &str,
        sk: &str,
        old_payload: &str,
    ) -> Result<TransactWriteItem, String> {
        let delete = Delete::builder()
            .table_name(&self.table)
            .key("pk", AttributeValue::S(pk.to_owned()))
            .key("sk", AttributeValue::S(sk.to_owned()))
            .condition_expression("payload = :old")
            .expression_attribute_values(":old", AttributeValue::S(old_payload.to_owned()))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(TransactWriteItem::builder().delete(delete).build())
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
    fn key_matches_expected_format() {
        assert_eq!(DynamoStore::key_for_id("abc"), "KEY#[\"abc\"]");
    }

    #[test]
    fn partitions_are_scoped_by_owner_or_entity() {
        assert_eq!(table_partition("users"), "TABLE#users");
        assert_eq!(
            user_partition("daily_logs", "u1"),
            "TABLE#daily_logs#USER#u1"
        );
        assert_eq!(
            user_date_partition("meal_plans", "u1", "2026-12-23"),
            "TABLE#meal_plans#USER#u1#DATE#2026-12-23"
        );
        assert_eq!(
            user_day_partition("ai_quota", "u1", "2026-12-23"),
            "TABLE#ai_quota#USER#u1#DAY#2026-12-23"
        );
        assert_eq!(
            day_partition("ai_quota_seen", "2026-12-23"),
            "TABLE#ai_quota_seen#DAY#2026-12-23"
        );
        assert_eq!(
            entity_partition("community_likes", "POST", "p1"),
            "TABLE#community_likes#POST#p1"
        );
    }
}
