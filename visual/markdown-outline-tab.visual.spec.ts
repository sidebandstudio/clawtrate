// Tab out of an open Outline (F-632, #1500): from a heading in the list, Tab closes it and goes
// on to the control after Outline in the reader's head, and Shift+Tab to the one before, in one
// press each, leaving focus and the view where the same key leaves them from Outline with the list
// closed; Escape still gives focus back to Outline. Where Outline has folded into "More", the
// same holds around More. The keys are the browser's own, trusted and not cancelled, so Tab's
// move is Chromium's. The scene is apps/desktop/src/fixture/bot-outline.ts, all made up.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SMALL = { name: "320", width: 320, height: 568, phone: true };

const reader = (page: Page) => page.getByTestId("artifact-reader");
const head = (page: Page) => reader(page).locator(".files-head");
const list = (page: Page) => reader(page).getByRole("menu", { name: "Outline" });
const more = (page: Page) => page.getByRole("menu", { name: "More actions" });

/** The report open in the reader, with keydowns logged as the page sees them. */
async function show(page: Page) {
  await openFixture(page, `scene=artifact-outline&${OTTO_DISK}&panel=closed`, "dark");
  const file = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("garden-plan.md", { exact: true }) })
    .locator(".bot-file-open");
  await file.scrollIntoViewIfNeeded();
  await file.click();
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  await page.evaluate(() => {
    const seen: KeyboardEvent[] = [];
    (window as unknown as { keysSeen: KeyboardEvent[] }).keysSeen = seen;
    window.addEventListener("keydown", (event) => seen.push(event), true);
  });
}

/** The keydowns since the last call, read once each has been handled. */
const keysSeen = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { keysSeen: KeyboardEvent[] }).keysSeen.splice(0).map((event) => ({
      key: event.key,
      shift: event.shiftKey,
      trusted: event.isTrusted,
      cancelled: event.defaultPrevented,
      on: (event.target as Element).getAttribute("role"),
    })),
  );

/** The keydowns a press of Tab or Shift+Tab on a heading in the list gives, none cancelled. */
const tabbed = (key: "Tab" | "Shift+Tab") =>
  [
    ...(key === "Shift+Tab" ? [{ key: "Shift", shift: true }] : []),
    { key: "Tab", shift: key === "Shift+Tab" },
  ].map((each) => ({ ...each, trusted: true, cancelled: false, on: "menuitem" }));

/** How far the reader is scrolled. */
const scrolled = (page: Page) =>
  page.evaluate(() => document.querySelector(".work-sections")!.scrollTop);

/** The name of what has focus (null for none), and how far the reader is scrolled, once drawn. */
async function after(page: Page) {
  await settle(page);
  return {
    focused: await page.evaluate(() => {
      const active = document.activeElement;
      return active && active !== document.body ? active.getAttribute("aria-label") : null;
    }),
    scrolled: await scrolled(page),
  };
}

/** Outline in the head, or "More" where Outline has folded into it. */
async function opener(page: Page): Promise<Locator> {
  const outline = head(page).getByRole("button", { name: "Outline", exact: true });
  return (await outline.count()) > 0 ? outline : head(page).getByTestId("reader-more");
}

/** Where Tab and Shift+Tab from `from` leave focus and the view with every list closed. */
async function around(page: Page, from: Locator) {
  const reached: Record<string, Awaited<ReturnType<typeof after>>> = {};
  for (const key of ["Tab", "Shift+Tab"]) {
    await from.focus();
    await page.keyboard.press(key);
    reached[key] = await after(page);
  }
  await keysSeen(page);
  return reached;
}

/** Open the list from the keyboard, from Outline or through More. */
async function openList(page: Page, from: Locator) {
  await from.focus();
  await page.keyboard.press("Enter");
  if ((await from.getAttribute("data-testid")) === "reader-more") {
    await more(page).getByRole("menuitem", { name: "Outline", exact: true }).focus();
    await page.keyboard.press("Enter");
  }
  await expect(list(page)).toBeVisible();
}

