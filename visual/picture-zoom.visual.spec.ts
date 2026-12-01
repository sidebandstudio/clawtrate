// A screenshot a bot hands over, read at detail size (F-117): it opens in the large view fitted
// to the window, zooms in on its small text, and zooms in the Work pane's body too. Dark, at
// 1440 and phone width. The scene is `artifact-picture` (apps/desktop/src/fixture/bot-files.ts),
// its screenshot made up and drawn in the fixture (bot-screenshot.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NAME = "cache-report.png";

const open = (page: Page) =>
  openFixture(page, `scene=artifact-picture&${OTTO_DISK}&panel=closed`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const body = (page: Page) => reader(page).getByRole("group", { name: NAME, exact: true });
const viewer = (page: Page) => page.getByTestId("picture-viewer");
const level = (page: Page, where: "body" | "viewer") =>
  (where === "body" ? body(page) : viewer(page)).locator(".picture-zoom-level");

/** The screenshot open in the Work pane, drawn at fit. */
async function inPane(page: Page) {
  await open(page);
  const card = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(NAME, { exact: true }) })
    .locator(".bot-file-open");
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(reader(page)).toHaveAttribute("data-body", "picture");
  await expect
    .poll(() =>
      body(page)
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBe(1600);
}

/** Nothing hovered or focused, so a picture shows only what stays on screen. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`picture zoom ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-117: a screenshot opens larger fitted to the window, focus on Close", async ({
      page,
    }) => {
      await inPane(page);
      await body(page).focus();
      await page.keyboard.press("Enter");
      await expect(viewer(page)).toBeVisible();
      await expect(viewer(page).getByRole("button", { name: "Close" })).toBeFocused();
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`picture-zoom-fit-dark-${size.name}.png`);
      // Escape closes it and focus goes back to the picture it was opened from.
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toHaveCount(0);
      await expect(body(page)).toBeFocused();
    });

    test("F-117: zoomed in on its small text in the large view", async ({ page }) => {
      await inPane(page);
      await body(page).focus();
      await page.keyboard.press("Enter");
      const picture = viewer(page).getByRole("img", { name: NAME });
      const box = (await picture.boundingBox())!;
      // A double click on the table goes to actual size there; `+` twice is 200%.
      await picture.dblclick({ position: { x: box.width * 0.3, y: box.height * 0.22 } });
      await expect(level(page, "viewer")).toHaveText("100%");
      await page.keyboard.press("+");
      await page.keyboard.press("+");
      await expect(level(page, "viewer")).toHaveText("200%");
      // Zoomed in, the arrow keys pan: Left back to the folders' names.
      for (let press = 0; press < 6; press++) await page.keyboard.press("ArrowLeft");
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`picture-zoom-in-dark-${size.name}.png`);
      // `0` fits it again.
      await page.keyboard.press("0");
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });

    test("F-117: the wheel zooms around the pointer up to 800% of the screenshot's own size", async ({
      page,
    }) => {
      await inPane(page);
      await body(page).focus();
      await page.keyboard.press("Enter");
      const picture = viewer(page).getByRole("img", { name: NAME });
      const box = (await picture.boundingBox())!;
      // On a "Clear" in the table's Plan column, a 10 px word in the 1600 by 1000 screenshot.
      await page.mouse.move(box.x + (box.width * 1275) / 1600, box.y + (box.height * 230) / 1000);
      for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, -400);
      await expect(level(page, "viewer")).toHaveText("800%");
      await page.mouse.wheel(0, -400);
      await expect(level(page, "viewer")).toHaveText("800%");
      await settle(page);
      await expect(page).toHaveScreenshot(`picture-zoom-max-dark-${size.name}.png`);
    });

    test("F-117: Open larger in the Work pane's zoom group opens the large view, and focus comes back", async ({
      page,
    }) => {
      await inPane(page);
      const open = body(page).getByRole("button", { name: "Open larger", exact: true });
      await expect(open).toHaveAttribute("aria-haspopup", "dialog");
      await open.click();
      await expect(viewer(page)).toBeVisible();
      await expect(viewer(page).getByRole("button", { name: "Close" })).toBeFocused();
      // The large view is already larger: its group has no such button.
      await expect(viewer(page).getByRole("button", { name: "Open larger" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toHaveCount(0);
      await expect(body(page)).toBeFocused();
    });

    test("F-117: the Work pane's picture zoomed in where it is", async ({ page }) => {
      await inPane(page);
      const picture = body(page).locator("img");
      const box = (await picture.boundingBox())!;
      await picture.dblclick({ position: { x: box.width * 0.2, y: box.height * 0.22 } });
      await expect(level(page, "body")).toHaveText("100%");
      await rest(page);
      await expect(page).toHaveScreenshot(`picture-zoom-pane-dark-${size.name}.png`);
    });
  });
}
