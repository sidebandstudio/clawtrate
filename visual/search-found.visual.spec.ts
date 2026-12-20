// A message opened from search, against approved records, at 1440 and at phone width, dark and
// light (#3852): the results with the exact matches first, then the older message landed on,
// marked, with the search line above the composer and the newer message with the same words named
// under it. The fixture's messages are made up (apps/desktop/src/fixture/search.ts); the way back
// to the draft is checked against a real engine in e2e-engine/search-return.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";

const TERM = "transcode cache";
/** The older message's row, by its excerpt, and a line of the message itself. */
const OLDER_ROW = "The usual suspects on a media box";
const OLDER = "Should I clear the transcode cache?";

const palette = (page: Page) => page.getByTestId("search-palette");
const messages = (page: Page) =>
  palette(page).getByTestId("search-group-messages").getByRole("option");

async function results(page: Page, theme: (typeof THEMES)[number]) {
  await openFixture(page, "scene=main&bot=pip&task=agent:pip:week&search=on", theme);
  await page.keyboard.press("ControlOrMeta+K");
  const field = palette(page).getByRole("combobox", { name: "Search" });
  await expect(field).toBeFocused();
  await page.keyboard.type(TERM);
  // Once nothing in view is pending, the live region speaks.
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3852: the results, the messages with the words as typed first, each newest first", async ({
        page,
      }) => {
        await results(page, theme);
        await expect(messages(page).first()).toHaveAttribute("aria-selected", "true");
        await settle(page);
        await expect(page).toHaveScreenshot(`search-found-results-${theme}-${size.name}.png`);
      });

      test("#3852: an older message landed on, marked, with the newer one named under it", async ({
        page,
      }) => {
        await results(page, theme);
        await messages(page).filter({ hasText: OLDER_ROW }).click();
        await expect(palette(page)).toHaveCount(0);
        const unit = page.locator(".transcript .msg-unit[data-found]");
        await expect(unit).toContainText(OLDER);
        await expect(unit).toBeInViewport();
        await expect(unit.getByTestId("found-note")).toHaveText(
          `There's a newer message about “${TERM}” below.Show it`,
        );
        await expect(page.getByTestId("found-line")).toContainText(`Found “${TERM}”`);
        await settle(page);
        await expect(page).toHaveScreenshot(`search-found-target-${theme}-${size.name}.png`);
      });
    });
  }
}