/** Closed, with nothing left open in the head. */
async function closed(page: Page) {
  await expect(list(page)).toBeHidden();
  await expect(more(page)).toHaveCount(0);
  await expect(reader(page)).toBeVisible();
  const outline = head(page).getByRole("button", { name: "Outline", exact: true });
  if ((await outline.count()) > 0) await expect(outline).toHaveAttribute("aria-expanded", "false");
}

/** The opener at each size, and what comes before and after it in the head. */
const AROUND: Record<string, { opener: string; previous: string; next: string }> = {
  "1440": { opener: "Outline", previous: "About garden-plan.md", next: "Find in this file" },
  phone: { opener: "Outline", previous: "About garden-plan.md", next: "Find in this file" },
  "320": {
    opener: "More actions",
    previous: "About garden-plan.md",
    next: "Show in the whole window",
  },
};

for (const size of [WIDE, PHONE, SMALL])
  test.describe(`markdown outline Tab ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-632: from a heading in the open list, Tab and Shift+Tab close it and go on from Outline in one press", async ({
      page,
    }) => {
      await show(page);
      const from = await opener(page);
      expect(await from.getAttribute("aria-label")).toBe(AROUND[size.name]!.opener);
      const reached = await around(page, from);
      expect([reached.Tab!.focused, reached["Shift+Tab"]!.focused]).toEqual([
        AROUND[size.name]!.next,
        AROUND[size.name]!.previous,
      ]);

      for (const key of ["Tab", "Shift+Tab"] as const) {
        await openList(page, from);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await expect(
          list(page).getByRole("menuitem", { name: "North bed, level 3" }),
        ).toBeFocused();
        await keysSeen(page);
        await page.keyboard.press(key);
        await closed(page);
        expect(await after(page)).toEqual(reached[key]);
        expect(await keysSeen(page)).toEqual(tabbed(key));
      }
    });

    test("F-632: Escape from a heading in the open list still closes it with focus back on its opener", async ({
      page,
    }) => {
      await show(page);
      const from = await opener(page);
      const before = await scrolled(page);
      await openList(page, from);
      await page.keyboard.press("ArrowDown");
      await keysSeen(page);
      await page.keyboard.press("Escape");
      await closed(page);
      await expect(from).toBeFocused();
      expect(await scrolled(page)).toBe(before);
      expect(await keysSeen(page)).toEqual([
        { key: "Escape", shift: false, trusted: true, cancelled: true, on: "menuitem" },
      ]);
    });
  });

test.describe("markdown outline Tab after a jump", () => {
  test.use({ ...contextFor(WIDE, "dark"), reducedMotion: "reduce" });

  test("F-632: opened over the text after a jump, Tab and Shift+Tab still go on from Outline", async ({
    page,
  }) => {
    await show(page);
    const from = await opener(page);
    await openList(page, from);
    await list(page).getByRole("menuitem", { name: "Costs, level 2" }).focus();
    await page.keyboard.press("Enter");
    await expect(reader(page).getByRole("heading", { name: "Costs", exact: true })).toBeFocused();
    expect(await scrolled(page)).toBeGreaterThan(0);
    const reached = await around(page, from);
    expect([reached.Tab!.focused, reached["Shift+Tab"]!.focused]).toEqual([
      "Find in this file",
      "About garden-plan.md",
    ]);

    for (const key of ["Tab", "Shift+Tab"] as const) {
      await openList(page, from);
      // Its place above the text has scrolled away: it opens under the held head, focus on the
      // section marked there.
      await expect(list(page)).toHaveAttribute("data-over", "true");
      await expect(list(page).locator('[aria-current="location"]')).toBeFocused();
      await keysSeen(page);
      await page.keyboard.press(key);
      await closed(page);
      expect(await after(page)).toEqual(reached[key]);
      expect(await keysSeen(page)).toEqual(tabbed(key));
    }
  });
});
