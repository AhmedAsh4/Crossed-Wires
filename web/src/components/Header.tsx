import { BarChart3, Calendar, HelpCircle, Volume2, VolumeX } from "lucide-react";

interface HeaderProps {
  muted: boolean;
  onToggleMute: () => void;
  onOpenArchive: () => void;
  onOpenStats: () => void;
  onOpenHelp: () => void;
}

export function Header({
  muted,
  onToggleMute,
  onOpenArchive,
  onOpenStats,
  onOpenHelp,
}: HeaderProps) {
  return (
    <header className="app-header">
      <h1 className="wordmark">Crossed Wires</h1>

      <div className="header-actions">
        <button
          type="button"
          className={`icon-btn${muted ? " is-active" : ""}`}
          onClick={onToggleMute}
          aria-label={muted ? "Unmute sound" : "Mute sound"}
          aria-pressed={muted}
        >
          {muted ? (
            <VolumeX size={20} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Volume2 size={20} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onOpenArchive}
          aria-label="Past calls"
        >
          <Calendar size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onOpenStats}
          aria-label="Your stats"
        >
          <BarChart3 size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onOpenHelp}
          aria-label="How to play"
        >
          <HelpCircle size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
