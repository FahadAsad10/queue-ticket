// Queue Ticket on Cloudflare Workers: the shop's controls, the customer's ticket and the page.
import { type Ctx, HttpError, Router, bearer, json, readJson } from "./http";
import { servePage } from "./page";
import { cleanName, estimateMinutes, ticketLabel } from "./queue";
import { type QueueRow, Store } from "./store";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

type C = Ctx<Env>;
const QID = "([\\w-]{4,16})";
const NUM = "(\\d{1,5})";

const gone = () => new HttpError(404, "This queue doesn't exist any more");
const wrongLink = () => new HttpError(403, "That link doesn't match this queue");

async function open(c: C) {
  const store = new Store(c.env.DB, () => Math.floor(c.now.getTime() / 1000));
  await store.ready();
  const q = await store.getQueue(c.params[0]);
  if (!q) throw gone();
  return { store, q };
}

async function admin(c: C) {
  const { store, q } = await open(c);
  if (!(await store.isAdmin(q, bearer(c.req, c.url)))) throw wrongLink();
  return { store, q };
}

async function ticket(c: C) {
  const { store, q } = await open(c);
  const t = await store.getTicket(q.id, Number(c.params[1]));
  if (!t || !(await store.ticketKeyOk(t, bearer(c.req, c.url)))) throw wrongLink();
  return { store, q, t };
}

async function publicView(store: Store, q: QueueRow) {
  const waiting = await store.countWaiting(q.id, q.serving);
  return {
    id: q.id,
    name: q.name,
    open: Boolean(q.open),
    serving: q.serving,
    serving_label: q.serving ? ticketLabel(q.serving) : null,
    waiting,
    wait_minutes: estimateMinutes(waiting, q.avg_seconds),
    avg_minutes: q.avg_seconds ? Math.round(q.avg_seconds / 6) / 10 : null,
  };
}

export const router = new Router<Env>()
  .on("POST", "/api/queues", async (c) => {
    const name = cleanName((await readJson(c.req)).name, true);
    const store = new Store(c.env.DB, () => Math.floor(c.now.getTime() / 1000));
    await store.ready();
    const { id, key } = await store.createQueue(name);
    return json(201, { id, admin_key: key });
  })
  .on("GET", `/api/queues/${QID}`, async (c) => {
    const { store, q } = await open(c);
    return json(200, await publicView(store, q));
  })
  .on("PUT", `/api/queues/${QID}`, async (c) => {
    const { store, q } = await admin(c);
    const body = await readJson(c.req);
    const name = "name" in body ? cleanName(body.name, true) : null;
    const isOpen = "open" in body ? Boolean(body.open) : null;
    await store.updateSettings(q.id, name, isOpen);
    return json(200, await publicView(store, (await store.getQueue(q.id))!));
  })
  .on("POST", `/api/queues/${QID}/tickets`, async (c) => {
    const { store, q } = await open(c);
    const name = cleanName((await readJson(c.req)).name, false, 40);
    const { number, key } = await store.takeTicket(q.id, name);
    return json(201, { number, label: ticketLabel(number), key });
  })
  .on("GET", `/api/queues/${QID}/tickets/${NUM}`, async (c) => {
    const { store, q, t } = await ticket(c);
    const waiting = t.state === "waiting";
    const ahead = waiting ? await store.countWaiting(q.id, q.serving, t.number) : 0;
    return json(200, {
      number: t.number,
      label: ticketLabel(t.number),
      name: t.name,
      state: t.state,
      ahead,
      wait_minutes: waiting ? estimateMinutes(ahead, q.avg_seconds) : 0,
      queue: await publicView(store, q),
    });
  })
  .on("DELETE", `/api/queues/${QID}/tickets/${NUM}`, async (c) => {
    const { store, q, t } = await ticket(c);
    await store.setState(q.id, t.number, "left", "waiting");
    return json(200, { state: "left" });
  })
  .on("GET", `/api/queues/${QID}/admin`, async (c) => {
    const { store, q } = await admin(c);
    const rows = await store.waiting(q.id);
    const current = q.serving ? await store.getTicket(q.id, q.serving) : null;
    return json(200, {
      ...(await publicView(store, q)),
      served_today: q.served_today,
      issued_today: q.last_number,
      current: current && current.state === "called" ? { number: current.number, name: current.name } : null,
      list: rows.map((r) => ({ number: r.number, label: ticketLabel(r.number), name: r.name, joined: r.joined })),
    });
  })
  .on("POST", `/api/queues/${QID}/next`, async (c) => {
    const { store, q } = await admin(c);
    const called = await store.callNext(q);
    return json(200, { called: called ? called.number : null });
  })
  .on("POST", `/api/queues/${QID}/tickets/${NUM}/skip`, async (c) => {
    const { store, q } = await admin(c);
    await store.setState(q.id, Number(c.params[1]), "no_show", "waiting");
    return json(200, { state: "no_show" });
  })
  .on("POST", `/api/queues/${QID}/reset`, async (c) => {
    const { store, q } = await admin(c);
    await store.resetDay(q.id);
    return json(200, { reset: true });
  });

export async function cleanUp(env: Env) {
  const store = new Store(env.DB);
  await store.ready();
  const removed = await store.cleanUp();
  console.log("clean up", JSON.stringify(removed));
  return removed;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return (await router.handle(req, env)) ?? servePage(req, env.ASSETS);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanUp(env));
  },
} satisfies ExportedHandler<Env>;
