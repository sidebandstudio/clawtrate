// F-042: a bot's model in its settings (docs/design/bots.md section 9), on the engine: the model
// chosen from the Model menu, and one typed by its id, are what the engine then keeps in the bot's
// `bot.json`, and what a fresh page's settings read back. The web host's scripted agents list no
// model with effort levels, so no Effort control is drawn here (`ModelPair`: on the engine, a
// model with no levels has none).

import { expect, test, type Page } from "@playwright/test";
import { keptBot } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

/** The bot's settings, in the Work pane's Settings tab, on a fresh page. */
async function botSettings(page: Page, name: string) {
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  const settings = page.getByTestId("bot-settings");
  await expect(settings).toBeVisible();
  return settings;
}

test("F-042: the model chosen in a bot's settings is the engine's, and read back", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Linden");
  let settings = await botSettings(page, "Linden");
  const model = settings.getByTestId("model-select");
  await expect(model).toHaveAccessibleName("Model: gpt-5");
  await expect(settings.getByTestId("effort-select")).toHaveCount(0);

  // The agent's default, from the menu.
  await model.click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitemradio", { name: "Codex's default" })
    .click();
  await expect(model).toHaveAccessibleName("Model: Codex's default");
  await expect.poll(() => keptBot(botId)?.model).toBeNull();
  settings = await botSettings(page, "Linden");
  await expect(settings.getByTestId("model-select")).toHaveAccessibleName("Model: Codex's default");

  // A model the menu doesn't list, by its id.
  await settings.getByTestId("model-select").click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitem", { name: /^Use another model/ })
    .click();
  const id = settings.getByTestId("model-id");
  await id.fill("gpt-5-mini");
  await id.press("Enter");
  await expect(settings.getByTestId("model-select")).toHaveAccessibleName("Model: gpt-5-mini");
  await expect.poll(() => keptBot(botId)?.model).toBe("gpt-5-mini");
  settings = await botSettings(page, "Linden");
  await expect(settings.getByTestId("model-select")).toHaveAccessibleName("Model: gpt-5-mini");
  expect(keptBot(botId)?.agent).toBe("codex");
});
