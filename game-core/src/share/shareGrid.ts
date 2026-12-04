import type { GameState, PuzzleDocument } from "../types.js";

export function scoreBandEmoji(pct: number, winThresholdPct = 90): string {
  if (pct >= winThresholdPct) return "🟩";
  if (pct >= 70) return "🟨";
  if (pct >= 40) return "🟧";
  if (pct > 0) return "🟥";
  return "⬛";
}

function buildBarRow(pct: number, winThresholdPct: number): string {
  const filled = Math.max(0, Math.min(5, Math.round(pct / 20)));
  const fillEmoji = scoreBandEmoji(pct, winThresholdPct);
  return `${fillEmoji.repeat(filled)}${"⬜".repeat(5 - filled)}`;
}

/**
 * Format a spoiler-free shareable result string.
 * Never includes the original sentence, category, or any guessed words.
 */
export function formatShareResult(
  state: GameState,
  puzzle: PuzzleDocument
): string {
  const scoreDisplay =
    state.phase === "won" ? `${state.attemptsUsed}/${state.maxGuesses}` : `X/${state.maxGuesses}`;
  const modeTag = state.hardMode ? "*" : "";
  const archiveTag = state.isArchive ? " (Archive)" : "";
  const header = `Crossed Wires #${puzzle.puzzleNumber} ${scoreDisplay}${modeTag}${archiveTag} · ${puzzle.date}`;

  const rows = state.history.map((record) => {
    const bar = buildBarRow(record.pct, state.winThresholdPct);
    const band = scoreBandEmoji(record.pct, state.winThresholdPct);
    return `R${String(record.round).padStart(2, "0")} ${bar} ${band} ${record.pct}%`;
  });

  return [header, ...rows].join("\n");
}
