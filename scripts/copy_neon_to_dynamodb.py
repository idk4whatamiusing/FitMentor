"""Copy a consistent Neon snapshot to the staged DynamoDB table.

This is a data copy, not the API cutover. It uses only Python's standard
library, psql, and the AWS CLI. No credentials or row contents are printed.
The initial copy refuses to overwrite a nonempty destination; --sync can
update changed source rows while Neon remains authoritative.
"""

import argparse
import hashlib
import json
import os
import random
import subprocess
import tempfile
import time
from urllib.parse import unquote, urlsplit


def command(args, *, env=None):
    result = subprocess.run(args, env=env, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed (exit {result.returncode})")
    return result.stdout


def aws(args, profile, region):
    return json.loads(command(["aws", *args, "--profile", profile, "--region", region, "--output", "json"]))


def postgres_env(url):
    parsed = urlsplit(url)
    if parsed.scheme not in ("postgres", "postgresql") or not parsed.hostname:
        raise RuntimeError("Neon connection URL is invalid")
    env = os.environ.copy()
    env.update({
        "PGHOST": parsed.hostname,
        "PGPORT": str(parsed.port or 5432),
        "PGDATABASE": unquote(parsed.path.lstrip("/")),
        "PGUSER": unquote(parsed.username or ""),
        "PGPASSWORD": unquote(parsed.password or ""),
        "PGSSLMODE": "require",
        "PGCONNECT_TIMEOUT": "10",
    })
    return env


def source_url(profile, region, lambda_name):
    url = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if url:
        return url
    config = aws(["lambda", "get-function-configuration", "--function-name", lambda_name], profile, region)
    url = config.get("Environment", {}).get("Variables", {}).get("DATABASE_URL", "")
    if not url:
        raise RuntimeError("No Neon DATABASE_URL is available")
    return url


def pg_query(sql, env):
    return command(["psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql], env=env)


def quote_ident(name):
    return '"' + name.replace('"', '""') + '"'


def pg_tables(env):
    sql = """
        SELECT COALESCE(json_agg(json_build_object(
          'table', tc.table_name,
          'columns', (SELECT json_agg(k.column_name ORDER BY k.ordinal_position)
                      FROM information_schema.key_column_usage k
                      WHERE k.constraint_catalog = tc.constraint_catalog
                        AND k.constraint_schema = tc.constraint_schema
                        AND k.constraint_name = tc.constraint_name)
        ) ORDER BY tc.table_name), '[]'::json)
        FROM information_schema.table_constraints tc
        WHERE tc.table_schema = current_schema()
          AND tc.constraint_type = 'PRIMARY KEY'
          AND tc.table_name <> 'schema_migrations'
    """
    return json.loads(pg_query(sql, env))


def snapshot(env, tables):
    # One SQL statement gives every table the same PostgreSQL MVCC snapshot.
    parts = []
    for entry in tables:
        table = entry["table"]
        quoted = quote_ident(table)
        keys = ", ".join("t." + quote_ident(column) for column in entry["columns"])
        literal = "'" + table.replace("'", "''") + "'"
        parts.append(
            f"SELECT json_build_object('table', {literal}, 'key', "
            f"json_build_array({keys}), 'row', row_to_json(t)) FROM {quoted} t"
        )
    if not parts:
        return []
    return [json.loads(line) for line in pg_query(" UNION ALL ".join(parts), env).splitlines() if line]


def item_for(record):
    table = record["table"]
    key = json.dumps(record["key"], separators=(",", ":"), ensure_ascii=False)
    payload = json.dumps(record["row"], sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    item = {
        "pk": {"S": "TABLE#" + table},
        "sk": {"S": "KEY#" + key},
        "payload": {"S": payload},
    }
    if len(json.dumps(item).encode()) > 400_000:
        raise RuntimeError(f"A {table} row exceeds DynamoDB's 400 KB item limit")
    return item


def identity_items(records):
    items = []
    for record in records:
        if record["table"] != "users":
            continue
        row = record["row"]
        user_id = row["id"]
        for kind, value in (("SUB", row["cf_access_sub"]), ("EMAIL", row["email"].lower())):
            items.append({
                "pk": {"S": f"IDENTITY#{kind}#{value}"},
                "sk": {"S": "LOOKUP"},
                "payload": {"S": json.dumps({"user_id": user_id}, separators=(",", ":"))},
            })
    return items


def meal_counter_items(records):
    counts = {}
    for record in records:
        if record["table"] == "meal_entries":
            row = record["row"]
            key = (row["user_id"], row["date"])
            counts[key] = counts.get(key, 0) + 1
    return [
        {
            "pk": {"S": f"COUNTER#MEAL#{user_id}#{date}"},
            "sk": {"S": "COUNTER"},
            "used": {"N": str(count)},
        }
        for (user_id, date), count in counts.items()
    ]


def subscription_lookup_items(records):
    return [
        {
            "pk": {"S": "POLAR#SUB#" + record["row"]["polar_sub_id"]},
            "sk": {"S": "LOOKUP"},
            "payload": {"S": json.dumps({"user_id": record["row"]["user_id"]}, separators=(",", ":"))},
        }
        for record in records
        if record["table"] == "subscriptions"
    ]


def scan_items(table, profile, region):
    items = []
    start = None
    while True:
        args = [
            "dynamodb", "scan", "--table-name", table,
            "--projection-expression", "pk,sk,payload,#used",
            "--expression-attribute-names", '{"#used":"used"}',
        ]
        if start:
            args.extend(["--exclusive-start-key", json.dumps(start, separators=(",", ":"))])
        result = aws(args, profile, region)
        items.extend(result.get("Items", []))
        start = result.get("LastEvaluatedKey")
        if not start:
            return items


def digest(items):
    lines = [json.dumps(item, sort_keys=True, separators=(",", ":")) for item in items]
    return hashlib.sha256("\n".join(sorted(lines)).encode()).hexdigest()


def keyed(items):
    return {(item["pk"]["S"], item["sk"]["S"]): item for item in items}


def write_batch(items, table, profile, region):
    pending = [{"PutRequest": {"Item": item}} for item in items]
    for attempt in range(12):
        with tempfile.TemporaryDirectory(prefix="fitmentor-ddb-") as folder:
            path = os.path.join(folder, "batch.json")
            with open(path, "w", encoding="utf-8") as file:
                json.dump({table: pending}, file, separators=(",", ":"))
            result = aws(["dynamodb", "batch-write-item", "--request-items", "file://" + path], profile, region)
        pending = result.get("UnprocessedItems", {}).get(table, [])
        if not pending:
            return
        time.sleep(min(8, 0.25 * 2 ** attempt) + random.random() * 0.2)
    raise RuntimeError(f"DynamoDB did not accept {len(pending)} rows after retries")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--table", default="fitmentor-data-v1")
    parser.add_argument("--profile", default="personal")
    parser.add_argument("--region", default="ap-south-1")
    parser.add_argument("--source-lambda", default="fitmentor-api")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--copy", action="store_true", help="Write to an empty table; default is a read-only preview")
    mode.add_argument("--sync", action="store_true", help="Update new/changed rows while Neon remains authoritative")
    mode.add_argument("--verify", action="store_true", help="Read-only comparison after cutover; never overwrites DynamoDB")
    args = parser.parse_args()

    env = postgres_env(source_url(args.profile, args.region, args.source_lambda))
    tables = pg_tables(env)
    records = snapshot(env, tables)
    source = ([item_for(record) for record in records]
              + identity_items(records)
              + meal_counter_items(records)
              + subscription_lookup_items(records))
    unique_keys = {(item["pk"]["S"], item["sk"]["S"]) for item in source}
    if len(unique_keys) != len(source):
        raise RuntimeError("Duplicate source primary keys found")
    print(f"Neon snapshot: {len(records)} rows across {len(tables)} tables")
    if not args.copy and not args.sync and not args.verify:
        print("Preview only; run with --copy after the destination table exists")
        return

    destination = scan_items(args.table, args.profile, args.region)
    if args.verify:
        source_by_key = keyed(source)
        destination_by_key = keyed(destination)
        same = sum(destination_by_key.get(key) == value for key, value in source_by_key.items())
        missing = sum(key not in destination_by_key for key in source_by_key)
        changed = len(source_by_key) - same - missing
        new = sum(key not in source_by_key for key in destination_by_key)
        print(f"Read-only comparison: {same} unchanged, {missing} missing, {changed} changed, {new} DynamoDB-only items")
        return

    live = aws(["lambda", "get-function-configuration", "--function-name", args.source_lambda], args.profile, args.region)
    if live.get("Environment", {}).get("Variables", {}).get("DATABASE_BACKEND") == "dynamodb":
        raise RuntimeError("Neon is no longer the live writer; --copy/--sync would overwrite DynamoDB data. Use --verify.")
    if digest(destination) == digest(source):
        print("Destination already matches the Neon snapshot")
        return
    if args.copy and destination:
        raise RuntimeError("Destination is nonempty and differs; use --sync to update source rows")
    source_by_key = keyed(source)
    destination_by_key = keyed(destination)
    stale = destination_by_key.keys() - source_by_key.keys()
    if stale:
        raise RuntimeError(f"Destination contains {len(stale)} rows absent from Neon; refusing to delete them")
    pending = [item for key, item in source_by_key.items() if destination_by_key.get(key) != item]

    for index in range(0, len(pending), 10):
        write_batch(pending[index:index + 10], args.table, args.profile, args.region)
    copied = scan_items(args.table, args.profile, args.region)
    if digest(copied) != digest(source):
        raise RuntimeError("DynamoDB verification failed; Neon remains untouched")
    print(f"Verified {len(copied)} rows by key and payload SHA-256 ({len(pending)} written)")


if __name__ == "__main__":
    main()
