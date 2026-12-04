import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MockSttAdapter,
  createInitialState,
  formatShareResult,
  gameReducer,
  type PuzzleDocument,
  type PuzzleIndex,
} from "@crossed-wires/game-core";
import App from "../App";
import { trimSilence } from "../audio/micCapture";

const PUBLIC_PUZZLES_DIR = path.resolve(__dirname, "../../public/puzzles");
const INDEX_JSON = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_PUZZLES_DIR, "index.json"), "utf8")
) as PuzzleIndex;
const PUZZLE_2026_12_04 = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_PUZZLES_DIR, "2026-12-04/puzzle.json"), "utf8")
) as PuzzleDocument;
const PUZZLE_2026_12_03 = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_PUZZLES_DIR, "2026-12-03/puzzle.json"), "utf8")
) as PuzzleDocument;

function installFixtureFetch() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("puzzles/index.json")) {
      return new Response(JSON.stringify(INDEX_JSON), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("puzzles/2026-12-04/puzzle.json")) {
      return new Response(JSON.stringify(PUZZLE_2026_12_04), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("puzzles/2026-12-03/puzzle.json")) {
      return new Response(JSON.stringify(PUZZLE_2026_12_03), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("", { status: 404 });
  });
}

describe("trimSilence helper", () => {
  it("strips leading and trailing silence while preserving speech margin", () => {
    const sr = 16000;
    const samples = new Float32Array(sr * 3);
    // Insert speech burst between 1.0s and 1.5s
    for (let i = sr; i < Math.floor(sr * 1.5); i += 1) {
      samples[i] = 0.25;
    }
    const trimmed = trimSilence(samples, sr);
    expect(trimmed.length).toBeLessThan(sr * 1.2);
    expect(trimmed.length).toBeGreaterThan(sr * 0.5);
  });

  it("caps pure silence to 0.5 seconds", () => {
    const samples = new Float32Array(16000 * 2);
    expect(trimSilence(samples, 16000).length).toBe(8000);
  });
});

describe("Crossed Wires UI", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.history.replaceState({}, "", "/?date=2026-12-04");
    vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    installFixtureFetch();
  });

  it("keeps audio silent on idle screen before Start is tapped", async () => {
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Someone's calling. The line is terrible." })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start today's call" })).toBeInTheDocument();
    expect(window.HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("plays daily call end-to-end with typed guesses, explains Call Log clearly, and shares spoiler-free result", async () => {
    const user = userEvent.setup();
    render(<App />);

    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    expect(screen.getByRole("button", { name: "Pick up" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Pick up handset" }));
    expect(screen.getByRole("button", { name: "Pause round 10" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 1 of 6" })).toBeInTheDocument();

    const slotsGroup = screen.getByLabelText("Word slots");
    expect(within(slotsGroup).getAllByLabelText(/Word \d+ blank/)).toHaveLength(6);

    const input = screen.getByRole("textbox", { name: "Your guess" });

    await user.type(input, "my hat{enter}");
    expect(within(slotsGroup).getByText("My")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 2 of 6" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Category hint: Animals")).not.toBeInTheDocument();

    await user.type(input, "cat{enter}");
    expect(within(slotsGroup).getByText("cat")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 3 of 6" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Category hint: Animals")).not.toBeInTheDocument();

    await user.type(input, "stole{enter}");
    expect(within(slotsGroup).getByText("stole")).toBeInTheDocument();
    expect(screen.getByLabelText("Category hint: Animals")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 4 of 6" })).toBeInTheDocument();

    await user.type(input, "my cat stole the neighbour's sandwich{enter}");
    expect(
      await screen.findByRole("heading", { name: "Line cleared in 4 guesses" })
    ).toBeInTheDocument();
    expect(screen.getByText("My cat stole the neighbour's sandwich.")).toBeInTheDocument();

    const callLog = screen.getByLabelText("Guess scores");
    expect(within(callLog).getByText("Word match (90% wins)")).toBeInTheDocument();
    expect(within(callLog).getByText("Try 1")).toBeInTheDocument();
    expect(within(callLog).getByText("Round 10")).toBeInTheDocument();
    expect(within(callLog).getByText("\u201Cmy hat\u201D")).toBeInTheDocument();
    expect(within(callLog).getAllByText("1/5 words").length).toBeGreaterThanOrEqual(1);
    expect(within(callLog).getByText("Try 4")).toBeInTheDocument();
    expect(within(callLog).getByText("Round 7")).toBeInTheDocument();
    expect(within(callLog).getByText("5/5 words")).toBeInTheDocument();
    expect(within(callLog).getByText("100%")).toBeInTheDocument();

    let expectedState = createInitialState(PUZZLE_2026_12_04);
    expectedState = gameReducer(expectedState, { type: "START_CALL" }, PUZZLE_2026_12_04);
    expectedState = gameReducer(expectedState, { type: "PICK_UP" }, PUZZLE_2026_12_04);
    for (const g of ["my hat", "cat", "stole", "my cat stole the neighbour's sandwich"]) {
      expectedState = gameReducer(
        expectedState,
        { type: "SET_DRAFT_GUESS", text: g },
        PUZZLE_2026_12_04
      );
      expectedState = gameReducer(expectedState, { type: "SUBMIT_GUESS" }, PUZZLE_2026_12_04);
    }
    const expectedShare = formatShareResult(expectedState, PUZZLE_2026_12_04);

    await user.click(screen.getByRole("button", { name: "Share result" }));
    expect(writeTextSpy).toHaveBeenCalledWith(expectedShare);
    expect(expectedShare).not.toMatch(/sandwich|neighbour|cat|Animals/i);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    // Long typed flow; a cold first run spends most of 5s on imports
  }, 15_000);

  it("ends in loss after 6 wrong guesses and reveals the original sentence", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));

    const input = screen.getByRole("textbox", { name: "Your guess" });
    for (let i = 0; i < 6; i += 1) {
      await user.type(input, "completely unrelated guess{enter}");
    }

    expect(await screen.findByRole("heading", { name: "The line went dead" })).toBeInTheDocument();
    expect(screen.getByText("My cat stole the neighbour's sandwich.")).toBeInTheDocument();
  });

  it("populates editable transcript from browser STT before submitting", async () => {
    const user = userEvent.setup();
    const mockStt = new MockSttAdapter(["my cat stole the neighbor"]);
    render(<App sttAdapter={mockStt} />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));

    await user.click(screen.getByRole("button", { name: /Say your guess/ }));
    const input = screen.getByRole("textbox", { name: "Your guess" }) as HTMLInputElement;
    expect(input.value).toBe("my cat stole the neighbor");

    await user.type(input, " sandwich");
    await user.click(screen.getByRole("button", { name: "Dial it in" }));

    expect(await screen.findByRole("heading", { name: "Line cleared in 1 guess" })).toBeInTheDocument();
  });

  it("suppresses mid-game word reveals and category hints in Hard mode", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "How to play" }));
    const hardSwitch = screen.getByRole("switch", { name: "Hard mode" });
    await user.click(hardSwitch);
    expect(hardSwitch).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("button", { name: "Close How to play" }));

    await user.click(screen.getByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));

    const input = screen.getByRole("textbox", { name: "Your guess" });
    await user.type(input, "my cat{enter}");
    await user.type(input, "stole{enter}");
    await user.type(input, "sandwich{enter}");

    const slotsGroup = screen.getByLabelText("Word slots");
    expect(within(slotsGroup).getAllByLabelText(/Word \d+ blank/)).toHaveLength(6);
    expect(screen.queryByLabelText("Category hint: Animals")).not.toBeInTheDocument();
  });

  it("persists mute preference across remounts", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);

    const muteBtn = await screen.findByRole("button", { name: "Mute sound" });
    expect(muteBtn).toHaveAttribute("aria-pressed", "false");
    await user.click(muteBtn);
    expect(screen.getByRole("button", { name: "Unmute sound" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    unmount();
    render(<App />);
    const persisted = await screen.findByRole("button", { name: "Unmute sound" });
    expect(persisted).toHaveAttribute("aria-pressed", "true");
  });

  it("plays and steps through the whole chain clean -> 1..10 with synced captions", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));
    await user.type(
      screen.getByRole("textbox", { name: "Your guess" }),
      "my cat stole the neighbour's sandwich{enter}"
    );

    await user.click(await screen.findByRole("button", { name: "Hear the whole chain" }));
    const chainRegion = screen.getByRole("region", { name: "Full chain replay" });
    expect(within(chainRegion).getByText("Clean original")).toBeInTheDocument();
    expect(
      within(chainRegion).getAllByText("My cat stole the neighbour's sandwich.").length
    ).toBeGreaterThanOrEqual(1);

    const nextBtn = within(chainRegion).getByRole("button", { name: "Next chain step" });
    for (let step = 1; step <= 10; step += 1) {
      await user.click(nextBtn);
    }

    expect(within(chainRegion).getByText("Round 10")).toBeInTheDocument();
    expect(
      within(chainRegion).getByText("Why is hot towards the main of the ground moisture?")
    ).toBeInTheDocument();
  });

  it("plays archive puzzles without affecting daily streak or stats", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Past calls" }));
    const archiveRow = screen.getByRole("button", { name: /#1.*2026-12-03/ });
    await user.click(archiveRow);

    expect(screen.getByText("Archive #1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start archive call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));
    await user.type(
      screen.getByRole("textbox", { name: "Your guess" }),
      "the baker dropped fresh cinnamon rolls{enter}"
    );

    expect(
      await screen.findByRole("heading", { name: "Line cleared in 1 guess" })
    ).toBeInTheDocument();
    expect(screen.getByText("The baker dropped fresh cinnamon rolls.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Your stats" }));
    const statsDialog = screen.getByRole("dialog", { name: "Your stats" });
    const statValues = statsDialog.querySelectorAll(".stat-value");
    expect(statValues[0]?.textContent).toBe("0");
    expect(statValues[2]?.textContent).toBe("0");
  });
});
