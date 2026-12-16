// "Ask before changes" on a bot's Settings tab, over the engine: off for a new bot; a press turns
// it on in the bot's record, which a second window reads; a press turns it off again.

import { expect, test, type Page } from "@playwright/test";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

async function askFirst(page: Page, name: string) {
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  return pane.getByTestId("bot-settings").getByRole("switch", { name: "Ask before changes" });
}

test("Ask before changes: off for a new bot, on from the record in a second window", async ({
  page,
  context,
}) => {
  await seedBot(URL, "Heron");
  const row = await askFirst(page, "Heron");
  await expect(row).not.toBeChecked();
  await expect(page.getByTestId("bot-ask-first-line")).toHaveText(
    "Heron asks you before it changes anything or runs a command that changes something.",
  );

  await row.click();
  await expect(row).toBeChecked();
  await expect(row).toBeEnabled();

  const second = await askFirst(await context.newPage(), "Heron");
  await expect(second).toBeChecked();

  await row.click();
  await expect(row).not.toBeChecked();
  await expect(second).not.toBeChecked();
});
