# Backup and restore drill runbook

Scope: DynamoDB application data and S3 community media used by FitMentor.
This is a drill/runbook; do **not** restore over production without incident
lead and owner approval.

## Recovery objectives

| Asset | Protection | Practical RPO | RTO target | Retention |
|---|---|---|---|---|
| DynamoDB `fitmentor-data-v1` (`ap-south-1`) | Point-in-time recovery (PITR) enabled, deletion protection, `prevent_destroy` | ~5 minutes (continuous backups) | 2 hours | 35 days continuous backup window |
| S3 media bucket (`fitmentor-media-836090573337`) | Versioning enabled; noncurrent versions expire after 90 days; `ai/` temporary uploads expire after 1 day; incomplete multipart uploads aborted after 7 days | minutes for accidental overwrite/delete via versioning; no guarantee for hard-deleted versions | 2 hours | 90 days for noncurrent object versions (1 day for `ai/`) |
| Inference usage table | DynamoDB counters; tolerates reset/recompute | n/a (caps can be rebuilt) | n/a | TTL-driven |

Secrets/config are managed in GitHub Actions secrets, Terraform state, and
provider secret stores—not in DynamoDB/S3. Backups of secrets are not in this
drill.

## Restore drill cadence

Run at least **quarterly** and after any change to DynamoDB, S3, or IAM
backup permissions. Record the result in the log at the bottom.

### Drill prerequisites

- AWS access in a sandbox/non-production account or an approved maintenance
  window with production read-only access; never test production restores by
  overwriting the live table/bucket.
- `AWS_REGION=ap-south-1`, AWS CLI v2 configured via SSO/role (no long-lived
  keys in the repo).
- Confirm Terraform state is accessible and the table/bucket names from
  `infra/app` outputs:
  ```bash
  (cd infra/app && terraform output dynamodb_table_name && terraform output media_bucket_name)
  ```
- Set shell variables (do not paste secrets):
  ```bash
  export AWS_REGION=ap-south-1
  export SOURCE_TABLE=fitmentor-data-v1
  export MEDIA_BUCKET=fitmentor-media-836090573337
  export STAMP=$(date -u +%Y%m%d%H%M)
  export RESTORE_TABLE="${SOURCE_TABLE}-drill-${STAMP}"
  ```

## A. DynamoDB PITR drill

1. **Verify PITR is enabled and inspect the restorable window:**
   ```bash
   aws dynamodb describe-continuous-backups \
     --table-name "$SOURCE_TABLE" \
     --query 'ContinuousBackupsDescription.{Status:ContinuousBackupsStatus,PITR:PointInTimeRecoveryDescription}'
   ```
   Expected: `Status: ENABLED` and a recent `LatestRestorableDateTime`.
2. **Restore to a new table (never overwrite the source):**
   ```bash
   aws dynamodb restore-table-to-point-in-time \
     --source-table-name "$SOURCE_TABLE" \
     --target-table-name "$RESTORE_TABLE" \
     --use-latest-restorable-time
   ```
   (For a targeted time, replace `--use-latest-restorable-time` with
   `--restore-date-time <ISO-8601 UTC time within the window>`.)
   Wait until `aws dynamodb describe-table --table-name "$RESTORE_TABLE"`
   reports `ACTIVE`.
3. **Validate structure and sample data:**
   ```bash
   aws dynamodb describe-table --table-name "$RESTORE_TABLE" \
     --query 'Table.{Status:TableStatus,Keys:KeySchema,Throughput:ProvisionedThroughput}'
   aws dynamodb get-item --table-name "$RESTORE_TABLE" \
     --key '{"pk":{"S":"TABLE#users"},"sk":{"S":"KEY#[\"seed\"]"}}'
   aws dynamodb scan --table-name "$RESTORE_TABLE" --max-items 5 \
     --projection-expression 'pk, sk'
   ```
   Confirm:
   - table status `ACTIVE` and key schema `pk`/`sk`;
   - expected `TABLE#users`, identity lookups, and user-scoped partitions exist;
   - item counts in a few sample partitions are plausible (compare against
     production read-only if authorized);
   - application code reads a restored row (optional: run a local API smoke
     test with `DYNAMODB_TABLE=$RESTORE_TABLE` against safe read endpoints).
4. **Clean up the drill table** only after recording evidence:
   ```bash
   # The restored table does not inherit prevent_destroy in our Terraform state.
   aws dynamodb delete-table --table-name "$RESTORE_TABLE"
   ```

### Production restore procedure (only after approval)

1. Restore to a new table `fitmentor-data-v1-restore-<timestamp>` as above and
   validate it.
2. Choose a cutover method with the incident lead:
   - **Small item recovery:** copy the affected items from the restored table
     back into production with `put-item`/conditional writes after verifying
     keys and ownership; this avoids a full cutover.
   - **Full cutover:** update the app's DynamoDB table name in Terraform and
     Lambda environment (and IAM policy resource) to the restored table, deploy
     the API/planner with change approval, smoke-test, and retain the old table
     until a post-recovery review confirms no further recovery is needed. Note
     that `infra/app/dynamodb.tf` currently hardcodes the table name and
     `prevent_destroy = true`, so a cutover needs a planned state/import or
     rename change—do not delete the old table from Terraform casually.
3. Re-enable PITR/deletion protection on the new production table and confirm
   backups report `ENABLED` before closing the incident.

## B. S3 media restore drill

Versioning is enabled; a deleted/overwritten object keeps prior versions until
lifecycle expiry. Test without modifying production by working on a copy or
an approved non-production prefix.

1. **Confirm versioning and lifecycle:**
   ```bash
   aws s3api get-bucket-versioning --bucket "$MEDIA_BUCKET"
   aws s3api get-bucket-lifecycle-configuration --bucket "$MEDIA_BUCKET"
   ```
2. **Inspect versions for a test object** (use a key you own/control):
   ```bash
   aws s3api list-object-versions --bucket "$MEDIA_BUCKET" \
     --prefix "<key-prefix>" --max-items 10
   ```
3. **Restore a previous version to a temporary key** and verify bytes:
   ```bash
   aws s3api copy-object --bucket "$MEDIA_BUCKET" \
     --copy-source "$MEDIA_BUCKET/<key>?versionId=<version-id>" \
     --key "_restore-drill/<key>"
   aws s3api head-object --bucket "$MEDIA_BUCKET" --key "_restore-drill/<key>"
   ```
   For an accidentally deleted object, restore the previous version to the
   original key only during an approved incident, then verify signed URLs in
   the app. Remove the temporary `_restore-drill/` object afterward.
4. **Verify temporary uploads expire:** `ai/` objects should be removed by the
   app after processing (and by the 1-day lifecycle rule as a backstop).
   Check that no unexpected `ai/` objects older than 1 day remain.

## C. Application/config recovery checklist

- Confirm the latest good Cloudflare Pages deployment is identified and can
  be rolled back or redeployed from `main`.
- Confirm Lambda `fitmentor-api` / `fitmentor-planner` and inference deployment
  artifacts/tags are known (ECR immutable tags + Lambda versions/styles).
- Confirm Terraform remote state in S3 is intact and locked.
- Verify `GET /v1/health` and public/private smoke flows after any restore.

## Drill log

Copy a row into the private operations tracker after each drill; do not put
personal data or secrets in this repo.

| Date (UTC) | Drill lead | DynamoDB restore table | PITR window verified | S3 version restore verified | Issues/actions | Duration |
|---|---|---|---|---|---|---|
| | | | | | | |
