// The reader's head stays whole and in view while a file scrolls in a narrow pane (#1370): for
// every kind the reader draws, at 320 and 390 pixels, scrolled to its middle and to its end as a
// jump does (Find's match, the outline, reopening at a place: each brings its target into view),
// the head's box lies wholly inside what the pane shows. The scenes are
// apps/desktop/src/fixture/bot-files.ts and the gateway's own; every file is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const PHONE = SIZES.find((size) => size.phone)!;
const NARROW = { name: "320", width: 320, height: 568, phone: true };

const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page, name: string, nth = 0) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .nth(nth)
    .locator(".bot-file-open");

type Kind = {
  kind: string;
  scene: string;
  name: string;
  body: string;
  nth?: number;
  /** What brings the kind's view up once the file is open: a chart, a comparison. */
  then?: (page: Page) => Promise<void>;
};

const KINDS: Kind[] = [
  { kind: "Word", scene: "artifact-word", name: "trail-report.docx", body: "docx" },
  { kind: "Markdown", scene: "artifact-pane", name: "disk-report.md", body: "markdown" },
  { kind: "code", scene: "artifact-read", name: "trail_stats.py", body: "code" },
  { kind: "PDF", scene: "artifact-guide", name: "lake-and-ridge-field-guide.pdf", body: "pdf" },
  { kind: "spreadsheet", scene: "artifact-sheet", name: "trail-budget.xlsx", body: "xlsx" },
  { kind: "presentation", scene: "artifact-deck", name: "crew-talk.pptx", body: "pptx" },
  { kind: "table", scene: "artifact-table", name: "trail-log.csv", body: "table" },
  {
    kind: "chart",
    scene: "artifact-table",
    name: "trail-log.csv",
    body: "table",
    then: async (page) => {
      await reader(page).getByTestId("table-seen-chart").first().click();
      await expect(page.getByTestId("table-chart")).toBeVisible();
    },
  },
  {
    kind: "comparison",
    scene: "artifact-compare",
    name: "trail-notes.md",
    body: "markdown",
    nth: 1,
    then: async (page) => {
      // At 320 Compare is always in More; wider, it stands in the head.
      const button = reader(page).getByTestId("reader-compare");
      if (page.viewportSize()!.width > 320 && (await button.isVisible())) await button.click();
      else {
        await reader(page).getByTestId("reader-more").click();
        await page.getByRole("menuitem", { name: "Compare with…" }).click();
      }
      await reader(page).locator(".compare-choice").nth(1).click();
      await expect(reader(page).getByTestId("compare")).toBeVisible();
    },
  },
  {
    kind: "diagrams in a report",
    scene: "artifact-diagram",
    name: "deploy-report.md",
    body: "markdown",
  },
];

