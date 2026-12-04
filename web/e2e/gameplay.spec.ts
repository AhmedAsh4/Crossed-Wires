import { expect, test } from "@playwright/test";

test.describe("Crossed Wires end-to-end", () => {
  test("plays fixed puzzle end-to-end on mobile viewport, verifies stats, chain replay, and archive isolation", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 390, height: 844 });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(`${msg.text()} [${msg.location().url}]`);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/?date=2026-12-04");

    await expect(
      page.getByRole("heading", { name: "Someone's calling. The line is terrible." })
    ).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(overflow).toBe(true);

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

    await page.getByRole("button", { name: "Pick up" }).click();
    await expect(page.getByRole("img", { name: "Guess 1 of 6" })).toBeVisible();
    await expect(page.getByLabel("Word slots")).toBeVisible();

    const input = page.getByRole("textbox", { name: "Your guess" });
    await input.fill("my hat");
    await input.press("Enter");
    await expect(page.getByLabel("Word slots").getByText("My")).toBeVisible();
    await expect(page.getByRole("img", { name: "Guess 2 of 6" })).toBeVisible();

    await input.fill("cat");
    await input.press("Enter");
    await expect(page.getByLabel("Word slots").getByText("cat")).toBeVisible();
    await expect(page.getByRole("img", { name: "Guess 3 of 6" })).toBeVisible();

    await input.fill("stole");
    await input.press("Enter");
    await expect(page.getByLabel("Word slots").getByText("stole")).toBeVisible();
    await expect(page.getByLabel("Category hint: Animals")).toBeVisible();
    await expect(page.getByRole("img", { name: "Guess 4 of 6" })).toBeVisible();

    await input.fill("my cat stole the neighbour's sandwich");
    await input.press("Enter");

    await expect(
      page.getByRole("heading", { name: "Line cleared in 4 guesses" })
    ).toBeVisible();
    await expect(
      page.getByText("My cat stole the neighbour's sandwich.", { exact: true })
    ).toBeVisible();
    await expect(page.getByLabel("Guess scores")).toBeVisible();

    await page.getByRole("button", { name: "Share result" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toContain("Crossed Wires #2 4/6");
    expect(clipboardText).not.toMatch(/sandwich|neighbour|cat|Animals/i);

    await page.getByRole("button", { name: "Hear the whole chain" }).click();
    const chainRegion = page.getByRole("region", { name: "Full chain replay" });
    await expect(chainRegion.getByText("Clean original")).toBeVisible();

    const nextStep = chainRegion.getByRole("button", { name: "Next chain step" });
    for (let step = 1; step <= 10; step += 1) {
      await nextStep.click();
    }
    await expect(chainRegion.getByText("Round 10")).toBeVisible();
    await expect(
      chainRegion.getByText("Why is hot towards the main of the ground moisture?")
    ).toBeVisible();

    await page.getByRole("button", { name: "Your stats" }).click();
    const statsDialog = page.getByRole("dialog", { name: "Your stats" });
    await expect(statsDialog).toBeVisible();
    await expect(statsDialog.locator(".stat-value").nth(0)).toHaveText("1");
    await expect(statsDialog.locator(".stat-value").nth(1)).toHaveText("100%");
    await expect(statsDialog.locator(".stat-value").nth(2)).toHaveText("1");
    await statsDialog.getByRole("button", { name: "Close Your stats" }).click();

    await page.getByRole("button", { name: "Past calls" }).click();
    await page.getByRole("button", { name: /#1.*2026-12-03/ }).click();
    await expect(page.getByText("Archive #1")).toBeVisible();

    const archiveOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(archiveOverflow).toBe(true);

    await page.getByRole("button", { name: "Start archive call" }).click();
    await page.getByRole("button", { name: "Pick up" }).click();
    const archiveInput = page.getByRole("textbox", { name: "Your guess" });
    await archiveInput.fill("the baker dropped fresh cinnamon rolls");
    await archiveInput.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Line cleared in 1 guess" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Your stats" }).click();
    await expect(statsDialog.locator(".stat-value").nth(0)).toHaveText("1");
    await expect(statsDialog.locator(".stat-value").nth(2)).toHaveText("1");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("supports desktop layout, persistent mute, Hard mode, and prefers-reduced-motion", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?date=2026-12-04");

    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    );
    expect(desktopOverflow).toBe(true);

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
    const animName = await page
      .locator(".phone-chassis.is-ringing")
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(animName).toBe("none");

    await page.getByRole("button", { name: "Pick up" }).click();
    const input = page.getByRole("textbox", { name: "Your guess" });
    await input.fill("my cat");
    await input.press("Enter");
    await input.fill("stole");
    await input.press("Enter");
    await input.fill("sandwich");
    await input.press("Enter");

    await expect(page.getByLabel("Category hint: Animals")).toHaveCount(0);
    await expect(page.getByLabel("Word slots").getByLabel(/Word \d+ blank/)).toHaveCount(6);
  });
});
