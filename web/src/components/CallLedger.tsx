import type { GuessRecord } from "@crossed-wires/game-core";

interface CallLedgerProps {
  history: GuessRecord[];
}

// Earlier guesses stay typed on the slip during the call, each with its match score
export function CallLedger({ history }: CallLedgerProps) {
  if (history.length === 0) return null;

  return (
    <ol className="ledger" aria-label="Earlier guesses">
      {history.map((record) => (
        <li key={record.attempt} className="ledger-row">
          <span className="ledger-num tabular" aria-hidden="true">
            {record.attempt}
          </span>
          <span className="ledger-text">{record.guessText}</span>
          <span className="ledger-pct tabular" aria-label={`${record.pct}% match`}>
            {record.pct}%
          </span>
        </li>
      ))}
    </ol>
  );
}
