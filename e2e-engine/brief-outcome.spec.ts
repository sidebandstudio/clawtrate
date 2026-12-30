import { expect, test } from "@playwright/test";
import type { Routine } from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { startScriptEngine } from "./script-engine.ts";
import { schedule, seedBot, seedCommand } from "./seed.ts";

test("#6494: a partial reply without a posted brief keeps the outcome and plain reason after restart", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const botId = await seedBot(engine.url, "Fieldfare");
    const made = await seedCommand<{ status: string; routine?: Routine }>(engine.url, (stamp) => ({
      type: "createBriefRoutine",
      stamp,
      input: {
        botId,
        name: "Orchard brief",
        text: "Use yesterday's message for the morning brief.",
        schedule: schedule({ kind: "cron", expr: "30 7 * * 1-5", tz: "America/New_York" }),
        target: "other",
        reads: [{ kind: "overnight" }],
        deliver: { chat: true, phone: false },
      },
    }));
    expect(made.status).toBe("saved");
    const id = made.routine!.id;
    const ran = await seedCommand<{ status: string }>(engine.url, (stamp, state) => ({
      type: "runRoutineNow",
      id,
      listedOn: state.connection.hello,
      stamp,
    }));
    expect(ran.status).toBe("started");
    await expect
      .poll(
        async () =>
          (await seedCommand<Routine>(engine.url, () => ({ type: "readRoutine", id }))).lastTurn,
      )
      .toBe("no-brief");
    const transcript = page.getByTestId("transcript");
    const received = transcript.getByTestId("received-card");
    const summary = received.locator(":scope > summary");
    for (const width of [1440, 390]) {
      if (width === 390) {
        await engine.drop();
        await engine.back();
      }
      await page.setViewportSize({ width, height: 844 });
      if (width === 1440) {
        await openTask(page, engine.url, "Fieldfare", "Orchard brief");
      } else {
        // After the restart, a narrow window restores the selected chat with the sidebar closed.
        await page.reload();
        await expect(
          transcript.getByRole("heading", { name: "Orchard brief", exact: true }),
        ).toBeVisible();
      }
      await expect(transcript.getByText("I checked the list.", { exact: true })).toBeVisible();
      await expect(summary).toHaveAccessibleName(/No brief posted\.$/);
      await expect(summary.locator(".state")).toHaveText("No brief posted");
      await expect(summary.locator(".state svg")).toHaveCount(0);
      await expect(summary.locator(".state")).toBeInViewport({ ratio: 0.99 });
      await summary.click();
      // Its commands are hidden, so the card itself says why.
      await expect(
        received.getByText(
          "This run finished without posting a brief. The bot used a message it wasn't given for this brief.",
        ),
      ).toBeVisible();
      await expect(transcript).not.toContainText("old-task");
      await summary.click();
    }
    expect(engine.turns).toHaveLength(1);
  } finally {
    await engine.stop();
  }
});
