// A bot's settings are a page in its Work pane, opened by the gear beside Close. The pane opens on
// the page it was left on, so after a reload, or a second time, it may already be there, with Back
// in the gear's place.

import { expect, type Page } from "@playwright/test";

/** The open bot's Settings page, in a Work pane already shown: by its gear, or already there. */
export async function openBotSettings(page: Page): Promise<void> {
  const pane = page.getByTestId("work-panel");
  const title = pane.getByRole("heading", { name: "Settings", exact: true });
  const gear = pane.getByRole("button", { name: "Bot settings" });
  await expect(title.or(gear)).toBeVisible();
  if (await gear.isVisible()) await gear.click();
  await expect(title).toBeVisible();
}

/**
 * One of the open bot's instruction files, from its Settings' first section (#3599): How it works
 * (AGENTS.md) or Personality (SOUL.md). Returns the Settings region the editor is drawn in.
 */
export async function openInstructions(
  page: Page,
  row: "How it works" | "Personality" = "How it works",
) {
  await openBotSettings(page);
  const settings = page.getByTestId("work-panel").getByRole("region", { name: "Bot settings" });
  const back = settings.getByRole("button", { name: "Back to settings" });
  if (await back.isVisible()) await back.click();
  await settings.getByRole("button", { name: new RegExp(`^${row}`) }).click();
  await expect(settings.getByRole("heading", { name: row, exact: true })).toBeVisible();
  return settings;
}
