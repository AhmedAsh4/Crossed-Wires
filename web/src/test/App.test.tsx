import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createInitialState,
  formatShareResult,
  gameReducer,
  type PuzzleDocument,
  type PuzzleIndex,
} from "@crossed-wires/game-core";
import App from "../App";

const PUBLIC_PUZZLES_DIR = path.resolve(__dirname, "../../public/puzzles");
const LIVE_INDEX = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_PUZZLES_DIR, "index.json"), "utf8")
) as PuzzleIndex;
// The tests are written against the two launch days; the nightly keeps adding real ones
const INDEX_JSON: PuzzleIndex = {
  ...LIVE_INDEX,
  puzzles: LIVE_INDEX.puzzles.filter((entry) => entry.date <= "2026-12-04"),
};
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

// Matches a whole guess written on the ledger, whose words sit in separate spans
function guessLine(text: string) {
  return (_: string, element: Element | null) =>
    Boolean(element?.classList.contains("ledger-text") && element.textContent === text);
}

// The first word blank still open on the guess line
function firstBlank(): HTMLElement {
  const blank = screen.getAllByRole("textbox", { name: /^Word \d+$/ })[0];
  if (!blank) throw new Error("No open word blank");
  return blank;
}

describe("Crossed Wires UI", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    // Fixtures run on #2's day; only Date is faked so audio and UI timers stay real
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    window.history.replaceState({}, "", "/?date=2026-12-04");
    vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    installFixtureFetch();
  });

  it("keeps audio silent on idle screen before Start is tapped", async () => {
    render(<App />);

    expect(
      await screen.findByRole("button", { name: "Start today's call" })
    ).toBeInTheDocument();
    expect(window.HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("plays daily call end-to-end with typed guesses, logs each guess's score, and shares spoiler-free result", async () => {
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
    expect(screen.getByRole("button", { name: "Pause the line" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 1 of 6" })).toBeInTheDocument();

    const slotsGroup = () => screen.getByLabelText("Word slots");
    expect(within(slotsGroup()).getAllByRole("textbox", { name: /^Word \d+$/ })).toHaveLength(6);

    await user.type(firstBlank(), "my hat{enter}");
    expect(within(slotsGroup()).getByText("My")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 2 of 6" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Category hint: Animals")).not.toBeInTheDocument();

    await user.type(firstBlank(), "cat{enter}");
    expect(within(slotsGroup()).getByText("cat")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 3 of 6" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Category hint: Animals")).not.toBeInTheDocument();

    await user.type(firstBlank(), "stole{enter}");
    expect(within(slotsGroup()).getByText("stole")).toBeInTheDocument();
    expect(screen.getByLabelText("Category hint: Animals")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Guess 4 of 6" })).toBeInTheDocument();

    // Writing the sentence in order: the written words are skipped, the rest fill the blanks
    await user.type(firstBlank(), "my cat stole the neighbour's sandwich{enter}");
    expect(
      await screen.findByRole("heading", { name: "Line cleared in 4 guesses" })
    ).toBeInTheDocument();
    expect(screen.getByText("My cat stole the neighbour's sandwich.")).toBeInTheDocument();

    const callLog = screen.getByLabelText("Guess scores");
    expect(within(callLog).getByText(guessLine("my hat"))).toBeInTheDocument();
    // A word is underlined where it was first got right, and left plain after that
    const [firstMy, laterMy] = within(callLog).getAllByText(/^my$/i);
    expect(firstMy).toHaveClass("is-hit");
    expect(laterMy).not.toHaveClass("is-hit");
    expect(within(callLog).getByText("hat")).not.toHaveClass("is-hit");
    expect(screen.getByText(/^Next call in \d{2}:\d{2}:\d{2}$/)).toBeInTheDocument();
    expect(screen.getByText("Streak 1")).toBeInTheDocument();
    expect(within(callLog).getByLabelText("100% match")).toBeInTheDocument();
    expect(within(callLog).queryByText(/Round|Try|words/)).not.toBeInTheDocument();

    let expectedState = createInitialState(PUZZLE_2026_12_04);
    expectedState = gameReducer(expectedState, { type: "START_CALL" }, PUZZLE_2026_12_04);
    expectedState = gameReducer(expectedState, { type: "PICK_UP" }, PUZZLE_2026_12_04);
    // What the guess line submits: the revealed words written in, the blanks as typed
    for (const g of [
      "my hat",
      "My cat",
      "My cat stole",
      "My cat stole the neighbour's sandwich",
    ]) {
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
    expect(screen.getByRole("link", { name: "Support on Ko-fi" })).toHaveAttribute(
      "href",
      "https://ko-fi.com/ahmedashraaff"
    );
    // Long typed flow; a cold first run spends most of 5s on imports
  }, 15_000);

  it("ends in loss after 6 wrong guesses and reveals the original sentence", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));

    // Distinct guesses: a repeated one is refused
    for (const guess of ["dog bus", "red kite", "blue lamp", "old shoe", "wet road", "hot tea"]) {
      await user.type(firstBlank(), `${guess}{enter}`);
    }

    expect(await screen.findByRole("heading", { name: "The line went dead" })).toBeInTheDocument();
    expect(screen.getByText("My cat stole the neighbour's sandwich.")).toBeInTheDocument();
  });

  it("takes guesses by typing only, with no voice input", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));

    expect(
      screen.queryByRole("button", { name: /say your guess|microphone|recording/i })
    ).not.toBeInTheDocument();
    // A pasted sentence is laid over the blanks, one word each
    await user.click(firstBlank());
    await user.paste("my cat stole the neighbour's sandwich");
    expect(screen.getByRole("textbox", { name: "Word 1" })).toHaveValue("my");
    expect(screen.getByRole("textbox", { name: "Word 6" })).toHaveValue("sandwich");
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

    await user.type(firstBlank(), "my cat{enter}");
    await user.type(firstBlank(), "stole{enter}");
    await user.type(firstBlank(), "sandwich{enter}");

    const slotsGroup = screen.getByLabelText("Word slots");
    expect(within(slotsGroup).getAllByRole("textbox", { name: /^Word \d+$/ })).toHaveLength(6);
    expect(screen.queryByLabelText("Category hint: Animals")).not.toBeInTheDocument();
  });

  it("refuses a guess already tried and keeps the attempt", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));

    await user.type(firstBlank(), "dog bus{enter}");
    expect(screen.getByRole("img", { name: "Guess 2 of 6" })).toBeInTheDocument();

    // Same words, different case and punctuation: refused
    await user.type(firstBlank(), "Dog, bus{enter}");
    expect(screen.getByRole("img", { name: "Guess 2 of 6" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Already tried as guess 1.");
    expect(screen.getByText(guessLine("dog bus")).closest("li")).toHaveClass("is-repeat");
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

  it("plays only the clean original after the call, with no chain replay", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Start today's call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));
    await user.type(firstBlank(), "my cat stole the neighbour's sandwich{enter}");

    await screen.findByRole("heading", { name: "Line cleared in 1 guess" });
    expect(screen.queryByRole("button", { name: /whole chain/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Full chain replay" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Play original sentence" }));
    expect(screen.getByRole("button", { name: "Pause original sentence" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pause original sentence" }));
    expect(screen.getByRole("button", { name: "Play original sentence" })).toBeInTheDocument();
  });

  it("plays archive puzzles without affecting daily streak or stats", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Past calls" }));
    expect(screen.getByRole("button", { name: /#2.*2026-12-04/ })).toHaveTextContent("(Today)");
    const archiveRow = screen.getByRole("button", { name: /#1.*2026-12-03/ });
    await user.click(archiveRow);

    expect(screen.getByRole("button", { name: "Back to today" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start archive call" }));
    await user.click(screen.getByRole("button", { name: "Pick up" }));
    await user.type(firstBlank(), "the baker dropped fresh cinnamon rolls{enter}");

    expect(
      await screen.findByRole("heading", { name: "Line cleared in 1 guess" })
    ).toBeInTheDocument();
    expect(screen.getByText("The baker dropped fresh cinnamon rolls.")).toBeInTheDocument();
    // Archive calls do not count toward the daily rollover
    expect(screen.queryByText(/^Next call in/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Your stats" }));
    const statsDialog = screen.getByRole("dialog", { name: "Your stats" });
    const statValues = statsDialog.querySelectorAll(".stat-value");
    expect(statValues[0]?.textContent).toBe("0");
    expect(statValues[2]?.textContent).toBe("0");
  });

  it("refuses a shared link to a day not yet played", async () => {
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    render(<App />);
    await expectTodaysCall();
    expect(screen.queryByRole("button", { name: "Back to today" })).not.toBeInTheDocument();
    expect(window.location.search).not.toContain("2026-12-04");
  });

  it("replays the newest call under archive rules when today has no puzzle", async () => {
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    window.history.replaceState({}, "", "/");
    render(<App />);
    expect(await screen.findByRole("button", { name: "Start archive call" })).toBeInTheDocument();
    // No new UI: no way back to a "today" that does not exist
    expect(screen.queryByRole("button", { name: "Back to today" })).not.toBeInTheDocument();
    expect(window.location.search).toBe("");
    // Yesterday's call is not labelled as today's in Past calls
    await userEvent.setup().click(screen.getByRole("button", { name: "Past calls" }));
    expect(screen.getByRole("button", { name: /#2.*2026-12-04/ })).not.toHaveTextContent("Today");
  });

  it("previews an upcoming call for blind tuning without saving or counting it", async () => {
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    window.history.replaceState({}, "", "/?preview=1&date=2026-12-04");
    const user = userEvent.setup();
    render(<App />);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    await user.click(await screen.findByRole("button", { name: "Start archive call" }));
    expect(screen.queryByText("My cat stole the neighbour's sandwich.")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pick up" }));
    await user.type(firstBlank(), "my hat{enter}");
    await user.type(firstBlank(), "my cat stole the neighbour's sandwich{enter}");
    expect(
      await screen.findByRole("heading", { name: "Line cleared in 2 guesses" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Streak/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy tuning line" }));
    const line = JSON.parse(String(writeTextSpy.mock.calls.at(-1)?.[0]));
    expect(line).toMatchObject({ date: "2026-12-04", puzzleNumber: 2, won: true });
    expect(line.attemptScores).toHaveLength(2);
    expect(JSON.stringify(line)).not.toContain("hat");
    expect(Object.keys(window.localStorage).some((k) => k.includes("2026-12-04"))).toBe(false);
  });
});

async function expectTodaysCall(): Promise<void> {
  expect(await screen.findByRole("button", { name: "Start today's call" })).toBeInTheDocument();
}
