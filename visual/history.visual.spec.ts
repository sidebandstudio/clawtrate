// Back and forward (F-625): the keys (⌘[ ⌘] on a Mac, Alt+Left Alt+Right elsewhere) and a
// two-finger swipe, which reaches the page as horizontal wheel events, go through the
// conversations and tasks opened in this window. Not while a text field holds text; a swipe over
// something that scrolls sideways scrolls it.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, showList, SIZES } from "./fixture.ts";

const BACK = process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft";
const FORWARD = process.platform === "darwin" ? "Meta+]" : "Alt+ArrowRight";
const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const PIP_WEEK = "bot=pip&task=agent:pip:week";

const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
const shown = (page: Page) => page.locator(".title-pill");

test.describe("back and forward, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-625: the keys go back and forward through the conversations and tasks opened; somewhere new drops what was ahead", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await expect(shown(page)).toHaveAccessibleName(/^Otto\b/);
    await bot(page, "Pip").click();
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    await bot(page, "Marlow").click();
    await expect(shown(page)).toHaveAccessibleName(/^Marlow\b/);
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Otto\b/);
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Otto\b/);
    await page.keyboard.press(FORWARD);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    await bot(page, "Juniper").click();
    await page.keyboard.press(FORWARD);
    await expect(shown(page)).toHaveAccessibleName(/^Juniper\b/);
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    // Settings is not a place.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.keyboard.press(FORWARD);
    await expect(shown(page)).toHaveAccessibleName(/^Juniper\b/);
  });

  test("F-625: in a text field that holds text, the keys move in the text and go nowhere", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}`);
    await bot(page, "Pip").click();
    const field = page.locator(".composer-input");
    await field.click();
    await field.fill("hello there");
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    await expect(field).toHaveValue("hello there");
    await field.fill("");
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Otto\b/);
  });

  test("F-625: a two-finger swipe right goes back and left goes forward, once a swipe", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await bot(page, "Pip").click();
    await bot(page, "Marlow").click();
    const pane = (await page.locator(".main-pane").boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    for (const dx of [-40, -60, -80, -60, -30]) await page.mouse.wheel(dx, 0);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    // A pause, and a new swipe the other way.
    await page.waitForTimeout(400);
    for (const dx of [60, 80, 60]) await page.mouse.wheel(dx, 0);
    await expect(shown(page)).toHaveAccessibleName(/^Marlow\b/);
  });
});

test.describe("back and forward, phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-625: a swipe that began over a table that scrolls sideways scrolls it and does not go forward", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${PIP_WEEK}`);
    await showList(page);
    // One pane: the first press shows Otto's tasks, the second opens it.
    await bot(page, "Otto").click();
    await bot(page, "Otto").click();
    await expect(shown(page)).toHaveAccessibleName(/^Otto\b/);
    await page.keyboard.press(BACK);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
    const wrap = page.locator(".table-wrap").first();
    await wrap.scrollIntoViewIfNeeded();
    const box = (await wrap.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (const dx of [60, 80, 60]) await page.mouse.wheel(dx, 0);
    await expect.poll(() => wrap.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await page.waitForTimeout(400);
    await expect(shown(page)).toHaveAccessibleName(/^Pip\b/);
  });
});
