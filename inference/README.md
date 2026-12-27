# FitMentor inference Lambda (llama.cpp server)

Standalone, reusable self-hosted omni-modal inference service for AWS Lambda. It
runs a single pinned **Qwen2.5-Omni-3B Q4_K_M** GGUF plus its mmproj projector on
`llama-server` (llama.cpp v1.2.0) inside a container image, on Lambda x86_64.
Text, image and audio inputs are supported (PDFs are text-extracted by the
FitMentor API before calling). FitMentor is the first client.

```
FitMentor API Lambda ──> /api/ai/complete ─┐
OpenAI-style clients ──> /v1/chat/completions┤─> inference Lambda (6 GB, unreserved concurrency)
                                             │      └─ llama-server 127.0.0.1:8090 --mmproj
                                             │           └─ /opt/models/Qwen2.5-Omni-3B-Q4_K_M.gguf
                                             └─ DynamoDB inference-usage (monthly caps)
```

## Endpoints

- `GET /health` — unauthenticated liveness probe (`{"status":"ok"}`).
- `POST /api/ai/complete` — FitMentor adapter:
  `{ "system": "...", "prompt": "...", "max_tokens": 256, "media": [{"kind":"image"|"audio","url":"https://…s3…amazonaws.com/…"}] }`
  → `{ "result": "..." }`. `media` is optional (max 4 items); URLs must be
  HTTPS S3 presigned URLs or base64 data URLs, are downloaded by the adapter
  (8 MB image / 16 MB audio caps), and rejected when no mmproj is configured.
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

- Model: `ggml-org/Qwen2.5-Omni-3B-GGUF` at revision
  `75f1b73b657a50f5092502799457ccb4a4a1f9df`,
  files `Qwen2.5-Omni-3B-Q4_K_M.gguf` (2.1 GB, SHA-256
  `4b0bd358c1e9ec55dd3055ef6d71c958c821533d85916a10cfa89c4552a86e29`) and
  `mmproj-Qwen2.5-Omni-3B-Q8_0.gguf` (1.54 GB, SHA-256
  `4e6c816cd33f7298d07cb780c136a396631e50e62f6501660271f8c6e302e565`).
- llama.cpp: commit `7b923e60af99239b876f33c192b736623ab573cf` (tag `v1.2.0`),
  archive SHA-256 `f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0`.
- `Dockerfile` verifies both hashes, builds only `llama-server` with
  `LLAMA_BUILD_TESTS=OFF`, `LLAMA_BUILD_EXAMPLES=OFF`, `LLAMA_BUILD_UI=OFF`,
  `LLAMA_USE_PREBUILT_UI=OFF`, `LLAMA_OPENSSL=OFF`, static llama/ggml libraries
  (`BUILD_SHARED_LIBS=OFF`), generic AVX2 CPU flags, and no OpenMP.
- Baked files: `/opt/bin/llama-server`, model at
  `/opt/models/Qwen2.5-Omni-3B-Q4_K_M.gguf`, projector at
  `/opt/models/mmproj-Qwen2.5-Omni-3B-Q8_0.gguf`, adapter at
  `/var/task/bootstrap`.
- The adapter starts one persistent `llama-server` child process on first use:
  `--host 127.0.0.1 --port 8090 --ctx-size 4096 --parallel 1 --threads 4
  --mmproj <INFERENCE_MMPROJ_PATH> --no-mmproj-offload
  --no-warmup --no-context-shift --no-ui --metrics --log-disable
  --load-mode none --alias qwen2.5-omni-3b`. Prompt caching remains at
  its default (enabled). If the child dies, the next request restarts it.
  Local benchmark (Apple Silicon, native build): text instant once warm,
  image+JSON ~29 s (~1,430 image prompt tokens), short audio transcription
  ~7 s — Lambda x86 timings will be slower.

### Environment variables (set by Terraform)

| Variable | Default | Purpose |
|---|---|---|
| `INFERENCE_API_KEYS` | required | JSON object `{ "project": "key" }` |
| `INFERENCE_USAGE_TABLE` | `inference-usage` | DynamoDB usage counter table |
| `INFERENCE_GLOBAL_MONTHLY_LIMIT` | `10000` | Total requests/month across keys |
| `INFERENCE_KEY_MONTHLY_LIMIT` | `10000` | Requests/month per project key |
| `INFERENCE_MODEL_PATH` | `/opt/models/Qwen2.5-Omni-3B-Q4_K_M.gguf` | GGUF path |
| `INFERENCE_MMPROJ_PATH` | `/opt/models/mmproj-Qwen2.5-Omni-3B-Q8_0.gguf` | Multimodal projector (empty disables media) |
| `INFERENCE_MODEL_ALIAS` | `qwen2.5-omni-3b` | Model name in OpenAI responses |
| `INFERENCE_LLAMA_SERVER` | `/opt/bin/llama-server` | Server binary |
| `INFERENCE_PORT` | `8090` | Loopback listen port |
| `INFERENCE_CTX_SIZE` | `4096` | Context window |
| `INFERENCE_THREADS` | `4` | llama.cpp threads (≈3.5 vCPU at 6,144 MB) |
| `INFERENCE_MAX_OUTPUT_TOKENS` | `2048` | Hard cap for `max_tokens` |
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

Defaults: main function currently runs the 1.5B text model at 3,008 MB RAM
(streaming-capable adapter; see the switch comment on `memory_size`), 900 s
timeout, x86_64 container image, unreserved
concurrency (`reserved_concurrency = -1`), Function URL, public URL guarded by
app-level keys. Two extractor Lambdas run the same adapter at 3,008 MB:
`fitmentor-inference-vision` (SmolVLM2-500M-Video Q8, image description/OCR)
and `fitmentor-inference-asr` (Qwen3-ASR-0.6B Q8, speech transcription;
browser recordings are converted to WAV client-side because llama.cpp's
audio loader rejects webm). The FitMentor API
calls them for attached media and feeds extracted text to the main model, so
image/voice work within the current account memory cap while the main Omni
function awaits the cap lift described below. Once the main Omni Lambda is
live at 6,144 MB, set `AI_MAIN_MULTIMODAL=true` on the API Lambda
(`infra/app`) and image/audio extraction routes to the main function instead
of the dedicated vision/ASR Lambdas, which can then be decommissioned. The Omni model (2.1 GB weights + 1.54 GB projector) does not
fit the previous 3,008 MB ceiling: the account's Lambda memory cap is a
new-account restriction (not a Service Quotas quota) that AWS Support lifts
via an Account & Billing case — `MemorySize` above 3,008 is rejected until
then. The account also has a total concurrency limit of 10, and Lambda
requires at least 10 unreserved executions, so reserving 1 concurrency fails
(`PutFunctionConcurrency` error); set `reserved_concurrency = 1` once the
account limit is raised. Cold start includes loading ~3.6 GB of model files
into memory (`load_mode = "none"`); warm invocations reuse the running
`llama-server`. At 6,144 MB a 60–120 s multimodal request costs 360–720
GB-seconds, so heavy use past the 400,000 GB-second monthly free allowance
costs roughly $1.67 per extra 100,000 GB-seconds — watch billed duration
after deploy and tune `global_monthly_limit`/`key_monthly_limit` if needed.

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
