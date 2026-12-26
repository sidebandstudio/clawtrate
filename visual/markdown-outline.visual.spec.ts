// The outline of a Markdown report a bot handed over, open in the reader (work-pane.md, section
// 13; F-632), from its button in the reader's head: the report with its outline open and the
// section at the top marked, the report after a jump, and the reader's head with it closed; and
// what each rule keeps: the headings in order with their levels, the jump and its focus, arrows
// that change nothing, Escape and a press outside, the kinds and views with no outline, headings
// that look like markup or a link, the bound and its words, and exact copying. The scene is
// apps/desktop/src/fixture/bot-outline.ts, all made up.
import { test, type Page } from "@playwright/test";
import {
  OUTLINE_INDEX_HEADINGS,
  OUTLINE_LONG_HEADING,
  OUTLINE_REPORT,
} from "../apps/desktop/src/fixture/bot-outline.ts";
import { foldHead } from "../packages/ui/src/work/head-fold.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=artifact-outline&${OTTO_DISK}&panel=closed`, theme);
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const control = (page: Page) => reader(page).getByRole("button", { name: "Outline" });
/** Press Outline: its button in the head, or its item in "More" where it has folded there. */
async function openList(page: Page) {
  if ((await control(page).count()) > 0) return control(page).click();
  await reader(page).getByTestId("reader-more").click();
  await page
    .getByRole("menu", { name: "More actions" })
    .getByRole("menuitem", { name: "Outline", exact: true })
    .click();
}
const list = (page: Page) => reader(page).getByRole("menu", { name: "Outline" });
const items = (page: Page) => list(page).getByRole("menuitem");
const heading = (page: Page, name: string) =>
  reader(page).locator(".reader-preview").getByRole("heading", { name, exact: true });

/** The report's headings as the outline names them, in order. */
const REPORT_HEADINGS = [
  "Garden plan, level 1",
  "Beds, level 2",
  "North bed, level 3",
  "South bed, level 3",
  "Soil, level 2",
  "Seed list, level 2",
  "Watering <b>schedule</b>, level 2",
  "Rain barrel, level 3",
  "Costs, level 2",
  `${[...OUTLINE_LONG_HEADING].slice(0, 119).join("").trimEnd()}…, level 2`,
];

/** Open `name` in the pane and wait for its body. */
async function show(page: Page, name: string, body: string) {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
}

/** How far the reader is scrolled. */
const scrolled = (page: Page) =>
  page.evaluate(() => document.querySelector(".work-sections")!.scrollTop);

/** A heading's top, less where the reader's view begins: under its held title row. */
const belowRow = (page: Page, name: string) =>
  heading(page, name).evaluate((element) => {
    const head = document.querySelector("[data-testid=artifact-reader] > .files-head")!;
    return element.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
  });

/** The outline item marked as the section at the top, by its name; null when none is. */
const marked = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector('.reader-outline-list [aria-current="location"]')
        ?.getAttribute("aria-label") ?? null,
  );

