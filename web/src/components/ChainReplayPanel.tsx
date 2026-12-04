import { useEffect, useRef } from "react";
import { Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import {
  getCurrentReplayStep,
  type GameState,
  type PuzzleDocument,
  type ReplayStep,
} from "@crossed-wires/game-core";

interface ChainReplayPanelProps {
  state: GameState;
  puzzle: PuzzleDocument;
  onTogglePlay: () => void;
  onAdvance: () => void;
  onJumpToStep: (index: number) => void;
  onClose: () => void;
}

function getCaptionForStep(step: ReplayStep, puzzle: PuzzleDocument): string {
  if (step === "clean") return puzzle.originalSentence;
  return puzzle.rounds.find((r) => r.round === step)?.transcript ?? "";
}

function getStepTitle(step: ReplayStep): string {
  return step === "clean" ? "Clean original" : `Round ${step}`;
}

export function ChainReplayPanel({
  state,
  puzzle,
  onTogglePlay,
  onAdvance,
  onJumpToStep,
  onClose,
}: ChainReplayPanelProps) {
  const currentIndex = state.replayIndex ?? 0;
  const activeStep: ReplayStep = getCurrentReplayStep(state) ?? "clean";
  const caption = getCaptionForStep(activeStep, puzzle);
  const panelRef = useRef<HTMLElement | null>(null);

  // The panel opens at the foot of the slip; bring it into view
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof panel.scrollIntoView !== "function") return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    panel.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, []);

  return (
    <section ref={panelRef} className="chain-panel" aria-label="Full chain replay">
      <div className="chain-header">
        <p className="chain-step-label tabular">{getStepTitle(activeStep)}</p>
        <div className="chain-controls">
          <button
            type="button"
            className="icon-btn"
            onClick={() => onJumpToStep(Math.max(0, currentIndex - 1))}
            disabled={currentIndex === 0}
            aria-label="Previous chain step"
          >
            <SkipBack size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onTogglePlay}
            aria-label={state.isPlaying ? "Pause chain" : "Play chain"}
          >
            {state.isPlaying ? (
              <Pause size={18} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Play size={18} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onAdvance}
            aria-label="Next chain step"
          >
            <SkipForward size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close chain replay"
          >
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="chain-caption" aria-live="polite">
        {caption}
      </p>

      <div className="chain-rail" role="group" aria-label="Chain rounds">
        {state.replaySequence.map((step, idx) => {
          const isCurrent = idx === currentIndex && state.replayIndex !== null;
          return (
            <button
              key={String(step)}
              type="button"
              className={`chain-pill tabular${isCurrent ? " is-active" : ""}`}
              onClick={() => onJumpToStep(idx)}
              aria-current={isCurrent ? "step" : undefined}
              aria-label={getStepTitle(step)}
            >
              {step === "clean" ? "Clean" : String(step)}
            </button>
          );
        })}
      </div>
    </section>
  );
}
