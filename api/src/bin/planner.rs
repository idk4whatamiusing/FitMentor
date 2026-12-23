//! Scheduled planner Lambda (EventBridge Scheduler -> here).

use chrono::{Timelike, Utc};
use fitmentor_api::app::AppState;
use fitmentor_api::handlers::planner;
use lambda_runtime::{service_fn, Error, LambdaEvent};
use serde_json::{json, Value};

async fn handler(state: AppState, _event: LambdaEvent<Value>) -> Result<Value, Error> {
    // Piggyback daily maintenance on the existing schedule. A cleanup failure
    // must not stop plan generation, so it is logged and retried tomorrow.
    if Utc::now().hour() == 0 {
        let result = if let Some(store) = &state.dynamo {
            fitmentor_api::media::cleanup_dynamo(store, &state.config)
                .await
                .map_err(|error| error.to_string())
        } else {
            fitmentor_api::media::cleanup(&state.pool, &state.config)
                .await
                .map_err(|error| error.to_string())
        };
        match result {
            Ok(report) => tracing::info!(
                purged = report.purged,
                failed = report.failed,
                skipped = report.skipped,
                "media cleanup finished"
            ),
            Err(error) => tracing::error!(%error, "media cleanup failed"),
        }
    }
    planner::run_batch(&state).await;
    Ok(json!({ "ok": true }))
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .json()
        .init();

    let state = AppState::from_env()
        .await
        .map_err(|error| -> Error { error.into() })?;

    lambda_runtime::run(service_fn(move |event| {
        let state = state.clone();
        async move { handler(state, event).await }
    }))
    .await
}
