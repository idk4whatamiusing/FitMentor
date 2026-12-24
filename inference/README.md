# FitMentor inference Lambda (llama.cpp server)

Standalone, reusable self-hosted text inference service for AWS Lambda. It
runs a single pinned **Qwen2.5-1.5B-Instruct Q4_K_M** GGUF on
`llama-server` (llama.cpp v1.2.0) inside a container image, on Lambda's x86_64
free tier. FitMentor is the first client.

```
FitMentor API Lambda ──> /api/ai/complete ─┐
OpenAI-style clients ──> /v1/chat/completions┤─> inference Lambda (3 GB, unreserved concurrency)
                                             │      └─ llama-server 127.0.0.1:8090
                                             │           └─ /opt/models/qwen2.5-1.5b-instruct-q4_k_m.gguf
                                             └─ DynamoDB inference-usage (monthly caps)
```

## Endpoints

- `GET /health` — unauthenticated liveness probe (`{"status":"ok"}`).
- `POST /api/ai/complete` — FitMentor adapter:
  `{ "system": "...", "prompt": "...", "max_tokens": 256 }` → `{ "result": "..." }`.
- `POST /v1/chat/completions` — non-streaming OpenAI-compatible chat
  completions (`stream: true` is rejected; `n` must be 1).

Authenticate with either `Authorization: Bearer <project key>` or
`x-api-key: <project key>`. Keys come from `INFERENCE_API_KEYS`, a JSON object
mapping project names to keys (Terraform generates `fitmentor`). Monthly caps
are enforced **before** generation with one atomic DynamoDB
`TransactWriteItems` call updating a global counter and the project counter
under `pk = month#YYYY-MM` (`sk = GLOBAL` / `KEY#<project>`). Defaults are
1,500 requests/month for both. Reaching a cap returns HTTP 429 with
`error.code = "monthly_limit_reached"`. Counters use a TTL attribute for
cleanup by DynamoDB.

Request/response text is never logged. Each completed request logs only the
project name, endpoint, token counts from the upstream `usage`, latency, and
llama.cpp timing numbers.

## Model and runtime pin

