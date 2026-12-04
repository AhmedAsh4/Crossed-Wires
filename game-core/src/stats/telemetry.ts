import type { AnonymousStatsPayload, GameState, InputMode, PuzzleDocument } from "../types.js";

function deriveInputMode(state: GameState): InputMode {
  const hasVoice = state.history.some((h) => h.inputSource === "voice");
  const hasTyped = state.history.some((h) => h.inputSource === "typed");
  if (hasVoice && hasTyped) return "mixed";
  if (hasVoice) return "voice";
  return "typed";
}

/**
 * Build an anonymous completion event.
 * Carries zero audio, zero raw guess text, zero names, and zero IP/account data.
 */
export function buildAnonymousResult(
  state: GameState,
  puzzle: PuzzleDocument,
  clientVersion = "0.1.0"
): AnonymousStatsPayload {
  if (state.phase !== "won" && state.phase !== "lost") {
    throw new Error("Cannot build telemetry payload before game completion");
  }
  return {
    puzzleDate: puzzle.date,
    puzzleNumber: puzzle.puzzleNumber,
    attemptsUsed: state.attemptsUsed,
    won: state.phase === "won",
    attemptScores: state.history.map((h) => h.pct),
    inputMode: deriveInputMode(state),
    hardMode: state.hardMode,
    isArchive: state.isArchive,
    clientVersion,
  };
}

/**
 * Keep Worker + D1 safely inside the free 100,000 requests/day ceiling by
 * sampling 1-in-10 completed games once daily traffic exceeds the threshold.
 */
export function shouldSampleTelemetry(
  estimatedDailyGames: number,
  dailyLimit = 100_000,
  rng: () => number = Math.random
): boolean {
  if (estimatedDailyGames < dailyLimit) return true;
  return rng() < 0.1;
}
