// A message opened from search, against approved records, at 1440 and at phone width, dark and
// light (#3852): the results with the exact matches first, then the older message landed on,
// marked, with the search line above the composer and the newer message with the same words named
// under it, the words marked in it; and at phone width, a message taller than the chat landed on
// where the words are first marked. The fixture's messages are made up
// (apps/desktop/src/fixture/search.ts); the way back to the draft is checked against a real engine
// in e2e-engine/search-return.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";

const TERM = "transcode cache";
/** The older message's row, by its excerpt, cut near the match, and a line of the message itself. */
const OLDER_ROW = "/var/lib/transcode-cache";
const OLDER = "Should I clear the transcode cache?";

const palette = (page: Page) => page.getByTestId("search-palette");
const messages = (page: Page) =>
  palette(page).getByTestId("search-group-messages").getByRole("option");

/** Words found only far down the tall message. */
const DEEP = "pruning unused images";

async function results(page: Page, theme: (typeof THEMES)[number], term = TERM) {
  await openFixture(page, "scene=main&bot=pip&task=agent:pip:week&search=on", theme);
  await page.keyboard.press("ControlOrMeta+K");
  const field = palette(page).getByRole("combobox", { name: "Search" });
  await expect(field).toBeFocused();
  await page.keyboard.type(term);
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

const PHONE = SIZES.find((each) => each.phone)!;
for (const theme of THEMES) {
  test.describe(`${PHONE.name} ${theme}, a tall message`, () => {
    test.use(contextFor(PHONE, theme));

    test("#3852: a message taller than the chat, landed on where the words are first marked", async ({
      page,
    }) => {
      await results(page, theme, DEEP);
      await messages(page).first().click();
      await expect(palette(page)).toHaveCount(0);
      const unit = page.locator(".transcript .msg-unit[data-found]");
      await expect(unit).toContainText("Pruning unused images is also safe");
      const view = (await page.getByTestId("transcript").boundingBox())!;
      // Its top is out of view; the marked words are in it.
      expect((await unit.boundingBox())!.y).toBeLessThan(view.y);
      await expect(unit.getByText("Pruning unused images is also safe")).toBeInViewport();
      await settle(page);
      await expect(page).toHaveScreenshot(`search-found-tall-${theme}-${PHONE.name}.png`);
    });
  });
}
