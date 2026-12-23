# FitMentor on AWS Lambda + DynamoDB

The API in `api/` is a Rust Lambda function (Axum) backed by DynamoDB.
The TanStack Start UI stays on Cloudflare Pages and calls the API
server-to-server with `x-api-key` + `x-user-id`.

```
Browser -> Cloudflare Pages (OAuth, sessions, Workers AI)
              |  server-side fetch
              v
        Lambda Function URL -> Rust API -> DynamoDB
              ^
              └── EventBridge Scheduler (hourly planner)
```

## One-time setup

```bash
# 1. AWS auth (profile with permission to create IAM/S3/DynamoDB)
export AWS_PROFILE=personal AWS_REGION=ap-south-1

# 2. Terraform state bucket, lock table, GitHub OIDC deploy role
cd infra/bootstrap
terraform init
terraform apply
```

The bootstrap output contains `deploy_role_arn`; add it and
`API_SHARED_SECRET` as GitHub Actions secrets. Application data lives in the
`fitmentor-data-v1` DynamoDB table created by `infra/app` (5 RCU / 5 WCU,
server-side encryption, TTL enabled). There are no SQL migrations to apply.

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
GitHub OIDC (no long-lived AWS keys). Preserve all other live environment
values when applying Terraform manually.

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

   With no bucket configured, `requestUploadUrl` returns `media_not_configured`
   and the rest of the app keeps working.

## Cloudflare Pages settings

Set these in the Pages project (`fitmentor`) and redeploy:

| Variable | Value |
|---|---|
| `API_URL` | Lambda Function URL from `terraform output api_function_url` |
| `API_SHARED_SECRET` | **must equal** the Lambda value |
| `APP_URL` | `https://fitmentor-ey9.pages.dev` |

`AI_WORKER_URL` is a Lambda environment variable (Terraform default points at
the Pages `/api/ai/complete` route), not a Pages setting. Sessions/auth stay on
Pages; no frontend code changes are needed.

## Current status

- `fitmentor-api` and `fitmentor-planner` are deployed in `ap-south-1`
  (account `836090573337`).
- API Function URL:
  `https://vfvwjpw567ghnqwknc2m74thx40jmpiw.lambda-url.ap-south-1.on.aws/`
- Production data lives in DynamoDB (`fitmentor-data-v1`); see
  [DYNAMODB-MIGRATION.md](DYNAMODB-MIGRATION.md).
- Cloudflare Pages env is set (`API_URL`, `API_SHARED_SECRET`, `APP_URL`) and
  the project was redeployed. The Workers AI gateway authenticates against
  the Lambda secret.
- Polar payments are wired: `POST /v1/subscriptions/checkout`,
  `GET /v1/user/subscription`, and `POST /v1/webhooks/polar`. The Lambda
  webhook endpoint is registered in Polar.
- Polar still needs organization onboarding (`checkout_payments` is currently
  false) before live payments can complete.
- Community is live: feed, posts, likes, replies, reshares, notifications,
  search, reports, and blocks.
- Remaining cleanup: rotate retired credentials, enable MFA on the AWS
  root/admin account, and finish the native app visual redesign.

## Notes

- Lambda uses `x86_64` + `provided.al2023`; the package is a single `bootstrap`
  binary.
- No VPC/NAT: Lambda reaches DynamoDB, R2, Polar, and the AI gateway over
  public AWS/HTTPS endpoints.
- Planner checks for missing daily plans hourly at :30 UTC via EventBridge
  Scheduler. AI calls go through the Pages Workers AI gateway.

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
