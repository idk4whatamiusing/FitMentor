//! Database pool.
//!
//! Neon Postgres holds identity, health logs, plans, coach memory, and
//! community data.

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use std::time::Duration;

pub async fn connect(database_url: &str) -> Result<PgPool, sqlx::Error> {
    let opts: PgConnectOptions = database_url.parse()?;

    PgPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(8))
        .idle_timeout(Duration::from_secs(300))
        .max_lifetime(Duration::from_secs(1800))
        .connect_with(opts)
        .await
}

/// Timestamp format used across the API (`YYYY-MM-DD HH:MM:SS.ffffff+00`).
///
/// Timestamps stay TEXT so ordering matches rows written by older clients.
pub fn now_text() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%d %H:%M:%S%.6f+00")
        .to_string()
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
}