/** The file open in the pane, its view shown, every picture decoded, nothing hovered or focused. */
async function openKind(page: Page, each: Kind) {
  await openFixture(page, `scene=${each.scene}&${OTTO_DISK}&panel=closed`, "dark");
  await opener(page, each.name, each.nth).scrollIntoViewIfNeeded();
  await opener(page, each.name, each.nth).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", each.body);
  await each.then?.(page);
  await expect
    .poll(() =>
      reader(page)
        .locator("img")
        .evaluateAll((all: HTMLImageElement[]) => all.every((img) => img.complete)),
    )
    .toBe(true);
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/**
 * Bring the file's middle or its end into view as a jump does: the element of its body nearest
 * that place is scrolled into view, every scroller it is in moving as the browser moves them.
 */
async function jump(page: Page, to: "middle" | "end") {
  await reader(page).evaluate((root, where) => {
    const head = root.querySelector(":scope > .files-head");
    const all = [...root.querySelectorAll<HTMLElement>("*")].filter(
      (each) =>
        !head?.contains(each) &&
        !each.closest(".reader-find") &&
        // What a person reads, not what is kept for a screen reader alone.
        !each.closest(".visually-hidden") &&
        each.getBoundingClientRect().width > 2 &&
        each.getClientRects().length > 0 &&
        each.children.length === 0,
    );
    const tops = all.map((each) => each.getBoundingClientRect().top);
    const first = Math.min(...tops);
    const last = Math.max(...tops);
    const goal = where === "end" ? last : (first + last) / 2;
    let target = all[0]!;
    for (const [at, each] of all.entries())
      if (Math.abs(tops[at]! - goal) < Math.abs(target.getBoundingClientRect().top - goal))
        target = each;
    target.scrollIntoView({ block: "start" });
    // Where it landed, as the jump left it: a PDF's viewer draws its pages again once they are in
    // view, so the element itself may not outlast the jump.
    const box = target.getBoundingClientRect();
    const held = root.querySelector(":scope > .files-head")!.getBoundingClientRect();
    const pane = document.querySelector<HTMLElement>(".work-sections")!;
    (window as unknown as { landed: unknown }).landed = {
      top: box.top,
      bottom: held.bottom,
      end: pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1,
    };
  }, to);
  await settle(page);
}

/** A line of text: how far below the head a jump's target may land. */
const LINE = 24;

/**
 * That the jump's target lies at or below the head's bottom, and within a line of it unless the
 * pane has scrolled as far as it goes.
 */
async function landsUnderHead(page: Page, where: string) {
  const { top, bottom, end } = await page.evaluate(
    () => (window as unknown as { landed: { top: number; bottom: number; end: boolean } }).landed,
  );
  expect(top, `${where}: the target is below the head`).toBeGreaterThanOrEqual(bottom - 0.5);
  if (!end)
    expect(top, `${where}: the target is within a line of the head`).toBeLessThan(bottom + LINE);
}

/** What the pane shows of the file: its scrolling area, cut to the drawer and the window. */
async function shown(page: Page) {
  return page.evaluate(() => {
    const sections = document.querySelector(".work-sections")!.getBoundingClientRect();
    const panel = document.querySelector(".work-panel")!.getBoundingClientRect();
    const head = document
      .querySelector('[data-testid="artifact-reader"] > .files-head')!
      .getBoundingClientRect();
    const top = Math.max(sections.top, panel.top, 0);
    const bottom = Math.min(sections.bottom, panel.bottom, window.innerHeight);
    // A kind's own bar held in view too (a PDF's, Find's): the lowest one at the top of the view.
    const held = [...document.querySelectorAll<HTMLElement>('[data-testid="artifact-reader"] *')]
      .filter((each) => {
        const position = getComputedStyle(each).position;
        if (position !== "sticky" && position !== "fixed") return false;
        const box = each.getBoundingClientRect();
        return box.height > 0 && box.top < head.bottom + 4 + 80 && box.bottom > top;
      })
      .map((each) => each.getBoundingClientRect().bottom);
    return {
      head: { top: head.top, bottom: head.bottom, height: head.height },
      area: { top, bottom },
      /** What is left under the head for the file, and under any bar of its own held with it. */
      body: Math.round(bottom - Math.max(head.bottom, top)),
      under: Math.round(bottom - Math.max(head.bottom, top, ...held)),
      window: window.innerHeight,
    };
  });
}

/** That the head's box lies wholly inside what the pane shows. */
async function headWhole(page: Page, where: string) {
  const { head, area } = await shown(page);
  expect(head.height, `${where}: the head is drawn`).toBeGreaterThan(20);
  expect(head.top, `${where}: the head's top is in view`).toBeGreaterThanOrEqual(area.top - 0.5);
  expect(head.bottom, `${where}: the head's bottom is in view`).toBeLessThanOrEqual(
    area.bottom + 0.5,
  );
}

for (const size of [NARROW, PHONE])
  test.describe(`the reader's head ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const each of KINDS)
      test(`#1370: a ${each.kind} file's head stays whole and in view at ${size.name}, at its middle and its end`, async ({
        page,
      }) => {
        await openKind(page, each);
        await headWhole(page, "opened");
        for (const to of ["middle", "end"] as const) {
          await jump(page, to);
          await headWhole(page, to);
          await landsUnderHead(page, to);
        }
        // What is left for the file under the head, in a short window: said, not held to a bound.
        if (size === NARROW) {
          const { body, under, window } = await shown(page);
          test.info().annotations.push({
            type: "body",
            description: `${each.kind}: ${body}px under the head, ${under}px under its own bars too, of ${window}`,
          });
          console.log(`body-left ${each.kind} ${body} ${under} ${window}`);
        }
      });
  });

for (const size of [NARROW, PHONE])
  test.describe(`the reader's head pictures ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1370: a Word report jumped to its table keeps its head whole", async ({ page }) => {
      await openKind(page, KINDS[0]!);
      await reader(page)
        .getByRole("heading", { name: "Costs" })
        .evaluate((heading) => {
          heading.scrollIntoView({ block: "start" });
          const pane = document.querySelector<HTMLElement>(".work-sections")!;
          (window as unknown as { landed: unknown }).landed = {
            top: heading.getBoundingClientRect().top,
            bottom: document
              .querySelector('[data-testid="artifact-reader"] > .files-head')!
              .getBoundingClientRect().bottom,
            end: pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1,
          };
        });
      await settle(page);
      await headWhole(page, "the table");
      // Costs lands just under the head, and its table's head and first row are whole in view.
      await landsUnderHead(page, "Costs");
      const { head, area } = await shown(page);
      for (const name of ["Item", "Boards"]) {
        const cell = await reader(page)
          .getByRole("cell", { name, exact: true })
          .or(reader(page).getByRole("columnheader", { name, exact: true }))
          .first()
          .boundingBox();
        expect(cell!.y, `${name} below the head`).toBeGreaterThanOrEqual(head.bottom - 0.5);
        expect(cell!.y + cell!.height, `${name} in view`).toBeLessThanOrEqual(area.bottom + 0.5);
      }
      await expect(page).toHaveScreenshot(`reader-head-word-dark-${size.name}.png`);
    });

    // Each jumped to its own row of controls, which lands whole under the head.
    for (const [name, at, row] of [
      ["chart", 7, (page: Page) => page.getByRole("radiogroup", { name: "Kind of chart" })],
      ["comparison", 8, (page: Page) => reader(page).getByTestId("compare-close").locator("..")],
    ] as const)
      test(`#1370: a ${name} jumped to its controls keeps its head whole`, async ({ page }) => {
        await openKind(page, KINDS[at]!);
        await row(page).evaluate((controls) => controls.scrollIntoView({ block: "start" }));
        await settle(page);
        await headWhole(page, "its controls");
        const box = await row(page).boundingBox();
        const { head } = await shown(page);
        expect(box!.y, "its controls whole under the head").toBeGreaterThanOrEqual(
          head.bottom - 0.5,
        );
        await expect(page).toHaveScreenshot(`reader-head-${name}-dark-${size.name}.png`);
      });
  });
