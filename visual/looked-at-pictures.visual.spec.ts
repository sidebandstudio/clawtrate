// Pictures a bot only looked at (F-678): under its reply they are one quiet line, "Looked at 4
// pictures", that opens to them small; pictures it made stay full size, first. The scene is written
// in the gateway's own shapes (apps/desktop/src/fixture/pictures.ts, `pictures-looked`); the flag is
// read from the gateway's label in core (packages/core/test/looked-at-pictures.test.ts); the live
// check is e2e/ui-pictures.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, theme: "light" | "dark") =>
  openFixture(page, `scene=pictures-looked&${OTTO_DISK}&panel=closed`, theme);
const lines = (page: Page) => page.getByTestId("looked-at");
const reads = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((command) => command.type === "readChatPicture").length,
  );
/** Every picture on screen has drawn. */
const drawn = (page: Page) =>
  expect
    .poll(() =>
      page
        .getByTestId("picture")
        .evaluateAll((all) =>
          all.every(
            (each) =>
              each.getAttribute("data-state") === "shown" &&
              (each.querySelector("img") as HTMLImageElement | null)?.complete === true,
          ),
        ),
    )
    .toBe(true);

for (const size of [WIDE, PHONE])
  test.describe(`looked-at pictures ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test(`F-678: the lines closed, and a made picture above its line, at ${size.name}`, async ({
      page,
    }) => {
      await open(page, "dark");
      await expect(lines(page)).toHaveCount(2);
      await drawn(page);
      await lines(page).first().scrollIntoViewIfNeeded();
      await picture(page, `looked-at-closed-dark-${size.name}.png`);
    });

    test(`F-678: the line open, its pictures small, at ${size.name}`, async ({ page }) => {
      await open(page, "dark");
      await lines(page).first().locator("summary").click();
      await expect(lines(page).first().getByTestId("picture")).toHaveCount(4);
      await drawn(page);
      await lines(page).first().scrollIntoViewIfNeeded();
      await picture(page, `looked-at-open-dark-${size.name}.png`);
    });
  });

test.describe("looked-at pictures 1440 light", () => {
  test.use(contextFor(WIDE, "light"));
  test("F-678: the line open, light, at 1440", async ({ page }) => {
    await open(page, "light");
    await lines(page).first().locator("summary").click();
    await expect(lines(page).first().getByTestId("picture")).toHaveCount(4);
    await drawn(page);
    await lines(page).first().scrollIntoViewIfNeeded();
    await picture(page, "looked-at-open-light-1440.png");
  });
});

test.describe("looked-at pictures behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-678: pictures the bot only looked at are not drawn on its reply; the line says how many, and nothing is read until it opens", async ({
    page,
  }) => {
    await open(page, "dark");
    const [first, second] = [lines(page).first(), lines(page).nth(1)];
    await expect(first.locator("summary")).toHaveText("Looked at 4 pictures");
    await expect(second.locator("summary")).toHaveText("Looked at 1 picture");
    // Only the made picture is drawn full size, and only it was read.
    await expect(page.getByTestId("picture")).toHaveCount(1);
    await drawn(page);
    expect(await reads(page)).toBe(1);
    await expect(first).not.toHaveAttribute("open");
    await expect(first.locator("summary")).toHaveAccessibleName("Looked at 4 pictures");
  });

  test("F-678: with both kinds, the made picture comes first and the line sits under it", async ({
    page,
  }) => {
    await open(page, "dark");
    const second = lines(page).nth(1);
    const made = page.getByTestId("picture").first();
    await expect(made).toHaveAttribute("data-state", "shown");
    const madeBox = (await made.boundingBox())!;
    const lineBox = (await second.boundingBox())!;
    expect(lineBox.y).toBeGreaterThanOrEqual(madeBox.y + madeBox.height - 1);
    // Nothing in the reply is centred: the line starts where the picture does.
    expect(Math.abs(lineBox.x - madeBox.x)).toBeLessThanOrEqual(8);
  });

  test("F-678: by keyboard: Tab reaches the line, Enter and Space open and close it, the thumbnails follow in order, and focus stays on the line", async ({
    page,
  }) => {
    await open(page, "dark");
    const first = lines(page).first();
    const summary = first.locator("summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(first).toHaveAttribute("open", "");
    await expect(first.getByTestId("picture")).toHaveCount(4);
    await drawn(page);
    // The thumbnails follow the line in order.
    await page.keyboard.press("Tab");
    await expect(first.getByTestId("picture").first().locator(":focus")).toHaveCount(1);
    await summary.focus();
    await page.keyboard.press("Space");
    await expect(first).not.toHaveAttribute("open");
    await expect(summary).toBeFocused();
    await expect(first.getByTestId("picture")).toHaveCount(0);
  });

  test("F-678: a thumbnail opens the way any picture opens", async ({ page }) => {
    await open(page, "dark");
    const first = lines(page).first();
    await first.locator("summary").click();
    await drawn(page);
    await first.getByTestId("picture").nth(2).getByRole("button").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("F-678: closed again when the chat is opened again", async ({ page }) => {
    await open(page, "dark");
    await lines(page).first().locator("summary").click();
    await expect(lines(page).first()).toHaveAttribute("open", "");
    const rail = page.getByRole("navigation");
    await rail
      .getByText(/^Rotate the logs/)
      .first()
      .click();
    await expect(lines(page)).toHaveCount(0);
    await rail
      .getByText(/^Disk almost full/)
      .first()
      .click();
    await expect(lines(page).first()).toBeVisible();
    await expect(lines(page).first()).not.toHaveAttribute("open");
  });
});
