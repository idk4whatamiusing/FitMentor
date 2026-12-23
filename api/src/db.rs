//! Shared timestamp helpers.

/// Timestamp format used across the API (`YYYY-MM-DD HH:MM:SS.ffffff+00`).
///
/// Timestamps stay TEXT so ordering matches rows written by older clients.
pub fn now_text() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%d %H:%M:%S%.6f+00")
        .to_string()
}

/// Accept legacy SQL timestamps and RFC 3339 timestamps.
pub fn parse_timestamp(value: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    if let Ok(value) = chrono::DateTime::parse_from_rfc3339(value) {
        return Some(value.with_timezone(&chrono::Utc));
    }
    let date = value.split('+').next()?.trim_end_matches('Z');
    chrono::NaiveDateTime::parse_from_str(date, "%Y-%m-%d %H:%M:%S%.f")
        .ok()
        .map(|value| value.and_utc())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn now_text_has_a_sortable_format() {
        let value = now_text();
        assert_eq!(value.len(), 29);
        assert!(value.ends_with("+00"));
        assert_eq!(&value[10..11], " ");
        assert_eq!(&value[19..20], ".");
    }

    #[test]
    fn parses_sql_timestamp_for_upload_limits() {
        assert!(parse_timestamp("2026-12-23 15:30:01.123456+00").is_some());
        assert!(parse_timestamp("2026-12-23T15:30:01Z").is_some());
    }
}
