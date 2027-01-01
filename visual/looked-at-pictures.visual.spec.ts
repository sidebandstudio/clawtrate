// Pictures a bot only looked at (F-682): under its reply they are one quiet line, "Looked at 4
// pictures", that opens to them small; pictures it made stay full size, first. The scene is written
// in the gateway's own shapes (apps/desktop/src/fixture/pictures.ts, `pictures-looked`) and opens on
// the gateway: the flag is read from the gateway's label in core
// (packages/core/test/looked-at-pictures.test.ts), and the engine marks no picture so.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, theme: "light" | "dark", scene = "pictures-looked") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&gateway=on`, theme);
/** The first reply in the middle of the view: clear of the task's header, its thumbnails under it. */
const replyInView = (page: Page) =>
  page
    .getByText("The cut is between the second and third frame.")
    .evaluate((each) => each.scrollIntoView({ block: "center" }));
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

    test(`F-682: the lines closed, and a made picture above its line, at ${size.name}`, async ({
      page,
    }) => {
      await open(page, "dark");
      await expect(lines(page)).toHaveCount(2);
      await drawn(page);
      await lines(page).first().scrollIntoViewIfNeeded();
      await picture(page, `looked-at-closed-dark-${size.name}.png`);
    });

    test(`F-682: the line open, its pictures small, at ${size.name}`, async ({ page }) => {
      await open(page, "dark");
      await lines(page).first().locator("summary").click();
      await expect(lines(page).first().getByTestId("picture")).toHaveCount(4);
      await drawn(page);
      await replyInView(page);
      await picture(page, `looked-at-open-dark-${size.name}.png`);
    });

    test(`#6792: one press keeps a failed thumbnail’s explanation open at ${size.name}`, async ({
      page,
    }) => {
      await open(page, "dark", "pictures-looked-odd");
      const press = (control: Locator) => (size.phone ? control.tap() : control.click());
      const first = lines(page).first();
      await press(first.locator("summary"));
      const failed = first.getByTestId("picture").nth(2);
      await expect(failed).toHaveAttribute("data-state", "failed");
      const about = failed.getByRole("button", { name: "About this picture" });
      const reason = failed.getByRole("note");
      await expect(reason).toBeHidden();
      // At the end of the chat, growing the row on hover moves it away from the pointer.
      const height = await failed.evaluate((box) => box.clientHeight);
      await press(about);
      await expect(about).toHaveAttribute("aria-expanded", "true");
      await expect(reason).toBeInViewport();
      expect(await failed.evaluate((box) => box.clientHeight)).toBe(height);
      await picture(failed, `looked-at-reason-dark-${size.name}.png`);
      await press(about);
      await expect(reason).toBeHidden();
      await press(failed.getByRole("button", { name: "Try again" }));
      await expect(failed).toHaveAttribute("data-state", "shown");
    });
  });

test.describe("looked-at pictures 1440 light", () => {
  test.use(contextFor(WIDE, "light"));
  test("F-682: the line open, light, at 1440", async ({ page }) => {
    await open(page, "light");
    await lines(page).first().locator("summary").click();
    await expect(lines(page).first().getByTestId("picture")).toHaveCount(4);
    await drawn(page);
    await replyInView(page);
    await picture(page, "looked-at-open-light-1440.png");
  });
});

test.describe("looked-at pictures behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-682: pictures the bot only looked at are not drawn on its reply; the line says how many, and nothing is read until it opens", async ({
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

  test("F-682: with both kinds, the made picture comes first and the line sits under it", async ({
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

  test("F-682: by keyboard: Tab reaches the line, Enter and Space open and close it, the thumbnails follow in order, and focus stays on the line", async ({
    page,
  }) => {
    await open(page, "dark");
    const first = lines(page).first();
    const summary = first.locator("summary");
    // From the control before it in the page's order, Tab reaches the line.
    await summary.evaluate((line) => {
      const all = [
        ...document.querySelectorAll<HTMLElement>(
          "a[href], button, input, textarea, select, summary, [tabindex]",
        ),
      ].filter((each) => each.tabIndex >= 0 && !each.hasAttribute("disabled") && each.offsetParent);
      all[all.indexOf(line as HTMLElement) - 1]!.focus();
    });
    await page.keyboard.press("Tab");
    await expect(summary).toBeFocused();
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

  test("F-682: a thumbnail opens the way any picture opens", async ({ page }) => {
    await open(page, "dark");
    const first = lines(page).first();
    await first.locator("summary").click();
    await drawn(page);
    await first.getByTestId("picture").nth(2).getByRole("button").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("F-682: closed again when the chat is opened again", async ({ page }) => {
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

test.describe("looked-at thumbnails at phone width", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-682: a thumbnail has no More, and pressing it opens the picture; a full-size picture keeps its own", async ({
    page,
  }) => {
    await open(page, "dark");
    const first = lines(page).first();
    await first.locator("summary").click();
    await drawn(page);
    await expect(first.getByRole("button", { name: "More" })).toHaveCount(0);
    await expect(first.locator(".picture-more")).toHaveCount(0);
    const made = page.locator(".pictures:not(.looked-at-pictures) [data-testid=picture]");
    await expect(made.getByRole("button", { name: "More" })).toHaveCount(1);
    await first.getByTestId("picture").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("F-682: a very tall or very wide picture's thumbnail is still a whole press target", async ({
    page,
  }) => {
    await open(page, "dark", "pictures-looked-odd");
    const first = lines(page).first();
    await first.locator("summary").click();
    const thumbs = first.getByTestId("picture");
    await expect(thumbs.nth(0)).toHaveAttribute("data-state", "shown");
    await expect(thumbs.nth(1)).toHaveAttribute("data-state", "shown");
    for (const at of [0, 1]) {
      const box = (await thumbs.nth(at).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    // The tall one's middle opens it.
    await thumbs.nth(0).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("F-682: a failed thumbnail opens its explanation and keeps Try again in view", async ({
    page,
  }) => {
    await open(page, "dark", "pictures-looked-odd");
    const first = lines(page).first();
    await first.locator("summary").click();
    const failed = first.getByTestId("picture").nth(2);
    await expect(failed).toHaveAttribute("data-state", "failed");
    const reason = failed.getByText(
      "The gateway timed out before the picture could be downloaded.",
    );
    await expect(reason).toBeHidden();
    await failed.getByRole("button", { name: "About this picture" }).click();
    await expect(reason).toBeVisible();
    const again = failed.getByRole("button", { name: "Try again" });
    const edges = await again.evaluate((retry) => {
      const picture = retry.closest('[data-testid="picture"][data-state="failed"]')!;
      const box = picture.getBoundingClientRect();
      const button = retry.getBoundingClientRect();
      return {
        size: Math.min(button.width, button.height),
        top: button.top - box.top,
        bottom: box.bottom - button.bottom,
        left: button.left - box.left,
        right: box.right - button.right,
      };
    });
    expect(edges.size).toBeGreaterThan(0);
    expect(edges.top).toBeGreaterThanOrEqual(0);
    expect(edges.bottom).toBeGreaterThanOrEqual(0);
    expect(edges.left).toBeGreaterThanOrEqual(0);
    expect(edges.right).toBeGreaterThanOrEqual(0);
    await again.click();
    await expect(failed).toHaveAttribute("data-state", "shown");
  });
});
