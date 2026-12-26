# FitMentor — Architecture

Current production architecture: a Rust API on AWS Lambda backed by DynamoDB,
with the TanStack Start UI on Cloudflare Pages.

```
Browser / mobile app
        |
        v
Cloudflare Pages (TanStack Start UI, OAuth sessions)
        |  server-side fetch, x-api-key + x-user-id
        v
Lambda Function URL  ->  fitmentor-api (Rust / Axum / provided.al2023)
                              |
                              +-> DynamoDB table fitmentor-data-v1 (ap-south-1)
                              +-> AWS S3 (private community media, presigned URLs)
                              +-> Polar.sh API + webhooks
                              +-> inference Lambda (container image, llama.cpp server)
                                    +-> DynamoDB table inference-usage (monthly caps)

EventBridge Scheduler (hourly at :30 UTC) -> fitmentor-planner (Rust Lambda)
                                                  -> DynamoDB (deterministic template plans)
```

## Components

| Component | Location | Notes |
|---|---|---|
| Frontend | `ui/` | TanStack Start + React + Vite on Cloudflare Pages (`fitmentor-ey9.pages.dev`); wraps the Android app with Capacitor |
| API Lambda | `api/src/bin/api.rs` | Axum router in `api/src/app.rs`, 256 MB, function URL auth `NONE` (app-level auth) |
| Planner Lambda | `api/src/bin/planner.rs` | Hourly EventBridge Scheduler target; generates missing daily plans and runs orphaned-media cleanup at 00:xx UTC |
| Inference Lambda | `inference/` | Container image (x86_64, 3,008 MB text main / vision / ASR, unreserved concurrency) running pinned llama.cpp `llama-server` + Qwen2.5-1.5B text model (streaming adapter; Omni-ready) and SmolVLM2 vision / Qwen3-ASR extractor Lambdas; Terraform in `inference/infra/` |
| DynamoDB | `infra/app/dynamodb.tf` | Single table `fitmentor-data-v1`, provisioned 5 RCU / 5 WCU, SSE enabled, TTL enabled |
| Inference usage | `inference/infra/main.tf` | Separate `inference-usage` table (`pk`/`sk` atomic monthly counters with TTL) for per-project/global request caps |
| Terraform | `infra/app/`, `inference/infra/` | App stack (Lambdas, role, URL, scheduler, logs, DynamoDB, S3) and standalone inference stack with its own `fitmentor/inference.tfstate` state |
| Bootstrap | `infra/bootstrap/` | S3 state bucket, lock table, GitHub OIDC deploy role with ECR and inference table permissions |
| CI/CD | `.github/workflows/deploy-inference.yml`, `.github/workflows/deploy-lambda.yml` | Builds/pushes the inference image and deploys the inference stack first; app deploy waits for inference remote-state outputs before applying Terraform |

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
  `POST /v1/internal/quota/check-and-consume`, `POST /v1/planner/generate`
- AI uploads/media review: `POST /v1/ai/uploads` (presigned PUT for transient
  user-scoped S3 objects), `POST /v1/vision/review` (multimodal review)
- Plans/advice: inference-generated with deterministic template fallback
  (`api/src/templates.rs`), served via `GET|PUT` for `/v1/meal/today`,
  `/v1/workout/today`, `/v1/tools/bmi-advice`, `/v1/tools/sleep-advice`,
  `/v1/tools/injury-advice`, `/v1/tools/form-advice`
- Workouts: `POST /v1/workout/complete`, `GET /v1/workout/completions`

## AI integration

Plans and tool advice are generated by the self-hosted inference service
when the output passes strict validation (diet, home-equipment and health
guards in `api/src/handlers/planner.rs`), with deterministic Rust templates
(`api/src/templates.rs`) as fallback. Plans are only generated when no usable
plan exists for the period, so the hourly planner and
`POST /v1/planner/generate` do not repeatedly call the model.

