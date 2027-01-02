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

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aws_sdk_dynamodb::types::{AttributeValue, Delete, Put, TransactWriteItem};
use aws_sdk_dynamodb::Client;
use serde_json::Value;

/// In-process read cache TTL. Short enough that cross-instance staleness is
/// negligible (subscription activation polls for ~12s), long enough to absorb
/// the burst of repeated reads a single page load makes. Writes through this
/// store instance invalidate immediately; other instances expire naturally.
const READ_CACHE_TTL: Duration = Duration::from_secs(10);
const READ_CACHE_MAX_ENTRIES: usize = 512;

#[derive(Clone)]
pub struct DynamoStore {
    client: Client,
    table: String,
    cache: Arc<ReadCache>,
}

#[derive(Clone)]
pub struct DynamoRow {
    pub pk: String,
    pub key: String,
    pub payload: Value,
    pub raw_payload: String,
}

/// Tiny TTL cache for DynamoDB read results, shared by all clones of a store
/// (i.e. all handlers in one Lambda execution environment).
pub struct ReadCache {
    entries: Mutex<HashMap<String, (Instant, Vec<DynamoRow>)>>,
}

impl ReadCache {
    fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    fn get(&self, key: &str, now: Instant) -> Option<Vec<DynamoRow>> {
        let mut entries = self.entries.lock().ok()?;
        let (expires_at, rows) = entries.get(key)?;
        if *expires_at <= now {
            entries.remove(key);
            return None;
        }
        Some(rows.clone())
    }

    fn put(&self, key: String, rows: Vec<DynamoRow>, now: Instant) {
        if let Ok(mut entries) = self.entries.lock() {
            if entries.len() >= READ_CACHE_MAX_ENTRIES {
                entries.clear();
            }
            entries.insert(key, (now + READ_CACHE_TTL, rows));
        }
    }

    fn invalidate(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }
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

/// Skip caching oversized results (e.g. community feed partitions) so the
/// in-process cache cannot bloat a small Lambda's memory.
fn cacheable(rows: &[DynamoRow]) -> bool {
    rows.iter().map(|row| row.raw_payload.len()).sum::<usize>() <= 65_536
}

impl DynamoStore {
    pub fn new(client: Client, table: String) -> Self {
        Self {
            client,
            table,
            cache: Arc::new(ReadCache::new()),
        }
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

    /// Cheap liveness-of-dependency check for readiness probes. Uses GetItem
    /// (already granted to the Lambda role) on a never-written probe key
    /// instead of DescribeTable, which the execution role cannot call.
    pub async fn ping(&self) -> Result<(), String> {
        self.get_fresh("__health_probe__", "__probe__").await?;
        Ok(())
    }

    pub async fn get(&self, pk: &str, sk: &str) -> Result<Option<DynamoRow>, String> {
        let cache_key = format!("G\0{pk}\0{sk}");
        if let Some(rows) = self.cache.get(&cache_key, Instant::now()) {
            return Ok(rows.into_iter().next());
        }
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
        let row = result.item().map(parse_row).transpose()?;
        let rows: Vec<DynamoRow> = row.clone().into_iter().collect();
        if cacheable(&rows) {
            self.cache.put(cache_key, rows, Instant::now());
        }
        Ok(row)
    }

    /// Read straight from DynamoDB, bypassing the per-instance read cache.
    /// Used for security-sensitive checks like token revocation so a revoked
    /// token cannot keep working for the cache TTL on another warm instance.
    pub async fn get_fresh(&self, pk: &str, sk: &str) -> Result<Option<DynamoRow>, String> {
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
        self.cache.invalidate();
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
        let cache_key = format!("Q\0{pk}");
        if let Some(rows) = self.cache.get(&cache_key, Instant::now()) {
            return Ok(rows);
        }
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
                if cacheable(&rows) {
                    self.cache.put(cache_key, rows.clone(), Instant::now());
                }
                return Ok(rows);
            }
        }
    }

