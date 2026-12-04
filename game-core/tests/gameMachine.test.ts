import { describe, expect, it } from "vitest";
import {
  createInitialState,
  findRepeatedGuess,
  gameReducer,
  getCurrentReplayStep,
  getVisibleSlots,
  puzzleKey,
  tokenizeWords,
  type PuzzleDocument,
} from "../src/index.js";

function makePuzzle(sentence = "My cat stole the neighbour's sandwich."): PuzzleDocument {
  return {
    id: "cw-2026-12-04",
    puzzleNumber: 1,
    date: "2026-12-04",
    category: "Animals",
    originalSentence: sentence,
    words: tokenizeWords(sentence),
    playableRounds: [10, 9, 8, 7, 6, 5],
    cleanAudioFile: "clean.opus",
    playableAudioTotalBytes: 24000,
    rounds: Array.from({ length: 10 }, (_, idx) => ({
      round: idx + 1,
      audioFile: `round-${String(idx + 1).padStart(2, "0")}.opus`,
      audioBytes: 4000,
      transcript: sentence,
      ttsVoice: `voice-${idx + 1}`,
      sttModel: idx >= 5 ? "tiny" : "base",
      degradation: {
        noiseDb: -20,
        highpassHz: 300,
        lowpassHz: 3400,
        sampleRate: 8000,
        codecBitrateKbps: 12,
        speedFactor: 1.0,
        pitchSemitones: 0.0,
      },
    })),
    reproducibility: {
      seed: 20261204,
      configHash: "abc1234567890def",
      configVersion: "1.0.0",
      ttsEngineVersion: "test",
      sttEngineVersion: "test",
      degradeEngineVersion: "test",
      solverCurve: { "10": 0.35, "9": 0.45, "8": 0.6, "7": 0.72, "6": 0.85, "5": 0.95 },
      generatedAtUtc: "2026-12-04T00:00:00Z",
    },
  };
}

