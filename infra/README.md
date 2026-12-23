# FitMentor on AWS Lambda + DynamoDB

The API in `api/` is a Rust Lambda function (Axum) backed by DynamoDB.
The preserved Neon database contains a pre-cutover archive; see
[DYNAMODB-MIGRATION.md](DYNAMODB-MIGRATION.md) before using the older Neon
setup notes below. The TanStack Start UI stays on Cloudflare Pages and calls the API
server-to-server with `x-api-key` + `x-user-id`.

```
Browser -> Cloudflare Pages (OAuth, sessions, Workers AI)
              |  server-side fetch
              v
        Lambda Function URL -> Rust API -> DynamoDB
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

# 3. Historical Neon schema (only for restoring a pre-cutover archive)
psql "$NEON_DATABASE_URL" -f api/migrations/neon/0001_application.sql
psql "$NEON_DATABASE_URL" -f api/migrations/neon/0011_meal_entries.sql
psql "$NEON_DATABASE_URL" -f api/migrations/neon/0012_meal_photo_preview.sql
```

The bootstrap output contains `deploy_role_arn`; add it and
`API_SHARED_SECRET` as GitHub Actions secrets. The preserved Neon connection
string is still configured for archive access during the transition.

## Deploy

```bash
cd api
cargo lambda build --release --output-format zip   # -> target/lambda/{api,planner}/bootstrap.zip

cd ../infra/app
export TF_VAR_api_shared_secret="$API_SHARED_SECRET"
terraform init
terraform apply
```

On push to `main`, `.github/workflows/deploy-lambda.yml` does both steps via
GitHub OIDC (no long-lived AWS keys). The Terraform default is DynamoDB;
`DATABASE_URL` is optional in DynamoDB mode. Preserve all other live
environment values when applying Terraform manually.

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

4. Apply `api/migrations/neon/0001_application.sql` and then
   `api/migrations/neon/0011_meal_entries.sql` and
   `api/migrations/neon/0012_meal_photo_preview.sql` before deploying the API.
   With no bucket configured, `requestUploadUrl` returns `media_not_configured`
   and the rest of the app keeps working.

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
- Production data lives in Neon Postgres (branch `production`, `pgvector`
  enabled); `NEON_DATABASE_URL` is set as a GitHub Actions secret.
- Cloudflare Pages env is set (`API_URL`, `API_SHARED_SECRET`, `APP_URL`) and
  the project was redeployed. The Workers AI gateway now authenticates against
  the Lambda secret.
- Polar payments are wired: `POST /v1/subscriptions/checkout`,
  `GET /v1/user/subscription`, and `POST /v1/webhooks/polar`. The Lambda
  webhook endpoint is registered in Polar; the old endpoints were deleted.
- Polar still needs organization onboarding (`checkout_payments` is currently
  false) before live payments can complete.
- Community is live: feed, posts, likes, replies, reshares, notifications,
  search, reports, and blocks.
- Remaining cleanup: rotate retired database credentials, enable MFA on the
  AWS root/admin account, and finish the native app visual redesign.

## Notes

- Lambda uses `x86_64` + `provided.al2023`; the package is a single `bootstrap`
  binary.
- No VPC/NAT: Neon exposes a public TLS endpoint.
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
`api/migrations/neon/0001_application.sql` and then
`api/migrations/neon/0011_meal_entries.sql` and
`api/migrations/neon/0012_meal_photo_preview.sql` using a direct connection.
The baseline enables pgvector and creates FitMentor's application and community
tables. Use a separate read/write role for the API and planner and store its
pooled, TLS-verified connection string in the GitHub Actions
`NEON_DATABASE_URL` secret. The Lambda deployment workflow prefers that secret.
It can still use `DATABASE_URL` for installations outside Neon.

Smoke-test the public API health endpoint and the account lookup before checking
Google signup. A fresh database requires existing FitMentor users to sign up
again. Coach vector search continues to use the database's pgvector extension.
