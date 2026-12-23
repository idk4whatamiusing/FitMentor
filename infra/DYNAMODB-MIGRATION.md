# DynamoDB application data

The API and scheduled planner use AWS DynamoDB exclusively. Data lives in the
`fitmentor-data-v1` table in `ap-south-1`, provisioned at 5 RCU / 5 WCU with
server-side encryption and TTL enabled for OAuth state.

The table stores JSON payloads keyed by `pk` / `sk` and is shared by all
application domains: identity, profiles, subscriptions, daily logs, meal
entries, workout completions, plans/advice, milestones, AI quota, coach
sessions/messages/facts/summaries, media-upload metadata, and community
posts/likes/notifications/reports/blocks.

The table was populated from the legacy managed Postgres database before it
was decommissioned in December 2026. There is no vector index and no
SQL database fallback: coach recall uses bounded keyword and recent-message
lookups over the stored messages. Photos and videos remain in
the private S3 bucket `fitmentor-media-836090573337`, since DynamoDB has a
400 KB item limit.

## Code and access

`api/src/dynamo.rs` reads and writes the JSON payloads; domain modules in
`api/src/dynamo_*.rs` and `api/src/handlers/*` implement the access patterns.
The table name comes from `DYNAMODB_TABLE`; AWS credentials come from the
Lambda execution role (DynamoDB data policy is managed in
`infra/app/dynamodb.tf`).

Some feed, notification, and historical queries read a table partition and
filter in the API. That is acceptable for the present small dataset but will
consume read capacity as users grow. Add access-pattern keys or indexes before
increasing traffic; monitor throttling and consumed capacity.

## Verification

- `cargo test` in `api/` runs unit tests that cover DynamoDB helper logic
  without network access.
- Live tests are marked `#[ignore]` and require AWS credentials plus
  `FITMENTOR_DYNAMO_TABLE`; they create and remove synthetic rows.
- `GET /v1/health` verifies the deployed Lambda starts and responds.

For ongoing deployment, build with `cargo lambda build --release
--output-format zip` in `api/` and apply `infra/app/` Terraform. Never print
API keys or other secrets.
