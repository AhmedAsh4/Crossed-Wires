import { useEffect, useState } from "react";
import { Check, Pause, Play, Share2, Volume2 } from "lucide-react";
import {
  formatShareResult,
  type GameState,
  type PuzzleDocument,
} from "@crossed-wires/game-core";
import { ChainReplayPanel } from "./ChainReplayPanel";

interface ResultViewProps {
  state: GameState;
  puzzle: PuzzleDocument;
  onTogglePlay: () => void;
  onStartChainReplay: () => void;
  onStopChainReplay: () => void;
  onAdvanceChainReplay: () => void;
  onJumpToReplayStep: (index: number) => void;
  onAnnounce: (message: string) => void;
}

export function ResultView({
  state,
  puzzle,
  onTogglePlay,
  onStartChainReplay,
  onStopChainReplay,
  onAdvanceChainReplay,
  onJumpToReplayStep,
  onAnnounce,
}: ResultViewProps) {
  const [copied, setCopied] = useState(false);
  const [chainOpen, setChainOpen] = useState(false);

  useEffect(() => {
    setChainOpen(false);
    setCopied(false);
  }, [puzzle.id]);

  useEffect(() => {
    if (state.replayIndex !== null && state.replayIndex > 0) {
      setChainOpen(true);
    }
  }, [state.replayIndex]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const outcomeTitle =
    state.phase === "won"
      ? `Line cleared in ${state.attemptsUsed} ${state.attemptsUsed === 1 ? "guess" : "guesses"}`
      : "The line went dead";

  const totalContentWords = Math.max(
    1,
    puzzle.words.filter((word) => !word.isArticle).length
  );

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

  const handleHearChain = () => {
    setChainOpen(true);
    onStartChainReplay();
  };

  const handlePlayClean = () => {
    if (state.replayIndex !== null && state.replayIndex > 0) {
      onJumpToReplayStep(0);
      return;
    }
    onTogglePlay();
  };

  const isCleanPlaying =
    state.isPlaying && (state.replayIndex === null || state.replayIndex === 0);

  return (
    <>
      <div className="result-head-row">
        <h2 className="slip-head">{outcomeTitle}</h2>
        <span
          className={`result-stamp${state.phase === "won" ? " is-won" : ""}`}
          aria-hidden="true"
        >
          {state.phase === "won" ? "Cleared" : "Dead line"}
        </span>
      </div>

      <div className="reveal-card">
        <button
          type="button"
          className="deck-play-btn"
          onClick={handlePlayClean}
          aria-label={isCleanPlaying ? "Pause original sentence" : "Play original sentence"}
        >
          {isCleanPlaying ? (
            <Pause size={20} strokeWidth={2} fill="currentColor" aria-hidden="true" />
          ) : (
            <Play size={20} strokeWidth={2} fill="currentColor" aria-hidden="true" />
          )}
        </button>
        <p className="reveal-sentence">{puzzle.originalSentence}</p>
      </div>

      <section className="call-log" aria-label="Guess scores">
        <div className="call-log-head">
          <span>Attempt</span>
          <span>Word match ({state.winThresholdPct}% wins)</span>
          <span className="call-log-head-score">Score</span>
        </div>

        <div className="call-log-rows">
          {state.history.map((record) => {
            const isWin = record.pct >= state.winThresholdPct;
            const matchedCount = record.matchedIndices.length;

            return (
              <div key={record.attempt} className="call-log-row">
                <div className="call-log-attempt">
                  <span className="attempt-try tabular">Try {record.attempt}</span>
                  <span className="attempt-round tabular">Round {record.round}</span>
                </div>

                <div className="call-log-middle">
                  <p className="attempt-guess-text">
                    {"\u201C"}
                    {record.guessText}
                    {"\u201D"}
                  </p>
                  <span className="score-track" aria-hidden="true">
                    <span
                      className={`score-fill${isWin ? " is-win" : ""}`}
                      style={{ "--fill": String(record.pct / 100) } as React.CSSProperties}
                    />
                    <span className="score-threshold-mark" />
                  </span>
                </div>

                <div className="call-log-score">
                  <span className="score-pct">{record.pct}%</span>
                  <span className="score-words">
                    {matchedCount}/{totalContentWords} words
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {chainOpen ? (
        <ChainReplayPanel
          state={state}
          puzzle={puzzle}
          onTogglePlay={onTogglePlay}
          onAdvance={onAdvanceChainReplay}
          onJumpToStep={onJumpToReplayStep}
          onClose={() => {
            setChainOpen(false);
            onStopChainReplay();
          }}
        />
      ) : null}

      <div className="result-actions">
        <button type="button" className="stamp-btn" onClick={handleShare}>
          {copied ? (
            <Check size={18} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Share2 size={18} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{copied ? "Copied" : "Share result"}</span>
        </button>

        <button type="button" className="quiet-btn" onClick={handleHearChain}>
          <Volume2 size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>Hear the whole chain</span>
        </button>
      </div>
    </>
  );
}