Coach chat posts `{system, prompt, max_tokens, media}` to `AI_WORKER_URL`
(the inference Lambda's `/api/ai/complete` route) with
`x-api-key: AI_SHARED_SECRET`, a dedicated key generated by the inference
Terraform stack. It never falls back to `API_SHARED_SECRET`. The inference
Lambda runs a pinned llama.cpp `llama-server` with Qwen2.5-1.5B-Instruct
Q4_K_M in a 2,048-token context (streaming-capable adapter; the Omni config
is a documented switch in `inference/infra/main.tf`), and enforces monthly request caps per project/global via DynamoDB;
see `inference/README.md`. Attachments ride as short-lived presigned S3 GET
URLs in `media[]` (host-allowlisted in the adapter); PDFs are text-extracted
in the API (`api/src/pdf_text.rs`) and only a bounded excerpt enters the
prompt. Image/audio extraction currently runs on dedicated SmolVLM2 vision
and Qwen3-ASR Lambdas (3,008 MB each); setting `AI_MAIN_MULTIMODAL=true` on
the API routes the same extraction calls to the main Omni Lambda instead,
which is the intended end state once the account memory cap allows the main
function to run at 6,144 MB.

Coach memory (`api/src/memory.rs`) still injects durable facts, existing
per-session summaries, and bounded keyword recall over stored messages, while
AI maintenance of summaries/facts is disabled. Recent history is capped at
roughly 1,500 tokens. Coach chat also checks the API's daily per-user AI quota
(`handlers/quota.rs`) weighted by subscription tier (free 1.0x, pro 1.4x,
premium 2.0x). `POST /v1/vision/review` performs multimodal reviews (meal
estimate, prescription extraction, form frames) against transient AI uploads
that are deleted after processing; responses carry a not-medical-advice
disclaimer and are schema-validated in the API.

## Payments

Polar.sh checkout sessions are created server-side; subscriptions and tier
come from signed Polar webhook events (`subscription.*`, `order.paid`) with
`POLAR_WEBHOOK_SECRET` verification. Subscription rows are keyed to users in
DynamoDB and guarded by a unique `POLAR#SUB#<id>` lookup item.

## Environment variables

Lambda environment (see `infra/app/main.tf`): `RUST_LOG`, `DYNAMODB_TABLE`,
`MEDIA_BUCKET`, `MEDIA_REGION`, `API_SHARED_SECRET`, `AI_WORKER_URL`,
`AI_SHARED_SECRET` (dedicated inference key from inference remote state),
`POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_PREMIUM_PRODUCT_ID`,
`POLAR_PREMIUM_PRICE_ID`, `POLAR_PRO_PRODUCT_ID`, `POLAR_PRO_PRICE_ID`,
`POLAR_API_BASE`, `APP_URL`, `JWT_SECRET`, `JWT_TTL_DAYS`,
`GOOGLE_CLIENT_IDS`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_WEB_CLIENT_ID`,
`GOOGLE_WEB_CLIENT_SECRET`, `GOOGLE_WEB_REDIRECT_URI`,
`GOOGLE_TOKENINFO_URL`.

Inference Lambda environment is defined in `inference/infra/main.tf` and
documented in `inference/README.md` (`INFERENCE_API_KEYS`,
`INFERENCE_USAGE_TABLE`, monthly caps, model/server paths, context/threads).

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
    bin/            # api, planner, mint_token entry points
    handlers/       # HTTP handlers per domain + community_dynamo
    app.rs          # AppState + Axum router
    config.rs       # env configuration
    db.rs           # timestamp helpers
    dynamo*.rs      # DynamoDB store + domain helpers
    memory.rs       # coach long-term memory
    templates.rs    # deterministic plans + tool advice
    media.rs        # S3 presigning + media validation/cleanup
    milestones.rs   # streak/workout/logged-day awards
  tests/            # ignored live DynamoDB tests
inference/          # self-hosted llama.cpp inference Lambda (Rust adapter, Dockerfile, Terraform)
infra/
  bootstrap/        # Terraform state bucket/lock + GitHub OIDC role
  app/              # Lambda, DynamoDB, scheduler, IAM, logs
ui/                 # TanStack Start app + Capacitor Android/Tauri shells
docs/               # architecture and security references
scripts/            # design tokens, narration/video helpers
```
