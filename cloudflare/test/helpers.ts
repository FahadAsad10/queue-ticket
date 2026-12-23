import { type Env, router } from "../src/index";
import { FakeD1, asD1 } from "./d1";

export function makeEnv(): Env {
  return { DB: asD1(new FakeD1()), ASSETS: {} as Fetcher };
}

export async function call(env: Env, method: string, path: string, body?: unknown, key?: string, now = new Date("2027-01-10T09:00:00Z")) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  const req = new Request(`https://queue.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await router.handle(req, env, now);
  if (!res) throw new Error(`no route for ${method} ${path}`);
  return { status: res.status, body: (await res.json()) as any };
}
