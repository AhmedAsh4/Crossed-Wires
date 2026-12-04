import { useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2, Mic, Square } from "lucide-react";
import { normalizeToken, type VisibleWordSlot } from "@crossed-wires/game-core";
import type { MicState } from "../hooks/useGameSession";

interface GuessBarProps {
  slots: VisibleWordSlot[];
  category: string | null;
  value: string;
  isVoiceDraft: boolean;
  micSupported: boolean;
  micState: MicState;
  sttProgress: number | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onToggleMic: () => void;
}

type Blanks = Record<number, string>;

/**
 * Spreads words over the blanks from `fromIndex` on, in sentence order. A word that matches a
 * revealed word is consumed by it, so a whole sentence (typed, pasted or spoken) lands in place.
 * Words left over join the last blank filled. Returns the blanks and the last slot index filled.
 */
function fillBlanks(
  base: Blanks,
  slots: VisibleWordSlot[],
  fromIndex: number,
  text: string
): { blanks: Blanks; lastFilled: number | null } {
  const words = text.split(/\s+/).filter(Boolean);
  const blanks = { ...base };
  let lastFilled: number | null = null;
  let w = 0;
  for (const slot of slots) {
    if (slot.index < fromIndex || w >= words.length) continue;
    if (slot.revealed) {
      if (normalizeToken(words[w] ?? "") === normalizeToken(slot.text)) w += 1;
      continue;
    }
    blanks[slot.index] = words[w] ?? "";
    lastFilled = slot.index;
    w += 1;
  }
  if (w < words.length && lastFilled !== null) {
    blanks[lastFilled] = [blanks[lastFilled], ...words.slice(w)].join(" ");
  }
  return { blanks, lastFilled };
}

function composeGuess(slots: VisibleWordSlot[], blanks: Blanks): string {
  return slots
    .map((slot) => (slot.revealed ? slot.text : (blanks[slot.index] ?? "").trim()))
    .filter(Boolean)
    .join(" ");
}

// The call's sentence is the guess line: revealed words stay written in, the player fills the blanks
export function GuessBar({
  slots,
  category,
  value,
  isVoiceDraft,
  micSupported,
  micState,
  sttProgress,
  onChange,
  onSubmit,
  onToggleMic,
}: GuessBarProps) {
  const [blanks, setBlanks] = useState<Blanks>(() => fillBlanks({}, slots, 0, value).blanks);
  const inputRefs = useRef(new Map<number, HTMLInputElement>());
  const blankIndices = slots.filter((slot) => !slot.revealed).map((slot) => slot.index);

  // A spoken guess arrives as one transcript: lay it over the blanks
  useEffect(() => {
    if (isVoiceDraft && value) setBlanks(fillBlanks({}, slots, 0, value).blanks);
    // Only a new transcript should redistribute; slots are stable within an attempt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVoiceDraft, value]);

  const focusBlank = (slotIndex: number | undefined) => {
    if (slotIndex !== undefined) inputRefs.current.get(slotIndex)?.focus();
  };

  const updateBlanks = (next: Blanks) => {
    setBlanks(next);
    onChange(composeGuess(slots, next));
  };

  // The first slot of the run of revealed words written just before this blank
  const runStart = (slotIndex: number) => {
    let start = slotIndex;
    while (start > 0 && slots.find((slot) => slot.index === start - 1)?.revealed) start -= 1;
    return start;
  };

  const handleBlankChange = (slotIndex: number, raw: string) => {
    if (!/\s/.test(raw)) {
      updateBlanks({ ...blanks, [slotIndex]: raw });
      return;
    }
    // A space or pasted words move on to the next blanks. Words are laid from the revealed words
    // just before this blank, so writing the sentence in order skips over what is already written
    // ("my" typed before "cat" is taken by the written "My", not put in the cat blank).
    const { blanks: next, lastFilled } = fillBlanks(
      { ...blanks, [slotIndex]: "" },
      slots,
      runStart(slotIndex),
      raw
    );
    const after = blankIndices[blankIndices.indexOf(lastFilled ?? slotIndex) + 1];
    // On the last blank, keep the space so the next word typed does not run into this one
    if (after === undefined && lastFilled !== null && /\s$/.test(raw)) {
      next[lastFilled] = `${next[lastFilled]} `;
    }
    updateBlanks(next);
    focusBlank(after ?? lastFilled ?? slotIndex);
  };

  const handleBlankKeyDown = (slotIndex: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Backspace" && !event.currentTarget.value) {
      event.preventDefault();
      focusBlank(blankIndices[blankIndices.indexOf(slotIndex) - 1]);
    }
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  const hasGuess = Object.values(blanks).some((word) => word.trim());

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
    <form className="guess-form" onSubmit={handleFormSubmit} aria-label="Your guess">
      <div className="slots-row" role="group" aria-label="Word slots">
        {slots.map((slot) => {
          if (slot.revealed) {
            return (
              <span
                key={slot.index}
                className={`word-slot${slot.isArticle ? " is-article" : " is-revealed"}`}
              >
                {slot.text}
              </span>
            );
          }
          const word = blanks[slot.index] ?? "";
          return (
            <input
              key={slot.index}
              ref={(node) => {
                if (node) inputRefs.current.set(slot.index, node);
                else inputRefs.current.delete(slot.index);
              }}
              className="word-blank"
              type="text"
              value={word}
              aria-label={`Word ${slot.index + 1}`}
              style={{ width: `max(64px, ${word.length + 2}ch)` }}
              onChange={(event) => handleBlankChange(slot.index, event.target.value)}
              onKeyDown={(event) => handleBlankKeyDown(slot.index, event)}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="send"
            />
          );
        })}

        {category ? (
          <span className="category-chip" aria-label={`Category hint: ${category}`}>
            {category}
          </span>
        ) : null}
      </div>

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
      </button>

      <button type="submit" className="submit-btn" disabled={!hasGuess} aria-label="Dial it in">
        <ArrowRight size={20} strokeWidth={2} aria-hidden="true" />
      </button>
    </form>
  );
}
