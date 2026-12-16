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
