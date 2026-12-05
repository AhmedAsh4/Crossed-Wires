import { ModalDialog } from "./ModalDialog";

// A plain link, not Ko-fi's widget: the widget loads a third-party script the CSP forbids
const SUPPORT_URL = "https://ko-fi.com/ahmedashraaff";

interface HowToPlayDialogProps {
  open: boolean;
  hardMode: boolean;
  hardModeLocked: boolean;
  onToggleHardMode: () => void;
  onClose: () => void;
}

export function HowToPlayDialog({
  open,
  hardMode,
  hardModeLocked,
  onToggleHardMode,
  onClose,
}: HowToPlayDialogProps) {
  return (
    <ModalDialog open={open} title="How to play" onClose={onClose}>
      <ol className="dialog-list">
        <li>Listen to the call. It starts out badly garbled.</li>
        <li>Say or type your guess, then edit the text before dialing it in.</li>
        <li>Each wrong guess plays a clearer line and reveals matching words in place.</li>
        <li>After guess 3, the sentence category appears. Reach 90% within 6 guesses.</li>
      </ol>

      <hr className="dialog-divider" />

      <div className="switch-row">
        <div>
          <div id="hard-mode-label" className="switch-label">
            Hard mode
          </div>
          <p className="switch-sub">
            {hardModeLocked
              ? "Locked until the next call."
              : "No word reveals or category hints."}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={hardMode}
          aria-labelledby="hard-mode-label"
          className="switch-btn"
          disabled={hardModeLocked}
          onClick={onToggleHardMode}
        >
          <span className="switch-track" aria-hidden="true">
            <span className="switch-thumb" />
          </span>
        </button>
      </div>

      <hr className="dialog-divider" />

      <div className="kbd-row" aria-label="Keyboard shortcuts">
        <span className="kbd-item">
          <kbd className="keycap">Space</kbd>
          <span>Play or pause</span>
        </span>
        <span className="kbd-item">
          <kbd className="keycap">R</kbd>
          <span>Replay round</span>
        </span>
      </div>

      <p className="dialog-foot">
        <a href="/privacy.html">Privacy</a>
        <a href={SUPPORT_URL} target="_blank" rel="noopener noreferrer">
          Support on Ko-fi
        </a>
      </p>
    </ModalDialog>
  );
}
