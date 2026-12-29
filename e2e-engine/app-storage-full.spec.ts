import { expect, test } from "@playwright/test";
import type { AppRecordsPage } from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

test("#7301: a full device warns before an offline entry can be lost and keeps every entry once space returns", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    await seedTask(url, bot, "Exercises");
    await openTask(page, url, "Pip", "Exercises");
    const field = page.getByTestId("composer-input");
    await field.fill("Make a workout tracker");
    await field.press("Enter");
    const card = page.getByTestId("app-card");
    await card.getByRole("button", { name: "Save to Apps" }).click({ timeout: 15_000 });
    await card.getByRole("button", { name: "Open in Apps" }).click();
    const view = page.getByTestId("apps-view");
    const inside = view.frameLocator("iframe");
    const log = inside.getByRole("button", { name: "Log set" });
    const reps = inside.getByLabel("Reps", { exact: true });
    const saved = async () => {
      const { records } = await seedCommand<AppRecordsPage>(url, (stamp, state) => ({
        type: "readAppRecords",
        appId: state.apps![0]!.id,
        stamp,
      }));
      return records.map(({ values }) => values.reps).toSorted();
    };

    // The first set is on the engine. The second fits on this device while it is offline.
    await log.click();
    await expect(inside.getByRole("button", { name: "Remove Squat 60 kg × 5" })).toBeVisible();
    await expect.poll(saved).toEqual([5]);
    await engine.drop();
    await expect(view.getByText("Not connected")).toBeVisible();
    await reps.fill("4");
    await log.click();
    await expect(view.getByRole("group", { name: "1 entry waiting" })).toBeVisible();

    // Fill this origin's storage to the last character. The web host has no second copy on disk.
    await reps.fill("3");
    await page.evaluate(() => {
      let kept = "";
      for (let size = 1 << 23; size >= 1; size >>= 1) {
        const next = kept + "x".repeat(size);
        try {
          localStorage.setItem("filler", next);
          kept = next;
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "QuotaExceededError")) throw error;
        }
      }
    });
    await log.click();
    const warning = view.getByRole("group", { name: "2 entries not saved" });
    await expect(warning.getByRole("alert")).toContainText("Quitting now will lose 1 entry.");
    await expect(warning).not.toContainText("Saves when you’re back online");

    // No more presses. Leave before reconnecting so only what was kept can be sent.
    await page.evaluate(() => localStorage.removeItem("filler"));
    await expect(view.getByRole("group", { name: "2 entries waiting" })).toContainText(
      "Saves when you’re back online",
      { timeout: 15_000 },
    );
    await page.goto("about:blank");
    await engine.back();
    await page.goto(url);
    for (const count of [5, 4, 3]) {
      await expect(
        inside.getByRole("button", { name: `Remove Squat 60 kg × ${count}` }),
      ).toBeVisible();
    }
    await expect.poll(saved).toEqual([3, 4, 5]);
  } finally {
    await engine.stop();
  }
});
