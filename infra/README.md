# FitMentor on AWS Lambda + CockroachDB

The API in `api/` is a Rust Lambda function (Axum + `sqlx`) backed by
CockroachDB Serverless. The TanStack Start UI stays on Cloudflare Pages and
calls the API server-to-server with `x-api-key` + `x-user-id`.

```
Browser -> Cloudflare Pages (OAuth, sessions, Workers AI)
              |  server-side fetch
              v
        Lambda Function URL -> Rust API -> CockroachDB
              ^
              └── EventBridge Scheduler (daily planner)
```

## One-time setup

```bash
# 1. AWS auth (profile with permission to create IAM/S3/DynamoDB)
export AWS_PROFILE=newacct AWS_REGION=ap-south-1

# 2. Terraform state bucket, lock table, GitHub OIDC deploy role
cd infra/bootstrap
terraform init
terraform apply

# 3. CockroachDB schema (apply migrations in filename order)
for migration in api/migrations/cockroach/*.sql; do
  psql "$DATABASE_URL" -f "$migration"
done
```

The bootstrap output contains `deploy_role_arn`; add it (plus `DATABASE_URL`
and `API_SHARED_SECRET`) as GitHub Actions secrets.

## Deploy

```bash
cd api
cargo lambda build --release --output-format zip   # -> target/lambda/{api,planner}/bootstrap.zip

cd ../infra/app
export TF_VAR_database_url="$DATABASE_URL"
export TF_VAR_api_shared_secret="$API_SHARED_SECRET"
terraform init
terraform apply
```

On push to `main`, `.github/workflows/deploy-lambda.yml` does both steps via
GitHub OIDC (no long-lived AWS keys).

## Community database (Aurora DSQL)

Community posts live in Aurora DSQL; identity, logs, and coach memory stay in
CockroachDB. The Lambda connects with the AWS Labs SQLx connector, so IAM
tokens refresh automatically.

One-time setup:

1. Create a DSQL cluster in `ap-south-1`.
2. Add a GitHub Actions secret `DSQL_URL`:

   ```
   postgresql://admin@<cluster-id>.dsql.ap-south-1.on.aws/postgres?region=ap-south-1
   ```

3. Re-run **Deploy Lambda** (or push to `main`). Terraform scopes
   `dsql:DbConnectAdmin` to that cluster and passes `DSQL_URL` to the Lambda.
4. Copy existing community rows once:

   ```bash
   curl -X POST "$API_URL/v1/internal/community/backfill" \
     -H "x-api-key: $API_SHARED_SECRET"
   ```

The Lambda creates the DSQL schema on cold start. Leave `DSQL_URL` unset to
keep community on CockroachDB; the API falls back automatically.

## Community media (Cloudflare R2)

Media is stored in a private R2 bucket and uploaded directly from the client
with presigned PUT URLs. The API only stores object keys and signs GET URLs
when posts are read.

1. Create a private bucket and an R2 API token with **Object Read & Write**
   for that bucket.
2. Allow the web and Capacitor origins to PUT:

   ```json
   [
     {
       "AllowedOrigins": [
         "https://fitmentor-ey9.pages.dev",
         "http://localhost:5173",
         "https://localhost",
         "capacitor://localhost"
       ],
       "AllowedMethods": ["GET", "HEAD", "PUT"],
       "AllowedHeaders": ["Content-Type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

3. Add GitHub Actions secrets:

   ```
   R2_BUCKET
   R2_ACCESS_KEY_ID
   R2_SECRET_ACCESS_KEY
   R2_REGION=auto
   R2_HOST=https://<account-id>.r2.cloudflarestorage.com
   ```

4. Apply `api/migrations/cockroach/0008_media_uploads.sql` before deploying
   the API. With no bucket configured, `requestUploadUrl` returns
   `media_not_configured` and the rest of the app keeps working.

## Cloudflare Pages settings (required for cutover)

Set these in the Pages project (`fitmentor`) and redeploy:

| Variable | Value |
|---|---|
| `API_URL` | Lambda Function URL from `terraform output api_function_url` |
| `API_SHARED_SECRET` | **must equal** the Lambda value |
| `APP_URL` | `https://fitmentor-ey9.pages.dev` |

