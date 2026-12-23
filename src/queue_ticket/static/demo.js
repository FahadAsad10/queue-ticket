// Stand-in for the real API on the demo copy. Same routes as handler.py, stored in localStorage
// so a second tab (the "customer phone") sees the same queue.
(function () {
  const KEY = "queue-demo-db";
  const DEFAULT_MIN = 6, MIN_S = 30, MAX_S = 3600, MAX_WAITING = 300;
  const load = () => JSON.parse(localStorage.getItem(KEY) || "{}");
  const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));
  const rid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
  const now = () => Math.floor(Date.now() / 1000);
  const label = (n) => String(n).padStart(3, "0");
  const clean = (v, req, lim) => {
    const t = String(v || "").split(/\s+/).filter(Boolean).join(" ");
    if (req && !t) throw new Error("Give it a name");
    if (t.length > lim) throw new Error("Keep it under " + lim + " characters");
    return t;
  };
  const waiting = (q, after = 0, before = Infinity) =>
    Object.values(q.tickets).filter((t) => t.state === "waiting" && t.number > after && t.number < before).sort((a, b) => a.number - b.number);
  const est = (n, avg) => Math.round(n * (avg ? avg / 60 : DEFAULT_MIN));
  function pub(id, q) {
    const ahead = waiting(q, q.serving);
    return { id, name: q.name, open: q.open, serving: q.serving, serving_label: q.serving ? label(q.serving) : null,
      waiting: ahead.length, wait_minutes: est(ahead.length, q.avg), avg_minutes: q.avg ? Math.round(q.avg / 6) / 10 : null };
  }
  window.DemoApi = async function (method, path, body, key) {
    await new Promise((r) => setTimeout(r, 80));
    const db = load();
    const ok = (status, data) => ({ status, data });
    const fail = (status, error) => ({ status, data: { error } });
    let m;
    try {
      if (method === "POST" && path === "/api/queues") {
        const id = rid(8), k = rid(24);
        db[id] = { name: clean(body.name, true, 60), admin: k, open: true, last: 0, serving: 0, served: 0, avg: null, last_call: null, tickets: {} };
        save(db); return ok(201, { id, admin_key: k });
      }
      if (!(m = path.match(/^\/api\/queues\/([\w-]+)(.*)$/))) return fail(404, "Not found");
      const [, id, rest] = m, q = db[id];
      if (!q) return fail(404, "This queue doesn't exist any more");
      const admin = key === q.admin;
      if (method === "GET" && rest === "") return ok(200, pub(id, q));
      if (method === "PUT" && rest === "") {
        if (!admin) return fail(403, "That link doesn't match this queue");
        if ("name" in body) q.name = clean(body.name, true, 60);
        if ("open" in body) q.open = !!body.open;
        save(db); return ok(200, pub(id, q));
      }
      if (method === "POST" && rest === "/tickets") {
        if (!q.open) return fail(400, "This queue isn't taking new people right now");
        if (q.last - q.serving >= MAX_WAITING) return fail(400, "The queue is full. Ask at the desk.");
        const n = ++q.last, k = rid(12);
        q.tickets[n] = { number: n, name: clean(body.name, false, 40), state: "waiting", joined: now(), key: k };
        save(db); return ok(201, { number: n, label: label(n), key: k });
      }
      if ((m = rest.match(/^\/tickets\/(\d+)$/))) {
        const t = q.tickets[m[1]];
        if (!t || t.key !== key) return fail(403, "That link doesn't match this queue");
        if (method === "DELETE") { if (t.state === "waiting") t.state = "left"; save(db); return ok(200, { state: "left" }); }
        const ahead = waiting(q, q.serving, t.number).length;
        return ok(200, { number: t.number, label: label(t.number), name: t.name, state: t.state,
          ahead: t.state === "waiting" ? ahead : 0, wait_minutes: t.state === "waiting" ? est(ahead, q.avg) : 0, queue: pub(id, q) });
      }
      if (!admin) return fail(403, "That link doesn't match this queue");
      if (method === "GET" && rest === "/admin") {
        const cur = q.serving && q.tickets[q.serving];
        return ok(200, { ...pub(id, q), served_today: q.served, issued_today: q.last,
          current: cur && cur.state === "called" ? { number: cur.number, name: cur.name } : null,
          list: waiting(q).map((t) => ({ number: t.number, label: label(t.number), name: t.name, joined: t.joined })) });
      }
      if (method === "POST" && rest === "/next") {
        const cur = q.serving && q.tickets[q.serving];
        if (cur && cur.state === "called") cur.state = "served";
        if (q.serving && q.last_call) {
          const s = Math.min(Math.max(now() - q.last_call, MIN_S), MAX_S);
          q.avg = q.avg == null ? s : 0.7 * q.avg + 0.3 * s; q.served++;
        }
        const nxt = waiting(q, q.serving)[0];
        if (nxt) { nxt.state = "called"; q.serving = nxt.number; }
        q.last_call = now(); save(db);
        return ok(200, { called: nxt ? nxt.number : null });
      }
      if ((m = rest.match(/^\/tickets\/(\d+)\/skip$/)) && method === "POST") {
        const t = q.tickets[m[1]]; if (t && t.state === "waiting") t.state = "no_show"; save(db); return ok(200, { state: "no_show" });
      }
      if (method === "POST" && rest === "/reset") {
        waiting(q).forEach((t) => (t.state = "left"));
        q.last = 0; q.serving = 0; q.served = 0; q.last_call = null; q.tickets = {};
        save(db); return ok(200, { reset: true });
      }
      return fail(404, "Not found");
    } catch (e) { return fail(400, e.message); }
  };
})();
