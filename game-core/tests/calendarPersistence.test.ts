import { describe, expect, it } from "vitest";
import {
  MemoryStorage,
  createInitialState,
  diffUtcDays,
  gameReducer,
  getUtcDateString,
  listArchiveEntries,
  loadDayProgress,
  loadStats,
  recordCompletedGame,
  resolveDailyPuzzleEntry,
  saveDayProgress,
  tokenizeWords,
  type PuzzleDocument,
  type PuzzleIndex,
} from "../src/index.js";

function makePuzzleForDate(date: string, puzzleNumber: number): PuzzleDocument {
  const sentence = "My cat stole the neighbour's sandwich.";
  return {
    id: `cw-${date}`,
    puzzleNumber,
    date,
    category: "Animals",
    originalSentence: sentence,
    words: tokenizeWords(sentence),
    playableRounds: [10, 9, 8, 7, 6, 5],
    cleanAudioFile: "clean.opus",
    playableAudioTotalBytes: 24000,
    rounds: [],
    reproducibility: {
      seed: 1,
      configHash: "hash12345678",
      configVersion: "1.0.0",
      ttsEngineVersion: "t",
      sttEngineVersion: "s",
      degradeEngineVersion: "d",
      solverCurve: {},
      generatedAtUtc: `${date}T00:00:00Z`,
    },
  };
}

function playToWin(puzzle: PuzzleDocument, isArchive = false) {
  let state = createInitialState(puzzle, { isArchive });
  state = gameReducer(state, { type: "START_CALL" }, puzzle);
  state = gameReducer(state, { type: "PICK_UP" }, puzzle);
  state = gameReducer(
    state,
    { type: "SET_DRAFT_GUESS", text: puzzle.originalSentence },
    puzzle
  );
  return gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
}

describe("UTC calendar & localStorage persistence", () => {
  it("resolves today UTC puzzle and past archive entries", () => {
    const index: PuzzleIndex = {
      updatedAtUtc: "2026-12-04T00:00:00Z",
      puzzles: [
        { date: "2026-12-02", puzzleNumber: 1, puzzlePath: "puzzles/2026-12-02/puzzle.json" },
        { date: "2026-12-03", puzzleNumber: 2, puzzlePath: "puzzles/2026-12-03/puzzle.json" },
        { date: "2026-12-04", puzzleNumber: 3, puzzlePath: "puzzles/2026-12-04/puzzle.json" },
        { date: "2026-12-05", puzzleNumber: 4, puzzlePath: "puzzles/2026-12-05/puzzle.json" },
      ],
    };
    const now = new Date("2026-12-04T23:59:00Z");
    expect(getUtcDateString(now)).toBe("2026-12-04");
    expect(diffUtcDays("2026-12-02", "2026-12-04")).toBe(2);
    expect(resolveDailyPuzzleEntry(index, now)?.puzzleNumber).toBe(3);
    expect(listArchiveEntries(index, "2026-12-04").map((p) => p.date)).toEqual([
      "2026-12-03",
      "2026-12-02",
    ]);
  });

  it("tracks consecutive streaks, idempotency, missed days, and archive isolation", () => {
    const storage = new MemoryStorage();

    // Day 1 win -> streak 1
    const d1 = makePuzzleForDate("2026-12-01", 1);
    const s1 = recordCompletedGame(storage, playToWin(d1));
    expect(s1.currentStreak).toBe(1);
    expect(s1.maxStreak).toBe(1);

    // Duplicate record for same date is idempotent
    const s1Dup = recordCompletedGame(storage, playToWin(d1));
    expect(s1Dup.gamesPlayed).toBe(1);
    expect(s1Dup.currentStreak).toBe(1);

    // Day 2 win -> streak 2
    const d2 = makePuzzleForDate("2026-12-02", 2);
    const s2 = recordCompletedGame(storage, playToWin(d2));
    expect(s2.currentStreak).toBe(2);
    expect(s2.maxStreak).toBe(2);

    // Archive play must NEVER affect streak or stats
    const oldArchive = makePuzzleForDate("2026-11-20", 1);
    const afterArchive = recordCompletedGame(storage, playToWin(oldArchive, true));
    expect(afterArchive.gamesPlayed).toBe(2);
    expect(afterArchive.currentStreak).toBe(2);

    // Day 4 win (skipped day 3) -> streak resets to 1, maxStreak stays 2
    const d4 = makePuzzleForDate("2026-12-04", 4);
    const s4 = recordCompletedGame(storage, playToWin(d4));
    expect(s4.currentStreak).toBe(1);
    expect(s4.maxStreak).toBe(2);
    expect(loadStats(storage).gamesWon).toBe(3);
  });

  it("saves and restores mid-call day progress", () => {
    const storage = new MemoryStorage();
    const puzzle = makePuzzleForDate("2026-12-04", 1);
    let state = createInitialState(puzzle);
    state = gameReducer(state, { type: "START_CALL" }, puzzle);
    state = gameReducer(state, { type: "PICK_UP" }, puzzle);
    state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "my hat" }, puzzle);
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);

    saveDayProgress(storage, state);
    const loaded = loadDayProgress(storage, "2026-12-04");
    expect(loaded).not.toBeNull();
    expect(loaded?.attemptsUsed).toBe(1);
    expect(loaded?.currentRound).toBe(9);
  });
});
