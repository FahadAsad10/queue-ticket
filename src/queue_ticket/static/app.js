(function () {
  const LIVE = document.documentElement.dataset.mode === "live";
  const $ = (id) => document.getElementById(id);
  const MINE = "queue-mine";      // { qid: { name, key } }   queues I run
  const TICKETS = "queue-tickets"; // { qid: { number, key } } tickets I hold
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
  const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  let timer = null, lastState = null;

  async function api(method, path, body, key) {
    if (!LIVE) {
      const r = await window.DemoApi(method, path, body || {}, key);
      if (r.status >= 400) { const e = new Error(r.data.error); e.status = r.status; throw e; }
      return r.data;
    }
    const res = await fetch(path, {
      method,
      headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || "Request failed (" + res.status + ")"); e.status = res.status; throw e; }
    return data;
  }

  const base = () => location.origin + location.pathname;
  const link = (hash) => base() + "#" + hash;
  const ago = (ts) => { const m = Math.round((Date.now() / 1000 - ts) / 60); return m < 1 ? "just now" : m + " min"; };
  const wait = (m) => (m <= 1 ? "about a minute" : m < 60 ? "about " + m + " minutes" : "over an hour");

  function qr(el, text, cell) {
    const q = qrcode(0, "M"); q.addData(text); q.make();
    el.innerHTML = q.createSvgTag({ cellSize: cell, margin: 0, scalable: false });
    const svg = el.querySelector("svg"); svg.querySelector("rect").setAttribute("fill", "transparent");
    svg.querySelector("path").setAttribute("fill", "#1a1410");
  }

  function poll(fn, ms) {
    clearInterval(timer);
    const tick = () => { if (!document.hidden) fn().catch(() => {}); };
    tick(); timer = setInterval(tick, ms);
  }

  function show(view) {
    document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
    document.querySelector(".foot").hidden = view === "screen" || view === "poster";
  }

  // ---------- home ----------
  function home() {
    clearInterval(timer); show("home"); document.title = "Queue Ticket";
    const mine = read(MINE), ul = $("myQueueList");
    ul.replaceChildren();
    for (const [id, q] of Object.entries(mine)) {
      const li = document.createElement("li"), a = document.createElement("a");
      a.href = "#shop/" + id; a.textContent = q.name; li.append(a); ul.append(li);
    }
    $("myQueues").hidden = !Object.keys(mine).length;
  }

  // ---------- counter ----------
  async function shop(id) {
    show("shop");
    const key = (read(MINE)[id] || {}).key;
    if (!key) { $("sName").textContent = "This device doesn't have the counter link for this queue."; return; }
    $("posterLink").href = "#poster/" + id; $("screenLink").href = "#screen/" + id; $("customerLink").href = "#q/" + id;
    $("adminUrl").value = link("shop/" + id + "/" + key);
    const draw = async () => {
      const v = await api("GET", "/api/queues/" + id + "/admin", null, key);
      document.title = v.name + " · counter";
      $("sName").textContent = v.name;
      $("openToggle").checked = v.open;
      $("sServing").textContent = v.serving_label || "---";
      $("sWho").textContent = v.current ? (v.current.name || "number " + v.current.number) : v.serving ? "done" : "nobody yet";
      $("nextBtn").textContent = v.list.length ? "Next person" : "Nobody waiting";
      $("nextBtn").disabled = !v.list.length && !v.current;
      $("sStats").textContent = "served today " + v.served_today + " · tickets given " + v.issued_today +
        (v.avg_minutes ? " · about " + v.avg_minutes + " min each" : "");
      const ol = $("waitList"); ol.replaceChildren();
      for (const t of v.list) {
        const li = document.createElement("li");
        const n = document.createElement("span"); n.className = "n"; n.textContent = t.label;
        const nm = document.createElement("span"); nm.className = "nm"; nm.textContent = t.name || "";
        const since = document.createElement("span"); since.className = "since"; since.textContent = "waiting " + ago(t.joined);
        const skip = document.createElement("button"); skip.className = "ghost small-btn"; skip.textContent = "Not here";
        skip.addEventListener("click", async () => { await api("POST", "/api/queues/" + id + "/tickets/" + t.number + "/skip", null, key); draw(); });
        li.append(n, nm, since, skip); ol.append(li);
      }
      $("waitEmpty").hidden = v.list.length > 0;
    };
    $("nextBtn").onclick = async () => { $("nextBtn").disabled = true; await api("POST", "/api/queues/" + id + "/next", null, key); await draw(); };
    $("openToggle").onchange = async (e) => { await api("PUT", "/api/queues/" + id, { open: e.target.checked }, key); draw(); };
    $("resetBtn").onclick = async () => {
      if (!window.confirm("Start numbering from 001 again? Anyone still waiting is taken off the list.")) return;
      await api("POST", "/api/queues/" + id + "/reset", null, key); draw();
    };
    poll(draw, 4000);
  }

  // ---------- customer ----------
  async function customer(id) {
    show("customer");
    const mineT = read(TICKETS)[id];
    const draw = async () => {
      const t = mineT && (await api("GET", "/api/queues/" + id + "/tickets/" + mineT.number, null, mineT.key).catch((e) => {
        if (e.status === 403) { const all = read(TICKETS); delete all[id]; write(TICKETS, all); location.reload(); }
        throw e;
      }));
      const q = t ? t.queue : await api("GET", "/api/queues/" + id);
      $("cQueueName").textContent = q.name;
      document.title = (t ? t.label + " · " : "") + q.name;
      $("cJoin").hidden = !!t; $("cTicket").hidden = !t;
      if (!t) {
        $("cJoinTitle").textContent = q.open ? "Take a number" : "Closed for now";
        $("cJoinInfo").textContent = q.open
          ? (q.waiting ? q.waiting + (q.waiting === 1 ? " person" : " people") + " waiting, " + wait(q.wait_minutes) + "." : "Nobody waiting. You'd be next.")
          : "This queue isn't taking new people at the moment. Ask at the desk.";
        $("joinBtn").disabled = !q.open;
        return;
      }
      $("tNumber").textContent = t.label;
      const box = $("cTicket").querySelector(".ticket");
      box.classList.toggle("called", t.state === "called");
      box.classList.toggle("done", ["served", "left", "no_show"].includes(t.state));
      const txt = {
        waiting: t.ahead === 0 ? ["You're next", "Head back now."] : [t.ahead + (t.ahead === 1 ? " person" : " people") + " ahead of you", wait(t.wait_minutes)],
        called: ["It's your turn", "Go to the counter" + (t.name ? ", " + t.name : "") + "."],
        served: ["Done", "Thanks for waiting."],
        left: ["You left the queue", ""],
        no_show: ["You were skipped", "You weren't there when they called. Ask at the desk."],
      }[t.state];
      $("tState").textContent = txt[0]; $("tSub").textContent = txt[1];
      $("tServing").textContent = q.serving_label ? "Now serving " + q.serving_label : "";
      $("leaveBtn").hidden = t.state !== "waiting";
      if (lastState && lastState !== t.state && t.state === "called") {
        if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]);
        box.classList.add("flash"); document.title = "It's your turn · " + q.name;
      }
      if (lastState === "waiting" && t.state === "waiting" && t.ahead === 0 && navigator.vibrate) navigator.vibrate(200);
      lastState = t.state;
    };
    $("joinForm").onsubmit = async (e) => {
      e.preventDefault(); $("joinBtn").disabled = true;
      try {
        const r = await api("POST", "/api/queues/" + id + "/tickets", { name: $("cName").value });
        const all = read(TICKETS); all[id] = { number: r.number, key: r.key }; write(TICKETS, all);
        location.reload();
      } catch (err) { $("cJoinInfo").textContent = err.message; $("joinBtn").disabled = false; }
    };
    $("leaveBtn").onclick = async () => {
      if (!window.confirm("Leave the queue? You'd need a new number to come back.")) return;
      await api("DELETE", "/api/queues/" + id + "/tickets/" + mineT.number, null, mineT.key);
      const all = read(TICKETS); delete all[id]; write(TICKETS, all); location.reload();
    };
    poll(draw, 5000);
  }

  // ---------- TV ----------
  function screen(id) {
    show("screen");
    qr($("tvQr"), link("q/" + id), 3);
    poll(async () => {
      const q = await api("GET", "/api/queues/" + id);
      $("tvName").textContent = q.name; document.title = q.name;
      $("tvNum").textContent = q.serving_label || "---";
      $("tvSub").textContent = q.waiting ? q.waiting + " waiting · about " + q.wait_minutes + " min" : "nobody waiting";
    }, 4000);
  }

  async function poster(id) {
    clearInterval(timer); show("poster");
    const q = await api("GET", "/api/queues/" + id);
    $("pName").textContent = q.name;
    $("pUrl").textContent = link("q/" + id);
    qr($("pQr"), link("q/" + id), 8);
    $("printBtn").onclick = () => window.print();
  }

  function routeTo() {
    lastState = null;
    const parts = location.hash.slice(1).split("/");
    const [view, id, key] = parts;
    if (view === "shop" && id && key) {
      const mine = read(MINE); mine[id] = { ...(mine[id] || {}), key }; write(MINE, mine);
      history.replaceState(null, "", "#shop/" + id); return shop(id);
    }
    if (view === "shop" && id) return shop(id);
    if (view === "q" && id) return customer(id);
    if (view === "screen" && id) return screen(id);
    if (view === "poster" && id) return poster(id);
    return home();
  }

  $("where").textContent = LIVE ? "running on aws" : "demo, saved in this browser";
  $("demoNote").hidden = LIVE;
  $("createForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const name = $("qName").value;
      const r = await api("POST", "/api/queues", { name });
      const mine = read(MINE); mine[r.id] = { name, key: r.admin_key }; write(MINE, mine);
      location.hash = "shop/" + r.id;
    } catch (err) { window.alert(err.message); }
  });
  document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
    const input = $(b.dataset.copy); input.select();
    try { await navigator.clipboard.writeText(input.value); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); } catch { /* selected */ }
  }));
  window.addEventListener("hashchange", routeTo);
  window.addEventListener("storage", () => {}); // demo tabs pick up changes on the next poll
  routeTo();
})();
