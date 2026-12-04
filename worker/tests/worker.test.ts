import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handle, MAX_BODY_BYTES, type Env } from "../src/index.js";
import { recordEvent, roundScores } from "../src/store.js";
import { STATS_KEYS, validateStats, type StatsEvent } from "../src/validate.js";
import { LocalD1 } from "./d1.js";

const ORIGIN = "https://crossed-wires.pages.dev";
const NOW = new Date("2026-12-05T12:00:00Z");
const TODAY = "2026-12-05";
const SCHEMA_PATH = join(import.meta.dirname, "..", "..", "shared", "schemas", "stats.schema.json");
const SCHEMA = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as {
  required: string[];
  properties: Record<string, { enum?: string[] }>;
};

function event(overrides: Partial<StatsEvent> = {}): StatsEvent {
  return {
    puzzleDate: "2026-12-05",
    puzzleNumber: 3,
    attemptsUsed: 3,
    won: true,
    attemptScores: [20, 55, 90],
    inputMode: "typed",
    hardMode: false,
    isArchive: false,
    clientVersion: "0.1.0",
    ...overrides,
  };
}

function setup(budget = "80000"): { db: LocalD1; env: Env } {
  const db = new LocalD1().migrate();
  const origins = `${ORIGIN}, http://127.0.0.1:4173`;
  return { db, env: { DB: db, ALLOWED_ORIGINS: origins, WRITE_BUDGET_PER_DAY: budget } };
}

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request("https://stats.example.workers.dev/api/stats", {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "text/plain;charset=UTF-8", ...headers },
    body,
  });
}

const get = (path: string): Request => new Request(`https://stats.example.workers.dev${path}`);
const count = (db: LocalD1, sql: string): number =>
  (db.sqlite.prepare(sql).get() as { n: number }).n;

describe("validator matches stats.schema.json", () => {
  it("knows exactly the schema's fields, all required", () => {
    expect([...STATS_KEYS].sort()).toEqual(Object.keys(SCHEMA.properties).sort());
    expect([...SCHEMA.required].sort()).toEqual([...STATS_KEYS].sort());
    expect(SCHEMA.properties.inputMode?.enum).toEqual(["voice", "typed", "mixed"]);
  });

  it("accepts a real completion and rejects anything off-schema", () => {
    expect(validateStats(event(), TODAY).ok).toBe(true);
    const { won: _dropped, ...missingWon } = event();
    const bad: unknown[] = [
      null,
      [],
      { ...event(), ip: "1.2.3.4" },
      { ...event(), guessText: "the cat" },
      missingWon,
      event({ puzzleDate: "2026-02-30" }),
      event({ puzzleDate: "2026-12-01" }),
      event({ puzzleDate: "2026-12-09" }),
      event({ puzzleNumber: 0 }),
      event({ attemptsUsed: 7, attemptScores: [1, 1, 1, 1, 1, 1, 1] }),
      event({ attemptScores: [20, 101, 90] }),
      event({ attemptScores: [20.5, 55, 90] }),
      event({ attemptScores: [20, 55] }),
      event({ inputMode: "telepathy" as StatsEvent["inputMode"] }),
      event({ hardMode: "yes" as unknown as boolean }),
      event({ clientVersion: "" }),
    ];
    for (const value of bad) expect(validateStats(value, TODAY).ok).toBe(false);
  });
});

describe("POST /api/stats", () => {
  it("aggregates a completion and answers 202 with CORS for the allowed origin", async () => {
    const { db, env } = setup();
    const res = await handle(post(JSON.stringify(event())), env, NOW);
    expect(res.status).toBe(202);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(await res.json()).toEqual({ status: "accepted", dailyEvents: 1 });
    const row = db.sqlite.prepare("SELECT * FROM daily_stats").get() as Record<string, number>;
    expect(row.plays).toBe(1);
    expect(row.won_in_3).toBe(1);
    expect(row.score_r10).toBe(20);
    expect(row.score_r5).toBe(90);
  });

  it("stores no identity: no IP, user agent, guess text or input mode columns", () => {
    const { db } = setup();
    const columns = ["daily_stats", "write_budget"].flatMap((table) =>
      (db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (c) => c.name
      )
    );
    expect(columns.length).toBeGreaterThan(10);
    for (const name of columns) {
      expect(name).not.toMatch(/(^|_)ip($|_)|agent|guess_text|input|name|user/i);
    }
  });

  it("refuses foreign origins, oversized bodies, bad types and bad JSON", async () => {
    const { db, env } = setup();
    const body = JSON.stringify(event());
    const status = async (req: Request): Promise<number> => (await handle(req, env, NOW)).status;
    expect(await status(post(body, { Origin: "https://evil.example" }))).toBe(403);
    expect(await status(new Request("https://x.dev/api/stats", { method: "POST", body }))).toBe(403);
    expect(await status(post("x".repeat(MAX_BODY_BYTES + 1)))).toBe(413);
    expect(await status(post(body, { "Content-Type": "application/xml" }))).toBe(415);
    expect(await status(post("{nope"))).toBe(400);
    expect(await status(post(JSON.stringify({ ...event(), extra: 1 })))).toBe(400);
    expect(count(db, "SELECT COUNT(*) AS n FROM daily_stats")).toBe(0);
  });

  it("answers preflight only for allowed origins", async () => {
    const { env } = setup();
    const preflight = (origin: string): Request =>
      new Request("https://x.dev/api/stats", { method: "OPTIONS", headers: { Origin: origin } });
    const ok = await handle(preflight("http://127.0.0.1:4173"), env, NOW);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect((await handle(preflight("https://evil.example"), env, NOW)).status).toBe(403);
  });

  it("degrades quietly when D1 is down", async () => {
    const { db, env } = setup();
    db.failing = true;
    const res = await handle(post(JSON.stringify(event())), env, NOW);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "dropped", dailyEvents: 0 });
    expect((await handle(get("/api/stats/summary"), env, NOW)).status).toBe(503);
  });
});

