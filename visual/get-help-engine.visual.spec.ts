// Get help on the engine (#1649), in the fixture mode: the failed message's Get help opens the
// panel with the engine's checks, put in words by the engine client
// (packages/engine-client/src/commands/help.ts) from a made-up engine's answer
// (apps/desktop/src/fixture/engine-help.ts): Claude Code signed out, and the run failed for it.
// Dark, at 1440 and phone width. Every name here is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

async function openHelp(page: Page) {
  await openFixture(page, `scene=not-run-sign-in&${OTTO_DISK}&panel=closed&access=admin`, "dark");
  await onEngine(page);
  await page.getByTestId("turn-error").getByRole("button", { name: "Get help" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByTestId("help-attempt")).toBeVisible();
  return panel;
}

for (const size of SHOWN) {
  test.describe(`dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1649: Get help on the engine says why a run failed", async ({ page }) => {
      const panel = await openHelp(page);
      await expect(panel.getByTestId("help-program")).toContainText(
        "Claude Code is signed out on the engine's computer.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-engine-dark-${size.name}.png`);
    });
  });
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#1649: Check again asks the engine again, and Help on the engine offers no gateway prompt", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    await expect(panel.getByTestId("help-attempt")).toContainText(
      "Claude Code was signed out for this run.",
    );
    await expect(panel.getByTestId("help-prompt")).toHaveCount(0);
    await expect(panel.getByTestId("help-repair")).toHaveCount(0);
    await panel.getByTestId("help-check").click();
    await expect(panel.getByTestId("help-attempt")).toBeVisible();
    const sent = await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter((command) =>
        command.type.startsWith("help"),
      ),
    );
    // Check again names no subject: it checks the run the panel opened about.
    expect(sent).toEqual([
      { type: "helpCheck", subject: expect.objectContaining({ run: expect.any(Object) }) },
      { type: "helpCheck" },
    ]);
  });
});