/** Nothing hovered, and the frame drawn; focus stays where the test left it. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`markdown outline ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#1601: Find from an outline heading closes the list and Tab stays in Find", async ({
      page,
    }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await openList(page);
      await expect(items(page).first()).toBeFocused();
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: "Find in this file" });
      await expect(field).toBeFocused();
      await expect(list(page)).toBeHidden();
      await still(page);
      await expect(page.locator(".work-sections")).toHaveScreenshot(
        `outline-find-dark-${size.name}.png`,
      );
      await page.keyboard.press("Tab");
      await expect(reader(page).getByRole("button", { name: "Close find" })).toBeFocused();
      await expect(list(page)).toBeHidden();
    });

    test("F-632: the reader's head with Outline closed matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await expect(control(page)).toHaveAttribute("aria-expanded", "false");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
      await expect(page).toHaveScreenshot(`outline-closed-dark-${size.name}.png`);
    });

    test("F-632: a long report with its outline open and the section at the top marked matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await openList(page);
      await expect(list(page)).toBeVisible();
      // At the report's start: its first section is the one marked, and the list starts on it.
      expect(await marked(page)).toBe("Garden plan, level 1");
      await expect(
        list(page).getByRole("menuitem", { name: "Garden plan, level 1" }),
      ).toBeFocused();
      await still(page);
      await expect(page).toHaveScreenshot(`outline-open-dark-${size.name}.png`);
    });

    test("#1500: the last heading and the one before it reach the top without extending ordinary scrolling", async ({
      page,
    }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await still(page);
      const pane = page.locator(".work-sections");
      const height = await pane.evaluate((element) => element.scrollHeight);
      await openList(page);
      await items(page).last().click();
      await expect(heading(page, OUTLINE_LONG_HEADING)).toBeFocused();
      await still(page);
      await pictureOnly(page).toHaveScreenshot(`outline-last-dark-${size.name}.png`);
      expect(Math.abs((await belowRow(page, OUTLINE_LONG_HEADING)) - 8)).toBeLessThanOrEqual(1);
      await openList(page);
      await expect(items(page).last()).toHaveAttribute("aria-current", "location");
      await items(page).filter({ hasText: "Costs" }).click();
      await still(page);
      expect(Math.abs((await belowRow(page, "Costs")) - 8)).toBeLessThanOrEqual(1);

      // Scroll back up and down by hand. The report should end at its own foot again.
      await pane.evaluate((element) => element.scrollTo(0, 0));
      await still(page);
      await pane.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await still(page);
      expect(await pane.evaluate((element) => element.scrollHeight)).toBe(height);
      await expect(heading(page, OUTLINE_LONG_HEADING)).toBeInViewport();
    });

    test("F-632: the report after a jump matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await openList(page);
      await items(page).filter({ hasText: "Costs" }).click();
      await expect(list(page)).toBeHidden();
      await expect(heading(page, "Costs")).toBeFocused();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
      await expect(page).toHaveScreenshot(`outline-jumped-dark-${size.name}.png`);
    });
  });
}

const SMALL = { name: "320", width: 320, height: 568, phone: true };

test.describe("markdown outline 320", () => {
  test.use({ ...contextFor(SMALL, "dark"), reducedMotion: "reduce" });

  test("F-632: the outline open at 320 wide matches its baseline", async ({ page }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    await expect(list(page)).toBeVisible();
    await still(page);
    await expect(page).toHaveScreenshot("outline-open-dark-320.png");
  });

  test("F-632: at 320 the head is one row, with Outline and Find in its More", async ({ page }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const name = reader(page).locator(".files-head h3");
    await expect(name).toHaveText("garden-plan.md");
    await expect(name).toHaveAttribute("title", "garden-plan.md");
    const nameBox = (await name.boundingBox())!;
    for (const button of [
      reader(page).getByTestId("reader-more"),
      reader(page).getByTestId("artifact-wide"),
    ]) {
      const box = (await button.boundingBox())!;
      expect(
        Math.abs(box.y + box.height / 2 - (nameBox.y + nameBox.height / 2)),
      ).toBeLessThanOrEqual(4);
    }
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await still(page);
    await expect(page).toHaveScreenshot("outline-closed-dark-320.png");
  });
});

/** The open list's box, and the reader's and its view's, in the window's coordinates. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const list = document.querySelector(".reader-outline-list")!;
    return {
      list: box(list),
      reader: box(document.querySelector("[data-testid=artifact-reader]")!),
      view: box(document.querySelector(".work-sections")!),
      scrolls: list.scrollHeight > list.clientHeight,
    };
  });

for (const size of [SMALL, PHONE, WIDE])
  test.describe(`markdown outline bounds ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-632: the open list stays inside the reader and its view, and scrolls inside itself", async ({
      page,
    }) => {
      await open(page);
      await show(page, "plant-index.md", "markdown");
      await openList(page);
      await expect(list(page)).toBeVisible();
      const at = await boxes(page);
      expect(at.list.left).toBeGreaterThanOrEqual(at.reader.left);
      expect(at.list.right).toBeLessThanOrEqual(at.reader.right);
      expect(at.list.top).toBeGreaterThanOrEqual(at.reader.top);
      expect(at.list.bottom).toBeLessThanOrEqual(Math.min(at.reader.bottom, at.view.bottom));
      expect(at.list.left).toBeGreaterThanOrEqual(at.view.left);
      expect(at.list.right).toBeLessThanOrEqual(at.view.right);
      // 200 headings are more than fit: the list scrolls, and the reader under it does not.
      expect(at.scrolls).toBe(true);
    });
  });

for (const size of [PHONE, WIDE])
  test.describe(`markdown outline short ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#1500: in a short window the open list ends inside the reader's view, on a whole row", async ({
      page,
    }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await openList(page);
      await items(page).filter({ hasText: "Rain barrel" }).click();
      await reader(page).getByRole("button", { name: "Find in this file" }).click();
      const bar = (await reader(page).getByTestId("reader-find").boundingBox())!;
      const view = (await page.locator(".work-sections").boundingBox())!;
      // 100 pixels of the view left under Find's bar: less than the list's least height was.
      const below = size.height - (view.y + view.height);
      await page.setViewportSize({
        width: size.width,
        height: Math.ceil(bar.y + bar.height + 100 + below),
      });
      await settle(page);
      await openList(page);
      await expect(list(page)).toBeVisible();
      const at = await boxes(page);
      expect(at.list.bottom).toBeLessThanOrEqual(at.view.bottom);
      expect(at.scrolls).toBe(true);
      expect((await rows(page)).whole).toBe(true);
      // Every heading is still reached inside it.
      await page.keyboard.press("End");
      await expect(items(page).last()).toBeFocused();
      const last = (await items(page).last().boundingBox())!;
      expect(last.y).toBeGreaterThanOrEqual(at.list.top - 0.5);
      expect(last.y + last.height).toBeLessThanOrEqual(at.list.bottom + 0.5);
      await still(page);
      await expect(page).toHaveScreenshot(`outline-short-dark-${size.name}.png`);
    });
  });

/** The head's actions after the name, by their names, as `head-fold.ts` names them. */
const HEAD_ACTIONS = [
  { id: "outline", button: "Outline", item: "Outline" },
  { id: "find", button: "Find in this file", item: "Find in this file" },
  {
    id: "compare",
    button: "Compare garden-plan.md with another file",
    item: "Compare with…",
  },
  { id: "download", button: "Save garden-plan.md", item: "Save" },
  { id: "copy", button: "Copy the text of garden-plan.md", item: "Copy text" },
];

