import { useEffect, useState } from "react";
import { Check, ClipboardCopy, Coffee, Pause, Play, Share2 } from "lucide-react";
import {
  formatShareResult,
  type GameState,
  type PuzzleDocument,
} from "@crossed-wires/game-core";
import { SUPPORT_URL } from "../links";
import { CallLedger } from "./CallLedger";

const SECOND_MS = 1000;

function msUntilNextUtcDay(now: number): number {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return next.getTime() - now;
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / SECOND_MS));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

// Daily calls roll over at midnight UTC, the same clock that picks today's puzzle
function NextCallCountdown() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), SECOND_MS);
    return () => window.clearInterval(timer);
  }, []);
  const remaining = formatCountdown(msUntilNextUtcDay(now));
  return <span>Next call in {remaining}</span>;
}

interface ResultViewProps {
  state: GameState;
  puzzle: PuzzleDocument;
  isArchive: boolean;
  /** Unlisted blind-tuning preview: offers the creator-log line instead of a streak. */
  isPreview?: boolean;
  streak: number;
  onTogglePlay: () => void;
  onAnnounce: (message: string) => void;
}

export function ResultView({
  state,
  puzzle,
  isArchive,
  isPreview = false,
  streak,
  onTogglePlay,
  onAnnounce,
}: ResultViewProps) {
  const [copied, setCopied] = useState(false);
  const [lineCopied, setLineCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
    setLineCopied(false);
  }, [puzzle.id]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const outcomeTitle =
    state.phase === "won"
      ? `Line cleared in ${state.attemptsUsed} ${state.attemptsUsed === 1 ? "guess" : "guesses"}`
      : "The line went dead";

  const handleShare = async () => {
    const shareText = formatShareResult(state, puzzle);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(shareText);
      }
    } catch {
      // Clipboard may be restricted in non-HTTPS contexts
    }
    setCopied(true);
    onAnnounce("Result copied to clipboard");
  };

  // One line for `crossed-wires tune-log --entry`: scores only, never the guesses
  const handleCopyTuningLine = async () => {
    const line = JSON.stringify({
      date: puzzle.date,
      puzzleNumber: puzzle.puzzleNumber,
      attemptScores: state.history.map((h) => h.pct),
      won: state.phase === "won",
    });
    try {
      await navigator.clipboard?.writeText(line);
    } catch {
      // Clipboard may be restricted in non-HTTPS contexts
    }
    setLineCopied(true);
    onAnnounce("Tuning line copied to clipboard");
  };

  return (
    <>
      <h2 className="slip-head">{outcomeTitle}</h2>

      <div className="reveal-card">
        <button
          type="button"
          className="deck-play-btn"
          onClick={onTogglePlay}
          aria-label={state.isPlaying ? "Pause original sentence" : "Play original sentence"}
        >
          {state.isPlaying ? (
            <Pause size={20} strokeWidth={2} fill="currentColor" aria-hidden="true" />
          ) : (
            <Play size={20} strokeWidth={2} fill="currentColor" aria-hidden="true" />
          )}
        </button>
        <p className="reveal-sentence">{puzzle.originalSentence}</p>
      </div>

      <CallLedger
        history={state.history}
        label="Guess scores"
        winThresholdPct={state.winThresholdPct}
        original={puzzle.originalSentence}
      />

      {isPreview ? null : (
        <p className="next-call tabular">
          {isArchive ? null : <NextCallCountdown />}
          <span>Streak {streak}</span>
        </p>
      )}

      <div className="result-actions">
        <button type="button" className="stamp-btn" onClick={handleShare}>
          {copied ? (
            <Check size={18} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Share2 size={18} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{copied ? "Copied" : "Share result"}</span>
        </button>
        {isPreview ? (
          <button type="button" className="quiet-btn" onClick={handleCopyTuningLine}>
            <ClipboardCopy size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>{lineCopied ? "Tuning line copied" : "Copy tuning line"}</span>
          </button>
        ) : (
          <a className="quiet-btn" href={SUPPORT_URL} target="_blank" rel="noopener noreferrer">
            <Coffee size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>Support on Ko-fi</span>
          </a>
        )}
      </div>
    </>
  );
}
