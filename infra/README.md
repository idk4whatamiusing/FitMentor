# FitMentor on AWS Lambda + DynamoDB

The API in `api/` is a Rust Lambda function (Axum) backed by DynamoDB.
The TanStack Start UI stays on Cloudflare Pages; after sign-in it stores the
API-issued session JWT in an HttpOnly cookie and forwards it as
`Authorization: Bearer <token>`. Pre-auth server functions use `x-api-key`
with the shared secret.

```
Browser -> Cloudflare Pages (stores API-issued session cookie)
              |  server-side fetch
              v
        Lambda Function URL -> Rust API -> DynamoDB
              |                    └──> inference Lambda (llama.cpp, /api/ai/complete)
              ^
              └── EventBridge Scheduler (hourly planner, deterministic templates)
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
`API_SHARED_SECRET` as GitHub Actions secrets. The deploy role permissions
include ECR (inference image repository) and the `inference-usage` DynamoDB
table, so re-apply bootstrap once before deploying the inference stack.

Application data lives in the `fitmentor-data-v1` DynamoDB table created by
`infra/app` (5 RCU / 5 WCU, server-side encryption, TTL enabled). There are no
SQL migrations to apply. The standalone inference stack keeps its Terraform
state at `fitmentor/inference.tfstate` in the same state bucket.

## Deploy

Deploy the inference stack first (normally `.github/workflows/deploy-inference.yml`
on pushes touching `inference/**`): targeted apply of the ECR repository,
Docker build/push of the pinned llama.cpp image, then full Terraform apply
with `image_tag=<commit-sha>`. See `inference/README.md` for details and the
manual commands.

Then deploy the FitMentor app:

```bash
cd api
cargo lambda build --release --output-format zip   # -> target/lambda/{api,planner}/bootstrap.zip

cd ../infra/app
export TF_VAR_api_shared_secret="$API_SHARED_SECRET"
terraform init
terraform apply
```

`infra/app` reads `function_url` and `fitmentor_api_key` from the inference
stack's remote state to set `AI_WORKER_URL` and the dedicated `AI_SHARED_SECRET`
on the API/planner Lambdas. The key is separate from `API_SHARED_SECRET`.
On push to `main`, `.github/workflows/deploy-lambda.yml` builds both Lambda
zips and waits for those inference outputs before applying Terraform via
GitHub OIDC (no long-lived AWS keys). Preserve all other live environment
values when applying Terraform manually.

## Community media (private AWS S3)

Media is stored in the private `fitmentor-media-836090573337` S3 bucket,
managed by `infra/app/media.tf` (block public access, SSE-S3, TLS-only policy,
and CORS for the web/Capacitor origins). Clients upload directly with
short-lived presigned PUT URLs and read posts through signed GET URLs. The API
only stores object keys; the Lambda execution role has object-level
get/put/delete permission and no long-lived bucket keys are needed.

Terraform sets `MEDIA_BUCKET` and `MEDIA_REGION` on the Lambda functions and
attaches the S3 policy to the execution role. With no bucket configured,
`requestUploadUrl` returns `media_not_configured` and the rest of the app keeps
working. Apply `infra/bootstrap` once after changing deploy-role permissions so
GitHub Actions can manage the media bucket.

## Cloudflare Pages settings

Set these in the Pages project (`fitmentor`) and redeploy:

| Variable | Value |
|---|---|
| `API_URL` | Lambda Function URL from `terraform output api_function_url` |
| `API_SHARED_SECRET` | **must equal** the Lambda value |
| `APP_URL` | `https://fitmentor.gt.tc` (flip the TF `app_url` var default once the Pages custom domain + DNS are live; until then the deployed value may still be the `pages.dev` URL) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Web OAuth client used by the Pages server function to exchange Google's authorization code |
| `GOOGLE_TOKENINFO_URL` | Optional override for Google tokeninfo verification |

`AI_WORKER_URL` and `AI_SHARED_SECRET` are Lambda environment variables set
from the inference stack's remote-state outputs, not Pages settings. Session
tokens are issued by the API and stored in the Pages HttpOnly cookie; the
legacy `SESSION_SECRET` is no longer used. Cloudflare KV (`fitmentor_sessions`)
is only for short-lived OAuth state and pending 2FA records. See
`docs/runbooks/` for incident, breach and restore procedures.

## Current status

- `fitmentor-api` and `fitmentor-planner` are deployed in `ap-south-1`
  (account `836090573337`).
- API Function URL:
  `https://vfvwjpw567ghnqwknc2m74thx40jmpiw.lambda-url.ap-south-1.on.aws/`
- Production data lives in DynamoDB (`fitmentor-data-v1`); see
  [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) and
  [docs/runbooks/restore-drill.md](../docs/runbooks/restore-drill.md).
- Cloudflare Pages env is set (`API_URL`, `API_SHARED_SECRET`, `APP_URL`) and
  the project was redeployed. The API targets the self-hosted inference Lambda;
  apply the inference stack before the app stack so its remote-state outputs exist.
- Polar payments are wired: `POST /v1/subscriptions/checkout`,
  `GET /v1/user/subscription`, and `POST /v1/webhooks/polar`. The Lambda
  webhook endpoint is registered in Polar.
- Polar still needs organization onboarding (`checkout_payments` is currently
  false) before live payments can complete.
- Community is live: feed, posts, likes, replies, reshares, notifications,
  search, reports, and blocks.

## Notes

- Lambda uses `x86_64` + `provided.al2023`; the package is a single `bootstrap`
  binary.
- No VPC/NAT: Lambda reaches DynamoDB, S3, Polar, and the inference Function
  URL over public AWS/HTTPS endpoints.
- Planner checks for missing daily plans hourly at :30 UTC via EventBridge
  Scheduler and renders deterministic templates. Only coach chat calls the
  self-hosted inference Lambda; image analysis is disabled.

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
