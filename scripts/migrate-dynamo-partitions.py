#!/usr/bin/env python3
"""One-time rewrite of legacy whole-table DynamoDB partitions into scoped ones.

Rows keep their existing `sk` (`KEY#<json array>`) values. The script only
rewrites `pk` to owner/date/entity partitions and adds lookup/index rows needed
by the new access patterns (replies, feed/user indexes, notification indexes,
block reverse indexes). Point-key rows (identities, Polar guards, meal
counters) are left untouched.

Usage:
  AWS_PROFILE=personal AWS_REGION=ap-south-1 python3 scripts/migrate-dynamo-partitions.py --dry-run
  AWS_PROFILE=personal AWS_REGION=ap-south-1 python3 scripts/migrate-dynamo-partitions.py --apply --backup /path/to/backup.json
"""

import argparse
import copy
import datetime
import json
import os
import subprocess
import sys
import tempfile
import time
from collections import Counter

TABLE_NAME = os.environ.get("FITMENTOR_DYNAMO_TABLE", "fitmentor-data-v1")

USER_TABLES = {
    "profiles",
    "daily_logs",
    "milestones",
    "meal_entries",
    "chat_sessions",
    "chat_messages",
    "coach_facts",
    "coach_summaries",
    "subscriptions",
    "media_uploads",
}
USER_DATE_TABLES = {
    "workout_completions",
    "meal_plans",
    "workout_plans",
    "bmi_advice",
    "sleep_advice",
    "injury_advice",
    "form_advice",
}


def aws_json(*args):
    output = subprocess.check_output(["aws", *args, "--output", "json"], text=True)
    return json.loads(output) if output.strip() else {}


def scan_all():
    items = []
    start = None
    while True:
        args = ["dynamodb", "scan", "--table-name", TABLE_NAME]
        if start:
            args += ["--exclusive-start-key", json.dumps(start)]
        result = aws_json(*args)
        items.extend(result.get("Items", []))
        start = result.get("LastEvaluatedKey")
        if not start:
            return items


def s(value, field):
    return (value.get(field) or {}).get("S")


def parse_item(item):
    pk = s(item, "pk")
    sk = s(item, "sk")
    raw_payload = s(item, "payload")
    if not pk or not sk or raw_payload is None:
        raise ValueError(f"unexpected item shape: keys={list(item)}")
    return pk, sk, json.loads(raw_payload), item


def make_item(old_item, pk=None, sk=None, payload=None):
    item = copy.deepcopy(old_item)
    if pk is not None:
        item["pk"] = {"S": pk}
    if sk is not None:
        item["sk"] = {"S": sk}
    if payload is not None:
        item["payload"] = {"S": json.dumps(payload, separators=(",", ":"))}
    return item


def require(value, field, context):
    result = value.get(field)
    if not isinstance(result, str) or not result:
        raise ValueError(f"missing {field} in {context}")
    return result


