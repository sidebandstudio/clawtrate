// A screenshot a bot hands over, read at detail size (F-117): it opens in the large view fitted
// to the window, zooms in on its small text, and zooms in the Work pane's body too. Dark, at
// 1440 and phone width. The scene is `artifact-picture` (apps/desktop/src/fixture/bot-files.ts),
// its screenshot made up and drawn in the fixture (bot-screenshot.ts). A picture handed over as a
// file is a gateway's (`gateway=on`): the engine draws one in the conversation.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NAME = "cache-report.png";

const open = (page: Page) =>
  openFixture(page, `gateway=on&scene=artifact-picture&${OTTO_DISK}&panel=closed`, "dark");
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
      // Back to the button it was opened from.
      await expect(open).toBeFocused();
      // So from the keyboard too: Enter on Open larger, then Escape.
      await page.keyboard.press("Enter");
      await expect(viewer(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(open).toBeFocused();
    });

    test("F-117: Tab reaches the zoom group's buttons, and in the large view goes round them, More and Close", async ({
      page,
    }) => {
      await inPane(page);
      await expect(body(page).getByRole("button", { name: "Fit" })).toBeVisible();
      await body(page).focus();
      for (const name of ["Fit", "Actual size", "Open larger"]) {
        await page.keyboard.press("Tab");
        await expect(body(page).getByRole("button", { name, exact: true })).toBeFocused();
      }
      // The + key still zooms from a button in the group.
      const atFit = await level(page, "body").textContent();
      await body(page).getByRole("button", { name: "Fit" }).focus();
      await page.keyboard.press("+");
      await expect(level(page, "body")).not.toHaveText(atFit!);
      await body(page).focus();
      await page.keyboard.press("Enter");
      const close = viewer(page).getByRole("button", { name: "Close" });
      const more = viewer(page).getByRole("button", { name: "More" });
      await expect(close).toBeFocused();
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeVisible();
      // From Close, the last control, Tab goes round to Fit, Actual size and More; Shift+Tab back.
      await page.keyboard.press("Tab");
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(viewer(page).getByRole("button", { name: "Actual size" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(more).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(more).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(viewer(page).getByRole("button", { name: "Actual size" })).toBeFocused();
      // Zoomed to 200%, Escape still closes it, and focus goes back to the picture.
      await page.keyboard.press("Enter");
      await page.keyboard.press("+");
      await page.keyboard.press("+");
      await expect(level(page, "viewer")).toHaveText("200%");
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toHaveCount(0);
      await expect(body(page)).toBeFocused();
    });

    test("F-117: the Work pane's picture zoomed past fit takes the pane's height", async ({
      page,
    }) => {
      await inPane(page);
      const frame = body(page).locator(".picture-zoom-frame");
      const fit = (await frame.boundingBox())!.height;
      await body(page).getByRole("button", { name: "Actual size" }).click();
      await expect(level(page, "body")).toHaveText("100%");
      const pane = (await page.locator(".work-sections").boundingBox())!.height;
      await expect
        .poll(async () => (await frame.boundingBox())!.height)
        .toBeGreaterThan(Math.max(fit, pane * 0.6));
      expect((await frame.boundingBox())!.height).toBeLessThanOrEqual(pane);
      // Its zoom group stays in reach, inside the pane's view, with Fit back to fit.
      const group = body(page).getByRole("group", { name: "Zoom" });
      const sections = (await page.locator(".work-sections").boundingBox())!;
      const held = (await group.boundingBox())!;
      expect(held.y + held.height).toBeLessThanOrEqual(sections.y + sections.height);
      expect(held.y).toBeGreaterThanOrEqual(sections.y);
      await body(page).getByRole("button", { name: "Fit" }).click();
      await expect(body(page).getByRole("button", { name: "Fit" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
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

test.describe("picture zoom reopened", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-634: the Work pane's picture reopens at the zoom and the part it was showing; the large view opens at fit", async ({
    page,
  }) => {
    await inPane(page);
    const picture = body(page).locator("img");
    const box = (await picture.boundingBox())!;
    await picture.dblclick({ position: { x: box.width * 0.7, y: box.height * 0.6 } });
    await expect(level(page, "body")).toHaveText("100%");
    // Panned a little further, by the keyboard.
    await body(page).focus();
    await page.keyboard.press("ArrowRight");
    await rest(page);
    const was = await picture.evaluate((img) => img.style.transform);
    expect(was).toContain("scale(1)");
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
    // Every view the picture is drawn at from here on, from its first.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { views: string[] }).views = seen;
      new MutationObserver(() => {
        const view =
          document.querySelector<HTMLImageElement>(".picture-zoom-body img")?.style.transform;
        if (view && seen.at(-1) !== view) seen.push(view);
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["style"],
      });
    });
    const card = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(NAME, { exact: true }) })
      .locator(".bot-file-open");
    await card.click();
    await expect(level(page, "body")).toHaveText("100%");
    await rest(page);
    // The same view, within half a pixel and a thousandth of the scale: never compared as text.
    const numbers = (view: string) => (view.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
    const sameView = (view: string) => {
      const [x, y, scale] = numbers(view);
      const [wasX, wasY, wasScale] = numbers(was);
      return (
        numbers(view).length === 3 &&
        Math.abs(x! - wasX!) < 0.5 &&
        Math.abs(y! - wasY!) < 0.5 &&
        Math.abs(scale! - wasScale!) < 0.001
      );
    };
    expect(sameView(await picture.evaluate((img) => img.style.transform))).toBe(true);
    const views = await page.evaluate(() => (window as unknown as { views: string[] }).views);
    expect(views.length).toBeGreaterThan(0);
    expect(views.filter((view) => !sameView(view))).toEqual([]);
    // The large view is a fresh look: at fit.
    await body(page).getByRole("button", { name: "Open larger", exact: true }).click();
    await expect(viewer(page).getByRole("button", { name: "Fit" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

test.describe("picture zoom held", () => {
  test.use(contextFor(WIDE, "dark"));

  /** The picture's scale and corner, as drawn. */
  const place = async (picture: Locator) => {
    const [x, y, scale] = (await picture.evaluate((img) => img.style.transform))
      .match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!
      .map(Number);
    return { x: x!, y: y!, scale: scale! };
  };

  test("#1512: zoomed by a key while it is held, the picture goes on from where it is", async ({
    page,
  }) => {
    await inPane(page);
    await body(page).focus();
    await page.keyboard.press("Enter");
    await viewer(page).getByRole("button", { name: "Actual size" }).click();
    await expect(level(page, "viewer")).toHaveText("100%");
    const frame = (await viewer(page).locator(".picture-zoom-frame").boundingBox())!;
    const [x, y] = [frame.x + frame.width / 2, frame.y + frame.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y, { steps: 4 });
    await page.keyboard.press("+");
    await expect(level(page, "viewer")).toHaveText("150%");
    const picture = viewer(page).getByRole("img", { name: NAME });
    const before = await place(picture);
    await page.mouse.move(x + 30, y + 5);
    await expect.poll(async () => (await place(picture)).x).toBeCloseTo(before.x + 10, 0);
    const after = await place(picture);
    expect(after.y).toBeCloseTo(before.y + 5, 0);
    expect(after.scale).toBe(1.5);
    await page.mouse.up();
  });

  test("#1512: let go outside its frame, the picture doesn't follow the pointer back in", async ({
    page,
  }) => {
    await inPane(page);
    await body(page).getByRole("button", { name: "Actual size" }).click();
    await expect(level(page, "body")).toHaveText("100%");
    const picture = body(page).locator("img");
    const zoomFrame = body(page).locator(".picture-zoom-frame");
    const box = (await zoomFrame.boundingBox())!;
    const y = box.y + box.height / 2;
    const before = await place(picture);
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x - 60, y);
    await page.mouse.up();
    await page.mouse.move(box.x + 40, y, { steps: 3 });
    await page.mouse.move(box.x + 120, y + 30, { steps: 5 });
    await settle(page);
    expect(await place(picture)).toEqual(before);
    await expect(zoomFrame).not.toHaveAttribute("data-dragging", "true");
  });

  test("#1512: after a pinch, the first press beside the picture closes the large view", async ({
    page,
  }) => {
    await inPane(page);
    await body(page).focus();
    await page.keyboard.press("Enter");
    const zoomFrame = viewer(page).locator(".picture-zoom-frame");
    await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeVisible();
    // Two fingers down and up again: the browser sends no click after them.
    await zoomFrame.evaluate((frame) => {
      const { left, top, width, height } = frame.getBoundingClientRect();
      for (const type of ["pointerdown", "pointerup"])
        for (const finger of [101, 102])
          frame.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerId: finger,
              pointerType: "touch",
              clientX: left + width / 2 + (finger - 101) * 80,
              clientY: top + height / 2,
            }),
          );
    });
    const [frame, picture] = [
      (await zoomFrame.boundingBox())!,
      (await viewer(page).getByRole("img", { name: NAME }).boundingBox())!,
    ];
    expect(picture.x - frame.x).toBeGreaterThan(8);
    await page.mouse.click(frame.x + 4, frame.y + frame.height / 2);
    await expect(viewer(page)).toHaveCount(0);
  });
});

test.describe("picture zoom 320", () => {
  test.use(contextFor({ ...PHONE, name: "320", width: 320, height: 700 }, "dark"));

  test("F-117: at 320 pixels the zoom group and More and Close never overlap, More and Close on a row of their own", async ({
    page,
  }) => {
    await inPane(page);
    await body(page).focus();
    await page.keyboard.press("Enter");
    const zoom = viewer(page).getByRole("group", { name: "Zoom" });
    const more = viewer(page).getByRole("button", { name: "More" });
    const close = viewer(page).getByRole("button", { name: "Close" });
    await expect(zoom).toBeVisible();
    await expect(more).toBeVisible();
    const [a, b, c] = await Promise.all(
      [zoom, more, close].map(async (it) => (await it.boundingBox())!),
    );
    type Box = NonNullable<typeof a>;
    const apart = (x: Box, y: Box) =>
      x.x + x.width <= y.x ||
      y.x + y.width <= x.x ||
      x.y + x.height <= y.y ||
      y.y + y.height <= x.y;
    expect(apart(a!, b!)).toBe(true);
    expect(apart(a!, c!)).toBe(true);
    for (const box of [a!, b!, c!]) expect(box.x + box.width).toBeLessThanOrEqual(320);
    // The picture starts under them.
    const picture = (await viewer(page).locator(".picture-zoom-frame").boundingBox())!;
    expect(picture.y).toBeGreaterThanOrEqual(Math.max(a!.y + a!.height, c!.y + c!.height));
    await settle(page);
    await expect(page).toHaveScreenshot("picture-zoom-narrow-dark-320.png");
  });
});
