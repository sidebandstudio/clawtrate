import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { stopChild } from "../e2e/global-setup.ts";
import { openRecord, type CheckIn } from "../packages/engine/src/index.ts";
import { botsRoot } from "./bot-folder.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { seedBot, seedConnection } from "./seed.ts";

test("#3612 #5255 #6501: after restart, a missed routine shows when it was due and what runs once while paused", async ({
  page,
}) => {
  const run = engineRecord();
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  const name = "Water the seedlings";
  const due = Date.UTC(2026, 11, 18, 12, 30);
  const now = Date.UTC(2026, 11, 19, 11);
  try {
    const first = await startEngineHost(run, staticDir);
    const botId = await seedBot(first.url, "Saffronbell");
    const { computer } = await seedConnection(first.url, botId);
    await stopChild(first.child);

    // With the host stopped, give the scheduler a fixed slot and a late wake-up.
    const record = openRecord(join(botsRoot(run.run), "..", "record.sqlite"));
    try {
      const created = record.commit({
        id: "plant",
        kind: "checkin.create",
        at: due - 60_000,
        payload: {
          botId,
          name,
          text: "Check the garden.",
          schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "America/New_York" },
        },
      });
      expect(created.receipt.error).toBeNull();
      const checkInId = (created.events[0]!.payload.checkIn as CheckIn).id;
      const fired = record.commit({
        id: "late",
        kind: "checkin.fire",
        at: now,
        payload: { checkInId, slot: due },
      });
      expect(fired.events.some((event) => event.kind === "message.sent")).toBe(true);
      const paused = record.commit({
        id: "pause",
        kind: "checkin.disable",
        at: now,
        payload: { checkInId },
      });
      expect(paused.receipt.error).toBeNull();
    } finally {
      record.close();
    }

    const host = await startEngineHost(run, staticDir);
    await page.clock.install({ time: now - 60_000 });
    await page.clock.pauseAt(now);
    await page.goto(host.url);
    await page.clock.resume();
    await page
      .getByTestId("bot-list")
      .getByTestId("bot")
      .filter({ hasText: "Saffronbell" })
      .click();
    // The routine's runs stand in one row; the run is under it.
    await page.getByTestId("routine-runs").filter({ hasText: name }).click();
    await page.locator("li[data-run]").getByTestId("task").click();
    const chat = page.getByTestId("transcript");
    const machine = computer ?? "this computer";
    const line = chat.getByTestId("engine-line");
    await expect(line).toHaveCount(1);
    // The routine keeps New York's time, named where the browser is in another zone.
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const zone = here === "America/New_York" ? "" : " New York time";
    const notice = `“${name}” didn't run yesterday: ${machine} was asleep or Clawtrate was closed at 7:30 AM${zone}.`;
    await expect(line).toHaveText(notice);
    await expect(chat).not.toContainText("was missed at");
    // Paused since, it runs once from its line, in a chat of its own as each of its runs does.
    const review = chat.getByTestId("run-review");
    await expect(review).toHaveAccessibleName(`What Run now runs: ${name}`);
    await expect(review.getByTestId("run-review-name")).toHaveText(name);
    await expect(review.getByTestId("run-review-text")).toHaveText("Check the garden.");
    await expect(review.getByTestId("run-review-where")).toHaveText(
      "Runs in a new chat with Saffronbell",
    );
    await expect(review).toContainText(
      "Runs the saved routine once, leaves its schedule as it is and keeps it paused.",
    );
    const runOnce = review.getByRole("button", { name: `Run once now: ${name}`, exact: true });
    await runOnce.click();
    await expect(runOnce).toHaveCount(0);
    await expect(review).toHaveCount(0);
    await expect(line).toHaveText(notice);
    await expect(page.locator("li[data-run]")).toHaveCount(2);
    // The way to that chat stands under the line.
    await chat.getByRole("button", { name: `Open chat: ${name}` }).click();
    await expect(line).toHaveCount(0);
    await expect(chat).toContainText("Check the garden.");
  } finally {
    cleanUpEngine(run);
  }
});
