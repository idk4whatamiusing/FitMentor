//! Private AWS S3 media.
//!
//! The API never proxies bytes: it issues short-lived presigned PUT URLs,
//! stores object keys, and signs GET URLs when posts are serialized. The
//! Lambda execution role supplies temporary S3 credentials through the AWS
//! environment variables, so no long-lived bucket keys are stored.

use base64::Engine as _;
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::config::Config;

type HmacSha256 = Hmac<Sha256>;

pub const MAX_IMAGE_BYTES: i64 = 8 * 1024 * 1024;
pub const MAX_AUDIO_BYTES: i64 = 25 * 1024 * 1024;
pub const MAX_VIDEO_BYTES: i64 = 200 * 1024 * 1024;
pub const MAX_VIDEO_SECONDS: i64 = 300;
pub const MAX_PDF_BYTES: i64 = 10 * 1024 * 1024;
pub const DAILY_UPLOAD_LIMIT: i64 = 100;
pub const TOTAL_STORAGE_BYTES: i64 = 1024 * 1024 * 1024;
pub const PUT_TTL_SECONDS: u64 = 900;
pub const GET_TTL_SECONDS: u64 = 3600;

/// A configured private S3 bucket.
#[derive(Clone)]
pub struct MediaStore {
    bucket: String,
    access_key: String,
    secret_key: String,
    session_token: Option<String>,
    region: String,
}

impl MediaStore {
    /// Returns `None` until the bucket and AWS credentials are configured.
    pub fn from_config(config: &Config) -> Option<Self> {
        let bucket = config.media_bucket.trim();
        let region = config.media_region.trim();
        let access_key = std::env::var("AWS_ACCESS_KEY_ID").unwrap_or_default();
        let secret_key = std::env::var("AWS_SECRET_ACCESS_KEY").unwrap_or_default();
        let session_token = std::env::var("AWS_SESSION_TOKEN")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        Self::new(
            bucket,
            region,
            access_key.trim(),
            secret_key.trim(),
            session_token,
        )
    }

    fn new(
        bucket: &str,
        region: &str,
        access_key: &str,
        secret_key: &str,
        session_token: Option<String>,
    ) -> Option<Self> {
        if bucket.is_empty() || region.is_empty() || access_key.is_empty() || secret_key.is_empty()
        {
            return None;
        }
        Some(Self {
            bucket: bucket.to_string(),
            access_key: access_key.to_string(),
            secret_key: secret_key.to_string(),
            session_token,
            region: region.to_string(),
        })
    }

