/**
 * Strict validator for shared/schemas/stats.schema.json (kept in step by
 * tests/validate.test.ts). Hand-written so the Worker ships no schema engine.
 */

export interface StatsEvent {
  puzzleDate: string;
  puzzleNumber: number;
  attemptsUsed: number;
  won: boolean;
  attemptScores: number[];
  inputMode: "voice" | "typed" | "mixed";
  hardMode: boolean;
  isArchive: boolean;
  clientVersion: string;
}

export type Validation = { ok: true; value: StatsEvent } | { ok: false; error: string };

export const STATS_KEYS = [
  "puzzleDate",
  "puzzleNumber",
  "attemptsUsed",
  "won",
  "attemptScores",
  "inputMode",
  "hardMode",
  "isArchive",
  "clientVersion",
] as const;

const INPUT_MODES = new Set(["voice", "typed", "mixed"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Puzzle #1 went out on this day: nothing earlier can be a real completion
export const FIRST_PUZZLE_DATE = "2026-12-03";
const MAX_CLIENT_VERSION = 64;

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** True for a real calendar day written as YYYY-MM-DD. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Validate one completion event; `today` (UTC) bounds the accepted puzzle dates. */
export function validateStats(input: unknown, today: string): Validation {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!(STATS_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: "unexpected field" };
    }
  }
  for (const key of STATS_KEYS) {
    if (!(key in obj)) return { ok: false, error: `missing field ${key}` };
  }

  const { puzzleDate, puzzleNumber, attemptsUsed, won, attemptScores } = obj;
  if (!isIsoDate(puzzleDate)) return { ok: false, error: "puzzleDate" };
  // A day ahead allows for players east of UTC; nothing before puzzle #1
  if (puzzleDate < FIRST_PUZZLE_DATE || puzzleDate > addDays(today, 1)) {
    return { ok: false, error: "puzzleDate out of range" };
  }
  if (!isInt(puzzleNumber, 1, 1_000_000)) return { ok: false, error: "puzzleNumber" };
  if (!isInt(attemptsUsed, 1, 6)) return { ok: false, error: "attemptsUsed" };
  if (typeof won !== "boolean") return { ok: false, error: "won" };
  if (
    !Array.isArray(attemptScores) ||
    attemptScores.length < 1 ||
    attemptScores.length > 6 ||
    !attemptScores.every((s) => isInt(s, 0, 100))
  ) {
    return { ok: false, error: "attemptScores" };
  }
  // One score per attempt (refused repeat guesses are not attempts)
  if (attemptScores.length !== attemptsUsed) {
    return { ok: false, error: "attemptScores do not match attemptsUsed" };
  }
  if (typeof obj.inputMode !== "string" || !INPUT_MODES.has(obj.inputMode)) {
    return { ok: false, error: "inputMode" };
  }
  if (typeof obj.hardMode !== "boolean") return { ok: false, error: "hardMode" };
  if (typeof obj.isArchive !== "boolean") return { ok: false, error: "isArchive" };
  const version = obj.clientVersion;
  if (typeof version !== "string" || version.length < 1 || version.length > MAX_CLIENT_VERSION) {
    return { ok: false, error: "clientVersion" };
  }
  return { ok: true, value: obj as unknown as StatsEvent };
}
