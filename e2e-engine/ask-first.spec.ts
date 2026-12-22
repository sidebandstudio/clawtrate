// "Ask before changes" over the engine: on for a new bot; a press turns it off in the bot's
// record, which a second window reads; a press turns it on again. A bot made in New bot as it
// opens asks before its first change, on an approval card.

import { expect, test, type Page } from "@playwright/test";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { SAID, startScriptEngine } from "./script-engine.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

async function askFirst(page: Page, name: string, url = URL) {
  await page.goto(url);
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

test("Ask before changes: on for a new bot, off from the record in a second window", async ({
  page,
  context,
}) => {
  await seedBot(URL, "Heron");
  const row = await askFirst(page, "Heron");
  await expect(row).toBeChecked();
  await expect(page.getByTestId("bot-ask-first-line")).toHaveText(
    "Heron asks you before it changes anything or runs a command that changes something.",
  );

  await row.click();
  await expect(row).not.toBeChecked();
  await expect(row).toBeEnabled();

  const second = await askFirst(await context.newPage(), "Heron");
  await expect(second).not.toBeChecked();

  await row.click();
  await expect(row).toBeChecked();
  await expect(second).toBeChecked();
});

test("#3747: a bot made in New bot as it opens asks before its first change, on an approval card", async ({
  page,
}) => {
  const own = await startScriptEngine();
  try {
    // A bot already there, so New bot opens as itself and not as first-bot setup.
    await seedBot(own.url, "Heron");
    await page.goto(own.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Wren");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the plan.");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog
      .getByRole("radiogroup", { name: "Subscriptions" })
      .getByRole("radio")
      .first()
      .click();
    const asking = dialog.getByRole("radiogroup", { name: "Ask before changes" });
    await expect(asking.getByRole("radio", { name: "Ask me first" })).toBeChecked();
    await expect(
      asking.getByRole("radio", { name: "Let it work without asking" }),
    ).not.toBeChecked();
    // Create and ask sends the first request as the bot's first message (#3734).
    await dialog.getByRole("textbox", { name: "First request" }).fill("Tidy the plan.");
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);

    const transcript = page.getByTestId("transcript");
    const approval = page.getByTestId("approval-card");
    await expect(approval).toContainText("plan.md");
    await expect(transcript.getByText(SAID.tidied)).toHaveCount(0);
    await approval.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(transcript.getByText(SAID.tidied)).toBeVisible();
  } finally {
    await own.stop();
  }
});
