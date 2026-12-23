// D1 access. queues holds the counters; tickets holds one row per number handed out.
// A daily cron removes tickets older than a day and queues unused for 30 days.
import { invalid } from "./http";
import { updateAverage, MAX_WAITING } from "./queue";
import { ensureSchema } from "./schema";
import { sameDigest, sha256, token } from "./secret";

export const TICKET_TTL = 24 * 3600;
export const QUEUE_TTL = 30 * 24 * 3600;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS queues (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, admin_hash TEXT NOT NULL, open INTEGER NOT NULL DEFAULT 1,
     last_number INTEGER NOT NULL DEFAULT 0, serving INTEGER NOT NULL DEFAULT 0,
     served_today INTEGER NOT NULL DEFAULT 0, avg_seconds REAL, last_call INTEGER,
     created INTEGER NOT NULL, touched INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tickets (
     queue_id TEXT NOT NULL, number INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '',
     state TEXT NOT NULL, joined INTEGER NOT NULL, changed INTEGER, key_hash TEXT NOT NULL,
     PRIMARY KEY (queue_id, number))`,
  `CREATE INDEX IF NOT EXISTS tickets_waiting ON tickets (queue_id, state, number)`,
  `CREATE INDEX IF NOT EXISTS tickets_joined ON tickets (joined)`,
];

export interface QueueRow {
  id: string;
  name: string;
  admin_hash: string;
  open: number;
  last_number: number;
  serving: number;
  served_today: number;
  avg_seconds: number | null;
  last_call: number | null;
}

export interface TicketRow {
  queue_id: string;
  number: number;
  name: string;
  state: "waiting" | "called" | "served" | "left" | "no_show";
  joined: number;
  key_hash: string;
}

export class Store {
  constructor(
    private db: D1Database,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  ready() {
    return ensureSchema(this.db, SCHEMA);
  }

  async createQueue(name: string): Promise<{ id: string; key: string }> {
    const id = token(8);
    const key = token(32);
    const now = this.now();
    await this.db
      .prepare("INSERT INTO queues (id, name, admin_hash, created, touched) VALUES (?, ?, ?, ?, ?)")
      .bind(id, name, await sha256(key), now, now)
      .run();
    return { id, key };
  }

  getQueue(id: string) {
    return this.db.prepare("SELECT * FROM queues WHERE id = ?").bind(id).first<QueueRow>();
  }

  async isAdmin(q: QueueRow, key: string | null) {
    return Boolean(key) && sameDigest(q.admin_hash, await sha256(key!));
  }

  async updateSettings(id: string, name: string | null, open: boolean | null) {
    await this.db
      .prepare("UPDATE queues SET name = COALESCE(?, name), open = COALESCE(?, open), touched = ? WHERE id = ?")
      .bind(name, open === null ? null : open ? 1 : 0, this.now(), id)
      .run();
  }

  /** Tickets still waiting, lowest number first, with numbers in (after, before). */
  async waiting(id: string, after = 0, before = 1_000_000): Promise<TicketRow[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM tickets WHERE queue_id = ? AND state = 'waiting' AND number > ? AND number < ? ORDER BY number")
      .bind(id, after, before)
      .all<TicketRow>();
    return results;
  }

  async countWaiting(id: string, after = 0, before = 1_000_000): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM tickets WHERE queue_id = ? AND state = 'waiting' AND number > ? AND number < ?")
      .bind(id, after, before)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * Hand out the next number. The increment and its checks are one UPDATE, and D1 runs
   * writes one at a time, so two phones at once never get the same number.
   */
  async takeTicket(id: string, name: string): Promise<{ number: number; key: string }> {
    const now = this.now();
    const row = await this.db
      .prepare(
        `UPDATE queues SET last_number = last_number + 1, touched = ?
         WHERE id = ? AND open = 1 AND last_number - serving < ? RETURNING last_number`,
      )
      .bind(now, id, MAX_WAITING)
      .first<{ last_number: number }>();
    if (!row) {
      const q = await this.getQueue(id);
      if (q && q.open) throw invalid("The queue is full. Ask at the desk.");
      throw invalid("This queue isn't taking new people right now");
    }
    const key = token(16);
    await this.db
      .prepare("INSERT INTO tickets (queue_id, number, name, state, joined, key_hash) VALUES (?, ?, ?, 'waiting', ?, ?)")
      .bind(id, row.last_number, name, now, await sha256(key))
      .run();
    return { number: row.last_number, key };
  }

  getTicket(id: string, number: number) {
    return this.db.prepare("SELECT * FROM tickets WHERE queue_id = ? AND number = ?").bind(id, number).first<TicketRow>();
  }

  async ticketKeyOk(t: TicketRow, key: string | null) {
    return Boolean(key) && sameDigest(t.key_hash, await sha256(key!));
  }

  private stateStmt(id: string, number: number, state: string, onlyIf?: string) {
    return this.db
      .prepare(`UPDATE tickets SET state = ?, changed = ? WHERE queue_id = ? AND number = ?${onlyIf ? " AND state = ?" : ""}`)
      .bind(...([state, this.now(), id, number, ...(onlyIf ? [onlyIf] : [])] as (string | number)[]));
  }

  async setState(id: string, number: number, state: string, onlyIf?: string): Promise<boolean> {
    const res = await this.stateStmt(id, number, state, onlyIf).run();
    return res.meta.changes > 0;
  }

  /**
   * Finish whoever is at the counter and call the next person still waiting.
   * The queue update only applies if `serving` is still what we read, so a double tap
   * on "Next" (or two staff phones) can't skip anyone.
   */
  async callNext(q: QueueRow): Promise<TicketRow | null | undefined> {
    const now = this.now();
    const [next] = await this.waiting(q.id, q.serving, 1_000_000);
    const newServing = next ? next.number : q.serving;
    const finishing = q.serving > 0 && q.last_call != null;
    const avg = finishing ? updateAverage(q.avg_seconds, now - q.last_call!) : q.avg_seconds;
    const res = await this.db
      .prepare(
        `UPDATE queues SET serving = ?, last_call = ?, touched = ?, avg_seconds = ?, served_today = served_today + ?
         WHERE id = ? AND serving = ?`,
      )
      .bind(newServing, now, now, avg, finishing ? 1 : 0, q.id, q.serving)
      .run();
    if (!res.meta.changes) return undefined; // someone else pressed Next at the same moment
    const steps = [];
    if (q.serving) steps.push(this.stateStmt(q.id, q.serving, "served", "called"));
    if (next) steps.push(this.stateStmt(q.id, next.number, "called", "waiting"));
    if (steps.length) await this.db.batch(steps);
    return next ? { ...next, state: "called" } : null;
  }

  /** Start numbering from 1 again (for the next morning). */
  async resetDay(id: string) {
    await this.db.batch([
      // Yesterday's tickets go now, so number 1 can be handed out again.
      this.db.prepare("DELETE FROM tickets WHERE queue_id = ?").bind(id),
      this.db
        .prepare("UPDATE queues SET last_number = 0, serving = 0, served_today = 0, last_call = NULL, touched = ? WHERE id = ?")
        .bind(this.now(), id),
    ]);
  }

  /** What DynamoDB's TTL did in the AWS version. */
  async cleanUp() {
    const now = this.now();
    const [tickets, queues] = await this.db.batch([
      this.db.prepare("DELETE FROM tickets WHERE joined < ?").bind(now - TICKET_TTL),
      this.db.prepare("DELETE FROM queues WHERE touched < ?").bind(now - QUEUE_TTL),
    ]);
    await this.db.prepare("DELETE FROM tickets WHERE queue_id NOT IN (SELECT id FROM queues)").run();
    return { tickets: tickets.meta.changes, queues: queues.meta.changes };
  }
}
