// "Who can ask this bot" on a bot's Settings tab, over the engine: all your bots for a new bot;
// each choice is written to the bot's record, which a second window reads.

import { expect, test, type Page } from "@playwright/test";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

async function whoCanAsk(page: Page, name: string) {
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  const tab = pane.getByTestId("bot-settings");
  return {
    choice: tab.getByRole("combobox", { name: "Who can ask this bot" }),
    bot: (name: string) => tab.getByTestId("who-can-ask-bot").getByRole("switch", { name }),
  };
}

test("Who can ask this bot: each choice is the bot's record, read in a second window", async ({
  page,
  context,
}) => {
  await seedBot(URL, "Kestrel");
  await seedBot(URL, "Siskin");
  await seedBot(URL, "Dunlin");
  const first = await whoCanAsk(page, "Kestrel");
  await expect(first.choice).toHaveValue("all");

  await first.choice.selectOption("chosen");
  await expect(first.bot("Siskin")).toBeChecked();
  await first.bot("Siskin").click();
  await expect(first.bot("Siskin")).not.toBeChecked();
  await expect(first.bot("Siskin")).toBeEnabled();

  const second = await whoCanAsk(await context.newPage(), "Kestrel");
  await expect(second.choice).toHaveValue("chosen");
  await expect(second.bot("Siskin")).not.toBeChecked();
  await expect(second.bot("Dunlin")).toBeChecked();

  await first.choice.selectOption("none");
  await expect(second.choice).toHaveValue("none");
  await first.choice.selectOption("all");
  await expect(second.choice).toHaveValue("all");
});
