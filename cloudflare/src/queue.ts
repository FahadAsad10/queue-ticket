// Queue rules: estimates, names, averages. A port of src/queue_ticket/queue.py.
import { invalid } from "./http";

export const DEFAULT_MINUTES = 6; // a guess until the first few people have been served
const MIN_SECONDS = 30;
const MAX_SECONDS = 60 * 60;
export const MAX_WAITING = 300;

export function cleanName(value: unknown, required: boolean, limit = 60): string {
  const text = String(value ?? "").split(/\s+/).filter(Boolean).join(" ");
  if (required && !text) throw invalid("Give it a name");
  if (text.length > limit) throw invalid(`Keep it under ${limit} characters`);
  return text;
}

/**
 * Exponential moving average of how long one person takes. Very short or very long gaps
 * (a break, a counter left open overnight) are clamped, so one odd case doesn't wreck it.
 */
export function updateAverage(avg: number | null, servedSeconds: number, weight = 0.3): number {
  const s = Math.min(Math.max(servedSeconds, MIN_SECONDS), MAX_SECONDS);
  if (avg == null) return s;
  return Math.round(((1 - weight) * avg + weight * s) * 10) / 10;
}

export function estimateMinutes(peopleAhead: number, avgSeconds: number | null): number {
  const per = avgSeconds ? avgSeconds / 60 : DEFAULT_MINUTES;
  return Math.round(peopleAhead * per);
}

export const ticketLabel = (n: number) => String(n).padStart(3, "0");
