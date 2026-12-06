import { HttpError } from "./http";
import type { Env } from "./index";

/**
 * Whether player lookups work right now, for GET /health: the outcome of the most recent profile fetch or relay call
 * this Worker made, never a fresh Hypixel call. "bad_key": Hypixel rejected the key (the development key lapses every
 * few days); "relay": the profile relay could not be reached.
 */
export type Lookups = "ok" | "bad_key" | "relay";

interface Outcome { state: Lookups; at: number }

/** Shared by every isolate in KV, next to the price bundle. */
const KEY = "health/lookups";
/** A failure counts this long without a newer outcome; then /health says "ok" again until a lookup fails. */
const FAILURE_MS = 30 * 60_000;
/** KV writes per isolate: a changed outcome at most once a minute, the same one again at most every ten minutes. */
const CHANGED_WRITE_MS = 60_000;
const SAME_WRITE_MS = 10 * 60_000;

let latest: Outcome | null = null;
let written: Outcome | null = null;

/** Records an outcome in this isolate and, within the write limits above, in KV for the others. */
export function noteLookup(state: Lookups, env: Env, ctx: ExecutionContext): void {
  const now = Date.now();
  latest = { state, at: now };
  const since = written ? now - written.at : Infinity;
  if (since < (written?.state === state ? SAME_WRITE_MS : CHANGED_WRITE_MS)) return;
  written = latest;
  ctx.waitUntil(env.PRICES.put(KEY, JSON.stringify(latest)).catch(() => undefined));
}

/** Records a lookup failure that says the key or the relay is broken; other errors (not found, rate limits) say nothing. */
export function noteFailure(e: unknown, env: Env, ctx: ExecutionContext): void {
  if (e instanceof HttpError && (e.code === "bad_key" || e.code === "relay")) noteLookup(e.code, env, ctx);
}

/** The relay answered: clears an earlier "relay" outcome, but not "bad_key" (the relay may have answered from its cache). */
export function noteRelayUp(env: Env, ctx: ExecutionContext): void {
  if (latest?.state === "relay") noteLookup("ok", env, ctx);
}

/** The newest outcome this isolate or KV knows of; "ok" when there is none or its failure is older than 30 minutes. */
export async function lookupStatus(env: Env): Promise<{ lookups: Lookups; lookupsAt: string | null }> {
  const stored = await env.PRICES.get<Outcome>(KEY, { type: "json", cacheTtl: 60 }).catch(() => null);
  const valid = stored && (stored.state === "ok" || stored.state === "bad_key" || stored.state === "relay") && Number.isFinite(stored.at) ? stored : null;
  const newest = [latest, valid].filter((o): o is Outcome => o !== null).sort((a, b) => b.at - a.at)[0];
  if (!newest) return { lookups: "ok", lookupsAt: null };
  const lookups = newest.state !== "ok" && Date.now() - newest.at > FAILURE_MS ? "ok" : newest.state;
  return { lookups, lookupsAt: new Date(newest.at).toISOString() };
}
