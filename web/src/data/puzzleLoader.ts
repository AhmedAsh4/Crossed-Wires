import {
  getUtcDateString,
  listArchiveEntries,
  resolveDailyPuzzleEntry,
  resolvePuzzleEntryByDate,
  type PuzzleDocument,
  type PuzzleIndex,
  type PuzzleIndexEntry,
} from "@crossed-wires/game-core";

export interface LoadedPuzzleBundle {
  index: PuzzleIndex;
  dailyEntry: PuzzleIndexEntry;
  activeEntry: PuzzleIndexEntry;
  archiveEntries: PuzzleIndexEntry[];
  puzzle: PuzzleDocument;
  puzzleBaseUrl: string;
  isArchive: boolean;
}

function getBaseUrl(): string {
  const base = import.meta.env.BASE_URL ?? "/";
  return base.endsWith("/") ? base : `${base}/`;
}

function resolveDailyAnchor(index: PuzzleIndex, now: Date): PuzzleIndexEntry {
  const exact = resolveDailyPuzzleEntry(index, now);
  if (exact) return exact;

  const todayUtc = getUtcDateString(now);
  const pastOrToday = [...index.puzzles]
    .filter((entry) => entry.date <= todayUtc)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  if (pastOrToday[0]) return pastOrToday[0];

  const sorted = [...index.puzzles].sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0
  );
  const fallback = sorted[0];
  if (!fallback) {
    throw new Error("No puzzles found in index");
  }
  return fallback;
}

export async function fetchPuzzleIndex(): Promise<PuzzleIndex> {
  const base = getBaseUrl();
  const res = await fetch(`${base}puzzles/index.json`);
  if (!res.ok) {
    throw new Error(`Failed to load puzzle index (${res.status})`);
  }
  return (await res.json()) as PuzzleIndex;
}

export async function loadPuzzleByDate(
  requestedDate?: string | null,
  now: Date = new Date()
): Promise<LoadedPuzzleBundle> {
  const base = getBaseUrl();
  const index = await fetchPuzzleIndex();
  const dailyEntry = resolveDailyAnchor(index, now);
  const requested = requestedDate
    ? resolvePuzzleEntryByDate(index, requestedDate)
    : null;
  const activeEntry = requested ?? dailyEntry;
  const isArchive = activeEntry.date < dailyEntry.date;

  const puzzleUrl = `${base}${activeEntry.puzzlePath.replace(/^\/+/, "")}`;
  const res = await fetch(puzzleUrl);
  if (!res.ok) {
    throw new Error(`Failed to load puzzle ${activeEntry.date} (${res.status})`);
  }
  const puzzle = (await res.json()) as PuzzleDocument;
  const lastSlash = puzzleUrl.lastIndexOf("/");
  const puzzleBaseUrl = lastSlash >= 0 ? puzzleUrl.slice(0, lastSlash + 1) : base;
  const archiveEntries = listArchiveEntries(index, dailyEntry.date);

  return {
    index,
    dailyEntry,
    activeEntry,
    archiveEntries,
    puzzle,
    puzzleBaseUrl,
    isArchive,
  };
}
