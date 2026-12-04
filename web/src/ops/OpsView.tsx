import { useEffect, useState } from "react";
import type { PuzzleDocument, PuzzleIndex } from "@crossed-wires/game-core";
import { fetchPuzzleIndex } from "../data/puzzleLoader";
import { statsApiBase } from "../data/telemetry";
import {
  botCurve,
  bufferHealth,
  fetchSummary,
  percent,
  playerCurve,
  ROUNDS,
  TARGET_SOLVE_RATE,
  BUFFER_TARGET_DAYS,
  type StatsSummary,
} from "./opsData";
import "../styles/ops.css";

const W = 320;
const H = 168;
const PAD = { top: 12, right: 12, bottom: 28, left: 40 };
const BOT_SAMPLE_DAYS = 14;

interface Point {
  label: string;
  value: number | null;
}

interface Series {
  name: string;
  className: string;
  points: Point[];
}

const x = (i: number, n: number): number =>
  PAD.left + (n <= 1 ? 0 : (i * (W - PAD.left - PAD.right)) / (n - 1));
const y = (v: number, max: number): number =>
  H - PAD.bottom - (max > 0 ? (v / max) * (H - PAD.top - PAD.bottom) : 0);

function Axes({ labels, max, asPercent }: { labels: string[]; max: number; asPercent: boolean }) {
  const ticks = [0, max / 2, max];
  const every = Math.max(1, Math.ceil(labels.length / 6));
  return (
    <g className="ops-axis">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={W - PAD.right} y1={y(t, max)} y2={y(t, max)} />
          <text x={PAD.left - 6} y={y(t, max) + 4} textAnchor="end">
            {asPercent ? `${Math.round(t * 100)}%` : Number.isInteger(t) ? t : t.toFixed(1)}
          </text>
        </g>
      ))}
      {labels.map((label, i) =>
        i % every === 0 ? (
          <text key={label} x={x(i, labels.length)} y={H - 8} textAnchor="middle">
            {label}
          </text>
        ) : null
      )}
    </g>
  );
}

