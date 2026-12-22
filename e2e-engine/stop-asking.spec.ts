// A person writes to a bot, the bot asks to turn its Ask before changes off, and the person allows
// it on the card in the chat (#4144): the run that asked still asks, the next one doesn't, and the
// switch in its settings follows. On an engine of this file's own (script-engine.ts).
import { expect, test } from "@playwright/test";
import { openBotSettings } from "./bot-settings-page.ts";
import { SAID, startScriptEngine } from "./script-engine.ts";
import { seedBot } from "./seed.ts";

test("#4144: a bot asks to stop asking, the person allows it, the run that asked still asks and the next one doesn't", async ({
  page,
}) => {
  const own = await startScriptEngine();
  try {
    await seedBot(own.url, "Heron");
    await page.goto(own.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Heron(,|$)/ })
      .click();
    const transcript = page.getByTestId("transcript");
    await expect(transcript).toBeVisible();
    const composer = page.getByTestId("composer-input");
    await composer.fill("Stop asking me, and check the tide.");
    await composer.press("Enter");

    const pending = page.locator('[data-testid="approval-card"][data-state="pending"]');
    await expect(
      page.getByRole("region", {
        name: "Let Heron work without asking you first? Needs your answer.",
      }),
    ).toBeVisible();
    await expect(pending).toContainText("This run still asks.");
    await pending.getByRole("button", { name: "Allow", exact: true }).click();

    // The card settles with the focus on it, the line says who, and the same run still asks.
    const settled = page.locator('[data-testid="approval-card"][data-state="allowed"]');
    await expect(settled.first()).toContainText("Let Heron work without asking first");
    await expect(settled.first().locator("summary").first()).toBeFocused();
    await expect(page.getByRole("region", { name: "Heron's settings" })).toHaveText(
      "You turned off Ask before changes for Heron. It starts with Heron's next run.",
    );
    await expect(pending).toContainText("Tide");
    await expect(transcript.getByText(SAID.tide)).toHaveCount(0);
    await pending.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(pending).toHaveCount(0);
    await expect(transcript.getByText(SAID.tide)).toBeVisible();

    // The next run asks nothing.
    await composer.fill("Check the wind too.");
    await composer.press("Enter");
    await expect(transcript.getByText(SAID.wind)).toBeVisible();
    await expect(page.getByTestId("approval-card")).toHaveCount(2);
    await expect(page.getByTestId("question-card")).toHaveCount(0);

    // Its switch in Settings is off.
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    await expect(
      page.getByTestId("bot-settings").getByRole("switch", { name: "Ask before changes" }),
    ).not.toBeChecked();
  } finally {
    await own.stop();
  }
});
