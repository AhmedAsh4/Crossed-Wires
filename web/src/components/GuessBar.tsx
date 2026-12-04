import { ArrowRight, Loader2, Mic, Square } from "lucide-react";
import type { MicState } from "../hooks/useGameSession";

interface GuessBarProps {
  value: string;
  micSupported: boolean;
  micState: MicState;
  sttProgress: number | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onToggleMic: () => void;
}

export function GuessBar({
  value,
  micSupported,
  micState,
  sttProgress,
  onChange,
  onSubmit,
  onToggleMic,
}: GuessBarProps) {
  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  const micLabel =
    micState === "recording"
      ? "Stop recording"
      : micState === "transcribing"
        ? "Transcribing speech"
        : !micSupported
          ? "Microphone unavailable"
          : sttProgress !== null && sttProgress < 100
            ? `Say your guess (voice ready ${sttProgress}%)`
            : "Say your guess";

  const isRecording = micState === "recording";
  const isTranscribing = micState === "transcribing";

  return (
    <form className="guess-form" onSubmit={handleFormSubmit}>
      <button
        type="button"
        className={`mic-btn${isRecording ? " is-recording" : ""}`}
        onClick={onToggleMic}
        disabled={!micSupported || isTranscribing}
        aria-label={micLabel}
        aria-pressed={isRecording}
      >
        {isTranscribing ? (
          <Loader2 size={20} strokeWidth={2} className="spin-icon" aria-hidden="true" />
        ) : isRecording ? (
          <Square size={18} strokeWidth={2} fill="currentColor" aria-hidden="true" />
        ) : (
          <Mic size={20} strokeWidth={1.75} aria-hidden="true" />
        )}

        {sttProgress !== null && sttProgress < 100 && !isRecording && !isTranscribing ? (
          <span className="mic-progress-pct" aria-hidden="true">
            {sttProgress}%
          </span>
        ) : null}
      </button>

      <label htmlFor="guess-input" className="sr-only">
        Your guess
      </label>
      <input
        id="guess-input"
        className="guess-input"
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Type what you heard"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="send"
      />

      <button
        type="submit"
        className="submit-btn"
        disabled={!value.trim()}
        aria-label="Dial it in"
      >
        <ArrowRight size={20} strokeWidth={2} aria-hidden="true" />
      </button>
    </form>
  );
}
