// Routines → Schedule in the fixture on the engine (#6706): a routine whose time passed while the
// app was closed says so beside its next time, and once it ran the row says that instead. The
// fixture's routines are made up (apps/desktop/src/fixture/routines.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

/** Morning digest's 8:00 AM run today: nothing ran it, or it was run by hand at 5:20 PM and done at 5:35 PM. */
const setRun = (page: Page, how: "missed" | "ran") =>
  page.evaluate((how) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      routines: {
        ...state.routines,
        routines: state.routines.routines.map((routine) => {
          if (routine.name !== "Morning digest") return routine;
          const { lastSkip: _, lastDueAt: __, lastMissed: ___, ...rest } = routine;
          return how === "missed"
            ? {
                ...rest,
                lastStatus: "skipped",
                lastSkip: "missed",
                lastMissed: "asleep",
                lastDueAt: Date.parse("2026-11-16T13:00:00Z"),
              }
            : {
                ...rest,
                lastStatus: "ok",
                lastRunAt: Date.parse("2026-11-16T22:20:00Z"),
                lastEndedAt: Date.parse("2026-11-16T22:35:00Z"),
              };
        }),
      },
    }));
  }, how);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`A missed run on Schedule at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6706 #9580: the row names the missed time and why beside the next one, offers Run now, opens its runs, and says when it ran since", async ({
      page,
    }) => {
      await openFixture(page, "scene=main&routines=on&access=admin", "dark");
      await onEngine(page);
      const back = page.getByRole("button", { name: "Back to bots" });
      if (await back.isVisible().catch(() => false)) await back.click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      const row = view.getByTestId("routine-row").filter({ hasText: "Morning digest" });
      await setRun(page, "missed");
      await expect(view.getByTestId("routine-missed")).toHaveCount(1);
      await expect(row.getByTestId("routine-missed")).toContainText(
        "Didn't run today at 8:00 AM: this Mac was asleep.",
      );
      // #9580: it runs from here too, as from its line in the chat.
      await expect(
        row.getByRole("button", { name: "Run now: Morning digest, Marlow" }),
      ).toBeEnabled();
      await expect(row.locator(".r-row-time")).toHaveText("8:00 AM");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`routine-missed-list-dark-${size.name}.png`);

      await row.getByRole("button", { name: "Runs and details for Morning digest" }).click();
      await expect(view.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
      await view.getByRole("button", { name: "Back to routines" }).click();

      await setRun(page, "ran");
      await expect(row).toContainText("Marlow · Weekdays · Done today at 5:35 PM");
      await expect(view.getByTestId("routine-missed")).toHaveCount(0);
    });
  });
