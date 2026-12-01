// A presentation a bot hands over, opened in the Work pane (F-652): each of three decks just
// opened (a talk of bullets, a report with a picture, a two-column slide and a table, a briefing
// that leans on its layout and master), a slide with its notes open, and one that can't be read.
// Dark, at 1440 and phone width. The scene is `artifact-deck` (apps/desktop/src/fixture/
// bot-files.ts); its decks are made up and built in plain code (packages/ui/test/pptx-fixtures.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-deck&${OTTO_DISK}&panel=closed`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const slides = (page: Page) => reader(page).locator(".pptx-slide");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** Open `name` in the pane and wait for it, with nothing hovered or focused. */
async function show(page: Page, name: string, body: "pptx" | "none") {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  if (body === "pptx")
    await expect
      .poll(() =>
        reader(page)
          .locator("img")
          .evaluateAll((images: HTMLImageElement[]) => images.every((img) => img.complete)),
      )
      .toBe(true);
  await rest(page);
}

async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`presentation ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [name, picture] of [
      ["crew-talk.pptx", "deck-talk"],
      ["repairs-report.pptx", "deck-pictures"],
      ["rota-briefing.pptx", "deck-inherited"],
    ] as const)
      test(`F-652: ${name} just opened matches its baseline`, async ({ page }) => {
        await open(page);
        await show(page, name, "pptx");
        await expect(slides(page).first()).toBeVisible();
        await expect(page).toHaveScreenshot(`${picture}-dark-${size.name}.png`);
      });

    test("F-652: a slide with its notes open", async ({ page }) => {
      await open(page);
      await show(page, "crew-talk.pptx", "pptx");
      const second = slides(page).nth(1);
      await second.locator("summary").click();
      await second.evaluate((slide) => slide.scrollIntoView({ block: "start" }));
      await rest(page);
      await expect(second.locator(".pptx-notes")).toContainText(
        "Photos of the bridge are on the next slide.",
      );
      await expect(page).toHaveScreenshot(`deck-notes-dark-${size.name}.png`);
    });

    test("F-652: a presentation that can't be read falls back to its facts and one sentence", async ({
      page,
    }) => {
      await open(page);
      await show(page, "old-slides.pptx", "none");
      await expect(reader(page).getByTestId("artifact-cannot")).toContainText(
        "This presentation can't be shown here. Download saves it as it is.",
      );
      await expect(page).toHaveScreenshot(`deck-fallback-dark-${size.name}.png`);
    });
  });
}
