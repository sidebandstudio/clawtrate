// Settings is a page in the window, not a dialog: its list of sections stands in the rail where
// the bots were, and the section in the main pane where the chat was. One locator for both.

import { expect, type Locator, type Page } from "@playwright/test";

/** Settings as shown: its list and its section. `.first()` for one element (visible or not). */
export const settingsPage = (page: Page): Locator =>
  page.getByRole("navigation", { name: "Settings" }).or(page.getByTestId("settings"));

/**
 * Add computer, on to the field for a setup code: at once where nothing names another computer, by
 * its link where one is named or the look for them isn't over.
 */
export async function openSetupCode(page: Page): Promise<Locator> {
  await settingsPage(page)
    .getByRole("button", { name: /^Add computer/ })
    .click();
  const sheet = page.getByTestId("other-computer");
  const link = page.getByTestId("add-machine").getByRole("button", { name: /^Have a setup code/ });
  await expect(sheet.or(link)).toBeVisible();
  if (await link.isVisible()) await link.click();
  return sheet;
}
