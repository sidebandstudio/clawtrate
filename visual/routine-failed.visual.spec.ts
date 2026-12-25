// Run now on a routine's failed run, in its chat and on its page under Routines.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, SIZES } from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const NAME = "Nightly backup check";

const ran = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === "runRoutineNow",
      ).length,
  );

for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#5276: a routine's failed run, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test.beforeEach(({ page }) => page.clock.setFixedTime(NOW));

    test("#5276: its card in the chat runs the routine, and doesn't offer Try again", async ({
      page,
    }) => {
      await page.goto(`/?${OPEN}&theme=dark&routines=on`);
      await page.locator(".app").waitFor();
      await expect(page.getByTestId("transcript").locator(".msg").first()).toBeVisible();
      await onEngine(page);
      await page.evaluate((key) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const routine = state.routines.routines.find((each) => each.id === "routine-backup")!;
          const at = routine.lastRunAt!;
          const asked = {
            id: "routine-message",
            messageId: "routine-message",
            role: "user" as const,
            timestamp: at,
            model: null,
            blocks: [{ kind: "text" as const, text: "Check last night's backup finished." }],
            sender: "check-in" as const,
            routineId: routine.id,
          };
          const run = {
            ...chat.runs[0]!,
            id: "routine-run",
            state: "failed" as const,
            outcomeKnown: true,
            anchorItemId: asked.id,
            anchorKeyed: true as const,
            messageId: null,
            startedAt: at,
            endedAt: at + 60_000,
            text: "",
            steps: [],
            error: { message: "The model didn't answer within 120 seconds.", kind: "other" },
          };
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: { ...chat, items: [asked], runs: [run], outbox: [] },
            },
          };
        });
      }, TASK);
      const card = page.getByTestId("turn-error");
      await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
      const run = card.getByRole("button", { name: `Run now: ${NAME}` });
      await expect(run).toBeVisible();
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-failed-dark-${size.name}.png`,
      );
      await run.click();
      await expect(run).toHaveCount(0);
      await expect(page.getByTestId("missed-run-started")).toContainText(NAME);
      expect(await ran(page)).toBe(1);
    });

    test("#5276: its page under Routines runs it again", async ({ page }) => {
      await page.goto(`/?scene=main&theme=dark&access=admin&routines=on`);
      await page.locator(".app").waitFor();
      await onEngine(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await view.getByRole("button", { name: "History", exact: true }).click();
      await view
        .getByRole("button", { name: new RegExp(NAME) })
        .first()
        .click();
      const note = view.getByTestId("run-not-kept");
      await expect(note).toContainText("Failed");
      const run = note.getByRole("button", { name: `Run now: ${NAME}` });
      await expect(run).toBeVisible();
      await expect(view).toHaveScreenshot(`routine-failed-page-dark-${size.name}.png`);
      await run.click();
      await expect(run).toHaveCount(0);
      expect(await ran(page)).toBe(1);
    });
  });
