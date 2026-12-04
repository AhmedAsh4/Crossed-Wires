import { Pause, Play, RotateCcw } from "lucide-react";

interface AudioDeckProps {
  currentRound: number;
  isPlaying: boolean;
  progress: number;
  onTogglePlay: () => void;
  onReplay: () => void;
  onSeek: (fraction: number) => void;
}

const BAR_HEIGHTS = [
  14, 22, 30, 18, 36, 26, 12, 28, 38, 20, 16, 34, 24, 12,
  30, 36, 18, 26, 14, 32, 22, 36, 16, 28, 20, 14, 30, 18,
];

export function AudioDeck({
  currentRound,
  isPlaying,
  progress,
  onTogglePlay,
  onReplay,
  onSeek,
}: AudioDeckProps) {
  const playLabel = isPlaying
    ? `Pause round ${currentRound}`
    : `Play round ${currentRound}`;

  const handleTrackClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    onSeek(Math.min(1, Math.max(0, ratio)));
  };

  const handleTrackKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onSeek(Math.max(0, progress - 0.1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onSeek(Math.min(0.99, progress + 0.1));
    }
  };

  return (
    <div className="audio-deck">
      <button
        type="button"
        className="deck-play-btn"
        onClick={onTogglePlay}
        aria-label={playLabel}
      >
        {isPlaying ? (
          <Pause size={20} strokeWidth={2} fill="currentColor" aria-hidden="true" />
        ) : (
          <Play size={20} strokeWidth={2} fill="currentColor" aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        className={`waveform-track${isPlaying ? " is-playing" : ""}`}
        onClick={handleTrackClick}
        onKeyDown={handleTrackKeyDown}
        aria-label={`Round ${currentRound} audio progress`}
      >
        {BAR_HEIGHTS.map((height, idx) => {
          const threshold = (idx + 1) / BAR_HEIGHTS.length;
          const played = progress > 0 && threshold <= progress + 0.02;
          const delay = `${((idx % 7) * 0.11).toFixed(2)}s`;
          return (
            <span
              key={idx}
              className={`wave-bar${played ? " is-played" : ""}`}
              style={
                {
                  "--bar-height": `${height}px`,
                  "--bar-delay": delay,
                } as React.CSSProperties
              }
            />
          );
        })}
      </button>

      <button
        type="button"
        className="deck-replay-btn"
        onClick={onReplay}
        aria-label={`Replay round ${currentRound}`}
      >
        <RotateCcw size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
