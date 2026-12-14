// Settings is a page in the window, not a dialog: its list of sections stands in the rail where
// the bots were, and the section in the main pane where the chat was. One locator for both.

import type { Locator, Page } from "@playwright/test";

/** Settings as shown: its list and its section. `.first()` for one element (visible or not). */
export const settingsPage = (page: Page): Locator =>
  page.getByRole("navigation", { name: "Settings" }).or(page.getByTestId("settings"));