def build_plan(items):
    existing = {(s(item, "pk"), s(item, "sk")) for item in items}
    puts = []
    deletes = []
    seen_put_keys = set()
    counts = Counter()

    def add_put(pk, sk, item, reason):
        if (pk, sk) in existing or (pk, sk) in seen_put_keys:
            return
        seen_put_keys.add((pk, sk))
        puts.append((pk, sk, item, reason))

    def add_delete(pk, sk, reason):
        if (pk, sk) in existing:
            deletes.append((pk, sk, reason))

    for item in items:
        pk, sk, payload, _ = parse_item(item)
        if pk.startswith(("IDENTITY#", "POLAR#SUB#", "COUNTER#MEAL#")):
            continue
        if not pk.startswith("TABLE#"):
            raise ValueError(f"unknown pk prefix: {pk}")
        table = pk[len("TABLE#"):]
        if "#" in table:
            continue  # already a scoped partition
        if table == "users":
            counts["users unchanged"] += 1
            continue

        if table in USER_TABLES:
            user_id = require(payload, "user_id", pk)
            new_pk = f"TABLE#{table}#USER#{user_id}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), f"{table} user")
            add_delete(pk, sk, f"{table} legacy")
        elif table in USER_DATE_TABLES:
            user_id = require(payload, "user_id", pk)
            date = require(payload, "date", pk)
            new_pk = f"TABLE#{table}#USER#{user_id}#DATE#{date}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), f"{table} user/date")
            add_delete(pk, sk, f"{table} legacy")
        elif table == "ai_quota":
            user_id = require(payload, "user_id", pk)
            day = require(payload, "day", pk)
            new_pk = f"TABLE#ai_quota#USER#{user_id}#DAY#{day}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), "ai_quota user/day")
            add_delete(pk, sk, "ai_quota legacy")
        elif table == "ai_quota_seen":
            day = require(payload, "day", pk)
            new_pk = f"TABLE#ai_quota_seen#DAY#{day}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), "ai_quota_seen day")
            add_delete(pk, sk, "ai_quota_seen legacy")
        elif table == "google_auth_states":
            state = payload.get("state")
            if not state:
                parsed = json.loads(sk[len("KEY#"):]) if sk.startswith("KEY#") else None
                state = parsed[0] if isinstance(parsed, list) and parsed else None
            state = require({"state": state}, "state", pk)
            new_pk = f"TABLE#google_auth_states#STATE#{state}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), "google state")
            add_delete(pk, sk, "google state legacy")
        elif table == "community_posts":
            post_id = require(payload, "id", pk)
            author = require(payload, "user_id", pk)
            parent = payload.get("parent_id")
            if parent:
                new_pk = f"TABLE#community_posts#PARENT#{parent}"
                add_put(
                    new_pk,
                    sk,
                    make_item(item, pk=new_pk),
                    "reply parent partition",
                )
                add_delete(pk, sk, "reply legacy feed partition")
                lookup_pk = f"TABLE#community_posts#ID#{post_id}"
                add_put(
                    lookup_pk,
                    "LOOKUP",
                    make_item(
                        item,
                        pk=lookup_pk,
                        sk="LOOKUP",
                        payload={"parent_id": parent},
                    ),
                    "reply id lookup",
                )
            else:
                counts["top-level posts kept in feed"] += 1
                user_pk = f"TABLE#community_posts#USER#{author}"
                add_put(user_pk, sk, make_item(item, pk=user_pk), "post user index")
                reshare_id = payload.get("reshare_id")
                if reshare_id:
                    reshare_pk = f"TABLE#community_posts#RESHARE#{reshare_id}"
                    add_put(
                        reshare_pk,
                        sk,
                        make_item(
                            item,
                            pk=reshare_pk,
                            payload={"id": post_id, "user_id": author},
                        ),
                        "reshare index",
                    )
        elif table == "community_likes":
            post_id = require(payload, "post_id", pk)
            new_pk = f"TABLE#community_likes#POST#{post_id}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), "like post partition")
            add_delete(pk, sk, "like legacy")
        elif table == "community_notifications":
            notification_id = require(payload, "id", pk)
            recipient = require(payload, "user_id", pk)
            post_id = require(payload, "post_id", pk)
            new_pk = f"TABLE#community_notifications#USER#{recipient}"
            add_put(
                new_pk,
                sk,
                make_item(item, pk=new_pk),
                "notification user partition",
            )
            add_delete(pk, sk, "notification legacy")
            index_pk = f"TABLE#community_notifications#POST#{post_id}"
            add_put(
                index_pk,
                sk,
                make_item(
                    item,
                    pk=index_pk,
                    payload={
                        "id": notification_id,
                        "user_id": recipient,
                        "post_id": post_id,
                        "type": payload.get("type"),
                    },
                ),
                "notification post index",
            )
        elif table == "community_reports":
            post_id = require(payload, "post_id", pk)
            new_pk = f"TABLE#community_reports#POST#{post_id}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), "report post partition")
            add_delete(pk, sk, "report legacy")
        elif table == "community_blocks":
            blocker = require(payload, "blocker_id", pk)
            blocked = require(payload, "blocked_id", pk)
            new_pk = f"TABLE#community_blocks#USER#{blocker}"
            add_put(new_pk, sk, make_item(item, pk=new_pk), "block blocker partition")
            add_delete(pk, sk, "block legacy")
            reverse_pk = f"TABLE#community_blocks#TARGET#{blocked}"
            add_put(
                reverse_pk,
                sk,
                make_item(item, pk=reverse_pk),
                "block reverse index",
            )
        else:
            raise ValueError(f"unmapped legacy table: {table}")
    return puts, deletes, counts


def batch_write(request_key, requests):
    for offset in range(0, len(requests), 25):
        pending = requests[offset : offset + 25]
        for attempt in range(5):
            temp = tempfile.NamedTemporaryFile(
                "w", suffix=".json", delete=False, encoding="utf-8"
            )
            try:
                json.dump({TABLE_NAME: pending}, temp)
                temp.close()
                result = aws_json(
                    "dynamodb",
                    "batch-write-item",
                    "--request-items",
                    f"file://{temp.name}",
                )
            finally:
                os.unlink(temp.name)
            pending = result.get("UnprocessedItems", {}).get(TABLE_NAME, [])
            if not pending:
                break
            time.sleep(0.5 * (attempt + 1))
        else:
            raise RuntimeError(f"{request_key} batch had unprocessed items")
        print(
            f"  {request_key} batch {offset // 25 + 1}/{(len(requests) - 1) // 25 + 1}",
            flush=True,
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup")
    args = parser.parse_args()
    if args.dry_run == args.apply:
        parser.error("choose exactly one of --dry-run or --apply")
    if args.apply and not args.backup:
        parser.error("--apply requires --backup PATH")

    items = scan_all()
    puts, deletes, counts = build_plan(items)
    print(f"scanned {len(items)} items")
    print(f"planned {len(puts)} puts and {len(deletes)} deletes")
    for reason, count in sorted(counts.items()):
        print(f"  {reason}: {count}")
    if args.dry_run:
        for pk, sk, _, reason in puts[:200]:
            print(f"  PUT {reason}: {pk} | {sk[:32]}")
        for pk, sk, reason in deletes[:200]:
            print(f"  DEL {reason}: {pk} | {sk[:32]}")
        return 0

    backup = {
        "table": TABLE_NAME,
        "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "items": items,
    }
    with open(args.backup, "w", encoding="utf-8") as handle:
        json.dump(backup, handle)
    print(f"backup written to {args.backup}")

    batch_write(
        "put",
        [
            {"PutRequest": {"Item": item}}
            for _, _, item, _ in puts
        ],
    )
    batching_note = f"wrote {len(puts)} items"
    print(batching_note)
    batch_write(
        "delete",
        [
            {"DeleteRequest": {"Key": {"pk": {"S": pk}, "sk": {"S": sk}}}}
            for pk, sk, _ in deletes
        ],
    )
    print(f"deleted {len(deletes)} legacy items")
    return 0


if __name__ == "__main__":
    sys.exit(main())