    fn host(&self) -> String {
        format!("{}.s3.{}.amazonaws.com", self.bucket, self.region)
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

    pub fn presign_delete_version(&self, key: &str, version_id: &str, expires: u64) -> String {
        self.presign_with(
            "DELETE",
            Some(key),
            expires,
            None,
            &[("versionId", version_id.to_string())],
        )
    }

    pub fn presign_list_versions(
        &self,
        prefix: &str,
        key_marker: Option<&str>,
        version_id_marker: Option<&str>,
        expires: u64,
    ) -> String {
        let mut query: Vec<(&str, String)> =
            vec![("versions", String::new()), ("prefix", prefix.to_string())];
        if let Some(marker) = key_marker.filter(|value| !value.is_empty()) {
            query.push(("key-marker", marker.to_string()));
        }
        if let Some(marker) = version_id_marker.filter(|value| !value.is_empty()) {
            query.push(("version-id-marker", marker.to_string()));
        }
        self.presign_with("GET", None, expires, None, &query)
    }

    async fn delete_one_version(&self, key: &str, version_id: Option<&str>) -> Result<(), String> {
        let url = match version_id {
            Some(version_id) => self.presign_delete_version(key, version_id, PUT_TTL_SECONDS),
            None => self.presign_delete(key, PUT_TTL_SECONDS),
        };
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

    /// Delete one object and every stored version/delete marker for its exact
    /// key. A missing object is treated as already deleted.
    pub async fn delete_object(&self, key: &str) -> Result<(), String> {
        let versions = self.list_all_versions(key).await?;
        let matching: Vec<ObjectVersion> = versions
            .into_iter()
            .filter(|version| version.key == key)
            .collect();
        if matching.is_empty() {
            return self.delete_one_version(key, None).await;
        }
        for version in matching {
            self.delete_one_version(key, version.version_id.as_deref())
                .await?;
        }
        Ok(())
    }

    /// Delete every version (including delete markers) under a key prefix.
    /// Used by account deletion for the per-user `u/` and `ai/` prefixes.
    pub async fn delete_prefix(&self, prefix: &str) -> Result<usize, String> {
        if prefix.is_empty() || !prefix.ends_with('/') {
            return Err("invalid_prefix".into());
        }
        let versions = self.list_all_versions(prefix).await?;
        let mut deleted = 0usize;
        for version in versions {
            if !version.key.starts_with(prefix) {
                continue;
            }
            self.delete_one_version(&version.key, version.version_id.as_deref())
                .await?;
            deleted += 1;
        }
        Ok(deleted)
    }

    /// List distinct live object keys under a prefix (versions collapsed).
    pub async fn list_keys(&self, prefix: &str) -> Result<Vec<String>, String> {
        let mut keys: Vec<String> = self
            .list_all_versions(prefix)
            .await?
            .into_iter()
            .filter(|version| !version.is_delete_marker && version.key.starts_with(prefix))
            .map(|version| version.key)
            .collect();
        keys.sort();
        keys.dedup();
        Ok(keys)
    }

    async fn list_versions_page(
        &self,
        prefix: &str,
        key_marker: Option<&str>,
        version_id_marker: Option<&str>,
    ) -> Result<VersionPage, String> {
        let url = self.presign_list_versions(prefix, key_marker, version_id_marker, 300);
        let response = reqwest::Client::new()
            .get(url)
            .send()
            .await
            .map_err(|error| format!("list_request_failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!("list_status: {}", response.status()));
        }
        let body = response
            .text()
            .await
            .map_err(|error| format!("list_read_failed: {error}"))?;
        parse_list_versions(&body)
    }

    async fn list_all_versions(&self, prefix: &str) -> Result<Vec<ObjectVersion>, String> {
        let mut out = Vec::new();
        let mut key_marker: Option<String> = None;
        let mut version_id_marker: Option<String> = None;
        for _ in 0..100 {
            let page = self
                .list_versions_page(prefix, key_marker.as_deref(), version_id_marker.as_deref())
                .await?;
            out.extend(page.versions);
            if !page.is_truncated {
                return Ok(out);
            }
            let next_key = page.next_key_marker.filter(|value| !value.is_empty());
            let next_version = page
                .next_version_id_marker
                .filter(|value| !value.is_empty());
            if next_key.is_none() && next_version.is_none() {
                return Ok(out);
            }
            key_marker = next_key;
            version_id_marker = next_version;
        }
        Err("list_pagination_exhausted".into())
    }

    /// Download one object (presigned GET) with a hard size cap. Used for
    /// transient AI uploads such as PDFs, which are processed then deleted.
    /// Idempotent request (GET/HEAD) with bounded retries: up to 3 attempts
    /// on network errors and 5xx, exponential backoff with jitter between.
    /// 4xx responses are returned immediately (retrying cannot help).
    async fn request_idempotent(
        method: reqwest::Method,
        url: &str,
        timeout_secs: u64,
    ) -> Result<reqwest::Response, String> {
        let client = reqwest::Client::new();
        let mut last_err = "download_failed".to_string();
        for attempt in 0..3u64 {
            let request = match method {
                reqwest::Method::HEAD => client.head(url),
                _ => client.get(url),
            };
            match request
                .timeout(std::time::Duration::from_secs(timeout_secs))
                .send()
                .await
            {
                Ok(response) if !response.status().is_server_error() => return Ok(response),
                Ok(response) => {
                    last_err = format!("download_status: {}", response.status());
                }
                Err(error) => {
                    last_err = if error.is_timeout() {
                        "download_timeout".to_string()
                    } else {
                        "download_failed".to_string()
                    };
                }
            }
            if attempt < 2 {
                let jitter_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| (d.subsec_nanos() % 100) as u64)
                    .unwrap_or(0);
                tokio::time::sleep(std::time::Duration::from_millis(
                    200 * (1u64 << attempt) + jitter_ms,
                ))
                .await;
            }
        }
        Err(last_err)
    }

    pub async fn download_object(&self, key: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
        let url = self.presign_get(key, 900);
        let response = Self::request_idempotent(reqwest::Method::GET, &url, 120).await?;
        if !response.status().is_success() {
            return Err(format!("download_status: {}", response.status()));
        }
        if response
            .content_length()
            .is_some_and(|len| len > max_bytes as u64)
        {
            return Err("file_too_large".to_string());
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| "download_failed".to_string())?
            .to_vec();
        if bytes.len() > max_bytes {
            return Err("file_too_large".to_string());
        }
        Ok(bytes)
    }

    /// Actual stored size of one object via a presigned HEAD. The presigned
    /// PUT cannot enforce content length, so consumers verify the real size
    /// before use (the client-declared size at presign time is untrusted).
    pub async fn object_size(&self, key: &str) -> Option<u64> {
        let url = self.presign("HEAD", key, 300, None);
        let response = Self::request_idempotent(reqwest::Method::HEAD, &url, 30)
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        response.content_length()
    }

    fn presign(&self, method: &str, key: &str, expires: u64, content_type: Option<&str>) -> String {
        self.presign_with(method, Some(key), expires, content_type, &[])
    }

    fn presign_with(
        &self,
        method: &str,
        key: Option<&str>,
        expires: u64,
        content_type: Option<&str>,
        extra_params: &[(&str, String)],
    ) -> String {
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date = now.format("%Y%m%d").to_string();
        let scope = format!("{date}/{}/s3/aws4_request", self.region);
        let credential = format!("{}/{}", self.access_key, scope);
        let host = self.host();
        let canonical_uri = match key {
            Some(key) => format!("/{}", encode_path(key)),
            None => "/".to_string(),
        };
        let signed_headers = match content_type {
            Some(_) => "content-type;host",
            None => "host",
        };
        let mut params: Vec<(&str, String)> = vec![
            ("X-Amz-Algorithm", "AWS4-HMAC-SHA256".to_string()),
            ("X-Amz-Credential", credential),
            ("X-Amz-Date", amz_date.clone()),
            ("X-Amz-Expires", expires.to_string()),
        ];
        if let Some(token) = &self.session_token {
            params.push(("X-Amz-Security-Token", token.clone()));
        }
        params.push(("X-Amz-SignedHeaders", signed_headers.to_string()));
        params.extend(
            extra_params
                .iter()
                .map(|(name, value)| (*name, value.clone())),
        );
        params.sort_by(|a, b| a.0.cmp(b.0));
        let canonical_query = params
            .iter()
            .map(|(name, value)| format!("{}={}", encode_query(name), encode_query(value)))
            .collect::<Vec<_>>()
            .join("&");
        let canonical_headers = match content_type {
            Some(value) => format!("content-type:{}\nhost:{host}\n", value.trim()),
            None => format!("host:{host}\n"),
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
        format!("https://{host}{canonical_uri}?{canonical_query}&X-Amz-Signature={signature}")
    }
}

/// One entry from S3 ListObjectVersions. `is_delete_marker` distinguishes
/// actual object versions from versioned-delete tombstones.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObjectVersion {
    pub key: String,
    pub version_id: Option<String>,
    pub is_delete_marker: bool,
    pub is_latest: bool,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct VersionPage {
    pub versions: Vec<ObjectVersion>,
    pub is_truncated: bool,
    pub next_key_marker: Option<String>,
    pub next_version_id_marker: Option<String>,
}

fn xml_blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find(&open) {
        let after = &rest[start + open.len()..];
        let Some(end) = after.find(&close) else {
            break;
        };
        out.push(&after[..end]);
        rest = &after[end + close.len()..];
    }
    out
}

fn xml_unescape(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn xml_text(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let rest = &block[start..];
    let end = rest.find(&close)?;
    Some(xml_unescape(rest[..end].trim()))
}

fn parse_list_versions(xml: &str) -> Result<VersionPage, String> {
    if !xml.contains("<ListVersionsResult") {
        return Err("unexpected_list_response".into());
    }
    let mut versions = Vec::new();
    for block in xml_blocks(xml, "Version") {
        let key = xml_text(block, "Key").ok_or("version entry has no key")?;
        versions.push(ObjectVersion {
            key,
            version_id: xml_text(block, "VersionId"),
            is_delete_marker: false,
            is_latest: xml_text(block, "IsLatest").as_deref() == Some("true"),
        });
    }
    for block in xml_blocks(xml, "DeleteMarker") {
        let key = xml_text(block, "Key").ok_or("delete marker has no key")?;
        versions.push(ObjectVersion {
            key,
            version_id: xml_text(block, "VersionId"),
            is_delete_marker: true,
            is_latest: xml_text(block, "IsLatest").as_deref() == Some("true"),
        });
    }
    Ok(VersionPage {
        versions,
        is_truncated: xml_text(xml, "IsTruncated").as_deref() == Some("true"),
        next_key_marker: xml_text(xml, "NextKeyMarker"),
        next_version_id_marker: xml_text(xml, "NextVersionIdMarker"),
    })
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
fn user_prefix(user_id: &str) -> String {
    let prefix = hex::encode(Sha256::digest(user_id.as_bytes()));
    prefix[..16].to_string()
}

/// The two object-key prefixes owned by one user (`u/` media + avatars and
/// `ai/` transient uploads), used by account export/deletion.
pub fn user_object_prefixes(user_id: &str) -> (String, String) {
    let hash = user_prefix(user_id);
    (format!("u/{hash}/"), format!("ai/{hash}/"))
}

pub fn object_key(user_id: &str, content_type: &str) -> String {
    let extension = extension_for(content_type);
    format!(
        "u/{}/{}.{extension}",
        user_prefix(user_id),
        uuid::Uuid::new_v4()
    )
}

/// Profile avatars live under the same per-user prefix with an `avatar-`
/// marker so ownership can be checked without a database lookup.
pub fn avatar_object_key(user_id: &str, content_type: &str) -> String {
    let extension = extension_for(content_type);
    format!(
        "u/{}/avatar-{}.{extension}",
        user_prefix(user_id),
        uuid::Uuid::new_v4()
    )
}

pub fn avatar_key_belongs_to(key: &str, user_id: &str) -> bool {
    key.starts_with(&format!("u/{}/avatar-", user_prefix(user_id)))
}

/// Transient AI uploads (photos, voice notes, PDFs). Kept under a separate
/// `ai/` prefix so they can be ownership-checked, deleted after processing,
/// and expired by bucket lifecycle independently of community media.
pub fn ai_object_key(user_id: &str, content_type: &str) -> String {
    let extension = extension_for(content_type);
    format!(
        "ai/{}/{}.{extension}",
        user_prefix(user_id),
        uuid::Uuid::new_v4()
    )
}

/// True when `key` was issued to this user by the AI upload endpoint.
pub fn ai_key_belongs_to(key: &str, user_id: &str) -> bool {
    if !key.starts_with(&format!("ai/{}/", user_prefix(user_id))) || key.contains("..") {
        return false;
    }
    let mut parts = key.split('/');
    matches!((parts.next(), parts.next(), parts.next(), parts.next()), (Some("ai"), Some(_), Some(file), None) if !file.is_empty())
}

pub fn kind_for(content_type: &str) -> Option<&'static str> {
    let content_type = content_type.trim().to_ascii_lowercase();
    if content_type.starts_with("image/") {
        Some("image")
    } else if content_type.starts_with("video/") {
        Some("video")
    } else if content_type.starts_with("audio/") {
        Some("audio")
    } else if content_type == "application/pdf" {
        Some("pdf")
    } else {
        None
    }
}

fn extension_for(content_type: &str) -> &'static str {
    // Browser-recorded audio reports parameters such as
    // "audio/webm;codecs=opus" — match on the bare mime type.
    let mime = content_type
        .trim()
        .to_ascii_lowercase()
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    match mime.as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/heic" | "image/heif" => "heic",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/mp4" | "audio/aac" => "m4a",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/webm" => "weba",
        "audio/ogg" => "ogg",
        "application/pdf" => "pdf",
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
        "pdf" => MAX_PDF_BYTES,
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

/// Verify an object's actual stored size against the per-kind cap. Used at
/// consumption time because the presigned PUT cannot enforce length.
pub fn validate_actual_size(kind: &str, size: u64) -> Result<(), String> {
    let max = match kind {
        "image" => MAX_IMAGE_BYTES as u64,
        "video" => MAX_VIDEO_BYTES as u64,
        "pdf" => MAX_PDF_BYTES as u64,
        _ => MAX_AUDIO_BYTES as u64,
    };
    if size == 0 || size > max {
        return Err("file_too_large".into());
    }
    Ok(())
}

/// Add signed GET URLs to every `body.media` item in a GraphQL response.
///
/// Stored bodies contain object keys only. Signing at serialization time means
/// URLs expire even when a post is cached or reshared.
pub fn sign_response(value: &mut Value, config: &Config) {
    let Some(store) = MediaStore::from_config(config) else {
        return;
    };
    sign_node(value, &store);
}

fn avatar_palette(color: &str) -> &'static str {
    match color {
        "lime" => "#A3E635",
        "sky" => "#38BDF8",
        "violet" => "#A78BFA",
        "rose" => "#FB7185",
        "teal" => "#2DD4BF",
        "sand" => "#E7C46A",
        "ink" => "#1C1917",
        _ => "#F97316",
    }
}

fn fnv_hash(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Deterministic generated avatar (initials or geometric illustration),
/// returned as a data URI so any surface can render it as an <img>.
fn generated_avatar_url(style: &str, seed: &str, color: &str, name: &str) -> String {
    let bg = avatar_palette(color);
    let fg = if color == "ink" { "#FFF7ED" } else { "#1C1917" };
    let hash = fnv_hash(&format!("{seed}:{name}"));
    let svg = if style == "illustration" {
        let shapes = match hash % 4 {
            0 => format!(
                "<circle cx='30' cy='34' r='16' fill='{fg}' opacity='0.85'/><circle cx='68' cy='66' r='22' fill='{fg}' opacity='0.55'/><circle cx='70' cy='28' r='7' fill='{fg}' opacity='0.8'/>"
            ),
            1 => format!(
                "<path d='M0 62 Q25 30 50 62 T100 62 V100 H0 Z' fill='{fg}' opacity='0.55'/><circle cx='50' cy='38' r='15' fill='{fg}' opacity='0.9'/>"
            ),
            2 => format!(
                "<rect x='14' y='14' width='30' height='30' rx='8' fill='{fg}' opacity='0.7'/><rect x='56' y='56' width='30' height='30' rx='15' fill='{fg}' opacity='0.5'/><circle cx='71' cy='29' r='9' fill='{fg}' opacity='0.85'/>"
            ),
            _ => format!(
                "<circle cx='50' cy='50' r='30' fill='none' stroke='{fg}' stroke-width='9' opacity='0.75'/><circle cx='50' cy='50' r='11' fill='{fg}' opacity='0.9'/>"
            ),
        };
        format!("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' fill='{bg}'/>{shapes}</svg>")
    } else {
        let initials: String = name
            .split_whitespace()
            .take(2)
            .filter_map(|w| w.chars().next())
            .collect::<String>()
            .to_uppercase();
        let initials = if initials.is_empty() {
            "U".to_string()
        } else {
            initials
        };
        format!("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' fill='{bg}'/><text x='50' y='62' font-family='Arial, sans-serif' font-size='38' font-weight='700' fill='{fg}' text-anchor='middle'>{initials}</text></svg>")
    };
    format!(
        "data:image/svg+xml;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(svg)
    )
}

fn sign_node(node: &mut Value, store: &MediaStore) {
    match node {
        Value::Object(map) => {
            let avatar_key = map
                .get("avatar_key")
                .or_else(|| map.get("avatarKey"))
                .and_then(Value::as_str)
                .map(str::to_string);
            if let Some(avatar_key) = avatar_key {
                let signed = json!(store.presign_get(&avatar_key, GET_TTL_SECONDS));
                map.insert("avatar_url".to_string(), signed.clone());
                map.insert("avatarUrl".to_string(), signed);
            } else if map.get("avatar_url").is_none() && map.get("avatarUrl").is_none() {
                // Generated avatar (no uploaded photo): synthesize a data URI
                // from the style/seed/color fields carried on this node.
                let style = map
                    .get("avatar_style")
                    .or_else(|| map.get("avatarStyle"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if style == "initials" || style == "illustration" {
                    let seed = map
                        .get("avatar_seed")
                        .or_else(|| map.get("avatarSeed"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let color = map
                        .get("avatar_color")
                        .or_else(|| map.get("avatarColor"))
                        .and_then(Value::as_str)
                        .unwrap_or("orange");
                    let name = map
                        .get("name")
                        .or_else(|| map.get("author_name"))
                        .or_else(|| map.get("authorName"))
                        .and_then(Value::as_str)
                        .unwrap_or("User");
                    let url = generated_avatar_url(style, seed, color, name);
                    map.insert("avatar_url".to_string(), json!(url));
                    map.insert("avatarUrl".to_string(), json!(url));
                }
            }
            // Post-shaped nodes carry author_avatar_* instead of avatar_*.
            if map.get("author_avatar_url").is_none() {
                let author_key = map
                    .get("author_avatar_key")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if let Some(key) = author_key {
                    let signed = json!(store.presign_get(&key, GET_TTL_SECONDS));
                    map.insert("author_avatar_url".to_string(), signed);
                } else if let Some(style) = map
                    .get("author_avatar_style")
                    .and_then(Value::as_str)
                    .filter(|s| *s == "initials" || *s == "illustration")
                {
                    let seed = map
                        .get("author_avatar_seed")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let color = map
                        .get("author_avatar_color")
                        .and_then(Value::as_str)
                        .unwrap_or("orange");
                    let name = map
                        .get("author_name")
                        .and_then(Value::as_str)
                        .unwrap_or("User");
                    let url = generated_avatar_url(style, seed, color, name);
                    map.insert("author_avatar_url".to_string(), json!(url));
                }
            }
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

/// DynamoDB equivalent of orphaned upload cleanup. The payload comparison
/// prevents deleting a row that was claimed while the S3 request was running.
pub async fn cleanup_dynamo(
    dynamo: &crate::dynamo::DynamoStore,
    config: &Config,
) -> Result<CleanupReport, String> {
    let Some(store) = MediaStore::from_config(config) else {
        return Ok(CleanupReport {
            skipped: true,
            ..CleanupReport::default()
        });
    };
    let now = chrono::Utc::now();
    let users = dynamo
        .query(&crate::dynamo::table_partition("users"))
        .await?;
    let mut eligible: Vec<(String, crate::dynamo::DynamoRow)> = Vec::new();
    for user in users {
        let Some(subject) = user.payload.get("cf_access_sub").and_then(Value::as_str) else {
            continue;
        };
        let partition = crate::dynamo::user_partition("media_uploads", subject);
        for row in dynamo.query(&partition).await? {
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
                continue;
            };
            if (status == "pending" && date < now - chrono::Duration::hours(24))
                || (status == "deleted" && date < now - chrono::Duration::hours(1))
            {
                eligible.push((partition.clone(), row));
            }
        }
    }
    eligible.sort_by(|(_, a), (_, b)| {
        a.payload
            .get("created_at")
            .and_then(Value::as_str)
            .cmp(&b.payload.get("created_at").and_then(Value::as_str))
    });
    let mut report = CleanupReport::default();
    for (partition, row) in eligible.into_iter().take(200) {
        let key = row
            .payload
            .get("object_key")
            .and_then(Value::as_str)
            .ok_or("upload has no object key")?;
        match store.delete_object(key).await {
            Ok(()) => {
                dynamo
                    .delete_if_unchanged(&partition, &row.key, &row.raw_payload)
                    .await?;
                report.purged += 1;
            }
            Err(error) => {
                tracing::warn!(%error, %key, "failed to delete orphaned media object");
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
        assert_eq!(kind_for("application/pdf"), Some("pdf"));
        assert_eq!(kind_for("application/zip"), None);
    }

    #[test]
    fn signed_urls_use_s3_virtual_hosts_and_session_tokens() {
        let store = MediaStore::new(
            "fitmentor-media-test",
            "ap-south-1",
            "ASIAEXAMPLE",
            "secret",
            Some("session-token".into()),
        )
        .expect("store");
        let get = store.presign_get("u/a/file.webp", GET_TTL_SECONDS);
        let delete = store.presign_delete("u/a/file.webp", PUT_TTL_SECONDS);
        let put = store.presign_put("u/a/file.webp", "image/webp", PUT_TTL_SECONDS);
        assert!(delete.starts_with(
            "https://fitmentor-media-test.s3.ap-south-1.amazonaws.com/u/a/file.webp?"
        ));
        assert!(delete.contains("X-Amz-Signature="));
        assert!(delete.contains("X-Amz-Security-Token=session-token"));
        assert!(put.contains("X-Amz-SignedHeaders=content-type%3Bhost"));
        assert_ne!(get, delete);
        assert_ne!(put, get);
    }

    #[test]
    fn unconfigured_media_returns_none() {
        assert!(MediaStore::new("", "ap-south-1", "key", "secret", None).is_none());
        assert!(MediaStore::new("bucket", "", "key", "secret", None).is_none());
        assert!(MediaStore::new("bucket", "ap-south-1", "", "secret", None).is_none());
    }

    #[test]
    fn upload_limits_are_enforced() {
        assert!(validate_upload("image", "image/webp", MAX_IMAGE_BYTES, None).is_ok());
        assert!(validate_upload("image", "image/webp", MAX_IMAGE_BYTES + 1, None).is_err());
        assert!(validate_upload("video", "video/mp4", 1024, Some(301)).is_err());
        assert!(validate_upload("audio", "audio/mpeg", MAX_AUDIO_BYTES + 1, None).is_err());
        assert!(validate_upload("image", "video/mp4", 1024, None).is_err());
        assert!(validate_upload("pdf", "application/pdf", MAX_PDF_BYTES, None).is_ok());
        assert!(validate_upload("pdf", "application/pdf", MAX_PDF_BYTES + 1, None).is_err());
    }

    #[test]
    fn ai_keys_are_user_scoped() {
        let key = ai_object_key("google:123", "image/jpeg");
        assert!(key.starts_with("ai/"));
        assert!(key.ends_with(".jpg"));
        assert!(ai_object_key("google:123", "audio/webm;codecs=opus").ends_with(".weba"));
        assert!(ai_key_belongs_to(&key, "google:123"));
        assert!(!ai_key_belongs_to(&key, "google:999"));
        assert!(!ai_key_belongs_to("ai/abc/../secret.jpg", "google:123"));
        assert!(!ai_key_belongs_to("u/abc/file.jpg", "google:123"));
    }

    #[test]
    fn avatar_keys_are_user_scoped() {
        let key = avatar_object_key("google:123", "image/webp");
        assert!(key.starts_with("u/"));
        assert!(key.contains("/avatar-"));
        assert!(key.ends_with(".webp"));
        assert!(avatar_key_belongs_to(&key, "google:123"));
        assert!(!avatar_key_belongs_to(&key, "google:999"));
        assert!(!avatar_key_belongs_to("u/abc/avatar-x.webp", "google:123"));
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

    #[test]
    fn versioned_delete_and_list_urls_include_query_parameters() {
        let store = MediaStore::new(
            "fitmentor-media-test",
            "ap-south-1",
            "ASIAEXAMPLE",
            "secret",
            None,
        )
        .expect("store");
        let delete = store.presign_delete_version("u/a/file.webp", "v123", PUT_TTL_SECONDS);
        assert!(delete.starts_with(
            "https://fitmentor-media-test.s3.ap-south-1.amazonaws.com/u/a/file.webp?"
        ));
        assert!(delete.contains("versionId=v123"));
        assert!(delete.contains("X-Amz-Signature="));
        let list = store.presign_list_versions(
            "u/abc/",
            Some("u/abc/a.webp"),
            Some("v2"),
            PUT_TTL_SECONDS,
        );
        assert!(list.starts_with("https://fitmentor-media-test.s3.ap-south-1.amazonaws.com/?"));
        assert!(list.contains("versions="));
        assert!(list.contains("prefix=u%2Fabc%2F"));
        assert!(list.contains("key-marker=u%2Fabc%2Fa.webp"));
        assert!(list.contains("version-id-marker=v2"));
        assert!(list.contains("X-Amz-Signature="));
        assert_ne!(delete, list);
    }

    #[test]
    fn list_versions_xml_is_parsed_with_markers_and_delete_markers() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <IsTruncated>true</IsTruncated>
  <NextKeyMarker>u%2Fabc%2Ffile%20one.webp</NextKeyMarker>
  <NextVersionIdMarker>v2</NextVersionIdMarker>
  <Version>
    <Key>u/abc/file.webp</Key>
    <VersionId>v1</VersionId>
    <IsLatest>false</IsLatest>
  </Version>
  <DeleteMarker>
    <Key>u/abc/file.webp</Key>
    <VersionId>v2</VersionId>
    <IsLatest>true</IsLatest>
  </DeleteMarker>
</ListVersionsResult>"#;
        let page = parse_list_versions(xml).expect("page");
        assert!(page.is_truncated);
        assert_eq!(
            page.next_key_marker.as_deref(),
            Some("u%2Fabc%2Ffile%20one.webp")
        );
        assert_eq!(page.next_version_id_marker.as_deref(), Some("v2"));
        assert_eq!(page.versions.len(), 2);
        assert_eq!(page.versions[0].version_id.as_deref(), Some("v1"));
        assert!(!page.versions[0].is_delete_marker);
        assert_eq!(page.versions[1].version_id.as_deref(), Some("v2"));
        assert!(page.versions[1].is_delete_marker);
        assert!(page.versions[1].is_latest);
        assert!(parse_list_versions("<Error>NoSuchBucket</Error>").is_err());
    }

    #[test]
    fn user_object_prefixes_cover_both_upload_roots() {
        let (media_prefix, ai_prefix) = user_object_prefixes("google:123");
        assert!(media_prefix.starts_with("u/"));
        assert!(media_prefix.ends_with('/'));
        assert!(ai_prefix.starts_with("ai/"));
        assert!(ai_prefix.ends_with('/'));
        let key = object_key("google:123", "image/webp");
        assert!(key.starts_with(&media_prefix));
        let ai_key = ai_object_key("google:123", "image/webp");
        assert!(ai_key.starts_with(&ai_prefix));
        assert_ne!(
            user_object_prefixes("google:123"),
            user_object_prefixes("google:999")
        );
    }
}
