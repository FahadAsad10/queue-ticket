"""HTTP API: the shop's controls, the customer's ticket, and the web page."""

from __future__ import annotations

import logging

from . import queue, store, web
from .http import Forbidden, Invalid, NotFound, Request, Router, reply

log = logging.getLogger()
log.setLevel(logging.INFO)
route = Router()
QID = r"([\w-]{4,16})"


def lambda_handler(event, _context):
    req = Request(event)
    fn, args = route.find(req)
    if fn:
        try:
            return fn(req, *args)
        except Invalid as exc:
            return reply(400, {"error": str(exc)})
        except ValueError as exc:
            return reply(400, {"error": str(exc)})
        except Forbidden:
            return reply(403, {"error": "That link doesn't match this queue"})
        except NotFound:
            return reply(404, {"error": "This queue doesn't exist any more"})
        except Exception:
            log.exception("unhandled error on %s %s", req.method, req.path)
            return reply(500, {"error": "Something broke on our side. Try again in a minute."})
    if req.method == "GET" and not req.path.startswith("/api/"):
        page = web.serve(req.path)
        if page:
            return page
    return reply(404, {"error": "Not found"})


def _meta(qid: str) -> dict:
    meta = store.get_meta(qid)
    if not meta:
        raise NotFound
    return meta


def _admin(req: Request, qid: str) -> dict:
    meta = _meta(qid)
    if not store.is_admin(meta, req.key()):
        raise Forbidden
    return meta


def public_view(qid: str, meta: dict) -> dict:
    ahead = store.waiting(qid, after=int(meta["serving"]))
    avg = float(meta["avg_seconds"]) if meta.get("avg_seconds") else None
    return {
        "id": qid,
        "name": meta["name"],
        "open": bool(meta["open"]),
        "serving": int(meta["serving"]),
        "serving_label": queue.ticket_label(int(meta["serving"])) if meta["serving"] else None,
        "waiting": len(ahead),
        "wait_minutes": queue.estimate_minutes(len(ahead), avg),
        "avg_minutes": round(avg / 60, 1) if avg else None,
    }


@route("POST", r"/api/queues")
def create(req):
    name = queue.clean_name(req.json().get("name"), required=True)
    qid, key = store.create_queue(name)
    return reply(201, {"id": qid, "admin_key": key})


@route("GET", rf"/api/queues/{QID}")
def show(_req, qid):
    return reply(200, public_view(qid, _meta(qid)))


@route("PUT", rf"/api/queues/{QID}")
def settings(req, qid):
    _admin(req, qid)
    body = req.json()
    name = queue.clean_name(body["name"], required=True) if "name" in body else None
    is_open = bool(body["open"]) if "open" in body else None
    store.update_settings(qid, name=name, is_open=is_open)
    return reply(200, public_view(qid, _meta(qid)))


@route("POST", rf"/api/queues/{QID}/tickets")
def join(req, qid):
    meta = _meta(qid)
    if int(meta["last_number"]) - int(meta["serving"]) >= queue.MAX_WAITING:
        raise Invalid("The queue is full. Ask at the desk.")
    name = queue.clean_name(req.json().get("name"), required=False, limit=40)
    number, key = store.take_ticket(qid, name)
    return reply(201, {"number": number, "label": queue.ticket_label(number), "key": key})


def _ticket(req: Request, qid: str, number: str) -> dict:
    ticket = store.get_ticket(qid, int(number))
    if not ticket or not store.ticket_key_ok(ticket, req.key()):
        raise Forbidden
    return ticket


@route("GET", rf"/api/queues/{QID}/tickets/(\d{{1,5}})")
def ticket_status(req, qid, number):
    ticket = _ticket(req, qid, number)
    meta = _meta(qid)
    n = int(number)
    ahead = len(store.waiting(qid, after=int(meta["serving"]), before=n))
    avg = float(meta["avg_seconds"]) if meta.get("avg_seconds") else None
    return reply(
        200,
        {
            "number": n,
            "label": queue.ticket_label(n),
            "name": ticket.get("name", ""),
            "state": ticket["state"],
            "ahead": ahead if ticket["state"] == "waiting" else 0,
            "wait_minutes": queue.estimate_minutes(ahead, avg)
            if ticket["state"] == "waiting"
            else 0,
            "queue": public_view(qid, meta),
        },
    )


@route("DELETE", rf"/api/queues/{QID}/tickets/(\d{{1,5}})")
def leave(req, qid, number):
    _ticket(req, qid, number)
    store.set_state(qid, int(number), "left", only_if="waiting")
    return reply(200, {"state": "left"})


@route("GET", rf"/api/queues/{QID}/admin")
def admin_view(req, qid):
    meta = _admin(req, qid)
    rows = store.waiting(qid)
    view = public_view(qid, meta)
    current = store.get_ticket(qid, int(meta["serving"])) if int(meta["serving"]) else None
    view.update(
        served_today=int(meta.get("served_today", 0)),
        issued_today=int(meta["last_number"]),
        current={"number": int(current["number"]), "name": current.get("name", "")}
        if current and current["state"] == "called"
        else None,
        list=[
            {
                "number": int(r["number"]),
                "label": queue.ticket_label(int(r["number"])),
                "name": r.get("name", ""),
                "joined": int(r["joined"]),
            }
            for r in rows
        ],
    )
    return reply(200, view)


@route("POST", rf"/api/queues/{QID}/next")
def next_person(req, qid):
    meta = _admin(req, qid)
    called = store.call_next(qid, meta)
    return reply(200, {"called": int(called["number"]) if called else None})


@route("POST", rf"/api/queues/{QID}/tickets/(\d{{1,5}})/skip")
def skip(req, qid, number):
    _admin(req, qid)
    store.set_state(qid, int(number), "no_show", only_if="waiting")
    return reply(200, {"state": "no_show"})


@route("POST", rf"/api/queues/{QID}/reset")
def reset(req, qid):
    _admin(req, qid)
    store.reset_day(qid)
    return reply(200, {"reset": True})