    /// Scan every row whose partition key starts with `pk_prefix`.
    ///
    /// DynamoDB has no native prefix query without an index, so this paginates
    /// a consistent Scan with a `begins_with` filter. Use it only for rare
    /// account-lifecycle and admin paths where a partition's date suffix or
    /// pair id cannot be predicted in advance.
    pub async fn scan_prefix(&self, pk_prefix: &str) -> Result<Vec<DynamoRow>, String> {
        let mut rows = Vec::new();
        let mut next = None;
        loop {
            let mut request = self
                .client
                .scan()
                .table_name(&self.table)
                .consistent_read(true)
                .filter_expression("begins_with(pk, :prefix)")
                .expression_attribute_values(":prefix", AttributeValue::S(pk_prefix.to_owned()));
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

    /// Delete a row unconditionally (idempotent). Reserved for account purge
    /// after sessions have been revoked; normal writes keep CAS protection.
    pub async fn delete(&self, pk: &str, sk: &str) -> Result<(), String> {
        self.cache.invalidate();
        self.client
            .delete_item()
            .table_name(&self.table)
            .key("pk", AttributeValue::S(pk.to_owned()))
            .key("sk", AttributeValue::S(sk.to_owned()))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        Ok(())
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
        self.cache.invalidate();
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
        self.cache.invalidate();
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
    let pk = item
        .get("pk")
        .and_then(|value| value.as_s().ok())
        .ok_or("DynamoDB row has no partition key")?
        .to_owned();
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
        pk,
        key,
        payload,
        raw_payload,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(payload: &str) -> DynamoRow {
        DynamoRow {
            pk: "TABLE#test#USER#u1".to_string(),
            key: "KEY#[\"a\"]".to_string(),
            payload: serde_json::json!({ "v": payload }),
            raw_payload: payload.to_string(),
        }
    }

    #[test]
    fn parsed_rows_keep_partition_and_sort_keys() {
        let mut item = std::collections::HashMap::new();
        item.insert(
            "pk".to_string(),
            AttributeValue::S("TABLE#daily_logs#USER#u1".into()),
        );
        item.insert(
            "sk".to_string(),
            AttributeValue::S("KEY#[\"2027-01-02\"]".into()),
        );
        item.insert(
            "payload".to_string(),
            AttributeValue::S("{\"date\":\"2027-01-02\"}".into()),
        );
        let parsed = parse_row(&item).expect("row");
        assert_eq!(parsed.pk, "TABLE#daily_logs#USER#u1");
        assert_eq!(parsed.key, "KEY#[\"2027-01-02\"]");
        assert_eq!(parsed.payload["date"], "2027-01-02");
    }

    #[test]
    fn read_cache_hit_expiry_and_invalidate() {
        let cache = ReadCache::new();
        let now = Instant::now();
        assert!(cache.get("k", now).is_none());

        cache.put("k".to_string(), vec![row("one")], now);
        assert_eq!(cache.get("k", now).unwrap()[0].raw_payload, "one");
        assert!(cache
            .get("k", now + READ_CACHE_TTL - Duration::from_secs(1))
            .is_some());
        assert!(cache
            .get("k", now + READ_CACHE_TTL + Duration::from_secs(1))
            .is_none());

        cache.put("k".to_string(), vec![row("two")], now);
        cache.invalidate();
        assert!(cache.get("k", now).is_none());
    }

    #[test]
    fn read_cache_clears_when_full() {
        let cache = ReadCache::new();
        let now = Instant::now();
        for i in 0..READ_CACHE_MAX_ENTRIES {
            cache.put(format!("k{i}"), vec![row("x")], now);
        }
        assert!(cache.get("k0", now).is_some());
        cache.put("overflow".to_string(), vec![row("y")], now);
        assert!(cache.get("k0", now).is_none());
        assert!(cache.get("overflow", now).is_some());
    }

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