- Model: `Qwen/Qwen2.5-1.5B-Instruct-GGUF` at revision
  `91cad51170dc346986eccefdc2dd33a9da36ead9`,
  file `qwen2.5-1.5b-instruct-q4_k_m.gguf`
  (SHA-256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`).
- llama.cpp: commit `7b923e60af99239b876f33c192b736623ab573cf` (tag `v1.2.0`),
  archive SHA-256 `f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0`.
- `Dockerfile` verifies both hashes, builds only `llama-server` with
  `LLAMA_BUILD_TESTS=OFF`, `LLAMA_BUILD_EXAMPLES=OFF`, `LLAMA_BUILD_UI=OFF`,
  `LLAMA_USE_PREBUILT_UI=OFF`, `LLAMA_OPENSSL=OFF`, static llama/ggml libraries
  (`BUILD_SHARED_LIBS=OFF`), generic AVX2 CPU flags, and no OpenMP.
- Baked files: `/opt/bin/llama-server`, model at
  `/opt/models/qwen2.5-1.5b-instruct-q4_k_m.gguf`, adapter at
  `/var/task/bootstrap`.
- The adapter starts one persistent `llama-server` child process on first use:
  `--host 127.0.0.1 --port 8090 --ctx-size 2048 --parallel 1 --threads 2
  --no-warmup --no-context-shift --no-ui --metrics --log-disable
  --load-mode none --alias qwen2.5-1.5b-instruct`. Prompt caching remains at
  its default (enabled). If the child dies, the next request restarts it.

### Environment variables (set by Terraform)

| Variable | Default | Purpose |
|---|---|---|
| `INFERENCE_API_KEYS` | required | JSON object `{ "project": "key" }` |
| `INFERENCE_USAGE_TABLE` | `inference-usage` | DynamoDB usage counter table |
| `INFERENCE_GLOBAL_MONTHLY_LIMIT` | `1500` | Total requests/month across keys |
| `INFERENCE_KEY_MONTHLY_LIMIT` | `1500` | Requests/month per project key |
| `INFERENCE_MODEL_PATH` | `/opt/models/qwen2.5-1.5b-instruct-q4_k_m.gguf` | GGUF path |
| `INFERENCE_MODEL_ALIAS` | `qwen2.5-1.5b-instruct` | Model name in OpenAI responses |
| `INFERENCE_LLAMA_SERVER` | `/opt/bin/llama-server` | Server binary |
| `INFERENCE_PORT` | `8090` | Loopback listen port |
| `INFERENCE_CTX_SIZE` | `2048` | Context window |
| `INFERENCE_THREADS` | `2` | llama.cpp threads (≈1.8 vCPU at 3,008 MB) |
| `INFERENCE_MAX_OUTPUT_TOKENS` | `1024` | Hard cap for `max_tokens` |
| `INFERENCE_LOAD_MODE` | `none` | `auto`, `none`, `mmap`, `mlock`, `mmap+mlock`, `dio` |
| `INFERENCE_STARTUP_TIMEOUT_SECS` | `120` | llama-server startup wait |
| `INFERENCE_REQUEST_TIMEOUT_SECS` | `600` | Upstream request timeout |
| `RUST_LOG` | `info` | Adapter log filter |

## Deploy

Terraform state lives in the existing bootstrap S3 bucket under
`fitmentor/inference.tfstate` (lock table `fitmentor-tfstate-lock`). The
bootstrap deploy role must be applied first so GitHub Actions can manage ECR,
the `inference-usage` table, and the inference Lambda/IAM role.

`.github/workflows/deploy-inference.yml` runs on pushes touching
`inference/**` or manually:

1. `terraform init` and targeted apply of the ECR repository/lifecycle policy.
2. `docker build` (linux/amd64) and push the image tagged with the commit SHA.
3. `terraform apply -var "image_tag=<sha>"` to roll the Lambda to that image.

`infra/app` in FitMentor reads the `function_url` and `fitmentor_api_key`
outputs from this stack's remote state to configure `AI_WORKER_URL` and
`AI_SHARED_SECRET`. The first deployment requires the targeted ECR step plus
the image push before the full Lambda apply; if the FitMentor stack runs at
the same time, its workflow waits for these inference outputs to exist.

Terraform validates the generated FitMentor key is stored sensibly:
`random_password.fitmentor_api_key` is in Terraform state (and outputs marked
sensitive), never committed to git. The Lambda `fitmentor-api` receives the
key as `AI_SHARED_SECRET`; it is separate from `API_SHARED_SECRET`.

### Resource sizing

Defaults: 3,008 MB RAM, 900 s timeout, x86_64 container image, unreserved
concurrency (`reserved_concurrency = -1`), Function URL, public URL guarded by
app-level keys. The AWS account is currently capped at 3,008 MB for Lambda
memory (CreateFunction rejects 4,096 MB+ with a 3008 validation error), so
3,008 MB is the current maximum. It also has a total concurrency limit of 10,
and Lambda requires at least 10 unreserved executions, so reserving 1
concurrency fails (`PutFunctionConcurrency` error); set
`reserved_concurrency = 1` once the account limit is raised. Once AWS raises
the memory cap, benchmark 4 GB and 6 GB with realistic coach prompts before
increasing `memory_size`. Cold start includes loading the 1.1 GB model into
memory (`load_mode = "none"`); warm invocations reuse the running
`llama-server`.

## Local checks

```bash
cd inference
cargo fmt --check
cargo check --all-targets
cargo clippy --all-targets -- -D warnings
cargo test
terraform -chdir=infra fmt -check
```

Docker is not required for the Rust checks; the container build and live
Lambda smoke test run in the deploy workflow or manually:

```bash
curl -fsS "$FUNCTION_URL/health"
curl -fsS -X POST "$FUNCTION_URL/api/ai/complete" \
  -H "x-api-key: $AI_SHARED_SECRET" \
  -H 'content-type: application/json' \
  -d '{"system":"Be brief.","prompt":"One tip for breakfast?","max_tokens":64}'
```