`AI_WORKER_URL` is a Lambda environment variable (Terraform default points at
the Pages `/api/ai/complete` route), not a Pages setting. Sessions/auth stay on
Pages; no frontend code changes are needed.

## Data migration from D1

```bash
npx wrangler d1 export fitmentor --remote --output=d1-dump.sql
python3 scripts/migrate-d1-to-crdb.py \
  --dump d1-dump.sql \
  --database-url "$DATABASE_URL" \
  --fresh
```

`--fresh` truncates the destination tables first. The script verifies row
counts per table at the end.

## Rollback

The old Cloudflare Worker and D1 database are untouched until you delete them.
Point Pages `API_URL` back at the Worker to roll back. Once the Lambda has been
stable for a while, remove `api/wrangler.toml`, the D1 database, and the KV
namespace.

## Current status

- `fitmentor-api` and `fitmentor-planner` are deployed in `ap-south-1`
  (account `836090573337`).
- API Function URL:
  `https://vfvwjpw567ghnqwknc2m74thx40jmpiw.lambda-url.ap-south-1.on.aws/`
- CockroachDB `fitmentor` database and `fitmentor_app` user are provisioned and
  the schema is applied.
- Cloudflare Pages env is set (`API_URL`, `API_SHARED_SECRET`, `APP_URL`) and
  the project was redeployed. The Workers AI gateway now authenticates against
  the Lambda secret.
- D1 data was migrated and row counts verified (2 users, 1 daily log, 1 workout
  completion, 1 chat session, 23 rows in each daily-plan table).
- Polar payments are wired: `POST /v1/subscriptions/checkout`,
  `GET /v1/user/subscription`, and `POST /v1/webhooks/polar`. The Lambda
  webhook endpoint is registered in Polar; the old endpoints were deleted.
- Polar still needs organization onboarding (`checkout_payments` is currently
  false) before live payments can complete.
- Community is live: feed, posts, likes, replies, reshares, notifications,
  search, reports, and blocks. Media uploads are not enabled yet (text-only).
- Remaining cleanup: rotate the CockroachDB `ai` password, enable MFA on the
  AWS root/admin account, and finish the native app visual redesign.

## Notes

- Lambda uses `x86_64` + `provided.al2023`; the package is a single `bootstrap`
  binary (the CockroachDB CA cert is embedded).
- No VPC/NAT: CockroachDB Serverless has a public TLS endpoint.
- Planner checks for missing daily plans hourly at :30 UTC via EventBridge Scheduler. AI calls go
  through the Pages Workers AI gateway.

## Mobile auth

- `JWT_SECRET` signs the mobile JWTs (30-day TTL, `JWT_TTL_DAYS`).
- `GOOGLE_CLIENT_IDS` is a comma-separated allow-list of Google OAuth client
  IDs accepted by `POST /v1/auth/google`. It should include the web client ID.
- `GOOGLE_WEB_CLIENT_ID` / `GOOGLE_WEB_CLIENT_SECRET` drive the native app's
  browser redirect flow (`/v1/auth/google/start`, `/v1/auth/google/callback`,
  `/v1/auth/google/poll`). The client must be a **Web application** OAuth client
  with `GOOGLE_WEB_REDIRECT_URI` registered as an authorized redirect URI.
- `GOOGLE_CLIENT_SECRET` is kept for the legacy device-code flow
  (`POST /v1/auth/google/device`). Neither secret ships in the APK.


## Neon Postgres deployment

For a fresh Neon database, apply
`api/migrations/neon/0001_application.sql` using a direct connection.
The baseline enables pgvector and creates FitMentor's application and fallback
community tables. Use a separate read/write role for the API and planner and
store its pooled, TLS-verified connection string in the GitHub Actions
`NEON_DATABASE_URL` secret. The Lambda deployment workflow prefers that secret.
It can still use `DATABASE_URL` for installations outside Neon.

Smoke-test the public API health endpoint and the account lookup before checking
Google signup. A fresh database requires existing FitMentor users to sign up
again. Coach vector search continues to use the database's pgvector extension.
