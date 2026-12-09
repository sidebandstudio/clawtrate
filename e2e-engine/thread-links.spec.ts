// A thread linked in a message on the engine: "@" lists the bot's other tasks, one chosen is a
// chip, and the message sent with it shows the thread it links.

import { expect, test } from "@playwright/test";
import { seedBot, seedTask } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

test('"@" on the engine lists a task, and the message sent with it links that thread', async ({
  page,
}) => {
  const botId = await seedBot(URL, "Fern");
  await seedTask(URL, botId, "Bed notes");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Fern\b/ })
    .click();
  const field = page.getByTestId("composer-input");
  await expect(field).toBeVisible();
  await field.fill("@");
  const row = page.getByRole("option", { name: /Bed notes/ });
  await expect(row).toBeVisible();
  await row.click();
  const chip = page.locator(".composer").getByTestId("thread-chip");
  await expect(chip).toContainText("Bed notes");
  await field.fill("Look at the beds");
  await field.press("Enter");
  const sent = page.getByTestId("transcript").locator(".thread-link");
  await expect(sent).toContainText("Bed notes");
  await expect(page.locator(".composer").getByTestId("thread-chip")).toHaveCount(0);
});
