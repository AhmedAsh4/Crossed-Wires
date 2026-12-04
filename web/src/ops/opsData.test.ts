import { describe, expect, it, vi } from "vitest";
import type { PuzzleDocument, PuzzleIndex } from "@crossed-wires/game-core";
import { botCurve, bufferHealth, fetchSummary, playerCurve, type StatsDay } from "./opsData";

const entry = (date: string, n: number) => ({
  date,
  puzzleNumber: n,
  puzzlePath: `puzzles/${date}/puzzle.json`,
});
const INDEX: PuzzleIndex = {
  updatedAtUtc: "2026-12-04T00:00:00Z",
  puzzles: [entry("2026-12-03", 1), entry("2026-12-04", 2), entry("2026-12-05", 3)],
};

describe("ops data", () => {
  it("counts the buffer runway and flags a missing day", () => {
    const healthy = bufferHealth(INDEX, new Date("2026-12-04T09:00:00Z"));
    expect(healthy).toMatchObject({ runwayDays: 2, hasToday: true, fallbackDate: null });
    const ready = healthy.slots.map((s) => s.ready);
    expect(ready).toEqual([true, true, false, false, false, false, false]);

    const gap = bufferHealth(INDEX, new Date("2026-12-07T09:00:00Z"));
    expect(gap).toMatchObject({ runwayDays: 0, hasToday: false, fallbackDate: "2026-12-05" });
  });

  it("averages the bot curve and builds the players' solved-by-round curve", () => {
    const doc = (curve: Record<string, number>) =>
      ({ reproducibility: { solverCurve: curve } }) as unknown as PuzzleDocument;
    const bot = botCurve([doc({ "10": 0, "5": 1 }), doc({ "10": 0.5, "5": 0.5 })]);
    expect(bot[10]).toBeCloseTo(0.25);
    expect(bot[5]).toBeCloseTo(0.75);
    expect(bot[7]).toBeNull();

    const day: StatsDay = {
      date: "2026-12-04",
      plays: 4,
      wins: 3,
      solveRate: 0.75,
      averageScoreByRound: {},
      guessDistribution: { "1": 1, "2": 0, "3": 2, "4": 0, "5": 0, "6": 0, lost: 1 },
    };
    const players = playerCurve(day);
    expect([players[10], players[9], players[8], players[5]]).toEqual([0.25, 0.25, 0.75, 0.75]);
  });

  it("treats a missing or failing stats service as no data", async () => {
    expect(await fetchSummary(null)).toBeNull();
    const down = vi.fn(async () => new Response("", { status: 503 }));
    expect(await fetchSummary("https://x.dev", 30, down)).toBeNull();
    const junk = vi.fn(async () => new Response(JSON.stringify({ hello: 1 })));
    expect(await fetchSummary("https://x.dev", 30, junk)).toBeNull();
  });
});
