# Security and credential hygiene

This page records where production secrets live and the credential audit
performed on 2026-12-24. It intentionally contains no secret values.

## Secret storage

- **Local development:** `.env` is gitignored and kept at mode `600`. Its
  shared values match the deployed Lambda configuration. Never commit, paste,
  or print its contents.
- **CI/CD:** GitHub Actions secrets store deploy credentials. AWS deployments
  use GitHub OIDC via `fitmentor-github-deploy`; there are no long-lived AWS
  access keys in GitHub.
- **Lambda:** environment variables are managed by Terraform in `infra/app/`.
  Current names are documented in `docs/ARCHITECTURE.md`.
- **Cloudflare Pages:** `API_URL`, `API_SHARED_SECRET`, `APP_URL`,
  `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` live in the Pages project
  environment. The Pages `API_SHARED_SECRET` must match the Lambda value.
  Sessions are issued and validated by the API (HS256 JWT with token-version
  checks); the Pages cookie only stores the issued token as
  `HttpOnly; Secure; SameSite=Strict` (`fitmentor_session`, 7-day cookie
  lifetime). Cloudflare KV (`fitmentor_sessions`) holds only short-lived OAuth
  state and pending 2FA records. `SESSION_SECRET` is retired and can be
  removed from Pages settings after this release; legacy KV session cookies
  are rejected and users sign in again once.
- **Media:** community uploads use the private S3 bucket
  `fitmentor-media-836090573337` with short-lived presigned URLs signed by the
  Lambda execution role. No R2 or long-lived S3 keys are used. Versioning,
  TLS-only policy, SSE-S3 and lifecycle expiry are managed in
  `infra/app/media.tf`.
- **DynamoDB:** `fitmentor-data-v1` has SSE, PITR (35 days), deletion
  protection and Terraform `prevent_destroy`. Backups/restore drills are
  documented in `docs/runbooks/restore-drill.md`.
- **CSRF:** TanStack Start server functions are covered by the CSRF middleware
  in `ui/src/start.ts`; browser session cookies are `SameSite=Strict` and
  server-to-server API calls require `API_SHARED_SECRET` or a Bearer token.

## AWS hygiene

- Root account MFA is enabled and there are no root access keys.
- There are no IAM users or long-lived IAM user access keys. The previously
  unused `project` user and its single key (no attached/inline policies,
  groups, login profile, or bucket-policy references) were removed.
- The GitHub deploy role, Lambda execution roles, and scheduler role are the
  only workload principals used for deployment and runtime access.
- The media bucket blocks public access, requires TLS, and uses SSE-S3.

## Credential audit

- Full git history was scanned for secret-shaped values; no value currently
  used by Lambda or the local `.env` was found in history.
- Retired values that remain in published history are not live:
  - the old API shared-secret fallback and old JWT fallback both return
    HTTP 401 from the live Lambda;
  - the retired EC2 host/API key from the legacy local plan is unreachable
    and is not present in the AWS account;
  - other historical matches were code identifiers or documentation
    placeholders, not credentials.
- Ignored legacy plan files under `.mimocode/` were redacted locally (retired
  API key, EC2 IP, and key path); `.mimocode/` stays ignored and untracked.
- Published git history was intentionally not rewritten.
- No live exposed credential required rotation during this audit.

## Verification and operations

- `docs/runbooks/incident-response.md` covers incident roles, triage,
  containment and postmortems.
- `docs/runbooks/data-breach.md` covers evidence preservation, credential
  rotation and session revocation; notification obligations require counsel.
- `docs/runbooks/restore-drill.md` covers quarterly DynamoDB PITR and S3
  version restore drills.
- CI runs Rust checks/tests, TypeScript, unit tests, production builds,
  Playwright public E2E + axe WCAG checks, and Lighthouse CI on `/`, `/privacy`
  and `/terms`.

## Local tooling notes

- The stale local Cloudflare `CF_API_TOKEN` was removed from `.env`; local
  Wrangler auth now reports an expired OAuth session. Run
  `npx wrangler login` interactively (or set a fresh
  `CLOUDFLARE_API_TOKEN`) before local Cloudflare commands.
- GitHub Actions Pages deploys use the `CLOUDFLARE_API_TOKEN` secret and
  succeeded on the current `main` commit.
- Polar live payments still require organization onboarding in the Polar
  dashboard (`https://polar.sh/to/dashboard/finance/account`); the API cannot
  complete the required identity/payout verification.
