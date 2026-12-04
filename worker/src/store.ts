/**
 * D1 aggregates for anonymous completions. Only counters and score sums are kept:
 * no event rows, no IP address, no user agent, no guess text, no input mode.
 */
import type { StatsEvent } from "./validate.js";

/** The slice of the D1 binding this Worker uses (also met by the tests' SQLite shim). */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

export const ROUNDS = [10, 9, 8, 7, 6, 5] as const;
// Rows written per accepted event: the day's aggregate row + the budget row
const ROWS_PER_EVENT = 2;
// Above this share of the daily budget keep 1 in SAMPLE_EVERY events (weighted back up)
const SAMPLE_FROM = 0.8;
// Above this share stop writing altogether until the next UTC day
const STOP_FROM = 0.95;
const SAMPLE_EVERY = 10;

export type RecordStatus = "accepted" | "sampled-out" | "over-budget";

export interface RecordResult {
  status: RecordStatus;
  /** Estimated completions today (sampled events count with their weight). */
  dailyEvents: number;
}

const SCORE_COLUMNS = ROUNDS.map((r) => `score_r${r}`);
const DIST_COLUMNS = [1, 2, 3, 4, 5, 6].map((n) => `won_in_${n}`).concat("lost");
const COUNT_COLUMNS = ["plays", "wins", "hard_plays", ...SCORE_COLUMNS, ...DIST_COLUMNS];

const UPSERT_SQL = `INSERT INTO daily_stats (puzzle_date, is_archive, ${COUNT_COLUMNS.join(", ")})
VALUES (?, ?, ${COUNT_COLUMNS.map(() => "?").join(", ")})
ON CONFLICT (puzzle_date, is_archive) DO UPDATE SET
${COUNT_COLUMNS.map((c) => `${c} = ${c} + excluded.${c}`).join(",\n")}`;

const BUDGET_SQL = `INSERT INTO write_budget (day, writes, events) VALUES (?, ?, ?)
ON CONFLICT (day) DO UPDATE SET
writes = writes + excluded.writes, events = events + excluded.events`;

/** Per-round scores 10->5, carrying the last attempt's score forward (as tuning does). */
export function roundScores(attemptScores: readonly number[]): number[] {
  return ROUNDS.map((_, i) => attemptScores[Math.min(i, attemptScores.length - 1)] ?? 0);
}

function eventCounts(event: StatsEvent, weight: number): number[] {
  const lostIndex = DIST_COLUMNS.length - 1;
  const hit = event.won ? event.attemptsUsed - 1 : lostIndex;
  return [
    weight,
    event.won ? weight : 0,
    event.hardMode ? weight : 0,
    ...roundScores(event.attemptScores).map((s) => s * weight),
    ...DIST_COLUMNS.map((_, i) => (i === hit ? weight : 0)),
  ];
}

/** Aggregate one validated event, staying inside the free tier's daily write budget. */
export async function recordEvent(
  db: D1Database,
  event: StatsEvent,
  today: string,
  writeBudget: number,
  rng: () => number = Math.random
): Promise<RecordResult> {
  const row = await db
    .prepare("SELECT writes, events FROM write_budget WHERE day = ?")
    .bind(today)
    .first<{ writes: number; events: number }>();
  const writes = row?.writes ?? 0;
  const events = row?.events ?? 0;

  if (writes + ROWS_PER_EVENT > writeBudget * STOP_FROM) {
    return { status: "over-budget", dailyEvents: events };
  }
  let weight = 1;
  if (writes >= writeBudget * SAMPLE_FROM) {
    if (rng() >= 1 / SAMPLE_EVERY) return { status: "sampled-out", dailyEvents: events };
    weight = SAMPLE_EVERY;
  }

  await db.batch([
    db
      .prepare(UPSERT_SQL)
      .bind(event.puzzleDate, event.isArchive ? 1 : 0, ...eventCounts(event, weight)),
    db.prepare(BUDGET_SQL).bind(today, ROWS_PER_EVENT, weight),
  ]);
  return { status: "accepted", dailyEvents: events + weight };
}

type DailyRow = Record<string, number | string>;

export interface DaySummary {
  date: string;
  plays: number;
  wins: number;
  solveRate: number | null;
  hardModePlays: number;
  /** Average score (0-100) per round 10->5; null when nobody played. */
  averageScoreByRound: Record<string, number | null>;
  /** Wins by number of attempts, plus losses. */
  guessDistribution: Record<string, number>;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function summarize(date: string, rows: DailyRow[]): DaySummary {
  const sum = (col: string): number => rows.reduce((acc, r) => acc + Number(r[col] ?? 0), 0);
  const plays = sum("plays");
  const wins = sum("wins");
  const averageScoreByRound: Record<string, number | null> = {};
  for (const r of ROUNDS) {
    averageScoreByRound[String(r)] = plays ? round4(sum(`score_r${r}`) / plays) : null;
  }
  const guessDistribution: Record<string, number> = {};
  for (const col of DIST_COLUMNS) {
    guessDistribution[col.replace("won_in_", "")] = sum(col);
  }
  return {
    date,
    plays,
    wins,
    solveRate: plays ? round4(wins / plays) : null,
    hardModePlays: sum("hard_plays"),
    averageScoreByRound,
    guessDistribution,
  };
}

/** One puzzle day, daily (non-archive) plays only: what the factory calibrates on. */
export async function dailySummary(db: D1Database, date: string): Promise<DaySummary> {
  const { results } = await db
    .prepare("SELECT * FROM daily_stats WHERE puzzle_date = ? AND is_archive = 0")
    .bind(date)
    .all<DailyRow>();
  return summarize(date, results);
}

export interface Summary {
  from: string;
  to: string;
  totalPlays: number;
  archivePlays: number;
  overall: DaySummary;
  days: DaySummary[];
}

/** Daily plays per day in [from, to] plus pooled totals; archive plays only counted. */
export async function rangeSummary(db: D1Database, from: string, to: string): Promise<Summary> {
  const { results } = await db
    .prepare(
      "SELECT * FROM daily_stats WHERE puzzle_date >= ? AND puzzle_date <= ? ORDER BY puzzle_date"
    )
    .bind(from, to)
    .all<DailyRow>();
  const daily = results.filter((r) => Number(r.is_archive) === 0);
  const archivePlays = results
    .filter((r) => Number(r.is_archive) === 1)
    .reduce((acc, r) => acc + Number(r.plays), 0);
  const days = daily.map((r) => summarize(String(r.puzzle_date), [r]));
  const overall = summarize(`${from}..${to}`, daily);
  return { from, to, totalPlays: overall.plays + archivePlays, archivePlays, overall, days };
}
