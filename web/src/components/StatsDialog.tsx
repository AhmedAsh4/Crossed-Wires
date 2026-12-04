import type { PlayerStats } from "@crossed-wires/game-core";
import { ModalDialog } from "./ModalDialog";

interface StatsDialogProps {
  open: boolean;
  stats: PlayerStats;
  lastWinAttempts: number | null;
  onClose: () => void;
}

export function StatsDialog({
  open,
  stats,
  lastWinAttempts,
  onClose,
}: StatsDialogProps) {
  const winRate =
    stats.gamesPlayed > 0
      ? Math.round((stats.gamesWon / stats.gamesPlayed) * 100)
      : 0;

  const counts = ["1", "2", "3", "4", "5", "6"].map(
    (key) => stats.guessDistribution[key] ?? 0
  );
  const maxDist = Math.max(1, ...counts);

  return (
    <ModalDialog open={open} title="Your stats" onClose={onClose}>
      <div className="stats-grid">
        <div className="stat-cell">
          <span className="stat-value tabular">{stats.gamesPlayed}</span>
          <span className="stat-label">Played</span>
        </div>
        <div className="stat-cell">
          <span className="stat-value tabular">{winRate}%</span>
          <span className="stat-label">Win rate</span>
        </div>
        <div className="stat-cell">
          <span className="stat-value tabular">{stats.currentStreak}</span>
          <span className="stat-label">Streak</span>
        </div>
        <div className="stat-cell">
          <span className="stat-value tabular">{stats.maxStreak}</span>
          <span className="stat-label">Best</span>
        </div>
      </div>

      <hr className="dialog-divider" />

      <div className="dist-rows" aria-label="Guess distribution">
        {["1", "2", "3", "4", "5", "6"].map((bucket, idx) => {
          const count = counts[idx] ?? 0;
          const ratio = count > 0 ? Math.max(0.08, count / maxDist) : 0;
          const isHighlight = lastWinAttempts !== null && String(lastWinAttempts) === bucket;

          return (
            <div key={bucket} className="dist-row">
              <span className="dist-num tabular">{bucket}</span>
              <span className="dist-track" aria-hidden="true">
                <span
                  className={`dist-fill${isHighlight ? " is-highlight" : ""}`}
                  style={{ "--fill": String(ratio) } as React.CSSProperties}
                />
              </span>
              <span className="dist-count tabular">{count}</span>
            </div>
          );
        })}
      </div>
    </ModalDialog>
  );
}
