import type { GamePhase } from "@crossed-wires/game-core";

interface RotaryPhoneProps {
  phase: GamePhase;
  attemptsUsed: number;
  maxGuesses: number;
  dialSpinCount: number;
}

const DIAL_ANGLES = [-60, -20, 20, 60, 100, 140];

export function RotaryPhone({
  phase,
  attemptsUsed,
  maxGuesses,
  dialSpinCount,
}: RotaryPhoneProps) {
  const isRinging = phase === "ringing";
  const isCall = phase === "call";
  const isDone = phase === "won" || phase === "lost";
  const guessNum = Math.min(attemptsUsed + 1, maxGuesses);
  const dialLabel = isDone
    ? `${attemptsUsed} of ${maxGuesses} guesses used`
    : `Guess ${guessNum} of ${maxGuesses}`;

  return (
    <div className="phone-stage">
      <div className={`phone-chassis${isRinging ? " is-ringing" : ""}`}>
        {isRinging ? (
          <>
            <svg
              className="ring-arc ring-arc-left"
              width="28"
              height="56"
              viewBox="0 0 28 56"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M22 6a28 28 0 0 0 0 44" />
              <path d="M12 14a18 18 0 0 0 0 28" />
            </svg>
            <svg
              className="ring-arc ring-arc-right"
              width="28"
              height="56"
              viewBox="0 0 28 56"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6a28 28 0 0 1 0 44" />
              <path d="M16 14a18 18 0 0 1 0 28" />
            </svg>
          </>
        ) : null}

        <svg
          className="phone-cord"
          width="36"
          height="108"
          viewBox="0 0 36 108"
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M28 6 C 8 10, 8 24, 24 28 C 8 32, 8 46, 24 50 C 8 54, 8 68, 24 72 C 8 76, 8 92, 30 98" />
        </svg>

        <div className={`cradle-plungers${isCall ? " is-up" : ""}`} aria-hidden="true">
          <span className="cradle-plunger" />
          <span className="cradle-plunger" />
        </div>

        <div className={`phone-handset${isCall ? " is-lifted" : ""}`} aria-hidden="true">
          <div className="handset-bridge" />
          <div className="handset-cap handset-cap-left">
            <span className="handset-grill" />
          </div>
          <div className="handset-cap handset-cap-right">
            <span className="handset-grill" />
          </div>
        </div>

        <div className="phone-body">
          <div className="dial-plate" role="img" aria-label={dialLabel}>
            <div
              key={dialSpinCount}
              className={`dial-wheel${dialSpinCount > 0 ? " is-spinning" : ""}`}
            >
              {DIAL_ANGLES.map((angleDeg, idx) => {
                const holeNum = idx + 1;
                const rad = (angleDeg * Math.PI) / 180;
                const left = (70 + 50 * Math.cos(rad) - 15).toFixed(1);
                const top = (70 + 50 * Math.sin(rad) - 15).toFixed(1);
                const isUsed = holeNum <= attemptsUsed;
                const isCurrent = holeNum === attemptsUsed + 1 && !isDone;
                const stateClass = isUsed
                  ? " is-used"
                  : isCurrent
                    ? " is-current"
                    : "";

                return (
                  <span
                    key={holeNum}
                    className={`dial-hole tabular${stateClass}`}
                    style={{ left: `${left}px`, top: `${top}px` }}
                  >
                    {holeNum}
                  </span>
                );
              })}
            </div>

            <div className="dial-stop" aria-hidden="true" />

            <div className="dial-hub">
              <span className="dial-hub-num tabular">{guessNum}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
