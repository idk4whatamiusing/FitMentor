# Email and DNS runbook

FitMentor sends **outbound** transactional email (verification + password
reset) through Resend from the API Lambda:

- `RESEND_API_KEY` + `EMAIL_FROM` in Lambda env (`infra/app/main.tf`).
- Default sender: `FitMentor <noreply@app.fitmentor.gt.tc>`.
- Code path: `send_email` in `api/src/handlers/auth_api.rs` posts to
  `https://api.resend.com/emails`. There is no Render mail service in this
  repo.

Sending is not receiving. The published `privacy@fitmentor.gt.tc` and
`support@fitmentor.gt.tc` addresses need their own receiving setup.

## Required DNS (complete manually once, then verify)

Replace hostnames/values with your mail provider's (Resend for sending,
Cloudflare Email Routing / Google Workspace / Zoho / etc. for receiving):

1. **Receiving (MX)** — add the mail provider's MX records for
   `fitmentor.gt.tc` so `privacy@` and `support@` forward to a real inbox.
   As of the 2027-01-02 audit the apex returned **no MX records**.
2. **Sending authentication (Resend domain)** — verify the sending domain
   (`app.fitmentor.gt.tc` or `fitmentor.gt.tc`, matching `EMAIL_FROM`) in
   Resend and publish the exact SPF/DKIM records Resend gives you
   (typically a DKIM CNAME selector such as `resend._domainkey`).
3. **DMARC** — publish `_dmarc.<domain>` starting at `p=none` with aggregate
   reporting, monitor reports, then move to `quarantine`/`reject`.
4. **Verify:**

   ```bash
   dig +noall +answer MX fitmentor.gt.tc
   dig +noall +answer TXT fitmentor.gt.tc
   dig +noall +answer TXT _dmarc.fitmentor.gt.tc
   # DKIM selector shown in Resend, e.g.:
   dig +noall +answer CNAME resend._domainkey.app.fitmentor.gt.tc
   # Send a test verification email and check headers for SPF/DKIM/DMARC pass.
   ```

5. **Hosts** — `app.fitmentor.gt.tc` is the canonical app host (Pages).
   Point apex `fitmentor.gt.tc` and `www` at a redirect to
   `https://app.fitmentor.gt.tc` (or remove the stale apex `A` record —
   HTTPS to the apex currently fails).

## Security contact

`/.well-known/security.txt` is published at
`https://app.fitmentor.gt.tc/.well-known/security.txt` (contact:
`privacy@fitmentor.gt.tc`). It only helps once the MX receiving above works.
