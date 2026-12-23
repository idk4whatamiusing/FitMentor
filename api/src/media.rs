//! Private Cloudflare R2 media.
//!
//! The API never proxies bytes: it issues short-lived presigned PUT URLs,
//! stores object keys, and signs GET URLs when posts are serialized. Bucket
//! credentials live only in the API environment.

use chrono::Utc;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgPool;

use crate::config::Config;

type HmacSha256 = Hmac<Sha256>;

pub const MAX_IMAGE_BYTES: i64 = 8 * 1024 * 1024;
pub const MAX_AUDIO_BYTES: i64 = 25 * 1024 * 1024;
pub const MAX_VIDEO_BYTES: i64 = 200 * 1024 * 1024;
pub const MAX_VIDEO_SECONDS: i64 = 300;
pub const DAILY_UPLOAD_LIMIT: i64 = 100;
pub const TOTAL_STORAGE_BYTES: i64 = 1024 * 1024 * 1024;
pub const PUT_TTL_SECONDS: u64 = 900;
pub const GET_TTL_SECONDS: u64 = 3600;

/// A configured private R2 bucket.
#[derive(Clone)]
pub struct R2 {
    bucket: String,
    access_key: String,
    secret_key: String,
    region: String,
    host: String,
}

impl R2 {
    /// Returns `None` until the bucket and S3 credentials are configured.
    pub fn from_config(config: &Config) -> Option<Self> {
        let bucket = config.r2_bucket.trim();
        let access_key = config.r2_access_key_id.trim();
        let secret_key = config.r2_secret_access_key.trim();
        let raw_host = config.r2_host.trim().trim_end_matches('/');
        let host = raw_host
            .strip_prefix("https://")
            .or_else(|| raw_host.strip_prefix("http://"))
            .unwrap_or(raw_host);
        if bucket.is_empty() || access_key.is_empty() || secret_key.is_empty() || host.is_empty() {
            return None;
        }
        let region = match config.r2_region.trim() {
            "" => "auto".to_string(),
            value => value.to_string(),
        };
        Some(Self {
            bucket: bucket.to_string(),
            access_key: access_key.to_string(),
            secret_key: secret_key.to_string(),
            region,
            host: host.to_string(),
        })
    }

    pub fn presign_put(&self, key: &str, content_type: &str, expires: u64) -> String {
        self.presign("PUT", key, expires, Some(content_type))
    }

    pub fn presign_get(&self, key: &str, expires: u64) -> String {
        self.presign("GET", key, expires, None)
    }

    pub fn presign_delete(&self, key: &str, expires: u64) -> String {
        self.presign("DELETE", key, expires, None)
    }

    /// Delete one object. A missing object is treated as already deleted.
    pub async fn delete_object(&self, key: &str) -> Result<(), String> {
        let url = self.presign_delete(key, PUT_TTL_SECONDS);
        let response = reqwest::Client::new()
            .delete(url)
            .send()
            .await
            .map_err(|error| format!("request_failed: {error}"))?;
        if response.status().is_success() || response.status() == reqwest::StatusCode::NOT_FOUND {
            Ok(())
        } else {
            Err(format!("delete_status: {}", response.status()))
        }
    }

    fn presign(&self, method: &str, key: &str, expires: u64, content_type: Option<&str>) -> String {
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date = now.format("%Y%m%d").to_string();
        let scope = format!("{date}/{}/s3/aws4_request", self.region);
        let credential = format!("{}/{}", self.access_key, scope);
        let canonical_uri = format!("/{}/{}", self.bucket, encode_path(key));
        let signed_headers = match content_type {
            Some(_) => "content-type;host",
            None => "host",
        };
        let canonical_query = format!(
            "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential={}&X-Amz-Date={}&X-Amz-Expires={}&X-Amz-SignedHeaders={}",
            encode_query(&credential),
            amz_date,
            expires,
            encode_query(signed_headers)
        );
        let canonical_headers = match content_type {
            Some(value) => format!("content-type:{}\nhost:{}\n", value.trim(), self.host),
            None => format!("host:{}\n", self.host),
        };
        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\nUNSIGNED-PAYLOAD"
        );
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex::encode(Sha256::digest(canonical_request.as_bytes()))
        );
        let signing_key = signing_key(&self.secret_key, &date, &self.region);
        let signature = hex::encode(hmac(&signing_key, string_to_sign.as_bytes()));
        format!(
            "https://{}{}?{}&X-Amz-Signature={signature}",
            self.host, canonical_uri, canonical_query
        )
    }
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("hmac accepts any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn signing_key(secret: &str, date: &str, region: &str) -> Vec<u8> {
    let date_key = hmac(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    let region_key = hmac(&date_key, region.as_bytes());
    let service_key = hmac(&region_key, b"s3");
    hmac(&service_key, b"aws4_request")
}

fn encode_path(value: &str) -> String {
    encode(value, true)
}

fn encode_query(value: &str) -> String {
    encode(value, false)
}

/// SigV4 percent-encoding: unreserved characters stay literal, `/` stays
/// literal only in paths, and every other byte is `%XX`.
fn encode(value: &str, keep_slash: bool) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char)
            }
            b'/' if keep_slash => encoded.push('/'),
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// Object keys are scoped by a hash of the user id so they never expose the
/// identity provider subject and never contain characters that need escaping.
pub fn object_key(user_id: &str, content_type: &str) -> String {
    let prefix = hex::encode(Sha256::digest(user_id.as_bytes()));
    let extension = extension_for(content_type);
    format!("u/{}/{}.{extension}", &prefix[..16], uuid::Uuid::new_v4())
}

