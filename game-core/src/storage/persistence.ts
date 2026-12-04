import { diffUtcDays } from "../daily/calendar.js";
import type { GameState, PlayerStats } from "../types.js";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }
}

export const STATS_STORAGE_KEY = "crossed-wires:stats:v1";
export const PROGRESS_STORAGE_PREFIX = "crossed-wires:day:v1:";

export function createEmptyStats(): PlayerStats {
  return {
    gamesPlayed: 0,
    gamesWon: 0,
    currentStreak: 0,
    maxStreak: 0,
    lastCompletedDate: null,
    completedDates: [],
    guessDistribution: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0, "6": 0 },
  };
}

export function loadStats(storage: StorageLike): PlayerStats {
  const raw = storage.getItem(STATS_STORAGE_KEY);
  if (!raw) return createEmptyStats();
  try {
    const parsed = JSON.parse(raw) as Partial<PlayerStats>;
    return {
      ...createEmptyStats(),
      ...parsed,
      completedDates: Array.isArray(parsed.completedDates)
        ? parsed.completedDates
        : [],
      guessDistribution: {
        ...createEmptyStats().guessDistribution,
        ...(parsed.guessDistribution ?? {}),
      },
    };
  } catch {
    return createEmptyStats();
  }
}

export function saveStats(storage: StorageLike, stats: PlayerStats): void {
  storage.setItem(STATS_STORAGE_KEY, JSON.stringify(stats));
}

export function recordCompletedGame(
  storage: StorageLike,
  state: GameState
): PlayerStats {
  const current = loadStats(storage);
  if (state.isArchive) return current;
  if (state.phase !== "won" && state.phase !== "lost") return current;
  if (current.completedDates.includes(state.puzzleDate)) return current;

  const won = state.phase === "won";
  const nextPlayed = current.gamesPlayed + 1;
  const nextWon = current.gamesWon + (won ? 1 : 0);

  let nextStreak = 0;
  if (won) {
    if (
      current.lastCompletedDate !== null &&
      diffUtcDays(current.lastCompletedDate, state.puzzleDate) === 1
    ) {
      nextStreak = current.currentStreak + 1;
    } else {
      nextStreak = 1;
    }
  }

  const nextMax = Math.max(current.maxStreak, nextStreak);
  const nextDist = { ...current.guessDistribution };
  if (won) {
    const key = String(state.attemptsUsed);
    nextDist[key] = (nextDist[key] ?? 0) + 1;
  }

  const updated: PlayerStats = {
    gamesPlayed: nextPlayed,
    gamesWon: nextWon,
    currentStreak: nextStreak,
    maxStreak: nextMax,
    lastCompletedDate: state.puzzleDate,
    completedDates: [...current.completedDates, state.puzzleDate],
    guessDistribution: nextDist,
  };
  saveStats(storage, updated);
  return updated;
}

export function saveDayProgress(storage: StorageLike, state: GameState): void {
  const key = `${PROGRESS_STORAGE_PREFIX}${state.puzzleDate}`;
  storage.setItem(key, JSON.stringify(state));
}

export function loadDayProgress(
  storage: StorageLike,
  puzzleDate: string
): GameState | null {
  const raw = storage.getItem(`${PROGRESS_STORAGE_PREFIX}${puzzleDate}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GameState;
  } catch {
    return null;
  }
}
