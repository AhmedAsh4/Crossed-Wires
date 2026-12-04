import {
  buildAnonymousResult,
  getUtcDateString,
  shouldSampleTelemetry,
  type GameState,
  type PuzzleDocument,
} from "@crossed-wires/game-core";

/**
 * Anonymous completion stats, fire-and-forget. Gameplay never waits on this and never
 * learns whether it worked: no stats endpoint, a network error, 429 or 5xx all end
 * silently. The payload is stats.schema.json only: no audio, guess text, name or id.
 */
export const CLIENT_VERSION = "web-0.1.0";
const SENT_PREFIX = "cw:stats-sent:";
const LOAD_HINT_KEY = "cw:stats-load";

export interface TelemetryOptions {
  endpoint?: string;
  storage?: Storage;
  fetchImpl?: typeof fetch;
  rng?: () => number;
  now?: Date;
}

function configuredBase(): string {
  return (import.meta.env.VITE_STATS_API_URL ?? "").trim().replace(/\/+$/, "");
}

/** The stats API origin, or null when stats are switched off for this build. */
export function statsApiBase(): string | null {
  return configuredBase() || null;
}

function safeStorage(storage?: Storage): Storage | null {
  try {
    return storage ?? window.localStorage;
  } catch {
    return null;
  }
}

/** The server's last count of today's completions, used to sample when traffic is high. */
function todaysLoad(storage: Storage | null, today: string): number {
  try {
    const hint = JSON.parse(storage?.getItem(LOAD_HINT_KEY) ?? "null") as {
      day?: string;
      events?: number;
    } | null;
    return hint?.day === today && typeof hint.events === "number" ? hint.events : 0;
  } catch {
    return 0;
  }
}

function remember(storage: Storage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Private mode or a full quota: stats are optional
  }
}

/**
 * Send one finished game at most once per puzzle. Returns true when a request went out.
 */
export function sendCompletion(
  state: GameState,
  puzzle: PuzzleDocument,
  options: TelemetryOptions = {}
): boolean {
  const base = (options.endpoint ?? configuredBase()).replace(/\/+$/, "");
  if (!base || (state.phase !== "won" && state.phase !== "lost")) return false;
  const storage = safeStorage(options.storage);
  const sentKey = `${SENT_PREFIX}${puzzle.id}`;
  try {
    if (storage?.getItem(sentKey)) return false;
  } catch {
    return false;
  }
  // Decided once: a sampled-out game is never retried on reload
  remember(storage, sentKey, "1");
  const today = getUtcDateString(options.now ?? new Date());
  if (!shouldSampleTelemetry(todaysLoad(storage, today), undefined, options.rng)) return false;

  const payload = buildAnonymousResult(state, puzzle, CLIENT_VERSION);
  const doFetch = options.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!doFetch) return false;
  try {
    // text/plain keeps this a simple CORS request: no preflight round trip
    doFetch(`${base}/api/stats`, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      keepalive: true,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { dailyEvents?: unknown } | null) => {
        if (typeof body?.dailyEvents === "number") {
          const hint = JSON.stringify({ day: today, events: body.dailyEvents });
          remember(storage, LOAD_HINT_KEY, hint);
        }
      })
      .catch(() => undefined);
  } catch {
    return false;
  }
  return true;
}
