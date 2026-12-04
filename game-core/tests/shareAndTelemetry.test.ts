import { describe, expect, it } from "vitest";
import {
  buildAnonymousResult,
  createInitialState,
  formatShareResult,
  gameReducer,
  shouldSampleTelemetry,
  tokenizeWords,
  type PuzzleDocument,
} from "../src/index.js";

function makePuzzle(): PuzzleDocument {
  const sentence = "My cat stole the neighbour's sandwich.";
  return {
    id: "cw-2026-12-04",
    puzzleNumber: 7,
    date: "2026-12-04",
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
      generatedAtUtc: "2026-12-04T00:00:00Z",
    },
  };
}

describe("share grid & anonymous telemetry", () => {
  it("formats a spoiler-free share grid with emoji score bands", () => {
    const puzzle = makePuzzle();
    let state = createInitialState(puzzle, { hardMode: true });
    state = gameReducer(state, { type: "START_CALL" }, puzzle);
    state = gameReducer(state, { type: "PICK_UP" }, puzzle);

    state = gameReducer(
      state,
      { type: "SET_DRAFT_GUESS", text: "my hat rolled the label sandwich" },
      puzzle
    );
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);

    state = gameReducer(
      state,
      { type: "APPLY_SPEECH_TRANSCRIPT", transcript: "my cat stole the neighbour's sandwich" },
      puzzle
    );
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);

    const share = formatShareResult(state, puzzle);
    const lines = share.split("\n");
    expect(lines[0]).toContain("Crossed Wires #7 2/6* · 2026-12-04");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("R10");
    expect(lines[2]).toContain("R09");

    // Must never leak puzzle words, category, or guesses
    const lower = share.toLowerCase();
    for (const secretWord of ["cat", "stole", "neighbour", "sandwich", "animals", "hat", "rolled"]) {
      expect(lower).not.toContain(secretWord);
    }
  });

  it("builds anonymous stats payload and applies 1-in-10 sampling over 100k/day", () => {
    const puzzle = makePuzzle();
    let state = createInitialState(puzzle);
    state = gameReducer(state, { type: "START_CALL" }, puzzle);
    state = gameReducer(state, { type: "PICK_UP" }, puzzle);
    state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "my hat" }, puzzle);
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
    state = gameReducer(
      state,
      { type: "APPLY_SPEECH_TRANSCRIPT", transcript: "my cat stole the neighbour's sandwich" },
      puzzle
    );
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);

    const payload = buildAnonymousResult(state, puzzle, "0.1.0");
    expect(payload).toEqual({
      puzzleDate: "2026-12-04",
      puzzleNumber: 7,
      attemptsUsed: 2,
      won: true,
      attemptScores: [20, 100],
      inputMode: "mixed",
      hardMode: false,
      isArchive: false,
      clientVersion: "0.1.0",
    });

    // Zero audio or guess text serialized
    const json = JSON.stringify(payload);
    expect(json).not.toContain("sandwich");
    expect(json).not.toContain("hat");

    expect(shouldSampleTelemetry(50_000, 100_000, () => 0.99)).toBe(true);
    expect(shouldSampleTelemetry(120_000, 100_000, () => 0.05)).toBe(true);
    expect(shouldSampleTelemetry(120_000, 100_000, () => 0.25)).toBe(false);
  });
});