describe("free-tier write guardrail", () => {
  it("samples 1 in 10 with weight 10 past 80% and stops writing past 95%", async () => {
    const { db } = setup();
    const budget = 100;
    db.sqlite.exec(`INSERT INTO write_budget (day, writes, events) VALUES ('${TODAY}', 80, 40)`);
    expect((await recordEvent(db, event(), TODAY, budget, () => 0.5)).status).toBe("sampled-out");
    const kept = await recordEvent(db, event(), TODAY, budget, () => 0.05);
    expect(kept).toEqual({ status: "accepted", dailyEvents: 50 });
    expect(count(db, "SELECT plays AS n FROM daily_stats")).toBe(10);

    db.sqlite.exec(`UPDATE write_budget SET writes = 94 WHERE day = '${TODAY}'`);
    expect((await recordEvent(db, event(), TODAY, budget, () => 0)).status).toBe("over-budget");
    expect(count(db, "SELECT writes AS n FROM write_budget")).toBe(94);
  });

  it("over budget still answers 202 so clients never see an error", async () => {
    const { env } = setup("2");
    const res = await handle(post(JSON.stringify(event())), env, NOW);
    expect(res.status).toBe(202);
    expect((await res.json()).status).toBe("over-budget");
  });
});

describe("GET summaries", () => {
  async function seed(env: Env): Promise<void> {
    const games: Partial<StatsEvent>[] = [
      { attemptsUsed: 1, attemptScores: [100] },
      { attemptsUsed: 3, attemptScores: [10, 40, 80] },
      { won: false, attemptsUsed: 6, attemptScores: [0, 10, 20, 30, 40, 50] },
      { puzzleDate: "2026-12-04", puzzleNumber: 2, attemptsUsed: 2, attemptScores: [30, 90] },
      {
        puzzleDate: "2026-12-03",
        puzzleNumber: 1,
        isArchive: true,
        attemptsUsed: 1,
        attemptScores: [95],
      },
    ];
    for (const g of games) {
      expect((await handle(post(JSON.stringify(event(g))), env, NOW)).status).toBe(202);
    }
  }

  it("daily reports solve rate, per-round curve 10->5 and guess distribution", async () => {
    const { env } = setup();
    await seed(env);
    const res = await handle(get("/api/stats/daily?date=2026-12-05"), env, NOW);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age");
    const day = await res.json();
    expect(day.plays).toBe(3);
    expect(day.solveRate).toBe(0.6667);
    // Integer-like keys always enumerate ascending in JS; readers index by round
    expect(Object.keys(day.averageScoreByRound)).toEqual(["5", "6", "7", "8", "9", "10"]);
    expect(day.averageScoreByRound["10"]).toBeCloseTo((100 + 10 + 0) / 3, 3);
    expect(day.averageScoreByRound["5"]).toBeCloseTo((100 + 80 + 50) / 3, 3);
    expect(day.guessDistribution).toEqual({
      "1": 1,
      "2": 0,
      "3": 1,
      "4": 0,
      "5": 0,
      "6": 0,
      lost: 1,
    });

    const empty = await (await handle(get("/api/stats/daily?date=2026-12-01"), env, NOW)).json();
    expect(empty).toMatchObject({ plays: 0, solveRate: null });
    expect((await handle(get("/api/stats/daily?date=yesterday"), env, NOW)).status).toBe(400);
  });

  it("summary splits daily and archive plays", async () => {
    const { env } = setup();
    await seed(env);
    const summary = await (await handle(get("/api/stats/summary?days=7"), env, NOW)).json();
    expect(summary.totalPlays).toBe(5);
    expect(summary.archivePlays).toBe(1);
    const dates = summary.days.map((d: { date: string }) => d.date);
    expect(dates).toEqual(["2026-12-04", "2026-12-05"]);
    expect(summary.overall.plays).toBe(4);
  });

  it("rejects other paths and methods", async () => {
    const { env } = setup();
    expect((await handle(get("/"), env, NOW)).status).toBe(404);
    expect((await handle(get("/api/stats"), env, NOW)).status).toBe(405);
  });
});

describe("migrations and helpers", () => {
  it("migrations are idempotent", () => {
    const db = new LocalD1().migrate();
    expect(() => db.migrate()).not.toThrow();
  });

  it("carries the last score forward to round 5", () => {
    expect(roundScores([20, 60])).toEqual([20, 60, 60, 60, 60, 60]);
  });
});