pub fn kind_for(content_type: &str) -> Option<&'static str> {
    let content_type = content_type.trim().to_ascii_lowercase();
    if content_type.starts_with("image/") {
        Some("image")
    } else if content_type.starts_with("video/") {
        Some("video")
    } else if content_type.starts_with("audio/") {
        Some("audio")
    } else {
        None
    }
}

fn extension_for(content_type: &str) -> &'static str {
    match content_type.trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/mp4" | "audio/aac" => "m4a",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/webm" => "weba",
        "audio/ogg" => "ogg",
        _ => "bin",
    }
}

/// Validate the declared upload before issuing a presigned URL.
pub fn validate_upload(
    kind: &str,
    content_type: &str,
    size: i64,
    duration: Option<i64>,
) -> Result<(), String> {
    let inferred = kind_for(content_type).ok_or_else(|| "unsupported_media_type".to_string())?;
    if !kind.trim().is_empty() && kind != inferred {
        return Err("media_kind_mismatch".into());
    }
    let max = match inferred {
        "image" => MAX_IMAGE_BYTES,
        "video" => MAX_VIDEO_BYTES,
        _ => MAX_AUDIO_BYTES,
    };
    if size <= 0 || size > max {
        return Err("file_too_large".into());
    }
    if inferred == "video" {
        if let Some(seconds) = duration {
            if seconds <= 0 || seconds > MAX_VIDEO_SECONDS {
                return Err("video_too_long".into());
            }
        }
    }
    Ok(())
}

/// Add signed GET URLs to every `body.media` item in a GraphQL response.
///
/// Stored bodies contain object keys only. Signing at serialization time means
/// URLs expire even when a post is cached or reshared.
pub fn sign_response(value: &mut Value, config: &Config) {
    let Some(store) = R2::from_config(config) else {
        return;
    };
    sign_node(value, &store);
}

fn sign_node(node: &mut Value, store: &R2) {
    match node {
        Value::Object(map) => {
            if let Some(Value::Object(body)) = map.get_mut("body") {
                if let Some(Value::Array(items)) = body.get_mut("media") {
                    for item in items {
                        if let Value::Object(media) = item {
                            if let Some(key) = media.get("key").and_then(Value::as_str) {
                                media.insert(
                                    "url".to_string(),
                                    json!(store.presign_get(key, GET_TTL_SECONDS)),
                                );
                            }
                        }
                    }
                }
            }
            for child in map.values_mut() {
                sign_node(child, store);
            }
        }
        Value::Array(items) => {
            for item in items {
                sign_node(item, store);
            }
        }
        _ => {}
    }
}

#[derive(Debug, Default, serde::Serialize)]
pub struct CleanupReport {
    /// No bucket configured, so no rows were touched.
    pub skipped: bool,
    pub purged: usize,
    pub failed: usize,
}

/// Delete orphaned R2 objects and free their metadata rows.
///
/// Two kinds of rows are eligible: uploads still `pending` after 24 hours
/// (the PUT URL expired long ago), and rows marked `deleted` at least an hour
/// ago (long enough for any signed GET already handed out to expire). A row is
/// removed only after R2 confirms the delete, so failures retry the next day.
pub async fn cleanup(pool: &PgPool, config: &Config) -> Result<CleanupReport, sqlx::Error> {
    let Some(store) = R2::from_config(config) else {
        return Ok(CleanupReport {
            skipped: true,
            ..CleanupReport::default()
        });
    };
    let keys = sqlx::query_scalar::<_, String>(
        "SELECT object_key FROM media_uploads
         WHERE (status = 'pending' AND created_at < now() - INTERVAL '24 hours')
            OR (status = 'deleted'
                AND COALESCE(deleted_at, created_at) < now() - INTERVAL '1 hour')
         ORDER BY created_at ASC
         LIMIT 200",
    )
    .fetch_all(pool)
    .await?;

    let mut report = CleanupReport::default();
    for key in keys {
        match store.delete_object(&key).await {
            Ok(()) => {
                sqlx::query("DELETE FROM media_uploads WHERE object_key = $1")
                    .bind(&key)
                    .execute(pool)
                    .await?;
                report.purged += 1;
            }
            Err(error) => {
                tracing::warn!(%error, %key, "failed to delete orphaned R2 object");
                report.failed += 1;
            }
        }
    }
    Ok(report)
}