describe("gameReducer state machine", () => {
  it("keeps audio locked until START_CALL, then walks idle -> ringing -> call -> won with chain replay", () => {
    const puzzle = makePuzzle();
    let state = createInitialState(puzzle);

    expect(state.phase).toBe("idle");
    expect(state.audioUnlocked).toBe(false);
    expect(state.isPlaying).toBe(false);

    // Cannot toggle play before START_CALL
    state = gameReducer(state, { type: "TOGGLE_PLAY" }, puzzle);
    expect(state.isPlaying).toBe(false);
    expect(state.audioUnlocked).toBe(false);

    // START_CALL unlocks audio and transitions to ringing
    state = gameReducer(state, { type: "START_CALL" }, puzzle);
    expect(state.phase).toBe("ringing");
    expect(state.audioUnlocked).toBe(true);
    expect(state.isPlaying).toBe(false);

    // PICK_UP starts call on round 10
    state = gameReducer(state, { type: "PICK_UP" }, puzzle);
    expect(state.phase).toBe("call");
    expect(state.isPlaying).toBe(true);
    expect(state.currentRound).toBe(10);

    // Guess 1 (40%, wrong): dial spins, round drops 10 -> 9, matching words reveal in place
    state = gameReducer(
      state,
      { type: "SET_DRAFT_GUESS", text: "my hat rolled the label sandwich" },
      puzzle
    );
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
    expect(state.phase).toBe("call");
    expect(state.attemptsUsed).toBe(1);
    expect(state.currentRound).toBe(9);
    expect(state.dialSpinCount).toBe(1);
    expect(state.categoryUnlocked).toBe(false);
    expect(state.revealedWordIndices).toEqual([0, 5]);

    // Guess 2 & 3 unlock category after 3rd wrong guess
    state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "my hat" }, puzzle);
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
    expect(state.currentRound).toBe(8);
    expect(state.categoryUnlocked).toBe(false);

    state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "my cat" }, puzzle);
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
    expect(state.attemptsUsed).toBe(3);
    expect(state.currentRound).toBe(7);
    expect(state.categoryUnlocked).toBe(true);

    // Speech transcript populates editable draft without auto-submitting
    state = gameReducer(
      state,
      { type: "APPLY_SPEECH_TRANSCRIPT", transcript: "my cat stole the neighbour" },
      puzzle
    );
    expect(state.phase).toBe("call");
    expect(state.draftGuess).toBe("my cat stole the neighbour");
    expect(state.draftSource).toBe("voice");

    // User edits transcript to fix final word before submitting
    state = gameReducer(
      state,
      { type: "SET_DRAFT_GUESS", text: "my cat stole the neighbour's sandwich" },
      puzzle
    );
    expect(state.draftSource).toBe("voice");
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);

    expect(state.phase).toBe("won");
    expect(state.attemptsUsed).toBe(4);
    expect(state.dialSpinCount).toBe(3);
    expect(state.revealedWordIndices).toEqual([0, 1, 2, 3, 4, 5]);
    expect(getCurrentReplayStep(state)).toBe("clean");

    // Step through clean + 1..10 chain replay
    state = gameReducer(state, { type: "START_CHAIN_REPLAY" }, puzzle);
    expect(getCurrentReplayStep(state)).toBe("clean");
    for (let r = 1; r <= 10; r += 1) {
      state = gameReducer(state, { type: "ADVANCE_CHAIN_REPLAY" }, puzzle);
      expect(getCurrentReplayStep(state)).toBe(r);
    }
    state = gameReducer(state, { type: "ADVANCE_CHAIN_REPLAY" }, puzzle);
    expect(getCurrentReplayStep(state)).toBeNull();
    expect(state.isPlaying).toBe(false);
  });

  it("wins at >= 90% and loses after 6 failed guesses unlocking rounds 10 -> 5", () => {
    const tenWordPuzzle = makePuzzle("One two three four five six seven eight nine ten.");
    let winState = createInitialState(tenWordPuzzle);
    winState = gameReducer(winState, { type: "START_CALL" }, tenWordPuzzle);
    winState = gameReducer(winState, { type: "PICK_UP" }, tenWordPuzzle);
    winState = gameReducer(
      winState,
      { type: "SET_DRAFT_GUESS", text: "one two three four five six seven eight nine zero" },
      tenWordPuzzle
    );
    winState = gameReducer(winState, { type: "SUBMIT_GUESS" }, tenWordPuzzle);
    expect(winState.phase).toBe("won");

    const puzzle = makePuzzle();
    let loseState = createInitialState(puzzle);
    loseState = gameReducer(loseState, { type: "START_CALL" }, puzzle);
    loseState = gameReducer(loseState, { type: "PICK_UP" }, puzzle);

    const expectedRounds = [10, 9, 8, 7, 6, 5];
    // Distinct guesses: a repeated one is refused without spending an attempt
    const wrongGuesses = ["dog bus", "red kite", "blue lamp", "old shoe", "wet road", "hot tea"];
    for (let i = 0; i < 6; i += 1) {
      expect(loseState.currentRound).toBe(expectedRounds[i]);
      loseState = gameReducer(loseState, { type: "SET_DRAFT_GUESS", text: wrongGuesses[i] }, puzzle);
      loseState = gameReducer(loseState, { type: "SUBMIT_GUESS" }, puzzle);
    }
    expect(loseState.phase).toBe("lost");
    expect(loseState.attemptsUsed).toBe(6);
    expect(loseState.dialSpinCount).toBe(6);
    expect(getCurrentReplayStep(loseState)).toBe("clean");
  });

  it("refuses a guess with the same words as an earlier one, ignoring case, punctuation and articles", () => {
    const puzzle = makePuzzle();
    let state = createInitialState(puzzle);
    state = gameReducer(state, { type: "START_CALL" }, puzzle);
    state = gameReducer(state, { type: "PICK_UP" }, puzzle);
    state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "dog bus" }, puzzle);
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
    expect(state.attemptsUsed).toBe(1);

    expect(findRepeatedGuess(state.history, "The Dog, bus!")).toBe(1);
    expect(findRepeatedGuess(state.history, "dog bus stop")).toBeNull();

    state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "Dog, bus" }, puzzle);
    state = gameReducer(state, { type: "SUBMIT_GUESS" }, puzzle);
    expect(state.attemptsUsed).toBe(1);
  });

  it("suppresses word reveals and category hints in hard mode, and toggles article visibility", () => {
    const puzzle = makePuzzle();
    let hard = createInitialState(puzzle, { hardMode: true, revealArticlesOnStart: true });
    expect(getVisibleSlots(hard, puzzle).every((s) => !s.revealed)).toBe(true);

    hard = gameReducer(hard, { type: "START_CALL" }, puzzle);
    hard = gameReducer(hard, { type: "PICK_UP" }, puzzle);
    for (let i = 0; i < 4; i += 1) {
      hard = gameReducer(hard, { type: "SET_DRAFT_GUESS", text: "my cat" }, puzzle);
      hard = gameReducer(hard, { type: "SUBMIT_GUESS" }, puzzle);
    }
    expect(hard.categoryUnlocked).toBe(false);
    expect(hard.revealedWordIndices).toEqual([]);
    expect(getVisibleSlots(hard, puzzle).every((s) => !s.revealed)).toBe(true);

    // Normal mode with revealArticlesOnStart shows articles from the beginning
    const normalArticles = createInitialState(puzzle, { revealArticlesOnStart: true });
    const slots = getVisibleSlots(normalArticles, puzzle);
    expect(slots[3]?.isArticle).toBe(true);
    expect(slots[3]?.revealed).toBe(true);
    expect(slots[1]?.revealed).toBe(false);
  });
});

describe("puzzleKey", () => {
  it("tells a vetoed puzzle from the one moved onto its date and id", () => {
    const vetoed = makePuzzle();
    const moved: PuzzleDocument = {
      ...makePuzzle("The baker dropped fresh cinnamon rolls."),
      reproducibility: { ...vetoed.reproducibility, seed: 987654321 },
    };
    expect(moved.id).toBe(vetoed.id);
    expect(puzzleKey(moved)).not.toBe(puzzleKey(vetoed));
    expect(createInitialState(vetoed).puzzleId).toBe(puzzleKey(vetoed));
  });
});
