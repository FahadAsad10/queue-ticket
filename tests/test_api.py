import json
from unittest import mock

from queue_ticket import handler


def call(method, path, body=None, key=None):
    headers = {"authorization": f"Bearer {key}"} if key else {}
    event = {
        "requestContext": {"http": {"method": method}},
        "rawPath": path,
        "headers": headers,
        "body": json.dumps(body) if body is not None else None,
    }
    res = handler.lambda_handler(event, None)
    return res["statusCode"], json.loads(res["body"])


def new_queue():
    status, body = call("POST", "/api/queues", {"name": "Barber Gino"})
    assert status == 201
    return body["id"], body["admin_key"]


def join(qid, name=""):
    status, body = call("POST", f"/api/queues/{qid}/tickets", {"name": name})
    assert status == 201
    return body["number"], body["key"]


def test_a_morning_at_the_barber(aws):
    qid, admin = new_queue()
    a, ka = join(qid, "Luca")
    b, kb = join(qid)
    c, kc = join(qid, "Sara")
    assert (a, b, c) == (1, 2, 3)

    status, t = call("GET", f"/api/queues/{qid}/tickets/{c}", key=kc)
    assert status == 200 and t["ahead"] == 2 and t["state"] == "waiting"

    with mock.patch("time.time", return_value=1_000_000):
        call("POST", f"/api/queues/{qid}/next", key=admin)  # Luca
    assert call("GET", f"/api/queues/{qid}/tickets/{a}", key=ka)[1]["state"] == "called"
    assert call("GET", f"/api/queues/{qid}/tickets/{c}", key=kc)[1]["ahead"] == 1

    # number 2 gives up
    assert call("DELETE", f"/api/queues/{qid}/tickets/{b}", key=kb)[0] == 200

    with mock.patch("time.time", return_value=1_000_000 + 600):  # Luca took 10 minutes
        status, nxt = call("POST", f"/api/queues/{qid}/next", key=admin)
    assert nxt["called"] == 3  # skipped the person who left
    assert call("GET", f"/api/queues/{qid}/tickets/{a}", key=ka)[1]["state"] == "served"

    _, view = call("GET", f"/api/queues/{qid}/admin", key=admin)
    assert view["serving"] == 3 and view["served_today"] == 1 and view["avg_minutes"] == 10.0
    assert view["current"]["name"] == "Sara"
    assert view["list"] == []


def test_public_view_and_estimates(aws):
    qid, _ = new_queue()
    for _ in range(4):
        join(qid)
    _, q = call("GET", f"/api/queues/{qid}")
    assert q["name"] == "Barber Gino" and q["waiting"] == 4 and q["wait_minutes"] == 24


def test_closed_queue_refuses_new_tickets(aws):
    qid, admin = new_queue()
    assert call("PUT", f"/api/queues/{qid}", {"open": False}, key=admin)[0] == 200
    status, body = call("POST", f"/api/queues/{qid}/tickets", {})
    assert status == 400 and "isn't taking" in body["error"]


def test_keys_are_checked(aws):
    qid, admin = new_queue()
    n, _ = join(qid)
    assert call("POST", f"/api/queues/{qid}/next", key="wrong")[0] == 403
    assert call("GET", f"/api/queues/{qid}/admin")[0] == 403
    assert call("GET", f"/api/queues/{qid}/tickets/{n}", key="wrong")[0] == 403
    assert call("GET", f"/api/queues/{qid}/tickets/{n}", key=admin)[0] == 403
    assert call("GET", "/api/queues/nothere")[0] == 404


def test_double_tap_on_next_does_not_skip_anyone(aws):
    from queue_ticket import store

    qid, admin = new_queue()
    join(qid)
    join(qid)
    stale = store.get_meta(qid)
    store.call_next(qid, stale)  # first tap
    assert store.call_next(qid, stale) is None  # second tap with the same old view
    assert int(store.get_meta(qid)["serving"]) == 1


def test_skip_and_reset(aws):
    qid, admin = new_queue()
    a, _ = join(qid)
    b, _ = join(qid)
    assert call("POST", f"/api/queues/{qid}/tickets/{a}/skip", key=admin)[0] == 200
    assert call("POST", f"/api/queues/{qid}/next", key=admin)[1]["called"] == b
    call("POST", f"/api/queues/{qid}/reset", key=admin)
    assert join(qid)[0] == 1


def test_names_are_validated(aws):
    assert call("POST", "/api/queues", {"name": ""})[0] == 400
    assert call("POST", "/api/queues", {"name": "x" * 61})[0] == 400