for (const [size, wide] of [
  [SMALL, false],
  [PHONE, false],
  [WIDE, false],
] as const)
  test.describe(`markdown outline fold ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-632: Outline and Find fold into More by the head's own order: Copy, Save, Compare, Outline, then Find", async ({
      page,
    }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      if (wide) await reader(page).getByTestId("artifact-wide").click();
      const head = reader(page).locator(".files-head");
      const width = await head.evaluate((element) => Math.round(element.clientWidth));
      const expected = foldHead(
        HEAD_ACTIONS.map(({ id }) => ({ id, width: 36 })),
        width,
      );
      const named = (ids: string[], key: "button" | "item") =>
        ids.map((id) => HEAD_ACTIONS.find((each) => each.id === id)![key]);
      // What stays in the row, in its order, and nothing of it twice.
      for (const { id, button } of HEAD_ACTIONS)
        await expect(head.getByRole("button", { name: button, exact: true })).toHaveCount(
          expected.shown.includes(id) ? 1 : 0,
        );
      const more = head.getByTestId("reader-more");
      if (expected.folded.length === 0) {
        await expect(more).toHaveCount(0);
        return;
      }
      await more.click();
      const menu = page.getByRole("menu", { name: "More actions" });
      await expect(menu.getByRole("menuitem")).toHaveText(
        named(
          HEAD_ACTIONS.map(({ id }) => id).filter((id) => expected.folded.includes(id)),
          "item",
        ),
      );
      // Outline folds before Find, and only after Copy, Save and Compare.
      if (expected.folded.includes("outline"))
        expect(expected.folded.slice(0, 4)).toEqual(["copy", "download", "compare", "outline"]);
      expect(expected.folded.indexOf("find")).toBe(
        expected.folded.includes("find") ? expected.folded.length - 1 : -1,
      );
      await page.keyboard.press("Escape");
    });
  });

test.describe("markdown outline from More", () => {
  test.use({ ...contextFor(SMALL, "dark"), reducedMotion: "reduce" });

  test("F-632: Outline chosen from More opens the list under the head, and a heading still jumps", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const head = reader(page).locator(".files-head");
    // At 320 the head has no room for Outline beside the name: it is in More.
    await expect(head.getByRole("button", { name: "Outline", exact: true })).toHaveCount(0);
    await head.getByTestId("reader-more").click();
    await page
      .getByRole("menu", { name: "More actions" })
      .getByRole("menuitem", { name: "Outline", exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await expect(list(page).getByRole("menuitem", { name: "Garden plan, level 1" })).toBeFocused();
    const headBox = (await head.boundingBox())!;
    const box = (await list(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(headBox.y + headBox.height);
    // A heading chosen from it jumps there and takes focus, under the held head.
    await list(page).getByRole("menuitem", { name: "Costs, level 2" }).click();
    await expect(list(page)).toBeHidden();
    await expect(heading(page, "Costs")).toBeFocused();
    expect(await scrolled(page)).toBeGreaterThan(0);
    const gap = await belowRow(page, "Costs");
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(16);
    // Escape from the list gives focus back to More, which holds Outline now.
    await head.getByTestId("reader-more").click();
    await page
      .getByRole("menu", { name: "More actions" })
      .getByRole("menuitem", { name: "Outline", exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list(page)).toBeHidden();
    await expect(head.getByTestId("reader-more")).toBeFocused();
  });
});

test.describe("markdown outline Tab", () => {
  test.use({ ...contextFor(WIDE, "dark"), reducedMotion: "reduce" });

  test("#1500: Tab in the open list closes it and focus goes on to the next control; Shift+Tab to the one before", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const outline = reader(page).getByRole("button", { name: "Outline", exact: true });
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    for (const key of ["Tab", "Shift+Tab"]) {
      // Where the key goes from the button itself, with the list closed.
      await outline.focus();
      await page.keyboard.press(key);
      const next = await focused();
      expect(next).not.toBe("Outline");
      await openList(page);
      await expect(items(page).first()).toBeFocused();
      await page.keyboard.press(key);
      await expect(list(page)).toBeHidden();
      expect(await focused()).toBe(next);
    }
  });
});

/** The open list's rows: whether it ends on a whole one, and whether it shows there are more. */
const rows = (page: Page) =>
  page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".reader-outline-list")!;
    const style = getComputedStyle(list);
    const row = list.querySelector("li")!.getBoundingClientRect().height;
    const inner =
      list.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const whole = Math.abs(inner / row - Math.round(inner / row)) * row <= 0.5;
    return {
      whole,
      shown: Math.round(inner / row),
      more: list.scrollHeight > list.clientHeight + 0.5,
      flagged: list.hasAttribute("data-more"),
      scrollbar: style.overflowY,
    };
  });

for (const size of [SMALL, PHONE, WIDE])
  test.describe(`markdown outline rows ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-632: the open list ends on a whole row, and its scrollbar shows when rows remain", async ({
      page,
    }) => {
      for (const name of ["garden-plan.md", "plant-index.md"]) {
        await open(page);
        await show(page, name, "markdown");
        await openList(page);
        await expect(list(page)).toBeVisible();
        const at = await rows(page);
        expect(at.whole, `${name}: a whole number of rows (${at.shown})`).toBe(true);
        expect(at.flagged).toBe(at.more);
        if (at.more) expect(at.scrollbar).toBe("scroll");
        // 200 headings are always more than fit.
        if (name === "plant-index.md") expect(at.more).toBe(true);
      }
    });
  });

