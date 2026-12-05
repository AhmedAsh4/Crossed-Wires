import type { PuzzleIndexEntry } from "@crossed-wires/game-core";
import { getArchiveEntryStatus } from "../hooks/useGameSession";
import { ModalDialog } from "./ModalDialog";

interface ArchiveDialogProps {
  open: boolean;
  dailyEntry: PuzzleIndexEntry;
  /** The newest call is an earlier day replayed because today has none: not labelled Today */
  dailyIsToday: boolean;
  archiveEntries: PuzzleIndexEntry[];
  activeDate: string;
  onSelectDate: (dateStr: string) => void;
  onClose: () => void;
}

export function ArchiveDialog({
  open,
  dailyEntry,
  dailyIsToday,
  archiveEntries,
  activeDate,
  onSelectDate,
  onClose,
}: ArchiveDialogProps) {
  const entries = [dailyEntry, ...archiveEntries];

  return (
    <ModalDialog open={open} title="Past calls" onClose={onClose}>
      <ul className="archive-list">
        {entries.map((entry) => {
          const isToday = dailyIsToday && entry.date === dailyEntry.date;
          const isSelected = entry.date === activeDate;
          const status = getArchiveEntryStatus(entry);

          return (
            <li key={entry.date} className="archive-item">
              <button
                type="button"
                className={`archive-row-btn${isSelected ? " is-selected" : ""}`}
                onClick={() => {
                  onSelectDate(entry.date);
                  onClose();
                }}
              >
                <span className="archive-meta">
                  <span className="archive-num tabular">#{entry.puzzleNumber}</span>
                  <span className="archive-date tabular">
                    {isToday ? `${entry.date} (Today)` : entry.date}
                  </span>
                </span>
                <span className={`archive-badge tabular${status.won ? " is-won" : ""}`}>
                  {status.label}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </ModalDialog>
  );
}
