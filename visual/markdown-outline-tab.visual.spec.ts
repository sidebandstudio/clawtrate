// Tab out of an open Outline (F-632, #1500): from a heading in the list, Tab closes it and goes
// on to the control after Outline in the reader's head, and Shift+Tab to the one before, in one
// press each, leaving focus and the view where the same key leaves them from Outline with the list
// closed; Escape still gives focus back to Outline. Where Outline has folded into "More", the
// same holds around More, and when the window is resized with the list open, around what opened
// it while the head still has it. The keys are the browser's own, trusted and not cancelled, so
// Tab's move is Chromium's. The scene is apps/desktop/src/fixture/bot-outline.ts, all made up.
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
  // Keys only from here: the pointer goes where no card opens under it. About's card, opened by
  // focus, stays open while the pointer is over it, and an open card takes the next Escape.
  await page.mouse.move(0, 0);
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

    test("#1500: from a heading in the open list, Tab and Shift+Tab close it and go on from Outline in one press", async ({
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

    test("#1500: Escape from a heading in the open list still closes it with focus back on its opener", async ({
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

  test("#1500: opened over the text after a jump, Tab and Shift+Tab still go on from Outline", async ({
    page,
  }) => {
    await show(page);
    const from = await opener(page);
    const jump = async () => {
      await openList(page, from);
      await list(page).getByRole("menuitem", { name: "Costs, level 2" }).focus();
      await page.keyboard.press("Enter");
      await expect(reader(page).getByRole("heading", { name: "Costs", exact: true })).toBeFocused();
      expect(await scrolled(page)).toBeGreaterThan(0);
    };
    await jump();
    const reached = await around(page, from);
    expect([reached.Tab!.focused, reached["Shift+Tab"]!.focused]).toEqual([
      "Find in this file",
      "About garden-plan.md",
    ]);

    // Shift+Tab opened About and brought its card into view. Start again at Costs so both
    // passes press the same keys at the same scroll position.
    await jump();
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

/** The names of the head's own buttons, in order: not the list's, opened under the head. */
const inHead = (page: Page) =>
  head(page)
    .locator("button")
    .evaluateAll((all) =>
      all
        .filter((each) => !each.closest(".reader-outline-list"))
        .map((each) => each.getAttribute("aria-label")),
    );

/**
 * The list opened at one width and the window then resized while a heading in it has focus, so
 * the head folds again: focus goes back to what opened it while the head still has it, else to
 * Outline or More as the head is now. Widths of the window: at 320 Outline is in More, at 390
 * Outline and Find show beside More, and at 480 nothing folds.
 */
const RESIZES = [
  {
    title: "opened from More, then widened until Outline shows beside More: back to More",
    open: { width: 320, opener: "More actions" },
    then: { width: 390, outline: true, more: true },
    back: {
      opener: "More actions",
      previous: "Find in this file",
      next: "Show in the whole window",
    },
  },
  {
    title: "opened from Outline, then narrowed until Outline folds into More: back to More",
    open: { width: 390, opener: "Outline" },
    then: { width: 320, outline: false, more: true },
    back: {
      opener: "More actions",
      previous: "About garden-plan.md",
      next: "Show in the whole window",
    },
  },
  {
    title: "opened from More, then widened until More goes: back to Outline",
    open: { width: 320, opener: "More actions" },
    then: { width: 480, outline: true, more: false },
    back: { opener: "Outline", previous: "About garden-plan.md", next: "Find in this file" },
  },
];

for (const phone of [true, false])
  test.describe(`markdown outline Tab across a resize${phone ? " phone" : ""}`, () => {
    test.use({
      ...contextFor({ name: "320", width: 320, height: 568, phone }, "dark"),
      reducedMotion: "reduce",
    });

    for (const { title, open, then, back } of RESIZES)
      for (const key of ["Tab", "Shift+Tab", "Escape"] as const)
        test(`#1500: ${title}, by ${key}`, async ({ page }) => {
          await show(page);
          const control = (name: string) => head(page).getByRole("button", { name, exact: true });
          const resize = async (width: number) => {
            await page.setViewportSize({ width, height: 568 });
            await settle(page);
          };
          // At the width it ends at, with every list closed: the head as it folds there, and
          // where Tab and Shift+Tab go from the control focus goes back to.
          await resize(then.width);
          const shown = await inHead(page);
          expect([shown.includes("Outline"), shown.includes("More actions")]).toEqual([
            then.outline,
            then.more,
          ]);
          const reached = await around(page, control(back.opener));
          expect([reached.Tab!.focused, reached["Shift+Tab"]!.focused]).toEqual([
            back.next,
            back.previous,
          ]);

          await resize(open.width);
          await openList(page, control(open.opener));
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          const heading = list(page).getByRole("menuitem", { name: "North bed, level 3" });
          await expect(heading).toBeFocused();
          await resize(then.width);
          expect(await inHead(page)).toEqual(shown);
          await expect(heading).toBeFocused();
          await keysSeen(page);
          await page.keyboard.press(key);
          await closed(page);
          if (key === "Escape") {
            await expect(control(back.opener)).toBeFocused();
            expect(await keysSeen(page)).toEqual([
              { key: "Escape", shift: false, trusted: true, cancelled: true, on: "menuitem" },
            ]);
          } else {
            expect(await after(page)).toEqual(reached[key]);
            expect(await keysSeen(page)).toEqual(tabbed(key));
          }
        });
  });
