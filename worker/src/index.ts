/**
 * Crossed Wires stats Worker (Cloudflare Workers Free + D1 Free).
 *
 * POST /api/stats               one anonymous completion (stats.schema.json)
 * GET  /api/stats/daily?date=   one puzzle day: plays, solve rate, per-round curve, guesses
 * GET  /api/stats/summary?days= recent days plus pooled totals (ops page)
 *
 * Privacy: the Worker never reads or stores the client IP, user agent or any header
 * beyond Origin and Content-Type/Length, and nothing is logged. Gameplay never depends
 * on it: the client fires and forgets, so any failure here is invisible to players.
 */
import { dailySummary, rangeSummary, recordEvent, type D1Database } from "./store.js";
import { addDays, isIsoDate, validateStats } from "./validate.js";

export interface Env {
  DB: D1Database;
  /** Comma-separated origins allowed to post, e.g. "https://crossed-wires.pages.dev". */
  ALLOWED_ORIGINS?: string;
  /** D1 rows written per UTC day before sampling, then shedding (free tier: 100,000). */
  WRITE_BUDGET_PER_DAY?: string;
}

export const MAX_BODY_BYTES = 2048;
const DEFAULT_WRITE_BUDGET = 80_000;
const DEFAULT_SUMMARY_DAYS = 30;
const MAX_SUMMARY_DAYS = 90;
const NO_STORE = "no-store";

function allowedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const allowed = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

function json(body: unknown, status: number, origin: string | null, cache: string): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": cache,
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  return new Response(JSON.stringify(body), { status, headers });
}

/** Read at most `max` bytes of the body; null when it is larger. */
async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const todayUtc = (now: Date): string => now.toISOString().slice(0, 10);

async function postStats(
  request: Request,
  env: Env,
  origin: string | null,
  now: Date,
  rng: () => number
): Promise<Response> {
  // Only the game's own pages may write; browsers always send Origin on POST
  if (!origin) return json({ error: "origin not allowed" }, 403, null, NO_STORE);
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "text/plain" && type !== "application/json") {
    return json({ error: "unsupported content type" }, 415, origin, NO_STORE);
  }
  const text = await readCapped(request, MAX_BODY_BYTES);
  if (text === null) return json({ error: "body too large" }, 413, origin, NO_STORE);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json({ error: "body must be JSON" }, 400, origin, NO_STORE);
  }
  const today = todayUtc(now);
  const checked = validateStats(parsed, today);
  if (!checked.ok) return json({ error: checked.error }, 400, origin, NO_STORE);

  const budget = Number(env.WRITE_BUDGET_PER_DAY) || DEFAULT_WRITE_BUDGET;
  try {
    const result = await recordEvent(env.DB, checked.value, today, budget, rng);
    return json(result, 202, origin, NO_STORE);
  } catch {
    // Storage trouble is never the player's problem: accept quietly, keep nothing
    return json({ status: "dropped", dailyEvents: 0 }, 202, origin, NO_STORE);
  }
}

async function getStats(url: URL, env: Env, origin: string | null, now: Date): Promise<Response> {
  const cache = "public, max-age=300";
  try {
    if (url.pathname === "/api/stats/daily") {
      const date = url.searchParams.get("date");
      if (!isIsoDate(date)) return json({ error: "date must be YYYY-MM-DD" }, 400, origin, cache);
      return json(await dailySummary(env.DB, date), 200, origin, cache);
    }
    const raw = Number(url.searchParams.get("days") ?? DEFAULT_SUMMARY_DAYS);
    const days = Number.isInteger(raw)
      ? Math.min(Math.max(raw, 1), MAX_SUMMARY_DAYS)
      : DEFAULT_SUMMARY_DAYS;
    const to = todayUtc(now);
    return json(await rangeSummary(env.DB, addDays(to, 1 - days), to), 200, origin, cache);
  } catch {
    return json({ error: "stats unavailable" }, 503, origin, NO_STORE);
  }
}

const ROUTES = new Set(["/api/stats", "/api/stats/daily", "/api/stats/summary"]);

export async function handle(
  request: Request,
  env: Env,
  now: Date = new Date(),
  rng: () => number = Math.random
): Promise<Response> {
  const url = new URL(request.url);
  const origin = allowedOrigin(request, env);
  if (!ROUTES.has(url.pathname)) return json({ error: "not found" }, 404, origin, NO_STORE);

  if (request.method === "OPTIONS") {
    if (!origin) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    });
  }
  if (url.pathname === "/api/stats") {
    if (request.method !== "POST") return json({ error: "method" }, 405, origin, NO_STORE);
    return postStats(request, env, origin, now, rng);
  }
  if (request.method !== "GET") return json({ error: "method" }, 405, origin, NO_STORE);
  return getStats(url, env, origin, now);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
};
