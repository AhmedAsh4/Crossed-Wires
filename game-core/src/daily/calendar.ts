import type { PuzzleIndex, PuzzleIndexEntry } from "../types.js";

const MS_PER_DAY = 86_400_000;

export function getUtcDateString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function parseUtcDateMillis(dateStr: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid UTC date string: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day);
}

export function diffUtcDays(prevDateStr: string, nextDateStr: string): number {
  const prevMs = parseUtcDateMillis(prevDateStr);
  const nextMs = parseUtcDateMillis(nextDateStr);
  return Math.round((nextMs - prevMs) / MS_PER_DAY);
}

export function resolveDailyPuzzleEntry(
  index: PuzzleIndex,
  now: Date = new Date()
): PuzzleIndexEntry | null {
  const today = getUtcDateString(now);
  return index.puzzles.find((entry) => entry.date === today) ?? null;
}

export function resolvePuzzleEntryByDate(
  index: PuzzleIndex,
  dateStr: string
): PuzzleIndexEntry | null {
  return index.puzzles.find((entry) => entry.date === dateStr) ?? null;
}

export function listArchiveEntries(
  index: PuzzleIndex,
  todayUtc: string = getUtcDateString()
): PuzzleIndexEntry[] {
  return index.puzzles
    .filter((entry) => entry.date < todayUtc)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