function LineChart({ series, target }: { series: Series[]; target?: number }) {
  const labels = series[0]?.points.map((p) => p.label) ?? [];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ops-chart" aria-hidden="true">
      <Axes labels={labels} max={1} asPercent />
      {target !== undefined ? (
        <line
          className="ops-target"
          x1={PAD.left}
          x2={W - PAD.right}
          y1={y(target, 1)}
          y2={y(target, 1)}
        />
      ) : null}
      {series.map((s) => {
        const pts = s.points
          .map((p, i) => (p.value === null ? null : [x(i, labels.length), y(p.value, 1)]))
          .filter((p): p is number[] => p !== null);
        return (
          <g key={s.name} className={s.className}>
            <polyline points={pts.map((p) => p.join(",")).join(" ")} />
            {pts.map(([cx, cy]) => (
              <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={3} />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

function BarChart({ points }: { points: Point[] }) {
  const max = Math.max(1, ...points.map((p) => p.value ?? 0));
  const slot = (W - PAD.left - PAD.right) / Math.max(1, points.length);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ops-chart" aria-hidden="true">
      <Axes labels={[]} max={max} asPercent={false} />
      {points.map((p, i) => {
        const top = y(p.value ?? 0, max);
        return (
          <rect
            key={p.label}
            className="ops-bar"
            x={PAD.left + i * slot + slot * 0.2}
            y={top}
            width={slot * 0.6}
            height={H - PAD.bottom - top}
          />
        );
      })}
    </svg>
  );
}

interface DataTableProps {
  caption: string;
  head: string[];
  rows: string[][];
}

/** The figures as a table, for screen readers and for reading exact values. */
function DataTable({ caption, head, rows }: DataTableProps) {
  // Wrapped: a table sizes to its content and ignores the 1px sr-only box
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]}>
              {r.map((cell, i) => (
                <td key={`${r[0]}-${i}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

async function loadRecentPuzzles(index: PuzzleIndex, today: string): Promise<PuzzleDocument[]> {
  const base = import.meta.env.BASE_URL.endsWith("/") ? import.meta.env.BASE_URL : "/";
  const recent = index.puzzles.filter((p) => p.date <= today).slice(-BOT_SAMPLE_DAYS);
  const docs = await Promise.all(
    recent.map(async (entry) => {
      try {
        const res = await fetch(`${base}${entry.puzzlePath.replace(/^\/+/, "")}`);
        return res.ok ? ((await res.json()) as PuzzleDocument) : null;
      } catch {
        return null;
      }
    })
  );
  return docs.filter((d): d is PuzzleDocument => d !== null);
}

const shortDate = (iso: string): string => iso.slice(5);

export default function OpsView() {
  const [index, setIndex] = useState<PuzzleIndex | null>(null);
  const [puzzles, setPuzzles] = useState<PuzzleDocument[]>([]);
  const [summary, setSummary] = useState<StatsSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const statsBase = statsApiBase();

  useEffect(() => {
    document.title = "Crossed Wires · switchboard log";
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.appendChild(meta);
    let live = true;
    fetchPuzzleIndex()
      .then(async (idx) => {
        if (!live) return;
        setIndex(idx);
        const docs = await loadRecentPuzzles(idx, bufferHealth(idx).today);
        if (live) setPuzzles(docs);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    void fetchSummary(statsBase).then((s) => {
      if (live) setSummary(s);
    });
    return () => {
      live = false;
      meta.remove();
    };
  }, [statsBase]);

  const buffer = index ? bufferHealth(index) : null;
  const bot = botCurve(puzzles);
  const players = summary ? playerCurve(summary.overall) : null;
  const days = summary?.days ?? [];
  const solveSeries: Series = {
    name: "Players",
    className: "ops-series-players",
    points: days.map((d) => ({ label: shortDate(d.date), value: d.solveRate })),
  };
  const roundSeries: Series[] = [
    {
      name: "Players",
      className: "ops-series-players",
      points: ROUNDS.map((r) => ({ label: `R${r}`, value: players?.[r] ?? null })),
    },
    {
      name: "Bot",
      className: "ops-series-bot",
      points: ROUNDS.map((r) => ({ label: `R${r}`, value: bot[r] ?? null })),
    },
  ];
  const roundRows = ROUNDS.map((r) => [
    `Round ${r}`,
    percent(players?.[r] ?? null),
    percent(bot[r] ?? null),
  ]);

  let statsNote: string | null = null;
  if (statsBase === null) statsNote = "Stats are off for this build: VITE_STATS_API_URL is unset.";
  else if (summary === null) statsNote = "The stats service has not answered yet.";

  return (
    <div className="ops">
      <main className="ops-page">
        <header className="ops-head">
          <h1>Switchboard log</h1>
          <p className="tabular">
            {buffer ? `UTC ${buffer.today}` : "Reading the ledger"}
            {summary ? ` · ${summary.totalPlays} plays, ${summary.archivePlays} archive` : ""}
          </p>
        </header>

        {failed ? <p className="ops-alert">The puzzle index did not load.</p> : null}
        {buffer && !buffer.hasToday ? (
          <p className="ops-alert" role="alert">
            Repeat in play: no puzzle for today, so players are replaying the call from{" "}
            {buffer.fallbackDate ?? "no earlier day"} under archive rules.
          </p>
        ) : null}
        {statsNote ? <p className="ops-note">{statsNote}</p> : null}

        <div className="ops-grid">
          <section className="ops-card" aria-labelledby="ops-solve">
            <h2 id="ops-solve">Solve rate by day</h2>
            <p className="ops-key">
              <span className="key-players">players</span>
              <span className="key-target">{percent(TARGET_SOLVE_RATE)} target</span>
            </p>
            <LineChart series={[solveSeries]} target={TARGET_SOLVE_RATE} />
            <DataTable
              caption="Daily solve rate"
              head={["Date", "Solve rate", "Plays"]}
              rows={days.map((d) => [d.date, percent(d.solveRate), String(d.plays)])}
            />
          </section>

          <section className="ops-card" aria-labelledby="ops-rounds">
            <h2 id="ops-rounds">Solved by round</h2>
            <p className="ops-key">
              <span className="key-players">players</span>
              <span className="key-bot">bot, last {puzzles.length} puzzles</span>
            </p>
            <LineChart series={roundSeries} />
            <DataTable
              caption="Share solved by round, players and bot"
              head={["Round", "Players", "Bot"]}
              rows={roundRows}
            />
          </section>

          <section className="ops-card" aria-labelledby="ops-plays">
            <h2 id="ops-plays">Plays by day</h2>
            <BarChart points={days.map((d) => ({ label: d.date, value: d.plays }))} />
            <DataTable
              caption="Daily plays"
              head={["Date", "Plays"]}
              rows={days.map((d) => [d.date, String(d.plays)])}
            />
          </section>

          <section className="ops-card" aria-labelledby="ops-buffer">
            <h2 id="ops-buffer">Puzzle buffer</h2>
            {buffer ? (
              <>
                <p className="tabular">
                  {buffer.runwayDays} of {BUFFER_TARGET_DAYS} days ready
                  {buffer.latestDate ? `, last ${buffer.latestDate}` : ""}
                </p>
                <ol className="ops-slots">
                  {buffer.slots.map((s) => (
                    <li key={s.date} className={s.ready ? "is-ready" : "is-empty"}>
                      <span className="tabular">{shortDate(s.date)}</span>
                      <span>{s.ready ? "ready" : "empty"}</span>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <p>Reading the index</p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
