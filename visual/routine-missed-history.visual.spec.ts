// The engine noticed the miss at the same instant the recovery started. Only one sent a message.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge, RoutineRun } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, pictureOnly, settle, SIZES } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

const due = "2026-11-16T13:15:00.000Z";
const recovered = "2026-11-16T13:45:00.000Z";

async function missedAndRecovered(page: Page) {
  await openFixture(page, "scene=main&routines=on&access=admin");
  await onEngine(page);
  await page.evaluate(
    ({ due, recovered }) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: Fixture & ClawtrateBridge;
      };
      const digest = fixture.getState().routines.routines.find((r) => r.id === "routine-digest")!;
      const runAt = Date.parse(recovered);
      const common = {
        jobId: digest.id,
        runAt,
        completion: null,
        durationMs: null,
        summary: null,
        manual: false,
        model: null,
        provider: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
      };
      const recovery: RoutineRun = {
        ...common,
        runId: "recovery",
        dueAt: runAt,
        status: "ok",
        turn: "done",
        error: null,
        sessionKey: "digest-recovery",
      };
      const missed: RoutineRun = {
        ...common,
        runId: "missed",
        dueAt: Date.parse(due),
        status: "skipped",
        skip: "missed",
        error: "The computer was asleep when it was due.",
        sessionKey: null,
      };
      const runs = [recovery, missed];
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (async (command: BridgeCommand) => {
        if (command.type === "readRoutineHistory")
          return {
            runs: runs.map((run) => ({ ...run, botId: digest.botId, name: digest.name })),
            nextOffset: null,
          };
        if (command.type === "readRoutineRuns" && command.id === digest.id)
          return { runs, nextOffset: null };
        if (command.type === "readRunConversation") {
          if (
            command.id !== digest.id ||
            command.runId !== recovery.runId ||
            command.runAt !== runAt ||
            command.sessionKey !== recovery.sessionKey
          )
            throw new Error("Expected the recovery's conversation.");
          return {
            status: "kept",
            message: digest.text,
            messageCut: false,
            items: [
              {
                id: "reply",
                role: "assistant",
                timestamp: runAt + 1_000,
                model: null,
                blocks: [{ kind: "text", text: "Your notes are ready. Nothing needs a reply." }],
              },
            ],
            omitted: 0,
          };
        }
        return invoke(command);
      }) as ClawtrateBridge["invoke"];
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: [
            {
              ...digest,
              schedule: { ...digest.schedule, expr: "15 8 * * 1-5" },
              nextRunAt: Date.parse("2026-11-17T13:15:00Z"),
              lastRunAt: runAt,
              lastTurn: "done",
            },
          ],
        },
      }));
    },
    { due, recovered },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Missed routine in History at ${size.name}`, () => {
    test.use({ ...contextFor(size), timezoneId: "America/New_York" });

    test("#6497: the 8:15 miss and 8:45 recovery open their own details", async ({ page }) => {
      const capture = async (scene: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`routine-miss-${scene}-dark-${size.name}.png`);
      };
      await missedAndRecovered(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await view.getByRole("button", { name: "History", exact: true }).click();
      const rows = view.getByTestId("history-row");
      const reason = "The computer was asleep when it was due.";
      const skipped = `Skipped: ${reason}`;
      const name = "Morning digest, Marlow, Today";
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toHaveAccessibleName(`${name} 8:45 AM, Done`);
      await expect(rows.last()).toHaveAccessibleName(`${name} Due 8:15 AM, ${skipped}`);
      await expect(rows.locator("time")).toHaveText(["8:45 AM", "Due 8:15 AM"]);
      await expect(rows.first().locator("time")).toHaveAttribute("datetime", recovered);
      await expect(rows.last().locator("time")).toHaveAttribute("datetime", due);
      await capture("history");

      await rows.last().click();
      const title = view.locator(".r-titles");
      await expect(title.getByRole("heading")).toHaveText("Morning digest");
      await expect(title).toContainText("Marlow · Due today 8:15 AM");
      await expect(view.getByTestId("run-not-kept")).toContainText("Skipped");
      await expect(view.getByTestId("run-summary")).toHaveText(reason);
      await capture("detail");

      await view.getByRole("button", { name: "Back to Morning digest, all runs" }).click();
      const runs = view.getByTestId("run-row");
      await expect(runs.locator(".r-run-when")).toHaveText(["Today 8:45 AM", "Due today 8:15 AM"]);
      await expect(runs.locator(".r-run-how")).toHaveText(["Done", skipped]);
      await runs.last().scrollIntoViewIfNeeded();
      await capture("runs");

      await runs.first().click();
      await expect(title).toContainText("Marlow · Today 8:45 AM");
      const detail = view.getByTestId("run-view");
      await expect(detail).toContainText("Your notes are ready. Nothing needs a reply.");
      await expect(view.locator(".r-run-foot strong")).toHaveText("Done");
      await capture("recovery");
      const starts = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        return clawtrateFixture.sent.filter((command) => command.type === "runRoutineNow");
      });
      expect(starts).toEqual([]);
    });
  });
}
