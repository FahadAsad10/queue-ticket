"""DynamoDB access. One table.

PK         SK           what
Q#<id>     META         name, admin key hash, counters, average service time
Q#<id>     T#<00042>    one ticket
Every row has expires_at (DynamoDB TTL), so old queues and tickets clean themselves up.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import time
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Attr, Key
from botocore.exceptions import ClientError

from . import queue
from .http import Invalid

TICKET_TTL = 24 * 3600
QUEUE_TTL = 30 * 24 * 3600


def table():
    return boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _sk(n: int) -> str:
    return f"T#{n:05d}"


def _failed_condition(err: ClientError) -> bool:
    return err.response["Error"]["Code"] in (
        "ConditionalCheckFailedException",
        "TransactionCanceledException",
    )


def create_queue(name: str) -> tuple[str, str]:
    qid = secrets.token_urlsafe(6)
    key = secrets.token_urlsafe(24)
    now = int(time.time())
    table().put_item(
        Item={
            "PK": f"Q#{qid}",
            "SK": "META",
            "name": name,
            "admin_hash": _hash(key),
            "open": True,
            "last_number": 0,
            "serving": 0,
            "served_today": 0,
            "created": now,
            "expires_at": now + QUEUE_TTL,
        },
        ConditionExpression="attribute_not_exists(PK)",
    )
    return qid, key


def get_meta(qid: str) -> dict | None:
    return table().get_item(Key={"PK": f"Q#{qid}", "SK": "META"}).get("Item")


def is_admin(meta: dict, key: str | None) -> bool:
    return bool(key) and hmac.compare_digest(meta["admin_hash"], _hash(key))


def update_settings(qid: str, *, name: str | None, is_open: bool | None) -> None:
    sets = ["expires_at = :x"]
    names: dict[str, str] = {}
    vals: dict = {":x": int(time.time()) + QUEUE_TTL}
    if name is not None:
        sets.append("#n = :n")
        names["#n"], vals[":n"] = "name", name
    if is_open is not None:
        sets.append("#o = :o")
        names["#o"], vals[":o"] = "open", is_open
    kwargs = {"ExpressionAttributeNames": names} if names else {}
    table().update_item(
        Key={"PK": f"Q#{qid}", "SK": "META"},
        UpdateExpression="SET " + ", ".join(sets),
        ExpressionAttributeValues=vals,
        **kwargs,
    )


def waiting(qid: str, after: int = 0, before: int | None = None) -> list[dict]:
    """Tickets still waiting, lowest number first."""
    upper = _sk(before - 1) if before else "T#99999"
    if before is not None and before - 1 <= after:
        return []
    rows, kwargs = [], {}
    while True:
        res = table().query(
            KeyConditionExpression=Key("PK").eq(f"Q#{qid}")
            & Key("SK").between(_sk(after + 1), upper),
            FilterExpression=Attr("state").eq("waiting"),
            **kwargs,
        )
        rows += res["Items"]
        if "LastEvaluatedKey" not in res:
            return rows
        kwargs["ExclusiveStartKey"] = res["LastEvaluatedKey"]


def take_ticket(qid: str, name: str) -> tuple[int, str]:
    """Hand out the next number. The counter is an atomic ADD, so two phones at once
    never get the same number."""
    t = table()
    try:
        res = t.update_item(
            Key={"PK": f"Q#{qid}", "SK": "META"},
            UpdateExpression="ADD last_number :one",
            ConditionExpression="attribute_exists(PK) AND #o = :t",
            ExpressionAttributeNames={"#o": "open"},
            ExpressionAttributeValues={":one": 1, ":t": True},
            ReturnValues="UPDATED_NEW",
        )
    except ClientError as err:
        if _failed_condition(err):
            raise Invalid("This queue isn't taking new people right now") from err
        raise
    number = int(res["Attributes"]["last_number"])
    key = secrets.token_urlsafe(12)
    now = int(time.time())
    t.put_item(
        Item={
            "PK": f"Q#{qid}",
            "SK": _sk(number),
            "number": number,
            "name": name,
            "state": "waiting",
            "joined": now,
            "key_hash": _hash(key),
            "expires_at": now + TICKET_TTL,
        }
    )
    return number, key


def get_ticket(qid: str, number: int) -> dict | None:
    return table().get_item(Key={"PK": f"Q#{qid}", "SK": _sk(number)}).get("Item")


def ticket_key_ok(ticket: dict, key: str | None) -> bool:
    return bool(key) and hmac.compare_digest(ticket["key_hash"], _hash(key))


def set_state(qid: str, number: int, state: str, only_if: str | None = None) -> bool:
    kwargs = {}
    if only_if:
        kwargs = {
            "ConditionExpression": "#s = :w",
            "ExpressionAttributeValues": {":s": state, ":w": only_if, ":now": int(time.time())},
        }
    else:
        kwargs = {"ExpressionAttributeValues": {":s": state, ":now": int(time.time())}}
    try:
        table().update_item(
            Key={"PK": f"Q#{qid}", "SK": _sk(number)},
            UpdateExpression="SET #s = :s, changed = :now",
            ExpressionAttributeNames={"#s": "state"},
            **kwargs,
        )
        return True
    except ClientError as err:
        if _failed_condition(err):
            return False
        raise


def call_next(qid: str, meta: dict) -> dict | None:
    """Finish whoever is at the counter and call the next person who is still waiting.

    The META update is conditional on `serving` being what we read, so a double tap on
    "Next" (or two staff phones) can't skip anyone.
    """
    now = int(time.time())
    serving = int(meta["serving"])
    if serving:
        current = get_ticket(qid, serving)
        if current and current["state"] == "called":
            set_state(qid, serving, "served")
    nxt = next((r for r in waiting(qid, after=serving)), None)
    new_serving = int(nxt["number"]) if nxt else serving
    avg = meta.get("avg_seconds")
    vals = {":old": serving, ":new": new_serving, ":now": now, ":x": now + QUEUE_TTL}
    expr = "SET serving = :new, last_call = :now, expires_at = :x"
    if serving and meta.get("last_call"):
        vals[":avg"] = Decimal(
            str(queue.update_average(float(avg) if avg else None, now - int(meta["last_call"])))
        )
        vals[":one"] = 1
        expr += ", avg_seconds = :avg ADD served_today :one"
    try:
        table().update_item(
            Key={"PK": f"Q#{qid}", "SK": "META"},
            UpdateExpression=expr,
            ConditionExpression="serving = :old",
            ExpressionAttributeValues=vals,
        )
    except ClientError as err:
        if _failed_condition(err):
            return None  # someone else pressed Next at the same moment; the page refreshes
        raise
    if nxt:
        set_state(qid, new_serving, "called")
        nxt["state"] = "called"
    return nxt


def reset_day(qid: str) -> None:
    """Start numbering from 1 again (for the next morning)."""
    for row in waiting(qid):
        set_state(qid, int(row["number"]), "left")
    table().update_item(
        Key={"PK": f"Q#{qid}", "SK": "META"},
        UpdateExpression="SET last_number = :z, serving = :z, served_today = :z REMOVE last_call",
        ExpressionAttributeValues={":z": 0},
    )
