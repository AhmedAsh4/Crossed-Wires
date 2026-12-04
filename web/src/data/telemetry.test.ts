import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInitialState,
  gameReducer,
  type GameState,
  type PuzzleDocument,
} from "@crossed-wires/game-core";
import { sendCompletion, statsApiBase } from "./telemetry";

const PUZZLE = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../public/puzzles/2026-12-04/puzzle.json"), "utf8")
) as PuzzleDocument;
const ENDPOINT = "https://stats.example.workers.dev";

function finishedGame(options: { isArchive?: boolean; hardMode?: boolean } = {}): GameState {
  let state = createInitialState(PUZZLE, options);
  state = gameReducer(state, { type: "START_CALL" }, PUZZLE);
  state = gameReducer(state, { type: "PICK_UP" }, PUZZLE);
  state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "a dog ate lunch" }, PUZZLE);
  state = gameReducer(state, { type: "SUBMIT_GUESS" }, PUZZLE);
  // A repeat is refused by the reducer and never becomes an attempt
  state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: "a dog ate lunch" }, PUZZLE);
  state = gameReducer(state, { type: "SUBMIT_GUESS" }, PUZZLE);
  state = gameReducer(state, { type: "SET_DRAFT_GUESS", text: PUZZLE.originalSentence }, PUZZLE);
  return gameReducer(state, { type: "SUBMIT_GUESS" }, PUZZLE);
}

function okFetch() {
  return vi.fn(async () => new Response(JSON.stringify({ status: "accepted", dailyEvents: 5 })));
}

describe("anonymous completion stats", () => {
  beforeEach(() => window.localStorage.clear());

  it("is off when no stats endpoint is configured", () => {
    expect(statsApiBase()).toBeNull();
    const fetchImpl = okFetch();
    expect(sendCompletion(finishedGame(), PUZZLE, { fetchImpl })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("posts the schema payload once, fire-and-forget, with keepalive and no credentials", () => {
    const fetchImpl = okFetch();
    const state = finishedGame({ hardMode: true, isArchive: true });
    expect(state.phase).toBe("won");
    expect(sendCompletion(state, PUZZLE, { endpoint: `${ENDPOINT}/`, fetchImpl })).toBe(true);
    expect(sendCompletion(state, PUZZLE, { endpoint: ENDPOINT, fetchImpl })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ENDPOINT}/api/stats`);
    expect(init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit" });
    expect((init.headers as Record<string, string>)["Content-Type"]).toContain("text/plain");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(
      [
        "attemptScores",
        "attemptsUsed",
        "clientVersion",
        "hardMode",
        "inputMode",
        "isArchive",
        "puzzleDate",
        "puzzleNumber",
        "won",
      ].sort()
    );
    expect(body).toMatchObject({
      attemptsUsed: 2,
      inputMode: "typed",
      hardMode: true,
      isArchive: true,
    });
    expect(body.attemptScores).toHaveLength(2);
    expect(JSON.stringify(body)).not.toContain("dog");
  });

  it("stays silent on network errors, 429 and 5xx", async () => {
    const failures = [
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
      vi.fn(async () => new Response("", { status: 429 })),
      vi.fn(async () => new Response("", { status: 503 })),
      vi.fn(() => {
        throw new Error("sync failure");
      }),
    ];
    for (const fetchImpl of failures) {
      window.localStorage.clear();
      expect(() =>
        sendCompletion(finishedGame(), PUZZLE, { endpoint: ENDPOINT, fetchImpl })
      ).not.toThrow();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("samples 1 in 10 once the server reports a heavy day", () => {
    window.localStorage.setItem(
      "cw:stats-load",
      JSON.stringify({ day: "2026-12-04", events: 150_000 })
    );
    const fetchImpl = okFetch();
    const now = new Date("2026-12-04T10:00:00Z");
    const opts = { endpoint: ENDPOINT, fetchImpl, now, rng: () => 0.5 };
    expect(sendCompletion(finishedGame(), PUZZLE, opts)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never sends an unfinished game", () => {
    const fetchImpl = okFetch();
    const state = createInitialState(PUZZLE);
    expect(sendCompletion(state, PUZZLE, { endpoint: ENDPOINT, fetchImpl })).toBe(false);
  });
});
