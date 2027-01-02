// Run now pressed as the 8:15 report still worked, then twice once the routine was paused: a run
// that failed, and the one after it. Only the planned one goes without "Started by hand".
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge, RoutineRun } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, pictureOnly, settle, SIZES } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

async function ranByHand(page: Page, last: RoutineRun["turn"] = "done") {
  await openFixture(page, "scene=main&routines=on&access=admin");
  await onEngine(page);
  await page.evaluate((last) => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: Fixture & ClawtrateBridge;
    };
    const digest = fixture.getState().routines.routines.find((r) => r.id === "routine-digest")!;
    const run = (runId: string, at: string, over: Partial<RoutineRun>): RoutineRun => ({
      jobId: digest.id,
      runId,
      runAt: Date.parse(at),
      dueAt: Date.parse(at),
      status: "ok",
      completion: null,
      error: null,
      summary: null,
      durationMs: null,
      model: null,
      provider: null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      sessionKey: null,
      manual: true,
      ...over,
    });
    const due = "2026-11-16T13:15:00.000Z";
    const runs = [
      run("again", "2026-11-16T13:32:00.000Z", { turn: last }),
      run("failed", "2026-11-16T13:30:00.000Z", {
        status: "error",
        error: "That bot is not ready.",
      }),
      run("extra", due, {
        status: "skipped",
        skip: "busy",
        error: "Its last run has not finished.",
      }),
      run("planned", due, { turn: "done", manual: false }),
    ];
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (async (command: BridgeCommand) => {
      if (command.type === "readRoutineHistory")
        return {
          runs: runs.map((each) => ({ ...each, botId: digest.botId, name: digest.name })),
          nextOffset: null,
        };
      if (command.type === "readRoutineRuns") return { runs, nextOffset: null };
      if (command.type === "readCalendarRuns") return { runs, partial: false, ids: [digest.id] };
      return invoke(command);
    }) as ClawtrateBridge["invoke"];
    fixture.setState((state) => ({
      ...state,
      routines: {
        ...state.routines,
        routines: [
          {
            ...digest,
            enabled: false,
            nextRunAt: null,
            schedule: { ...digest.schedule, expr: "15 8 * * 1-5" },
            lastRunAt: runs[0]!.runAt,
            lastTurn: "done",
          },
        ],
      },
    }));
  }, last);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Runs started by hand at ${size.name}`, () => {
    test.use({ ...contextFor(size), timezoneId: "America/New_York" });

    test("#6705: History, Calendar and a run's page tell a run by hand from the planned one of the same minute", async ({
      page,
    }) => {
      const capture = async (scene: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`routine-by-hand-${scene}-dark-${size.name}.png`);
      };
      await ranByHand(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      const skipped = "Skipped: Its last run has not finished.";
      const failed = "Failed: That bot is not ready.";

      await view.getByRole("button", { name: "History", exact: true }).click();
      const rows = view.getByTestId("history-row");
      await expect(rows).toHaveCount(4);
      const row = "Morning digest, Marlow, Today";
      for (const [index, name] of [
        `${row} 8:32 AM, Started by hand, Done`,
        `${row} 8:30 AM, Started by hand, ${failed}`,
        `${row} 8:15 AM, Started by hand, ${skipped}`,
        `${row} 8:15 AM, Done`,
      ].entries())
        await expect(rows.nth(index)).toHaveAccessibleName(name);
      await expect(rows.locator(".r-row-line")).toHaveText([
        "Marlow · Started by hand · Done",
        `Marlow · Started by hand · ${failed}`,
        `Marlow · Started by hand · ${skipped}`,
        "Marlow · Done",
      ]);
      await capture("history");

      await view.getByRole("button", { name: "Calendar", exact: true }).click();
      const day = "Morning digest, Marlow, Mon Nov 16";
      const chip = (name: string) =>
        view.getByTestId("occurrence").and(page.getByRole("button", { name, exact: true }));
      await expect(view.getByTestId("occurrence")).toHaveCount(4);
      await expect(chip(`${day} 8:15 AM, Done`)).toHaveCount(1);
      await expect(chip(`${day} 8:30 AM, Started by hand · ${failed}`)).toHaveCount(1);
      await expect(chip(`${day} 8:32 AM, Started by hand · Done`)).toHaveCount(1);
      const extra = chip(`${day} 8:15 AM, Started by hand · ${skipped}`);
      await expect(extra).toHaveCount(1);
      await capture("calendar");

      await extra.click();
      const title = view.locator(".r-titles p");
      await expect(title).toHaveText(/Marlow · Today 8:15 AM · Started by hand$/u);
      await expect(view.getByTestId("run-summary")).toHaveText("Its last run has not finished.");
      await capture("detail");

      await view.getByRole("button", { name: "Back to Morning digest, all runs" }).click();
      await expect(view.getByTestId("run-row").locator(".r-run-when")).toHaveText([
        "Today 8:32 AM · Started by hand",
        "Today 8:30 AM · Started by hand",
        "Today 8:15 AM · Started by hand",
        "Today 8:15 AM",
      ]);
      await view.getByTestId("run-row").last().click();
      await expect(title).toHaveText(/Marlow · Today 8:15 AM$/u);
    });
  });
}

test.describe("Runs started by hand on a phone", () => {
  test.use({ ...contextFor(SIZES.find(({ phone }) => phone)!), timezoneId: "America/New_York" });

  test("#9533: History says how each run started by hand went to the end, on two lines where it needs them", async ({
    page,
  }) => {
    await ranByHand(page, "time-limit");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const view = page.getByTestId("routines-view");
    await view.getByRole("button", { name: "History", exact: true }).click();
    const lines = view.getByTestId("history-row").locator(".r-row-line");
    await expect(lines.first()).toHaveText("Marlow · Started by hand · Stopped at the time limit");
    for (const line of await lines.all())
      expect(
        await line.evaluate((each) => ({
          line: each.textContent,
          wider: Math.max(0, each.scrollWidth - each.clientWidth),
          taller: Math.max(0, each.scrollHeight - each.clientHeight),
        })),
      ).toEqual({ line: await line.textContent(), wider: 0, taller: 0 });
  });
});
