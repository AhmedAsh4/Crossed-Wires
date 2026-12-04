import { getVisibleSlots, type GameState, type PuzzleDocument } from "@crossed-wires/game-core";

interface WordSlotsProps {
  state: GameState;
  puzzle: PuzzleDocument;
}

export function WordSlots({ state, puzzle }: WordSlotsProps) {
  const slots = getVisibleSlots(state, puzzle);

  return (
    <div className="slots-row" aria-label="Word slots">
      {slots.map((slot) => {
        const cls = slot.revealed
          ? slot.isArticle && state.revealArticlesOnStart
            ? "word-slot is-article"
            : "word-slot is-revealed"
          : "word-slot";
        return (
          <span
            key={slot.index}
            className={cls}
            aria-label={slot.revealed ? slot.text : `Word ${slot.index + 1} blank`}
          >
            {slot.revealed ? slot.text : ""}
          </span>
        );
      })}

      {state.categoryUnlocked ? (
        <span className="category-chip" aria-label={`Category hint: ${puzzle.category}`}>
          {puzzle.category}
        </span>
      ) : null}
    </div>
  );
}
