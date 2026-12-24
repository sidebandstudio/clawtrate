// "Messages from other bots" at the foot of a bot's Settings tab, over the engine: every bot for a
// new bot; each choice is written to the bot's record, which a second window reads.

import { expect, test, type Page } from "@playwright/test";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

async function botMessages(page: Page, name: string) {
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
  const choice = tab.getByRole("button", { name: /^Messages from other bots: / });
  return {
    shows: (words: string) =>
      expect(choice).toHaveAccessibleName(`Messages from other bots: ${words}`),
    choose: async (words: string) => {
      await choice.click();
      await page
        .getByRole("menu", { name: "Messages from other bots" })
        .getByRole("menuitemradio", { name: words, exact: true })
        .click();
    },
    bot: (name: string) => tab.getByTestId("bot-messages-bot").getByRole("switch", { name }),
  };
}

test("#3550: Messages from other bots: each choice is the bot's record, read in a second window", async ({
  page,
  context,
}) => {
  await seedBot(URL, "Kestrel");
  await seedBot(URL, "Siskin");
  await seedBot(URL, "Dunlin");
  const first = await botMessages(page, "Kestrel");
  await first.shows("Every bot");

  await first.choose("Every bot except…");
  await expect(first.bot("Siskin")).toBeChecked();
  await first.bot("Siskin").click();
  await expect(first.bot("Siskin")).not.toBeChecked();
  await expect(first.bot("Siskin")).toBeEnabled();

  const second = await botMessages(await context.newPage(), "Kestrel");
  await second.shows("Every bot except…");
  await expect(second.bot("Siskin")).not.toBeChecked();
  await expect(second.bot("Dunlin")).toBeChecked();

  await first.choose("No bot");
  await second.shows("No bot");
  await first.choose("Every bot");
  await second.shows("Every bot");
});