/// DynamoDB equivalent of orphaned upload cleanup. The payload comparison
/// prevents deleting a row that was claimed while the R2 request was running.
pub async fn cleanup_dynamo(
    dynamo: &crate::dynamo::DynamoStore,
    config: &Config,
) -> Result<CleanupReport, String> {
    let Some(store) = R2::from_config(config) else {
        return Ok(CleanupReport {
            skipped: true,
            ..CleanupReport::default()
        });
    };
    let now = chrono::Utc::now();
    let mut eligible = dynamo.list("media_uploads").await?;
    eligible.retain(|row| {
        let p = &row.payload;
        let status = p.get("status").and_then(Value::as_str).unwrap_or("");
        let date = if status == "deleted" {
            p.get("deleted_at")
                .and_then(Value::as_str)
                .or_else(|| p.get("created_at").and_then(Value::as_str))
        } else {
            p.get("created_at").and_then(Value::as_str)
        };
        let Some(date) = date.and_then(crate::db::parse_timestamp) else {
            return false;
        };
        (status == "pending" && date < now - chrono::Duration::hours(24))
            || (status == "deleted" && date < now - chrono::Duration::hours(1))
    });
    eligible.sort_by(|a, b| {
        a.payload
            .get("created_at")
            .and_then(Value::as_str)
            .cmp(&b.payload.get("created_at").and_then(Value::as_str))
    });
    let mut report = CleanupReport::default();
    for row in eligible.into_iter().take(200) {
        let key = row
            .payload
            .get("object_key")
            .and_then(Value::as_str)
            .ok_or("upload has no object key")?;
        match store.delete_object(key).await {
            Ok(()) => {
                dynamo
                    .delete_if_unchanged("media_uploads", &row.key, &row.raw_payload)
                    .await?;
                report.purged += 1;
            }
            Err(error) => {
                tracing::warn!(%error, %key, "failed to delete orphaned R2 object");
                report.failed += 1;
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_is_derived_from_the_content_type() {
        assert_eq!(kind_for("image/webp"), Some("image"));
        assert_eq!(kind_for("video/mp4"), Some("video"));
        assert_eq!(kind_for("audio/mpeg"), Some("audio"));
        assert_eq!(kind_for("application/pdf"), None);
    }

    #[test]
    fn delete_urls_are_signed_for_delete() {
        let r2 = R2 {
            bucket: "bucket".into(),
            access_key: "key".into(),
            secret_key: "secret".into(),
            region: "auto".into(),
            host: "example.r2.cloudflarestorage.com".into(),
        };
        let get = r2.presign_get("u/a/file.webp", GET_TTL_SECONDS);
        let delete = r2.presign_delete("u/a/file.webp", PUT_TTL_SECONDS);
        assert!(
            delete.starts_with("https://example.r2.cloudflarestorage.com/bucket/u/a/file.webp?")
        );
        assert!(delete.contains("X-Amz-Signature="));
        assert_ne!(get, delete);
    }

    #[test]
    fn upload_limits_are_enforced() {
        assert!(validate_upload("image", "image/webp", MAX_IMAGE_BYTES, None).is_ok());
        assert!(validate_upload("image", "image/webp", MAX_IMAGE_BYTES + 1, None).is_err());
        assert!(validate_upload("video", "video/mp4", 1024, Some(301)).is_err());
        assert!(validate_upload("audio", "audio/mpeg", MAX_AUDIO_BYTES + 1, None).is_err());
        assert!(validate_upload("image", "video/mp4", 1024, None).is_err());
    }

    #[test]
    fn object_keys_are_user_scoped_and_extensioned() {
        let first = object_key("google:123", "image/webp");
        let second = object_key("google:123", "video/mp4");
        assert!(first.starts_with("u/"));
        assert!(first.ends_with(".webp"));
        assert!(second.ends_with(".mp4"));
        assert_ne!(first, second);
        assert!(!first.contains("google"));
        assert!(!first.contains(':'));
    }

    #[test]
    fn path_encoding_keeps_slashes_but_encodes_reserved_bytes() {
        assert_eq!(encode_path("u/abc/def.webp"), "u/abc/def.webp");
        assert_eq!(encode_query("a/b;c"), "a%2Fb%3Bc");
    }
}
