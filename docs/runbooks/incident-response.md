# Incident response runbook

This runbook is for production incidents affecting FitMentor (Cloudflare
Pages UI, `fitmentor-api` / `fitmentor-planner` Lambdas, DynamoDB,
`inference` Lambdas, S3 media, Polar payments, or auth).

## Roles

- **Incident lead:** coordinates response, owns decisions and updates.
- **Technical responder:** investigates and applies containment/fixes.
- **Communications owner:** prepares user/status updates and, with counsel,
  external notifications.
- **Scribe:** keeps a timestamped log of actions and observations.

For a solo/small-team operation, one person may fill several roles; still
record who acted and when. Contact details and the on-call channel live in the
private operations vault, not in this repository.

## Severity

| Severity | Examples | Response target |
|---|---|---|
| SEV-1 | Data breach/exposure, auth bypass, payment/webhook compromise, full outage | Immediately; continuous until mitigated |
| SEV-2 | Partial outage, elevated errors, AI/coach unavailable, broken sign-in for a provider | Triage within 30 minutes |
| SEV-3 | Degraded feature, non-urgent bug, stale cache/content issue | Next working block |

## First 15 minutes

1. **Declare and open a log:** create an incident channel/thread and note
   start time (UTC), reporter, symptoms, affected routes/regions, and current
   severity.
2. **Assess blast radius:** check status of Pages, API health (`GET /v1/health`),
   Lambda errors/logs, DynamoDB throttles, inference logs, and Polar webhook
   failures. Use CloudWatch Logs/Insights and Cloudflare Pages deployment
   history; do not paste secrets, tokens, or full user records into chat.
3. **Contain if security-related:** follow
   [data-breach.md](data-breach.md) immediately (rotate credentials, revoke
   sessions, preserve evidence). Do not destroy logs or restore over evidence
   unless directed by the incident lead.
4. **Stop the bleeding with the smallest reversible change:**
   - Bad UI/SSR deploy: roll back the Pages deployment to the last known good
     deployment in Cloudflare Pages (or redeploy the previous `main` commit).
   - Bad API/inference deploy: roll back the Lambda image/zip in AWS Lambda
     (or revert the commit and re-run the deploy workflow with approval).
   - Abuse/cost spike: disable the relevant kill switch in the admin console
     (`coachEnabled`, `visionEnabled`, `communityEnabled`, `signupsEnabled`)
     or tighten inference caps; preserve evidence first.
   - Single abusive account: ban/suspend from the admin console; log the action
     (admin actions are audited).
5. **Verify:**
   - `GET /v1/health` returns healthy;
   - smoke-test public `/` and a private route sign-in on web, plus native API
     if relevant;
   - check error rate and latency return to baseline for at least 15 minutes.

## Useful commands and locations

- **CloudWatch Logs:** Lambda log groups for `fitmentor-api`,
  `fitmentor-planner`, and the inference functions (region `ap-south-1`).
  Filter by request ID; avoid dumping full events containing PII.
- **Cloudflare Pages:** project `fitmentor` → Deployments (rollback) and
  Functions/Workers logs.
- **DynamoDB:** table `fitmentor-data-v1` → Monitor tab (throttles, errors),
  Backups/PITR tab.
- **Runbooks:** [restore-drill.md](restore-drill.md),
  [data-breach.md](data-breach.md).

## Communication

- Update the incident log at least every 30 minutes for SEV-1/SEV-2.
- State what is known, what is being done, and when the next update will be.
- Do not speculate about cause or blame. Do not include personal data or
  secrets in updates.
- External notifications (users, regulators, payment provider, cloud
  providers) require incident lead + counsel/business owner approval; follow
  the data-breach runbook for privacy incidents.

## Recovery and closure

1. Confirm the fix with smoke tests, logs/metrics, and a post-recovery check
   window.
2. Rotate any credentials that were exposed or suspected exposed; confirm
   revoked sessions.
3. Remove temporary kill switches/rate caps only after confirming normal
   behaviour.
4. Schedule a blameless postmortem within 5 business days for SEV-1/SEV-2.

## Postmortem template

```markdown
# Incident postmortem — <title>

- **Date/time (UTC):** <start> – <resolved>
- **Severity:** <SEV-1/2/3>
- **Author / attendees:**
- **Services affected:**
- **User impact:** <who, how many, duration>

## Summary
<2–4 sentences>

## Timeline
- HH:MM — event/action

## Root cause
<technical and contributing causes>

## Detection and response
<what worked, what delayed detection/response>

## What went well

## What went wrong

## Action items
| Action | Owner | Due | Issue/ticket |
|---|---|---|---|
| | | | |
```
