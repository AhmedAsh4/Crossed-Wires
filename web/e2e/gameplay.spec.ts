import { expect, test, type Page } from "@playwright/test";

// Writes a guess the way a player does: into the first open blank, key by key, then Enter
async function writeGuess(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: /^Word \d+$/ }).first().click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

// Every run plays on puzzle #2's day, whatever the real date is, and sees only the launch days:
// the nightly keeps adding real puzzles to public/puzzles/index.json
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-04T12:00:00Z"));
  await page.route("**/puzzles/index.json", async (route) => {
    const response = await route.fetch();
    const index = (await response.json()) as { puzzles: { date: string }[] };
    const puzzles = index.puzzles.filter((entry) => entry.date <= "2026-12-04");
    await route.fulfill({ response, json: { ...index, puzzles } });
  });
});

test.describe("Crossed Wires PC & Mobile end-to-end", () => {
  test("renders PC 3D tabletop layout, plays fixed puzzle end-to-end, verifies Call Log, clean-original playback, and archive isolation", async ({
    page,
    context,
  }) => {
    // A whole game plus an archive replay: ~11s locally, past the 30s default on slow CI runners
    test.slow();
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1440, height: 900 });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(`${msg.text()} [${msg.location().url}]`);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/?date=2026-12-04");

    await expect(page.getByRole("button", { name: "Start today's call" })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(overflow).toBe(true);

    // Real 3D WebGL rotary telephone canvas renders on the left stage
    const phoneCanvas = page.locator("canvas.phone-canvas");
    await expect(phoneCanvas).toBeVisible();
    const canvasBox = await phoneCanvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    if (canvasBox) {
      expect(canvasBox.width).toBeGreaterThan(400);
      expect(canvasBox.height).toBeGreaterThan(400);
    }

    // Verify interactive buttons meet >= 44px touch targets
    const buttons = page.locator("button:visible");
    const count = await buttons.count();
    for (let i = 0; i < count; i += 1) {
      const box = await buttons.nth(i).boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    }

    await page.getByRole("button", { name: "Start today's call" }).click();
    await expect(page.getByRole("button", { name: "Pick up" })).toBeVisible();

    // Pick up the ringing 3D phone (via clicking the 3D handset or Pick up button)
    await page.getByRole("button", { name: "Pick up" }).click();
    await expect(page.getByRole("img", { name: "Guess 1 of 6" })).toBeVisible();
    await expect(page.getByLabel("Word slots")).toBeVisible();

    await writeGuess(page, "my hat");
    await expect(page.getByLabel("Word slots").getByText("My")).toBeVisible();
    await expect(page.getByRole("img", { name: "Guess 2 of 6" })).toBeVisible();

    await writeGuess(page, "cat");
    await expect(page.getByLabel("Word slots").getByText("cat")).toBeVisible();
    await expect(page.getByRole("img", { name: "Guess 3 of 6" })).toBeVisible();

    await writeGuess(page, "stole");
    await expect(page.getByLabel("Word slots").getByText("stole")).toBeVisible();
    await expect(page.getByLabel("Category hint: Animals")).toBeVisible();
    await expect(page.getByRole("img", { name: "Guess 4 of 6" })).toBeVisible();

    // Writing the sentence in order: the written words are skipped, the rest fill the blanks
    await writeGuess(page, "my cat stole the neighbour's sandwich");

    await expect(
      page.getByRole("heading", { name: "Line cleared in 4 guesses" })
    ).toBeVisible();
    await expect(
      page.getByText("My cat stole the neighbour's sandwich.", { exact: true })
    ).toBeVisible();

    // The guess log shows each guess and its score, nothing else
    const callLog = page.getByLabel("Guess scores");
    await expect(callLog.locator(".ledger-text").first()).toHaveText("my hat");
    // Each word is underlined only on the line where it was first got right
    await expect(callLog.locator(".ledger-word.is-hit")).toHaveCount(5);
    await expect(page.getByText(/^Next call in \d{2}:\d{2}:\d{2}$/)).toBeVisible();
    await expect(callLog.getByText("100%", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Share result" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toContain("Crossed Wires #2 4/6");
    expect(clipboardText).not.toMatch(/sandwich|neighbour|cat|Animals/i);

    // No chain replay on the result page: only the clean original plays
    await expect(page.getByRole("button", { name: /whole chain/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Play original sentence" })).toBeVisible();

    await page.getByRole("button", { name: "Your stats" }).click();
    const statsDialog = page.getByRole("dialog", { name: "Your stats" });
    await expect(statsDialog).toBeVisible();
    await expect(statsDialog.locator(".stat-value").nth(0)).toHaveText("1");
    await expect(statsDialog.locator(".stat-value").nth(1)).toHaveText("100%");
    await expect(statsDialog.locator(".stat-value").nth(2)).toHaveText("1");
    await statsDialog.getByRole("button", { name: "Close Your stats" }).click();

    await page.getByRole("button", { name: "Past calls" }).click();
    await page.getByRole("button", { name: /#1.*2026-12-03/ }).click();
    await expect(page.getByRole("button", { name: "Back to today" })).toBeVisible();

    await page.getByRole("button", { name: "Start archive call" }).click();
    await page.getByRole("button", { name: "Pick up" }).click();
    await writeGuess(page, "the baker dropped fresh cinnamon rolls");
    await expect(
      page.getByRole("heading", { name: "Line cleared in 1 guess" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Your stats" }).click();
    await expect(statsDialog.locator(".stat-value").nth(0)).toHaveText("1");
    await expect(statsDialog.locator(".stat-value").nth(2)).toHaveText("1");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("supports mobile viewport, persistent mute, Hard mode, and prefers-reduced-motion", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?date=2026-12-04");

    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(mobileOverflow).toBe(true);

    await page.getByRole("button", { name: "Mute sound" }).click();
    await expect(page.getByRole("button", { name: "Unmute sound" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.reload();
    await expect(page.getByRole("button", { name: "Unmute sound" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await page.getByRole("button", { name: "How to play" }).click();
    const hardSwitch = page.getByRole("switch", { name: "Hard mode" });
    await hardSwitch.click();
    await expect(hardSwitch).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Close How to play" }).click();

    await page.getByRole("button", { name: "Start today's call" }).click();
    await page.getByRole("button", { name: "Pick up" }).click();

    // A runaway word is capped and its blank never pushes the page sideways on a phone
    const firstBlank = page.getByRole("textbox", { name: /^Word \d+$/ }).first();
    await firstBlank.fill("x".repeat(80));
    await expect(firstBlank).toHaveValue("x".repeat(40));
    const fitsWithLongWord = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(fitsWithLongWord).toBe(true);
    await firstBlank.fill("");

    await writeGuess(page, "my cat");
    await writeGuess(page, "stole");
    await writeGuess(page, "sandwich");

    await expect(page.getByLabel("Category hint: Animals")).toHaveCount(0);
    await expect(
      page.getByLabel("Word slots").getByRole("textbox", { name: /^Word \d+$/ })
    ).toHaveCount(6);
  });
});

test.describe("Publishing surface", () => {
  test("serves the production headers: CSP, no microphone, cache rules", async ({ request }) => {
    const home = await request.get("/");
    const csp = home.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toMatch(/connect-src 'self'( https:\/\/[^;\s]+)?;/);
    expect(csp).not.toContain("__STATS_ORIGIN__");
    expect(home.headers()["permissions-policy"]).toContain("microphone=()");

    const index = await request.get("/puzzles/index.json");
    expect(index.headers()["cache-control"]).toBe("public, max-age=60, must-revalidate");
    const day = await request.get("/puzzles/2026-12-04/puzzle.json");
    expect(day.headers()["cache-control"]).toContain("must-revalidate");
    expect(day.headers()["cache-control"]).not.toContain("immutable");

    // Puzzle files hold the answers: kept out of search
    expect(day.headers()["x-robots-tag"]).toContain("noindex");
    expect(index.headers()["x-robots-tag"]).toContain("noindex");
    const privacy = await request.get("/privacy.html");
    expect(privacy.status()).toBe(200);
    expect(await privacy.text()).toMatch(/does\s+not\s+store\s+your\s+IP\s+address/);
    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toContain("Disallow: /puzzles/");
    expect(robots).toContain("Disallow: /ops");
  });

  test("unlisted ops page shows the buffer and degrades without stats", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(err.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?ops=1");

    await expect(page.getByRole("heading", { name: "Switchboard log" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Solve rate by day" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Solved by round" })).toBeVisible();
    await expect(page.getByText("1 of 7 days ready")).toBeVisible();
    await expect(page.getByText(/Stats are off for this build/)).toBeVisible();
    await expect(page.getByText(/Repeat in play/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start today's call" })).toHaveCount(0);
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(fits).toBe(true);
    expect(errors).toEqual([]);
  });
});
