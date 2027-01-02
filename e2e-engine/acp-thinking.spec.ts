// An agent that speaks ACP and offers a thinking level (#6989), on an engine of its own
// (opencode-engine.ts): Kiro's own adapter, on its stand-in program (`fake-kiro.mjs`) with a setting
// of category "thought_level", three levels and the middle one in force. The engine's look reads
// the levels, a bot on the agent's own model shows them in its settings, and the level chosen is
// set on the agent's session before the next message goes, which the stand-in answers with the
// level it ran at. No real agent program runs.

import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { startAcpEngine } from "./opencode-engine.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const FAKE_KIRO = fileURLToPath(
  new URL("../packages/agents/test/acp/fake-kiro.mjs", import.meta.url),
);

test("#6989: a bot on an ACP agent with a thinking level offers its levels in its settings, and the level chosen is set before its next message", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "ready", undefined, {
    script: FAKE_KIRO,
    env: { FAKE_KIRO_EFFORTS: "1" },
  });
  try {
    await engine.open(page);
    // A bot made from the first run on Kiro, asked one first request.
    await page
      .getByTestId("first-run")
      .getByRole("button", { name: "Set up your first bot" })
      .click();
    const dialog = page.getByTestId("new-bot");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Kip");
    await dialog
      .getByRole("textbox", { name: "What is it for?" })
      .fill("Keeps the notes in order.");
    await dialog.locator('[data-value="kiro:kiro"]').click();
    await dialog.getByRole("textbox", { name: "First request" }).fill("Say hello.");
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    const transcript = page.getByTestId("transcript");
    // It runs at the level the agent has in force, the one its settings show.
    await expect(transcript.getByText("On auto, thinking medium.", { exact: true })).toBeVisible();

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const settings = page.getByTestId("bot-settings");
    await expect(settings.getByTestId("model-select")).toHaveAccessibleName("Model: auto");
    const effort = settings.getByTestId("effort-select");
    await expect(effort).toHaveAccessibleName("How hard it thinks: Medium");
    await effort.click();
    const levels = page
      .getByRole("menu", { name: "How hard it thinks" })
      .getByRole("menuitemradio");
    await expect(levels).toHaveText([/^Low/, /^Medium/, /^High/]);
    await levels.filter({ hasText: /^High/ }).click();
    await expect(effort).toHaveAccessibleName("How hard it thinks: High");

    const composer = page.getByTestId("composer-input");
    await composer.fill("Say hello again.");
    await composer.press("Enter");
    // Set on the agent's session before the message went: the stand-in ran at it.
    await expect(transcript.getByText("On auto, thinking high.", { exact: true })).toBeVisible();
  } finally {
    await engine.close();
  }
});
