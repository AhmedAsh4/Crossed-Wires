import { useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { normalizeToken, type VisibleWordSlot } from "@crossed-wires/game-core";

interface GuessBarProps {
  slots: VisibleWordSlot[];
  category: string | null;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}

type Blanks = Record<number, string>;

// Longer than any word a sentence holds, short enough that a blank never outgrows a phone
const MAX_BLANK_CHARS = 40;
// Room to paste a whole sentence into one blank and have it spread over the rest
const MAX_PASTE_CHARS = 300;

/**
 * Spreads words over the blanks from `fromIndex` on, in sentence order. A word that matches a
 * revealed word is consumed by it, so a whole sentence (typed or pasted) lands in place.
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
  onChange,
  onSubmit,
}: GuessBarProps) {
  const [blanks, setBlanks] = useState<Blanks>(() => fillBlanks({}, slots, 0, value).blanks);
  const inputRefs = useRef(new Map<number, HTMLInputElement>());
  const blankIndices = slots.filter((slot) => !slot.revealed).map((slot) => slot.index);

  const focusBlank = (slotIndex: number | undefined) => {
    if (slotIndex !== undefined) inputRefs.current.get(slotIndex)?.focus();
  };

  const updateBlanks = (next: Blanks) => {
    const capped = Object.fromEntries(
      Object.entries(next).map(([index, word]) => [index, word.slice(0, MAX_BLANK_CHARS)])
    );
    setBlanks(capped);
    onChange(composeGuess(slots, capped));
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
              maxLength={MAX_PASTE_CHARS}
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

      <button type="submit" className="submit-btn" disabled={!hasGuess} aria-label="Dial it in">
        <ArrowRight size={20} strokeWidth={2} aria-hidden="true" />
      </button>
    </form>
  );
}
