// The top of a long conversation whose latest page of history begins inside a run of many actions
// (#1670), at desktop and phone width, dark first. Read on to the run's start, the person's message
// heads the conversation with the run's line under it. A page that begins inside the run with no
// way to read before it shows the run's rows alone, as every such page did before; one whose
// earlier pages couldn't be read says so in one line above it.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone);
const SCENES = [
  {
    scene: "history-run-start",
    ready: async (page: import("@playwright/test").Page) => {
      await expect(
        page.getByTestId("transcript").locator('.msg[data-role="user"]').first(),
      ).toContainText("Please look through all the trail notes");
      await expect(page.getByTestId("earlier-not-shown")).toHaveCount(0);
    },
  },
  {
    scene: "history-earlier-not-shown",
    ready: (page: import("@playwright/test").Page) =>
      expect(page.getByTestId("earlier-not-shown")).toHaveText(
        "Earlier messages aren't shown here.",
      ),
  },
  {
    scene: "history-cut-in-run",
    ready: async (page: import("@playwright/test").Page) => {
      await expect(page.getByTestId("run-line").first()).toBeVisible();
      await expect(page.getByTestId("earlier-not-shown")).toHaveCount(0);
    },
  },
];

for (const theme of [...THEMES].reverse()) {
  for (const size of SHOWN) {
    test.describe(`earlier history ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const { scene, ready } of SCENES) {
        test(`#1670: the top of ${scene}`, async ({ page }) => {
          await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
          await ready(page);
          const transcript = page.getByTestId("transcript");
          await expect(transcript.getByTestId("run-line").first()).toBeVisible();
          // The top of the conversation: where the reader scrolls up to.
          await expect
            .poll(async () => {
              await transcript.evaluate((element) => (element.scrollTop = 0));
              await settle(page);
              return transcript.evaluate((element) => element.scrollTop);
            })
            .toBe(0);
          await page.evaluate(() => document.fonts.ready);
          await expect(page).toHaveScreenshot(`history-${scene}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}
