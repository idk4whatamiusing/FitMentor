# FitMentor — Architecture

Current production architecture: a Rust API on AWS Lambda backed by DynamoDB,
with the TanStack Start UI on Cloudflare Pages.

```
Browser / mobile app
        |
        v
Cloudflare Pages (TanStack Start UI, OAuth sessions, Workers AI gateway)
        |  server-side fetch, x-api-key + x-user-id
        v
Lambda Function URL  ->  fitmentor-api (Rust / Axum / provided.al2023)
                              |
                              +-> DynamoDB table fitmentor-data-v1 (ap-south-1)
                              +-> AWS S3 (private community media, presigned URLs)
                              +-> Polar.sh API + webhooks
                              +-> AI gateway (Pages /api/ai/complete, OpenRouter vision)

EventBridge Scheduler (hourly at :30 UTC) -> fitmentor-planner (Rust Lambda)
                                                  -> DynamoDB + AI gateway
```

## Components

| Component | Location | Notes |
|---|---|---|
| Frontend | `ui/` | TanStack Start + React + Vite on Cloudflare Pages (`fitmentor-ey9.pages.dev`); wraps the Android app with Capacitor |
| API Lambda | `api/src/bin/api.rs` | Axum router in `api/src/app.rs`, 256 MB, function URL auth `NONE` (app-level auth) |
| Planner Lambda | `api/src/bin/planner.rs` | Hourly EventBridge Scheduler target; generates missing daily plans and runs orphaned-media cleanup at 00:xx UTC |
| DynamoDB | `infra/app/dynamodb.tf` | Single table `fitmentor-data-v1`, provisioned 5 RCU / 5 WCU, SSE enabled, TTL enabled |
| Terraform | `infra/app/` | Lambda functions, role, function URL, scheduler, log groups, DynamoDB table, S3 media bucket |
| Bootstrap | `infra/bootstrap/` | S3 state bucket, lock table, GitHub OIDC deploy role |
| CI/CD | `.github/workflows/deploy-lambda.yml` | Builds both Lambda zips with `cargo lambda` and applies Terraform via GitHub OIDC on push to `main` |

## Data storage

DynamoDB stores JSON payloads addressed by `pk` / `sk`:

- `sk = KEY#<json array of primary key values>` for application rows.
- `pk` is scoped by domain and owner/entity so reads query bounded partitions:
  - `TABLE#<domain>#USER#<owner>` for profiles, daily logs, milestones, meal
    entries, coach sessions/messages/facts/summaries, subscriptions, media
    uploads, and community user indexes/notifications/blocks.
  - `TABLE#<domain>#USER#<owner>#DATE#<date>` for plans/advice and workout
    completions; `#DAY#<day>` for per-user AI quota.
  - `TABLE#<domain>#<KIND>#<id>` for entity partitions such as reply
    parents, post id lookups, reshares, likes per post, reports per post,
    notification indexes per post, and block reverse indexes.
  - `TABLE#users` and `TABLE#community_posts` (top-level feed) are the only
    intentionally global table partitions; the planner iterates users and the
    feed is cross-user. `myPosts` uses the per-user post index.
- Lookup items for secondary identities use their own `pk` prefixes (for
  example `IDENTITY#SUB#<subject>`, `POLAR#SUB#<id>` / `LOOKUP`).
- TTL is enabled for OAuth state items.

`api/src/dynamo.rs` (`DynamoStore`) provides `get`, `put` (conditional),
`query` (query one scoped partition), `delete_if_unchanged`, and
transactions. There is no whole-table `list` helper.
Domain helpers live in `api/src/dynamo_user.rs`, `dynamo_logs.rs`,
`dynamo_coach.rs`, and handlers under `api/src/handlers/`. Domains include:

- identity (`users`, `profiles`)
- subscriptions
- daily logs, meal entries, workout completions, milestones
- daily plans and tool advice (`meal_plans`, `workout_plans`, `bmi_advice`,
  `sleep_advice`, `injury_advice`, `form_advice`)
- AI quota and quota-seen tracking
- coach sessions, messages, summaries, and durable facts
- media-upload metadata
- community posts, likes, notifications, reports, and blocks

Community media bytes live in a private AWS S3 bucket (`fitmentor-media-*`);
the API stores object keys and signs GET/PUT URLs with S3 SigV4 using the
Lambda execution role's temporary credentials.

## Authentication

- **Web / server-to-server:** `x-api-key: <API_SHARED_SECRET>` plus
  `x-user-id` (and optional `x-user-email`).
- **Mobile:** `Authorization: Bearer <HS256 JWT>` signed with `JWT_SECRET`
  (`JWT_TTL_DAYS`, default 30). Tokens are issued after Google sign-in:
  - `POST /v1/auth/google` validates a Google ID token against
    `GOOGLE_CLIENT_IDS`.
  - `/v1/auth/google/start` -> Google consent -> `/v1/auth/google/callback`
    -> `/v1/auth/google/poll` handles the native browser redirect flow using
    `GOOGLE_WEB_CLIENT_ID` / `GOOGLE_WEB_CLIENT_SECRET`.
  - `/v1/auth/google/device` supports the legacy device-code flow with
    `GOOGLE_CLIENT_SECRET`.
- OAuth state is stored in DynamoDB with expiry (`google_auth_states`).

