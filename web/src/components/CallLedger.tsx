import { Fragment } from "react";
import { scoreGuess, tokenizeWords, type GuessRecord } from "@crossed-wires/game-core";

interface CallLedgerProps {
  history: GuessRecord[];
  label?: string;
  // Guesses at or above this score are kept, the rest are struck out
  winThresholdPct?: number;
  // When given, words that counted against this sentence are left unstruck (left out in hard mode)
  original?: string;
  // The earlier attempt the player just tried to submit again
  repeatAttempt?: number | null;
}

// hit: the first time a word of the order was got right, underlined
// plain: an article, or a word already got right in an earlier line, left as written
type WordMark = "hit" | "plain";

// Walks the page top to bottom so each word of the order is underlined only where it was first found
function markWords(history: GuessRecord[], original?: string): Map<number, Map<number, WordMark>> {
  const marks = new Map<number, Map<number, WordMark>>();
  if (!original) return marks;
  const found = new Set<number>();
  for (const record of history) {
    const row = new Map<number, WordMark>();
    for (const word of tokenizeWords(record.guessText)) {
      if (word.isArticle) row.set(word.index, "plain");
    }
    for (const match of scoreGuess(original, record.guessText).matches) {
      const mark: WordMark = found.has(match.originalIndex) ? "plain" : "hit";
      found.add(match.originalIndex);
      for (let i = 0; i < match.guessSpan; i += 1) row.set(match.guessIndex + i, mark);
    }
    marks.set(record.attempt, row);
  }
  return marks;
}

function GuessWords({ guess, marks }: { guess: string; marks?: Map<number, WordMark> }) {
  return (
    <span className="ledger-text">
      {tokenizeWords(guess).map((word) => {
        const mark = marks?.get(word.index);
        return (
          <Fragment key={word.index}>
            {word.index > 0 ? " " : null}
            <span className={`ledger-word${mark ? ` is-${mark}` : ""}`}>{word.text}</span>
          </Fragment>
        );
      })}
    </span>
  );
}

// Each guess is written on its own ruled line of the order pad, with its score in red pen
export function CallLedger({
  history,
  label = "Earlier guesses",
  winThresholdPct,
  original,
  repeatAttempt = null,
}: CallLedgerProps) {
  if (history.length === 0) return null;
  const marks = markWords(history, original);

  return (
    <ol className="ledger" aria-label={label}>
      {history.map((record) => {
        const isWin = winThresholdPct !== undefined && record.pct >= winThresholdPct;
        const isRepeat = record.attempt === repeatAttempt;
        return (
          <li
            key={`${record.attempt}-${isRepeat ? "repeat" : "row"}`}
            className={`ledger-row${isWin ? " is-win" : ""}${isRepeat ? " is-repeat" : ""}`}
          >
            <span className="ledger-num tabular" aria-hidden="true">
              {record.attempt}
            </span>
            <GuessWords guess={record.guessText} marks={marks.get(record.attempt)} />
            <span className="ledger-pct tabular" aria-label={`${record.pct}% match`}>
              {record.pct}%
            </span>
          </li>
        );
      })}
    </ol>
  );
}
