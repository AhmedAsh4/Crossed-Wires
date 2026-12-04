import {
  getUtcDateString,
  type PuzzleDocument,
  type PuzzleIndex,
} from "@crossed-wires/game-core";

export const TARGET_SOLVE_RATE = 0.7;
export const BUFFER_TARGET_DAYS = 7;
export const ROUNDS = [10, 9, 8, 7, 6, 5] as const;

/** One day as the stats Worker reports it (GET /api/stats/summary). */
export interface StatsDay {
  date: string;
  plays: number;
  wins: number;
  solveRate: number | null;
  averageScoreByRound: Record<string, number | null>;
  guessDistribution: Record<string, number>;
}

export interface StatsSummary {
  totalPlays: number;
  archivePlays: number;
  overall: StatsDay;
  days: StatsDay[];
}

export interface BufferHealth {
  today: string;
  /** Consecutive days from today that already have a puzzle. */
  runwayDays: number;
  /** The next BUFFER_TARGET_DAYS days, true where a puzzle is ready. */
  slots: { date: string; ready: boolean }[];
  hasToday: boolean;
  /** Set when today is missing and players are replaying this older call. */
  fallbackDate: string | null;
  latestDate: string | null;
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function bufferHealth(index: PuzzleIndex, now: Date = new Date()): BufferHealth {
  const today = getUtcDateString(now);
  const dates = new Set(index.puzzles.map((p) => p.date));
  const slots = Array.from({ length: BUFFER_TARGET_DAYS }, (_, i) => {
    const date = addDays(today, i);
    return { date, ready: dates.has(date) };
  });
  let runwayDays = 0;
  while (dates.has(addDays(today, runwayDays))) runwayDays += 1;
  const sorted = [...dates].sort();
  const pastOrToday = sorted.filter((d) => d <= today);
  const hasToday = dates.has(today);
  return {
    today,
    runwayDays,
    slots,
    hasToday,
    fallbackDate: hasToday ? null : (pastOrToday[pastOrToday.length - 1] ?? null),
    latestDate: sorted[sorted.length - 1] ?? null,
  };
}

/** Mean bot solve curve (fraction solved by round) over the given puzzles. */
export function botCurve(puzzles: PuzzleDocument[]): Record<number, number | null> {
  const out: Record<number, number | null> = {};
  for (const round of ROUNDS) {
    const values = puzzles
      .map((p) => p.reproducibility?.solverCurve?.[String(round)])
      .filter((v): v is number => typeof v === "number");
    out[round] = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  }
  return out;
}

/** Share of players who had solved by each round (attempt n is played on round 11 - n). */
export function playerCurve(day: StatsDay): Record<number, number | null> {
  const out: Record<number, number | null> = {};
  let solved = 0;
  ROUNDS.forEach((round, i) => {
    solved += day.guessDistribution[String(i + 1)] ?? 0;
    out[round] = day.plays > 0 ? solved / day.plays : null;
  });
  return out;
}

export const percent = (value: number | null): string =>
  value === null ? "no data" : `${Math.round(value * 100)}%`;

function isSummary(value: unknown): value is StatsSummary {
  const v = value as Partial<StatsSummary> | null;
  return Boolean(v && Array.isArray(v.days) && v.overall && typeof v.totalPlays === "number");
}

/** Stats are optional for the ops page too: any failure reads as "no stats". */
export async function fetchSummary(
  base: string | null,
  days = 30,
  fetchImpl: typeof fetch = fetch
): Promise<StatsSummary | null> {
  if (!base) return null;
  try {
    const res = await fetchImpl(`${base}/api/stats/summary?days=${days}`, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    return isSummary(body) ? body : null;
  } catch {
    return null;
  }
}
