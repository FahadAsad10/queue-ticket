// End-to-end check in the real Workers runtime: starts `wrangler dev` with a local D1,
// then drives the API, the page and the cron handler over HTTP.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = 8790 + Math.floor(Math.random() * 100);
const base = `http://127.0.0.1:${port}`;
const dev = spawn("npx", ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--test-scheduled", "--persist-to", mkdtempSync(join(tmpdir(), "smoke-"))], {
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
const stop = () => {
  try {
    process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
setTimeout(() => {
  console.error(`smoke test timed out\n${log}`);
  stop();
  process.exit(1);
}, 150_000).unref();
let log = "";
dev.stdout.on("data", (d) => (log += d));
dev.stderr.on("data", (d) => (log += d));

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/api/queues/none1`)).status === 404) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not start:\n${log}`);
}

async function api(method, path, body, key) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

try {
  await waitUp();
  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /data-mode="live"/, "page should run in live mode");
  assert.equal((await fetch(`${base}/qrcode.js`)).status, 200);

  const q = await api("POST", "/api/queues", { name: "Barber Gino" });
  assert.equal(q.status, 201);
  const a = await api("POST", `/api/queues/${q.body.id}/tickets`, { name: "Luca" });
  const b = await api("POST", `/api/queues/${q.body.id}/tickets`, {});
  assert.deepEqual([a.body.number, b.body.number], [1, 2]);
  const next = await api("POST", `/api/queues/${q.body.id}/next`, null, q.body.admin_key);
  assert.equal(next.body.called, 1);
  const t = await api("GET", `/api/queues/${q.body.id}/tickets/2`, null, b.body.key);
  assert.equal(t.body.ahead, 0);
  assert.equal(t.body.queue.serving, 1);
  assert.equal((await fetch(`${base}/__scheduled?cron=30+3+*+*+*&time=${Date.now()}`)).status, 200);
  await new Promise((r) => setTimeout(r, 1000));
  assert.match(log, /clean up/);
  console.log("smoke test passed");
} catch (err) {
  console.error(log.split("\n").filter((l) => !/^\s+at /.test(l)).slice(-40).join("\n"));
  throw err;
} finally {
  stop();
}