## API routes

All routes are mounted in `api/src/app.rs` under `/v1/...`:

- `GET /v1/health`
- Auth: `POST /v1/auth/google`, `/google/device`, `/google/start`,
  `GET /v1/auth/google/callback`, `POST /v1/auth/google/poll`, `GET /v1/auth/me`
- User: `GET /v1/user/me`, `GET /v1/user/exists`, `PUT /v1/user/profile`,
  `PUT /v1/user/profile/protein-target`, `POST /v1/user/sync`
- Payments: `POST /v1/subscriptions/checkout`, `GET /v1/user/subscription`,
  `POST /v1/webhooks/polar`
- Logs: `GET|PUT /v1/logs/today`, `GET /v1/logs/streak`, `GET /v1/logs`,
  `POST /v1/logs/sync`
- Meals: `GET|POST /v1/meals`, `DELETE /v1/meals/{id}`; `GET /v1/milestones`
- Coach: `GET|POST /v1/coach/sessions`, `GET|DELETE|PATCH /v1/coach/sessions/{id}`,
  `POST /v1/coach/log`, `POST /v1/coach/context`, `POST /v1/coach/chat`
- Community: `POST /v1/community/graphql` (operation-name dispatch to
  `handlers/community_dynamo.rs`)
- Internal: `POST /v1/internal/media/cleanup`,
  `POST /v1/internal/quota/check-and-consume`, `POST /v1/vision/review`,
  `POST /v1/planner/generate`
- Plans/advice: `GET|PUT` for `/v1/meal/today`, `/v1/workout/today`,
  `/v1/tools/bmi-advice`, `/v1/tools/sleep-advice`,
  `/v1/tools/injury-advice`, `/v1/tools/form-advice`
- Workouts: `POST /v1/workout/complete`, `GET /v1/workout/completions`

## AI integration

`api/src/handlers/planner.rs` posts `{system, prompt, max_tokens}` to
`AI_WORKER_URL` (a Cloudflare Pages route) with `x-api-key` /
`AI_SHARED_SECRET`. Vision review uses `OPENROUTER_API_KEY` with free
vision-capable models. Coach memory (`api/src/memory.rs`) combines durable
facts, per-session rolling summaries, and bounded keyword recall over stored
messages; maintenance runs every 8 messages. AI quota (`handlers/quota.rs`)
is a daily shared pool weighted by subscription tier (free 1.0x, pro 1.4x,
premium 2.0x).

## Payments

Polar.sh checkout sessions are created server-side; subscriptions and tier
come from signed Polar webhook events (`subscription.*`, `order.paid`) with
`POLAR_WEBHOOK_SECRET` verification. Subscription rows are keyed to users in
DynamoDB and guarded by a unique `POLAR#SUB#<id>` lookup item.

## Environment variables

Lambda environment (see `infra/app/main.tf`): `RUST_LOG`, `DYNAMODB_TABLE`,
`MEDIA_BUCKET`, `MEDIA_REGION`, `API_SHARED_SECRET`, `AI_WORKER_URL`, `AI_VISION_URL`,
`AI_SHARED_SECRET`, `OPENROUTER_API_KEY`, `POLAR_ACCESS_TOKEN`,
`POLAR_WEBHOOK_SECRET`, `POLAR_PREMIUM_PRODUCT_ID`, `POLAR_PREMIUM_PRICE_ID`,
`POLAR_PRO_PRODUCT_ID`, `POLAR_PRO_PRICE_ID`, `POLAR_API_BASE`, `APP_URL`,
`JWT_SECRET`, `JWT_TTL_DAYS`, `GOOGLE_CLIENT_IDS`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_WEB_CLIENT_ID`, `GOOGLE_WEB_CLIENT_SECRET`,
`GOOGLE_WEB_REDIRECT_URI`, `GOOGLE_TOKENINFO_URL`.

Cloudflare Pages environment: `API_URL`, `API_SHARED_SECRET`, `APP_URL`, plus
OAuth session settings. See [SECURITY.md](SECURITY.md) for credential storage
and the credential-hygiene audit.

## Local development and checks

```bash
# API
cd api
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
# Local HTTP server (example)
set -a && . ../.env && set +a
cargo run --example serve_local

# UI
cd ui
npm run build
npm run lint
```

Live DynamoDB tests are marked `#[ignore]` and require AWS credentials plus
`FITMENTOR_DYNAMO_TABLE`; they create and remove synthetic rows.

## Directory structure

```
api/
  src/
    bin/            # api, planner, mint_token, inference_gateway entry points
    handlers/       # HTTP handlers per domain + community_dynamo
    app.rs          # AppState + Axum router
    config.rs       # env configuration
    db.rs           # timestamp helpers
    dynamo*.rs      # DynamoDB store + domain helpers
    memory.rs       # coach long-term memory
    media.rs        # S3 presigning + media validation/cleanup
    milestones.rs   # streak/workout/logged-day awards
  tests/            # ignored live DynamoDB tests
infra/
  bootstrap/        # Terraform state bucket/lock + GitHub OIDC role
  app/              # Lambda, DynamoDB, scheduler, IAM, logs
ui/                 # TanStack Start app + Capacitor Android/Tauri shells
docs/               # architecture and security references
scripts/            # design tokens, narration/video helpers
```
