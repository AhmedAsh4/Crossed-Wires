import { scoreGuess, tokenizeWords } from "../scoring/scorer.js";
import type {
  GameConfigOptions,
  GameState,
  GuessRecord,
  PuzzleDocument,
  ReplayStep,
  WordSlot,
} from "../types.js";

export type GameAction =
  | { type: "START_CALL" }
  | { type: "PICK_UP" }
  | { type: "TOGGLE_PLAY" }
  | { type: "SET_PLAYING"; playing: boolean }
  | { type: "TOGGLE_MUTE" }
  | { type: "SET_MUTE"; muted: boolean }
  | { type: "SET_DRAFT_GUESS"; text: string }
  | { type: "APPLY_SPEECH_TRANSCRIPT"; transcript: string }
  | { type: "SUBMIT_GUESS" }
  | { type: "START_CHAIN_REPLAY" }
  | { type: "ADVANCE_CHAIN_REPLAY" }
  | { type: "STOP_CHAIN_REPLAY" };

export interface VisibleWordSlot {
  index: number;
  text: string;
  revealed: boolean;
  isArticle: boolean;
}

const FULL_CHAIN_REPLAY: ReplayStep[] = ["clean", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/**
 * Which puzzle a saved game belongs to. A veto moves the next puzzle onto the vetoed
 * day with the same date-based id, so the id alone would resume (and reveal) the
 * wrong game; the per-candidate seed tells the two apart.
 */
export function puzzleKey(puzzle: PuzzleDocument): string {
  return `${puzzle.id}@${puzzle.reproducibility.seed}`;
}

export function createInitialState(
  puzzle: PuzzleDocument,
  options: GameConfigOptions = {}
): GameState {
  const hardMode = options.hardMode ?? false;
  const revealArticlesOnStart = options.revealArticlesOnStart ?? false;
  const initialRevealed =
    !hardMode && revealArticlesOnStart
      ? puzzle.words.filter((w) => w.isArticle).map((w) => w.index)
      : [];

  return {
    puzzleId: puzzleKey(puzzle),
    puzzleDate: puzzle.date,
    puzzleNumber: puzzle.puzzleNumber,
    phase: "idle",
    audioUnlocked: false,
    isPlaying: false,
    muted: false,
    currentRound: 10,
    attemptsUsed: 0,
    maxGuesses: options.maxGuesses ?? 6,
    winThresholdPct: options.winThresholdPct ?? 90,
    categoryAfterGuesses: options.categoryAfterGuesses ?? 3,
    hardMode,
    isArchive: options.isArchive ?? false,
    revealArticlesOnStart,
    categoryUnlocked: false,
    draftGuess: "",
    draftSource: "typed",
    revealedWordIndices: initialRevealed,
    history: [],
    dialSpinCount: 0,
    replayIndex: null,
    replaySequence: [...FULL_CHAIN_REPLAY],
  };
}

export function gameReducer(
  state: GameState,
  action: GameAction,
  puzzle: PuzzleDocument
): GameState {
  switch (action.type) {
    case "START_CALL": {
      if (state.phase !== "idle") return state;
      return {
        ...state,
        phase: "ringing",
        audioUnlocked: true,
      };
    }

    case "PICK_UP": {
      if (state.phase !== "ringing") return state;
      return {
        ...state,
        phase: "call",
        audioUnlocked: true,
        isPlaying: true,
      };
    }

    case "TOGGLE_PLAY": {
      if (!state.audioUnlocked || state.phase === "idle") return state;
      return {
        ...state,
        isPlaying: !state.isPlaying,
      };
    }

    case "SET_PLAYING": {
      if (!state.audioUnlocked || state.phase === "idle") return state;
      return {
        ...state,
        isPlaying: action.playing,
      };
    }

    case "TOGGLE_MUTE": {
      return { ...state, muted: !state.muted };
    }

    case "SET_MUTE": {
      return { ...state, muted: action.muted };
    }

    case "SET_DRAFT_GUESS": {
      if (state.phase !== "call") return state;
      return {
        ...state,
        draftGuess: action.text,
        draftSource: state.draftSource === "voice" && action.text.trim() ? "voice" : "typed",
      };
    }

    case "APPLY_SPEECH_TRANSCRIPT": {
      if (state.phase !== "call") return state;
      return {
        ...state,
        draftGuess: action.transcript,
        draftSource: "voice",
      };
    }

    case "SUBMIT_GUESS": {
      if (state.phase !== "call") return state;
      const trimmed = state.draftGuess.trim();
      if (!trimmed) return state;
      if (findRepeatedGuess(state.history, trimmed) !== null) return state;

      const result = scoreGuess(puzzle.originalSentence, trimmed);
      const nextAttempts = state.attemptsUsed + 1;
      const won = result.pct >= state.winThresholdPct;
      const lost = !won && nextAttempts >= state.maxGuesses;
      const finished = won || lost;

      const record: GuessRecord = {
        attempt: nextAttempts,
        round: state.currentRound,
        guessText: trimmed,
        inputSource: state.draftSource,
        pct: result.pct,
        score: result.score,
        orderScore: result.orderScore,
        matchedIndices: result.matchedIndices,
      };

      const revealedSet = new Set<number>(state.revealedWordIndices);
      if (finished) {
        for (const w of puzzle.words) {
          revealedSet.add(w.index);
        }
      } else if (!state.hardMode) {
        for (const idx of result.matchedIndices) {
          revealedSet.add(idx);
        }
      }

      const nextRound = finished
        ? state.currentRound
        : Math.max(5, 10 - nextAttempts);

      return {
        ...state,
        phase: won ? "won" : lost ? "lost" : "call",
        attemptsUsed: nextAttempts,
        currentRound: nextRound,
        draftGuess: "",
        draftSource: "typed",
        revealedWordIndices: Array.from(revealedSet).sort((a, b) => a - b),
        categoryUnlocked:
          !state.hardMode && nextAttempts >= state.categoryAfterGuesses,
        history: [...state.history, record],
        dialSpinCount: won ? state.dialSpinCount : state.dialSpinCount + 1,
        isPlaying: !finished,
        replayIndex: finished ? 0 : null,
      };
    }

    case "START_CHAIN_REPLAY": {
      if (state.phase !== "won" && state.phase !== "lost") return state;
      return {
        ...state,
        replayIndex: 0,
        isPlaying: true,
      };
    }

    case "ADVANCE_CHAIN_REPLAY": {
      if (state.replayIndex === null) return state;
      const next = state.replayIndex + 1;
      if (next >= state.replaySequence.length) {
        return {
          ...state,
          replayIndex: null,
          isPlaying: false,
        };
      }
      return {
        ...state,
        replayIndex: next,
        isPlaying: true,
      };
    }

    case "STOP_CHAIN_REPLAY": {
      return {
        ...state,
        replayIndex: null,
        isPlaying: false,
      };
    }

    default: {
      return state;
    }
  }
}

function contentKey(text: string): string {
  return tokenizeWords(text)
    .filter((slot) => !slot.isArticle)
    .map((slot) => slot.normalized)
    .join(" ");
}

/** The attempt number of an earlier guess with the same words (case, punctuation and articles ignored), or null. */
export function findRepeatedGuess(history: GuessRecord[], guess: string): number | null {
  const key = contentKey(guess);
  if (!key) return null;
  const match = history.find((record) => contentKey(record.guessText) === key);
  return match ? match.attempt : null;
}

export function getVisibleSlots(
  state: GameState,
  puzzle: PuzzleDocument
): VisibleWordSlot[] {
  const revealed = new Set(state.revealedWordIndices);
  const done = state.phase === "won" || state.phase === "lost";
  return puzzle.words.map((slot: WordSlot) => {
    const show =
      done ||
      (!state.hardMode && revealed.has(slot.index)) ||
      (state.revealArticlesOnStart && !state.hardMode && slot.isArticle);
    return {
      index: slot.index,
      text: show ? slot.text : "",
      revealed: show,
      isArticle: slot.isArticle,
    };
  });
}

export function getCurrentReplayStep(state: GameState): ReplayStep | null {
  if (state.replayIndex === null) return null;
  return state.replaySequence[state.replayIndex] ?? null;
}
