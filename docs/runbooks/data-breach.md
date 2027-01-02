# Data breach and credential-exposure runbook

Use this when personal data may have been accessed, altered, or disclosed
without authorization, or when a credential/token may be exposed. This
runbook is engineering guidance; notification duties and deadlines depend on
jurisdiction and facts and must be confirmed with legal counsel.

## 1. Contain and preserve evidence

1. If an exploit or admin misuse is ongoing, disable the affected path:
   - ban/suspend the account in the admin console;
   - disable feature flags (`coachEnabled`, `visionEnabled`,
     `communityEnabled`, `signupsEnabled`) if the abuse is feature-specific;
   - take a bad deployment offline by rolling back in Cloudflare Pages or AWS
     Lambda.
2. **Preserve evidence before rotating or deleting:** export relevant
   CloudWatch Logs, CloudTrail events, Pages deployment/request logs, DynamoDB
   audit/admin rows, and inference usage logs to a restricted location. Do not
   copy secrets or unnecessary PII into tickets/chat.
3. Record exact times, affected endpoints/accounts, and observed access in the
   incident log.

## 2. Revoke access and rotate credentials

Never print secret values. Use the secret store / GitHub Actions secrets /
Terraform variables; update both sides of any shared secret.

| Credential | Where set | Action |
|---|---|---|
| `JWT_SECRET` | GitHub secret → Lambda (`TF_VAR_jwt_secret`) | Rotate via deploy workflow/Terraform. This immediately invalidates every web cookie and mobile bearer token. Users must sign in again. |
| User sessions (`fitmentor_session`) | HttpOnly cookie | Revoked automatically when `JWT_SECRET` changes or a user's `token_version` is bumped (`POST /v1/auth/logout`, password change/reset, or account deletion). |
| `API_SHARED_SECRET` | GitHub secret used by Lambda deploy **and** Cloudflare Pages secret | Rotate in both places in the same change window; mismatch makes web server functions fail closed. |
| `AI_SHARED_SECRET` | GitHub secret → Lambda + inference stack remote state | Rotate and re-apply both stacks; never reuse `API_SHARED_SECRET`. |
| `POLAR_WEBHOOK_SECRET` / `POLAR_ACCESS_TOKEN` | GitHub secrets → Lambda | Rotate in Polar dashboard, update GitHub secret, redeploy Lambda. |
| `RESEND_API_KEY` | GitHub secret → Lambda | Rotate in Resend dashboard and redeploy. |
| `GOOGLE_CLIENT_SECRET` / `GOOGLE_WEB_CLIENT_SECRET` | GitHub / Pages secrets | Reset in Google Cloud Console, update both, redeploy. |
| `MEDIA_BUCKET` IAM role | Terraform | No long-lived keys; if role credentials leaked, review CloudTrail and rotate role permissions/trust if needed. |
| `CF_API_TOKEN`, `AWS_DEPLOY_ROLE_ARN`, GitHub tokens | GitHub/CI/user password managers | Revoke token, reissue minimum-scope token, enable/confirm 2FA on GitHub, Cloudflare, AWS, Google, Polar, Resend, domain registrar. |
| Admin access | `ADMIN_PASSWORD_HASH`, `ADMIN_TOTP_SECRET` (GitHub secrets → Lambda) | Rotate admin username/password/TOTP in Terraform variables; lock existing admin console sessions by rotating `JWT_SECRET` (admin tokens use same signing key) and use admin lock. |

**Cloudflare Pages environment changes require redeploying Pages** with the new
secret/API URL. Rotate in a controlled order when both Lambda and Pages
share a value.

## 3. Assess data scope

Check these stores and record what was accessed:

- DynamoDB `fitmentor-data-v1` (users, profiles, logs, plans, coach
  conversations/memory, community content/messages, subscriptions, media
  metadata, admin audit records). Use CloudTrail data events if enabled; Lambda
  logs/request IDs otherwise.
- Inference Lambdas: request/response logs and usage counters; AI prompts may
  contain user-provided content or attachments.
- S3 media bucket: object access via CloudTrail/S3 access logs if enabled;
  uploads are scoped by key prefixes (avatars, community media, transient
  `ai/` uploads that expire after 1 day).
- Polar: subscription/customer metadata; card data is hosted by Polar and not
  stored by FitMentor.
- Email delivery provider (Resend): recipient addresses and message content.
- Authentication/security: password hashes (Argon2id), TOTP secrets (encrypted),
  recovery code hashes, passkey public keys, session/token metadata.

## 4. Eradicate and recover

1. Patch the root cause, add regression tests, and redeploy through the normal
   reviewed workflow.
2. Invalidate/rotate any affected user sessions. If only specific accounts
   are affected, consider bumping those accounts' token versions; if broad,
   rotate `JWT_SECRET` globally.
3. Verify no remaining anomalous requests/function executions in logs and
   check inference/usage spikes.
4. Update the privacy/security pages and internal runbooks if the incident
   revealed an untracked data flow.

## 5. Notify and document

1. Consult legal counsel and the business owner on notification obligations
   and deadlines (for example India's DPDP Act or GDPR if applicable).
   Requirements vary by jurisdiction, data type, and risk; do not guess.
2. Notify affected payment provider/cloud providers if their data or accounts
   were involved.
3. Prepare a factual user notice with the incident lead and counsel.
4. File a postmortem using the template in
   [incident-response.md](incident-response.md).