test.describe("markdown outline light 1440", () => {
  test.use({ ...contextFor(WIDE, "light"), reducedMotion: "reduce" });

  test("F-632: the outline open, in light, matches its baseline", async ({ page }) => {
    await open(page, "light");
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    expect(await marked(page)).toBe("Garden plan, level 1");
    await still(page);
    await expect(page).toHaveScreenshot("outline-open-light-1440.png");
  });
});

test.describe("markdown outline behaviour", () => {
  test.use({
    ...contextFor(WIDE, "dark"),
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });

  async function compareNote(page: Page) {
    const compare = reader(page).getByTestId("reader-compare");
    if (await compare.isVisible()) await compare.click();
    else {
      await reader(page).getByTestId("reader-more").click();
      await page.getByRole("menuitem", { name: "Compare with…" }).click();
    }
    await reader(page)
      .getByRole("button", { name: /watering-note\.md/ })
      .click();
    await expect(reader(page).getByTestId("compare-lines")).toBeVisible();
  }

  for (const view of ["the report", "Compare"]) {
    test(`#1500: shrinking the window in ${view} after a jump to the last heading keeps the end in view`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: WIDE.width, height: 1100 });
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await openList(page);
      await items(page).last().click();
      await expect(heading(page, OUTLINE_LONG_HEADING)).toBeFocused();
      await still(page);
      if (view === "Compare") await compareNote(page);
      await page.setViewportSize({ width: WIDE.width, height: 560 });
      if (view === "Compare") await reader(page).getByTestId("compare-close").click();
      await still(page);
      await page.locator(".work-sections").evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
      await still(page);
      await expect(reader(page).getByText(/^The last walk round/)).toBeInViewport();
    });
  }

  test("#1500: closing Compare restores the last heading under the title row", async ({ page }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    await items(page).last().click();
    await still(page);
    expect(Math.abs((await belowRow(page, OUTLINE_LONG_HEADING)) - 8)).toBeLessThanOrEqual(1);
    await compareNote(page);
    await reader(page).getByTestId("compare-close").click();
    await still(page);
    expect(Math.abs((await belowRow(page, OUTLINE_LONG_HEADING)) - 8)).toBeLessThanOrEqual(1);
  });

  for (const view of ["docked", "with Outline open", "in the whole window"]) {
    test(`#1601: Back focuses the Library after reading a chat file ${view}`, async ({ page }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      if (view === "in the whole window") {
        await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
        await expect(reader(page).locator(".reader-body")).toBeFocused();
        await page.keyboard.press("ControlOrMeta+[");
      } else {
        if (view === "with Outline open") {
          await openList(page);
          await expect(list(page)).toBeVisible();
        }
        await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
      }
      await expect(reader(page)).toHaveCount(0);
      await still(page);
      await expect(page.getByRole("tabpanel", { name: "Library" })).toBeFocused();
    });
  }

  test("#1601: Back from a Library file keeps focus on the row that opened it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const back = reader(page).getByRole("button", { name: "Back to this task's files" });
    await back.click();
    const row = page.getByTestId("sent-in-chat").getByRole("button", { name: /^garden-plan\.md,/ });
    await row.click();
    await expect(reader(page)).toHaveAttribute("data-body", "markdown");
    await back.click();
    await still(page);
    await expect(row).toBeFocused();
  });

  for (const focus of ["original Library row", "pinned Library row", "composer"]) {
    test(`#1601: after Back in reopened Work, task files arrive without moving focus from the ${focus}`, async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=artifact-outline&${OTTO_DISK}&panel=open&tab=files&files=loaded`,
        "dark",
      );
      const pinned = focus === "pinned Library row";
      if (pinned) {
        await page.getByRole("button", { name: "Pin garden-plan.md", exact: true }).click();
        await page.getByRole("button", { name: "Pin media-box.md", exact: true }).click();
      }
      const group = page.getByTestId(pinned ? "library-pinned" : "sent-in-chat");
      const row = group.getByRole("button", { name: /^garden-plan\.md,/ });
      await row.click();
      await reader(page).getByRole("button", { name: "Next file" }).click();
      const next = reader(page).getByRole("heading", { name: "route.csv" });
      await expect(next).toBeVisible();
      await page.getByRole("button", { name: "Close work panel" }).click();
      await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
      const hold = (held: boolean) =>
        page.evaluate((held) => {
          (globalThis as { fileListsHeld?: boolean }).fileListsHeld = held;
        }, held);
      await hold(true);
      await page.keyboard.press("ControlOrMeta+\\");
      await expect(next).toBeVisible();
      await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
      await expect(page.getByLabel("Loading files")).toBeVisible();
      await expect(row).toBeFocused();
      if (pinned) await expect(group.locator(".file-name")).toHaveText(["garden-plan.md"]);
      const composer = page.getByTestId("composer-input");
      if (focus === "composer") await composer.focus();
      await hold(false);
      await expect(page.getByRole("heading", { name: "Changed in this task" })).toBeVisible();
      if (pinned)
        await expect(group.locator(".file-name")).toHaveText(["media-box.md", "garden-plan.md"]);
      await still(page);
      await expect(focus === "composer" ? composer : row).toBeFocused();
    });
  }

  test("F-632: the list holds the report's headings in order, each named with its level and set in by it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await expect(control(page)).toHaveAttribute("aria-haspopup", "menu");
    await openList(page);
    await expect(control(page)).toHaveAttribute("aria-expanded", "true");
    const names = await items(page).evaluateAll((all) =>
      all.map((each) => each.getAttribute("aria-label")),
    );
    expect(names).toEqual(REPORT_HEADINGS);
    const indents = await items(page).evaluateAll((all) =>
      all.map((each) => parseFloat(getComputedStyle(each).paddingLeft)),
    );
    expect(indents).toEqual([10, 24, 38, 38, 24, 24, 24, 38, 24, 24]);
    // The long heading is cut, in its words and on its line.
    const long = items(page).last().locator(".reader-outline-text");
    await expect(long).toHaveText(REPORT_HEADINGS.at(-1)!.replace(/, level 2$/, ""));
    expect(await long.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  });

  test("F-632: Outline is a button in the reader's head, beside Find, and no row is held above the text", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const head = reader(page).locator(".files-head");
    await expect(head.getByRole("button", { name: "Outline" })).toBeVisible();
    await expect(head.getByRole("button", { name: "Find in this file" })).toBeVisible();
    // Nothing of the reader's own is held over the text while it scrolls.
    const held = await reader(page)
      .locator(".reader-body")
      .evaluate(
        (body) =>
          [body, ...body.querySelectorAll("*")].filter(
            (element) => getComputedStyle(element).position === "sticky",
          ).length,
      );
    expect(held).toBe(0);
    // Above the text, only the head's row is held, and Find's bar while it is open.
    const heldInReader = () =>
      reader(page).evaluate((element) =>
        [...element.querySelectorAll("*")]
          .filter((each) => getComputedStyle(each).position === "sticky")
          .map((each) => each.className),
      );
    expect(await heldInReader()).toEqual(["files-head"]);
    await head.getByRole("button", { name: "Find in this file" }).click();
    await expect(reader(page).getByTestId("reader-find")).toBeVisible();
    expect(await heldInReader()).toEqual(["files-head", "reader-find"]);
    await page.keyboard.press("Escape");
    // The list opens from the head, under it, over the text.
    await openList(page);
    const box = await list(page).boundingBox();
    const headBox = await head.boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(headBox!.y + headBox!.height);
  });

  test("F-632: choosing a heading closes the list, scrolls it to the top of the reader at once and focuses it", async ({
    page,
  }) => {
    // The pane at 392 px, as one dragged narrow.
    await page.addInitScript(() => localStorage.setItem("clawtrate.readingWidth", "392"));
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    // Chosen, and measured in the same task: with reduced motion the jump does not animate.
    await list(page).getByRole("menuitem", { name: "Rain barrel, level 3" }).focus();
    const at = await page.evaluate(() => {
      (document.activeElement as HTMLElement).click();
      const scroller = document.querySelector(".work-sections")!;
      // Where the view begins: under the reader's held title row.
      const top = document
        .querySelector("[data-testid=artifact-reader] > .files-head")!
        .getBoundingClientRect().bottom;
      const target = [...document.querySelectorAll(".reader-preview h3")].find(
        (element) => element.textContent === "Rain barrel",
      )!;
      return { top: target.getBoundingClientRect().top - top, scrolled: scroller.scrollTop };
    });
    expect(at.scrolled).toBeGreaterThan(0);
    expect(at.top).toBeGreaterThanOrEqual(6);
    expect(at.top).toBeLessThanOrEqual(10);
    await expect(list(page)).toBeHidden();
    // Outline, or "More" where Outline has folded into it in this narrow pane.
    const trigger =
      (await control(page).count()) > 0 ? control(page) : reader(page).getByTestId("reader-more");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(heading(page, "Rain barrel")).toBeFocused();
    // The title row is held: Outline is in reach without scrolling back, and opened again the list
    // marks that section and starts on it, under the row, inside the reader.
    const head = reader(page).locator(".files-head");
    await expect(head).toHaveAttribute("data-held", "");
    const button = await trigger.boundingBox();
    const view = await page.locator(".work-sections").boundingBox();
    expect(button!.y).toBeGreaterThanOrEqual(view!.y);
    expect(button!.y + button!.height).toBeLessThanOrEqual(view!.y + view!.height);
    const before = await scrolled(page);
    await openList(page);
    expect(await scrolled(page)).toBe(before);
    expect(await marked(page)).toBe("Rain barrel, level 3");
    await expect(list(page).getByRole("menuitem", { name: "Rain barrel, level 3" })).toBeFocused();
    const opened = await boxes(page);
    const headBox = await head.boundingBox();
    expect(opened.list.top).toBeGreaterThanOrEqual(headBox!.y + headBox!.height);
    expect(opened.list.left).toBeGreaterThanOrEqual(opened.reader.left);
    expect(opened.list.right).toBeLessThanOrEqual(opened.reader.right);
    expect(opened.list.bottom).toBeLessThanOrEqual(opened.view.bottom);
    // And a jump from there lands under the held row too.
    await list(page).getByRole("menuitem", { name: "Seed list, level 2" }).click();
    await expect(heading(page, "Seed list")).toBeFocused();
    const gap = await heading(page, "Seed list").evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        document
          .querySelector("[data-testid=artifact-reader] > .files-head")!
          .getBoundingClientRect().bottom,
    );
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(16);
  });

  test("F-629 F-632: the held title row keeps the head's focus order", async ({ page }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const head = reader(page).locator(".files-head");
    const inOrder = await head
      .locator("button")
      .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));
    await head.locator("button").first().focus();
    const tabbed: Array<string | null> = [];
    for (let at = 0; at < inOrder.length; at += 1) {
      tabbed.push(
        await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null),
      );
      await page.keyboard.press("Tab");
    }
    expect(tabbed).toEqual(inOrder);
    expect(inOrder).toEqual([
      "Back to this task's files",
      "About garden-plan.md",
      "Outline",
      "Find in this file",
      "Compare garden-plan.md with another file",
      "Save garden-plan.md",
      "Copy the text of garden-plan.md",
      "Show in the whole window",
    ]);
  });

  test("F-632: arrow keys move through the list and change nothing; Enter chooses", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await control(page).focus();
    await page.keyboard.press("Enter");
    await expect(list(page).getByRole("menuitem", { name: REPORT_HEADINGS[0]! })).toBeFocused();
    expect(await marked(page)).toBe(REPORT_HEADINGS[0]);
    const before = { scrolled: await scrolled(page), marked: await marked(page) };
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp"])
      await page.keyboard.press(key);
    await expect(list(page).getByRole("menuitem", { name: "South bed, level 3" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(items(page).last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items(page).first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect({ scrolled: await scrolled(page), marked: await marked(page) }).toEqual(before);
    await expect(list(page)).toBeVisible();
    await page.keyboard.press("Space");
    await expect(list(page)).toBeHidden();
    await expect(heading(page, "North bed")).toBeFocused();
    expect(await belowRow(page, "North bed")).toBeLessThanOrEqual(10);
  });

  test("F-632: Escape, or a press outside, closes the list with nothing changed and focus back on Outline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const before = await scrolled(page);
    await openList(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(list(page)).toBeHidden();
    await expect(control(page)).toBeFocused();
    await expect(control(page)).toHaveAttribute("aria-expanded", "false");
    // Escape went no further: the reader is still open, and still beside the conversation.
    await expect(reader(page)).toBeVisible();
    await expect(reader(page).getByTestId("artifact-wide")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(await scrolled(page)).toBe(before);

    await openList(page);
    await expect(list(page)).toBeVisible();
    await reader(page).locator(".files-head h3").click();
    await expect(list(page)).toBeHidden();
    await expect(control(page)).toBeFocused();
    expect(await scrolled(page)).toBe(before);
  });

  test("F-632: with the list open, a drag over the first two lines selects them, and the list closes", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    await expect(list(page)).toBeVisible();
    const from = await heading(page, "Garden plan").boundingBox();
    const to = await reader(page).locator(".reader-preview p").first().boundingBox();
    await page.mouse.move(from!.x + 1, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(from!.x + 80, to!.y + to!.height / 2, { steps: 8 });
    // Nothing closes while the selection is being made.
    await expect(list(page)).toBeVisible();
    await page.mouse.move(to!.x + to!.width - 2, to!.y + to!.height - 4, { steps: 8 });
    await page.mouse.up();
    await expect(list(page)).toBeHidden();
    const selected = await page.evaluate(() => document.getSelection()?.toString() ?? "");
    expect(selected).toContain("Garden plan");
    expect(selected).toContain("Four raised beds, a herb strip and a compost corner");
  });

  test("F-632: a heading that looks like markup or a link is listed as its text, and no id or address is made", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const url = page.url();
    await openList(page);
    await expect(list(page).getByRole("link")).toHaveCount(0);
    await expect(list(page).locator("b, a, code")).toHaveCount(0);
    await expect(items(page).nth(6).locator(".reader-outline-text")).toHaveText(
      "Watering <b>schedule</b>",
    );
    await list(page).getByRole("menuitem", { name: "Seed list, level 2" }).click();
    await expect(heading(page, "Seed list")).toBeFocused();
    expect(page.url()).toBe(url);
    expect(
      await reader(page)
        .locator(".reader-preview")
        .evaluate((preview) => preview.querySelectorAll("[id], [name]").length),
    ).toBe(0);
  });

  test("F-632: at most 200 headings are listed, and the list says how many of how many", async ({
    page,
  }) => {
    await open(page);
    await show(page, "plant-index.md", "markdown");
    await openList(page);
    await expect(items(page)).toHaveCount(200);
    await expect(items(page).last()).toHaveAttribute("aria-label", "Plant 200, level 2");
    const note = `First 200 of ${OUTLINE_INDEX_HEADINGS} headings`;
    await expect(list(page).getByText(note, { exact: true })).toBeVisible();
    await expect(list(page)).toHaveAccessibleDescription(note);
  });

  test("F-632: there is no Outline for one heading, Source, code, a table, a picture or a PDF", async ({
    page,
  }) => {
    // A picture handed over as a file is a gateway's: the engine draws one in the conversation.
    await openFixture(page, `gateway=on&scene=artifact-outline&${OTTO_DISK}&panel=closed`, "dark");
    await show(page, "garden-plan.md", "markdown");
    await expect(control(page)).toBeVisible();
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await expect(control(page)).toHaveCount(0);
    for (const [name, body] of [
      ["watering-note.md", "markdown"],
      ["water_beds.py", "code"],
      ["route.csv", "table"],
      ["bed-sketch.png", "picture"],
      ["reviews-draft.pdf", "pdf"],
    ] as const) {
      await show(page, name, body);
      if (body === "markdown") await expect(reader(page).locator(".reader-preview")).toBeVisible();
      await expect(reader(page).getByTestId("reader-outline")).toHaveCount(0);
    }
  });

  test("F-629 F-632: Find marks and counts matches in a report with an outline, and a jump lands under Find's bar", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await field.fill("weekend");
    // Every one in the report's text, none in the outline's own words.
    const total = OUTLINE_REPORT.split("weekend").length - 1;
    await expect(reader(page).getByTestId("reader-find").getByRole("status")).toHaveText(
      `1 of ${total}`,
    );
    const marks = await page.evaluate(
      () =>
        (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get(
          "clawtrate-reader-find",
        )?.size ?? 0,
    );
    expect(marks).toBe(total);
    // With Find held at the top, the outline's row is not held under it, and a jump lands below it.
    await openList(page);
    await items(page).filter({ hasText: "Soil" }).click();
    await expect(heading(page, "Soil")).toBeFocused();
    const gap = await heading(page, "Soil").evaluate((element) => {
      const bar = document.querySelector(".reader-find")!.getBoundingClientRect();
      return element.getBoundingClientRect().top - bar.bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(24);
  });

  test("F-629 F-632: after a jump, with Find open, the Outline opens under Find's bar and Find's field takes a press", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    await items(page).filter({ hasText: "Rain barrel" }).click();
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await expect(field).toBeFocused();
    await openList(page);
    await expect(list(page)).toBeVisible();
    const [bar, opened] = await Promise.all([
      reader(page).getByTestId("reader-find").boundingBox(),
      list(page).boundingBox(),
    ]);
    expect(opened!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height);
    expect(opened!.y + opened!.height).toBeLessThanOrEqual(
      (await page.locator(".work-sections").boundingBox())!.y +
        (await page.locator(".work-sections").boundingBox())!.height,
    );
    expect((await rows(page)).whole).toBe(true);
    // Nothing of the list is over the field: a press there lands in it.
    await field.click();
    await expect(field).toBeFocused();
    await expect(list(page)).toBeHidden();
  });

  test("F-632: the copied text of the report is the same with the outline used", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await openList(page);
    await items(page).filter({ hasText: "Costs" }).click();
    await reader(page).getByRole("button", { name: "Copy the text of garden-plan.md" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(OUTLINE_REPORT);
  });
});
