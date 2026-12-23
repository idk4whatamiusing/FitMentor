//! Database pool.
//!
//! PostgreSQL-compatible pool for Neon or Aurora DSQL.

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use std::time::Duration;

pub fn is_dsql(database_url: &str) -> bool {
    database_url
        .split('@')
        .nth(1)
        .and_then(|authority| authority.split('/').next())
        .is_some_and(|host| host.ends_with(".on.aws") && host.contains(".dsql."))
}

pub async fn connect(database_url: &str) -> Result<PgPool, String> {
    if is_dsql(database_url) {
        let options =
            aurora_dsql_sqlx_connector::DsqlConnectOptions::from_connection_string(database_url)
                .map_err(|error| error.to_string())?;
        return aurora_dsql_sqlx_connector::pool::connect_with(
            &options,
            PgPoolOptions::new()
                .max_connections(4)
                .acquire_timeout(Duration::from_secs(8))
                .idle_timeout(Duration::from_secs(300))
                .max_lifetime(Duration::from_secs(1800)),
        )
        .await
        .map_err(|error| error.to_string());
    }
    let opts: PgConnectOptions = database_url
        .parse()
        .map_err(|error: sqlx::Error| error.to_string())?;

    PgPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(8))
        .idle_timeout(Duration::from_secs(300))
        .max_lifetime(Duration::from_secs(1800))
        .connect_with(opts)
        .await
        .map_err(|error| error.to_string())
}

/// Timestamp format used across the API (`YYYY-MM-DD HH:MM:SS.ffffff+00`).
///
/// Timestamps stay TEXT so ordering matches rows written by older clients.
pub fn now_text() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%d %H:%M:%S%.6f+00")
        .to_string()
}

/// Accept legacy SQL timestamps and RFC 3339 timestamps copied from Neon.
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

    #[test]
    fn recognizes_dsql_endpoint_without_matching_neon() {
        assert!(is_dsql(
            "postgres://admin@cluster.dsql.us-east-1.on.aws/postgres"
        ));
        assert!(!is_dsql("postgres://user@db.neon.tech/postgres"));
    }
}
