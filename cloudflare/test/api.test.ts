import { describe, expect, it } from "vitest";
import { cleanUp } from "../src/index";
import { Store } from "../src/store";
import { call, makeEnv } from "./helpers";

const at = (seconds: number) => new Date(1_000_000_000 + seconds * 1000);

async function newQueue(env = makeEnv()) {
  const r = await call(env, "POST", "/api/queues", { name: "Barber Gino" });
  expect(r.status).toBe(201);
  return { env, id: r.body.id as string, admin: r.body.admin_key as string };
}

async function join(env: any, id: string, name = "") {
  const r = await call(env, "POST", `/api/queues/${id}/tickets`, { name });
  expect(r.status).toBe(201);
  return { n: r.body.number as number, key: r.body.key as string };
}

describe("api", () => {
  it("runs a morning at the barber", async () => {
    const { env, id, admin } = await newQueue();
    const a = await join(env, id, "Luca");
    const b = await join(env, id);
    const c = await join(env, id, "Sara");
    expect([a.n, b.n, c.n]).toEqual([1, 2, 3]);

    let t = await call(env, "GET", `/api/queues/${id}/tickets/${c.n}`, undefined, c.key);
    expect(t.body).toMatchObject({ ahead: 2, state: "waiting", label: "003" });

    await call(env, "POST", `/api/queues/${id}/next`, undefined, admin, at(0)); // Luca
    expect((await call(env, "GET", `/api/queues/${id}/tickets/${a.n}`, undefined, a.key)).body.state).toBe("called");
    expect((await call(env, "GET", `/api/queues/${id}/tickets/${c.n}`, undefined, c.key)).body.ahead).toBe(1);

    expect((await call(env, "DELETE", `/api/queues/${id}/tickets/${b.n}`, undefined, b.key)).status).toBe(200);

    const nxt = await call(env, "POST", `/api/queues/${id}/next`, undefined, admin, at(600)); // Luca took 10 minutes
    expect(nxt.body.called).toBe(3);
    expect((await call(env, "GET", `/api/queues/${id}/tickets/${a.n}`, undefined, a.key)).body.state).toBe("served");

    const view = (await call(env, "GET", `/api/queues/${id}/admin`, undefined, admin)).body;
    expect(view).toMatchObject({ serving: 3, served_today: 1, avg_minutes: 10, issued_today: 3, list: [] });
    expect(view.current.name).toBe("Sara");
    t = await call(env, "GET", `/api/queues/${id}/tickets/${c.n}`, undefined, c.key);
    expect(t.body).toMatchObject({ state: "called", ahead: 0, wait_minutes: 0 });
  });

  it("shows the public view with estimates", async () => {
    const { env, id } = await newQueue();
    for (let i = 0; i < 4; i++) await join(env, id);
    const q = (await call(env, "GET", `/api/queues/${id}`)).body;
    expect(q).toMatchObject({ name: "Barber Gino", waiting: 4, wait_minutes: 24, open: true });
  });

  it("refuses new tickets when closed", async () => {
    const { env, id, admin } = await newQueue();
    expect((await call(env, "PUT", `/api/queues/${id}`, { open: false }, admin)).status).toBe(200);
    const r = await call(env, "POST", `/api/queues/${id}/tickets`, {});
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/isn't taking/);
    const renamed = await call(env, "PUT", `/api/queues/${id}`, { name: "Gino's" }, admin);
    expect(renamed.body).toMatchObject({ name: "Gino's", open: false });
  });

  it("checks keys", async () => {
    const { env, id, admin } = await newQueue();
    const { n } = await join(env, id);
    expect((await call(env, "POST", `/api/queues/${id}/next`, undefined, "wrong")).status).toBe(403);
    expect((await call(env, "GET", `/api/queues/${id}/admin`)).status).toBe(403);
    expect((await call(env, "GET", `/api/queues/${id}/tickets/${n}`, undefined, "wrong")).status).toBe(403);
    expect((await call(env, "GET", `/api/queues/${id}/tickets/${n}`, undefined, admin)).status).toBe(403);
    expect((await call(env, "GET", "/api/queues/nothere")).status).toBe(404);
  });

  it("does not skip anyone on a double tap of Next", async () => {
    const { env, id } = await newQueue();
    await join(env, id);
    await join(env, id);
    const store = new Store(env.DB);
    const stale = (await store.getQueue(id))!;
    await store.callNext(stale);
    expect(await store.callNext(stale)).toBeUndefined();
    expect((await store.getQueue(id))!.serving).toBe(1);
  });

  it("skips no-shows and resets the day", async () => {
    const { env, id, admin } = await newQueue();
    const a = await join(env, id);
    const b = await join(env, id);
    expect((await call(env, "POST", `/api/queues/${id}/tickets/${a.n}/skip`, undefined, admin)).status).toBe(200);
    expect((await call(env, "POST", `/api/queues/${id}/next`, undefined, admin)).body.called).toBe(b.n);
    await call(env, "POST", `/api/queues/${id}/reset`, undefined, admin);
    expect((await join(env, id)).n).toBe(1);
  });

  it("stops at 300 waiting", async () => {
    const { env, id } = await newQueue();
    await env.DB.prepare("UPDATE queues SET last_number = 300 WHERE id = ?").bind(id).run();
    const r = await call(env, "POST", `/api/queues/${id}/tickets`, {});
    expect(r.body.error).toMatch(/full/);
  });

  it("validates names", async () => {
    const env = makeEnv();
    expect((await call(env, "POST", "/api/queues", { name: "" })).status).toBe(400);
    expect((await call(env, "POST", "/api/queues", { name: "x".repeat(61) })).status).toBe(400);
  });

  it("cleans up old tickets and unused queues", async () => {
    const { env, id } = await newQueue();
    await join(env, id);
    const old = Math.floor(Date.now() / 1000) - 31 * 24 * 3600;
    await env.DB.prepare("UPDATE tickets SET joined = ?").bind(old).run();
    expect((await cleanUp(env)).tickets).toBe(1);
    await env.DB.prepare("UPDATE queues SET touched = ?").bind(old).run();
    expect((await cleanUp(env)).queues).toBe(1);
  });
});
