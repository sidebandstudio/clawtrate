// Routines → Schedule in the fixture on the engine: the rows of a bot that came back from another
// computer with no subscription chosen here say what it needs, and the press opens what it runs on.
// The fixture's routines are made up (apps/desktop/src/fixture/routines.ts).
import { test } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`A routine whose bot needs a subscription at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#9582: its row says what its bot needs, and Choose a subscription opens what that bot runs on", async ({
      page,
    }) => {
      await openFixture(page, "scene=main&routines=on&access=admin", "dark");
      await onEngine(page);
      const back = page.getByRole("button", { name: "Back to bots" });
      if (await back.isVisible().catch(() => false)) await back.click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) =>
            bot.name === "Marlow" ? { ...bot, needsSubscription: true as const } : bot,
          ),
        }));
      });
      const row = page
        .getByTestId("routines-view")
        .getByTestId("routine-row")
        .filter({ hasText: "Morning digest" });
      await expect(row.getByTestId("routine-needs-subscription")).toContainText(
        "Marlow needs a subscription on this Mac before it can work.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`routine-needs-subscription-dark-${size.name}.png`);

      await row
        .getByRole("button", { name: "Choose a subscription for Marlow, Morning digest" })
        .click();
      await expect(page.getByTestId("runs-on")).toBeVisible();
    });
  });
