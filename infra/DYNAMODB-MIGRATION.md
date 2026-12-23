# DynamoDB application data

The API and scheduled planner use `DATABASE_BACKEND=dynamodb` and the
`fitmentor-data-v1` table in `ap-south-1`. Neon was copied, not deleted. The
initial verified copy contained 119 rows across 26 application tables, plus
eight identity lookup items for the four accounts. The post-cutover read-only
comparison found all 127 items unchanged and no missing items.

The table uses provisioned 5 RCU / 5 WCU, server-side encryption, and TTL for
OAuth state. This is within the DynamoDB provisioned free allowance if the
account's other provisioned capacity stays below the allowance. There is no
vector index. Photos and videos remain in Cloudflare R2, since DynamoDB has a
400 KB item limit.

## Code and access

`api/src/dynamo.rs` reads and writes the copied JSON payloads. Domain modules
handle identity, profiles, logs, plans, meals, quotas, coach memory, payments,
and community. The API can start in DynamoDB mode without a `DATABASE_URL`.
The Neon URL remains in Lambda configuration for access to the preserved
snapshot; it is not used by the DynamoDB code path.

Some feed, notification, and historical queries currently read an entire
table partition and filter in the API. That is acceptable for the present tiny
dataset but will consume read capacity as users grow. Add access-pattern keys
or indexes before increasing traffic; monitor throttling and consumed capacity.

## Verification and recovery

Run the read-only comparison with the AWS `personal` profile:

```sh
python3 scripts/copy_neon_to_dynamodb.py --verify
```

`--copy` and `--sync` refuse to run after the live Lambda is set to DynamoDB.
They must not overwrite records written since cutover. The preserved Neon
database is a point-in-time archive, not a current rollback target once new
DynamoDB writes occur. Any rollback to Neon requires a reviewed reverse
migration of post-cutover changes first.

The Lambda switch was made with a Terraform plan that changed only
`aws_lambda_function.api` and `aws_lambda_function.planner`. A temporary
staging function verified startup without Neon, read endpoints, and synthetic
account creation. The synthetic rows were removed.

For ongoing deployment, build with `cargo lambda build --release
--output-format zip` in `api/` and apply `infra/app/` Terraform. The
`database_backend` default is `dynamodb`; preserve the provisioned table and
existing Lambda environment secrets. Never print database URLs or API keys.
