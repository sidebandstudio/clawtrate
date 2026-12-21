// A message opened from search, against approved records, at 1440 and at phone width, dark and
// light (#3852): the results with the exact matches first, then the older message landed on,
// ringed, with the search line above the composer; and at phone width, a message taller than the
// chat landed on at its top. A message whose item leaves the record has no Found line. The
// fixture's messages are made up (apps/desktop/src/fixture/search.ts); the way back to the draft
// is checked against a real engine in e2e-engine/search-return.spec.ts.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";

const TERM = "transcode cache";
/** The older message's row, by its excerpt, cut near the match, and a line of the message itself. */
const OLDER_ROW = "/var/lib/transcode-cache";
const OLDER = "Should I clear the transcode cache?";

const palette = (page: Page) => page.getByTestId("search-palette");
const messages = (page: Page) =>
  palette(page).getByTestId("search-group-messages").getByRole("option");

/** Words found only far down the tall message, which lands at its top. */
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

      test("#3852: an older message landed on and ringed, with its Found line", async ({
        page,
      }) => {
        await results(page, theme);
        await messages(page).filter({ hasText: OLDER_ROW }).click();
        await expect(palette(page)).toHaveCount(0);
        const unit = page.locator(".transcript .msg-unit[data-found]");
        await expect(unit).toHaveAttribute("data-found", "ring");
        await expect(unit).toContainText(OLDER);
        await expect(unit).toBeInViewport();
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

    test("#3876: a message taller than the chat, landed on at its top", async ({ page }) => {
      await results(page, theme, DEEP);
      await messages(page).first().click();
      await expect(palette(page)).toHaveCount(0);
      const unit = page.locator(".transcript .msg-unit[data-found]");
      await expect(unit).toContainText("Pruning unused images is also safe");
      const view = (await page.getByTestId("transcript").boundingBox())!;
      const header = (await page.locator(".conversation-header").boundingBox())!;
      const box = (await unit.boundingBox())!;
      // Taller than the chat: its top in view, under the header.
      expect(box.height).toBeGreaterThan(view.height);
      expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
      expect(box.y).toBeLessThan(view.y + view.height / 2);
      await expect(page.getByTestId("found-line")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`search-found-tall-${theme}-${PHONE.name}.png`);
    });
  });
}

test.describe("1440 dark, a found item that leaves the record", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );

  test("#3876: a found message the record no longer holds takes its Found line and ring away", async ({
    page,
  }) => {
    await results(page, "dark");
    await messages(page).filter({ hasText: OLDER_ROW }).click();
    await expect(page.getByTestId("found-line")).toBeVisible();
    // The history read again without that message.
    await page.evaluate((said) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const items = transcript.items.filter(
          (item) =>
            !item.blocks.some((block) => block.kind === "text" && block.text.includes(said)),
        );
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...transcript, items } } };
      });
    }, OLDER);
    await expect(page.getByTestId("transcript").getByText(OLDER)).toHaveCount(0);
    await expect(page.getByTestId("found-line")).toHaveCount(0);
    await expect(page.locator(".transcript [data-found]")).toHaveCount(0);
  });
});
