// A bot's check-ins on the engine: the engine keeps them as routines, on its own schedule, and has
// no heartbeat setting of a bot's own. So Settings offers no Check-ins, a bot's routines show no
// check-ins above them, and the engine answers no check-in command; a bot's check-ins are made,
// changed and run as its routines (routines.spec.ts, routines-edit.spec.ts).

import { expect, test } from "@playwright/test";
import { NOT_AVAILABLE } from "../packages/engine-client/src/errors.ts";
import { seedBot, seedCommand } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

test("F-201: on the engine a bot's check-ins are its routines: Settings has no Check-ins, its routines show none above them, and no check-in command is answered", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Sundew");
  await page.goto(URL);
  // ⌘, is the shell's once it is up, as ⌘N is (new-bot.spec.ts): pressed before, it's lost.
  await expect(page.getByTestId("plus")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: /^Check-ins/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  await page.getByRole("button", { name: "Routines", exact: true }).click();
  const view = page.getByTestId("routines-view");
  // No routine on the engine yet: the templates lead, and no check-in shows above them.
  await expect(view.getByTestId("routine-templates")).toContainText("Create your first routine");
  await expect(view.getByTestId("routines-check-ins")).toHaveCount(0);
  await expect(view.getByTestId("check-in-summary")).toHaveCount(0);

  await expect(seedCommand(URL, () => ({ type: "refreshCheckIns", botId }))).rejects.toThrow(
    NOT_AVAILABLE,
  );
});
