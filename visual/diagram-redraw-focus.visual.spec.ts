// Closing a diagram's large view while the diagram draws again (#1592, F-639): the second of the
// flowchart report's diagrams is open larger, the theme changes, and Escape or Close closes the
// view while every block says "Drawing the diagram…". Focus goes back to what opened it, that
// diagram's picture or its Open larger (its picture where Open larger is gone once measured),
// once it is drawn again. Focus moved or the page pressed in the meantime keeps it from coming
// back, as does a refused drawing, and a block that left the page gives nothing focus. The diagram
// workers' answers and their 3-second deadlines are held in the page until the check lets them
// through or runs them, so the view closes while the blocks are drawing and no deadline ends a
// read on its own. The scene is `artifact-diagram` (apps/desktop/src/fixture/bot-files.ts).
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressFileRow,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DRAWING = "Drawing the diagram…";
const TOO_LONG = "This diagram took too long to draw, so its source is shown.";
/** A diagram's read deadline, `MAX_MERMAID_READ_MS`, as the page sets it. */
const DEADLINE_MS = 3_000;

const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const view = (page: Page) => page.getByTestId("picture-viewer");
/** A drawn diagram's picture, a button named by the diagram's text. */
const picture = (scope: Locator, label: string) =>
  scope.getByRole("button", { name: label, exact: true });
const larger = (scope: Locator, label: string) =>
  scope.getByRole("button", { name: `Open larger: ${label}`, exact: true });

/** The flowchart report open in the pane, its three flowcharts drawn: the first two's texts. */
async function flowcharts(page: Page) {
  await openFixture(page, `scene=artifact-diagram&access=read&${OTTO_DISK}&panel=closed`, "dark");
  await pressFileRow(page, opener(page, "disk-flowcharts.md"));
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  const images = reader(page).locator(".md .md-diagram img");
  await expect(images).toHaveCount(3);
  await expect
    .poll(() =>
      images.evaluateAll((all: HTMLImageElement[]) =>
        all.every((img) => img.complete && img.naturalWidth > 0),
      ),
    )
    .toBe(true);
  const [first, second] = await images.evaluateAll((all: HTMLImageElement[]) =>
    all.map((img) => img.alt),
  );
  expect(first).toMatch(/^Flowchart of Disk almost full/);
  expect(second).toMatch(/^Flowchart of Source, Tests/);
  return { md: reader(page).locator(".md"), first: first!, second: second! };
}

type Held = {
  holding: boolean;
  answers: Array<() => void>;
  deadlines: Map<number, { run: () => void; ms: number }>;
};

/**
 * From now on, each diagram worker's answer waits in the page until `letThrough`: a block drawing
 * again stays "Drawing the diagram…" however fast its worker is. Each read's deadline, the first
 * timer it sets once its worker is made, is kept too: it never fires on its own, and
 * `runDeadlines` runs it.
 */
const holdAnswers = (page: Page) =>
  page.evaluate(() => {
    const held: Held = { holding: true, answers: [], deadlines: new Map() };
    (window as unknown as { held: Held }).held = held;
    let made = false;
    let id = 1e9;
    const setTimer = window.setTimeout;
    const clearTimer = window.clearTimeout;
    window.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (!made) return setTimer.call(window, run, ms, ...rest);
      made = false;
      held.deadlines.set(++id, { run, ms: ms ?? 0 });
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((handle?: number) => {
      if (handle === undefined || !held.deadlines.delete(handle)) clearTimer.call(window, handle);
    }) as typeof window.clearTimeout;
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name !== "diagram" || !held.holding) return;
        made = true;
        queueMicrotask(() => (made = false));
        // The reader's own handler, set as `onmessage`, has each answer once it is let through.
        let handler: ((event: MessageEvent) => void) | null = null;
        Object.defineProperty(this, "onmessage", {
          get: () => handler,
          set: (next: typeof handler) => (handler = next),
        });
        this.addEventListener("message", (event) => {
          const deliver = () => handler?.call(this, event);
          if (held.holding) held.answers.push(deliver);
          else deliver();
        });
      }
    };
  });
const heldAnswers = (page: Page) =>
  page.evaluate(() => (window as unknown as { held: Held }).held.answers.length);
const heldDeadlines = (page: Page) =>
  page.evaluate(() =>
    [...(window as unknown as { held: Held }).held.deadlines.values()].map((each) => each.ms),
  );
const letThrough = (page: Page) =>
  page.evaluate(() => {
    const { held } = window as unknown as { held: Held };
    held.holding = false;
    for (const deliver of held.answers.splice(0)) deliver();
  });
const runDeadlines = (page: Page) =>
  page.evaluate(() => {
    const { held } = window as unknown as { held: Held };
    const due = [...held.deadlines.values()];
    held.deadlines.clear();
    for (const each of due) each.run();
  });

/**
 * The theme changes with the view open and the answers held: every block on the page, the
 * report's three and the message's one, draws again. How many are drawing.
 */
async function redraw(page: Page, md: Locator) {
  await holdAnswers(page);
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await expect(md.getByText(DRAWING, { exact: true })).toHaveCount(3);
  await expect(md.locator(".md-diagram")).toHaveCount(0);
  await expect(view(page)).toBeVisible();
  return page.getByText(DRAWING, { exact: true }).count();
}

/** Every block's answer is in, its deadline still held, then let through: drawn again. */
async function drawnAgain(page: Page, md: Locator, drawing: number) {
  await expect.poll(() => heldAnswers(page)).toBe(drawing);
  expect(await heldDeadlines(page)).toEqual(Array<number>(drawing).fill(DEADLINE_MS));
  await letThrough(page);
  await expect(md.locator(".md-diagram img")).toHaveCount(3);
  await expect(page.getByText(DRAWING, { exact: true })).toHaveCount(0);
}

const onBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);

/** From now on, count the page's calls to focus a diagram's picture or Open larger, on the page or not. */
const countDiagramFocus = (page: Page) =>
  page.evaluate(() => {
    const seen = window as unknown as { diagramFocus: number };
    seen.diagramFocus = 0;
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
      if (this.matches(".md-diagram-open, .md-diagram-larger")) seen.diagramFocus++;
      focus.call(this, options);
    };
  });
const diagramFocus = (page: Page) =>
  page.evaluate(() => (window as unknown as { diagramFocus: number }).diagramFocus);

test.describe("diagram redraw focus", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-639: Escape while the diagrams draw again gives focus back to the second one's picture once it is drawn, not the first one's", async ({
    page,
  }) => {
    const { md, first, second } = await flowcharts(page);
    // With nothing drawing, Escape gives focus back to the picture at once.
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    await expect(picture(md, second)).toBeFocused();
    // Open again, the theme changes and Escape closes the view while both diagrams are drawing.
    await page.keyboard.press("Enter");
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    // Nothing of the block to give focus to yet.
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(picture(md, second)).toBeFocused();
    await expect(picture(md, first)).not.toBeFocused();
  });

  test("F-639: Close while the diagrams draw again gives focus back to the second one's picture once it is drawn", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await view(page).getByRole("button", { name: "Close", exact: true }).click();
    await expect(view(page)).toHaveCount(0);
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(picture(md, second)).toBeFocused();
  });

  test("F-639: focus put somewhere while the diagrams draw again stays there once they are drawn", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    // A choice made in the meantime: Find in this file, which takes focus to its box.
    await reader(page).getByRole("button", { name: "Find in this file", exact: true }).click();
    const box = page.getByTestId("reader-find").getByRole("textbox");
    await expect(box).toBeFocused();
    await drawnAgain(page, md, drawing);
    await expect(picture(md, second)).toBeVisible();
    await settle(page);
    await expect(box).toBeFocused();
  });

  test("F-639: focus put in Find and back on the page while the diagrams draw again isn't taken by the diagram", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    await countDiagramFocus(page);
    await reader(page).getByRole("button", { name: "Find in this file", exact: true }).click();
    await expect(page.getByTestId("reader-find").getByRole("textbox")).toBeFocused();
    // A click on text that takes no focus: focus is back on the page itself before the answers.
    await page
      .getByRole("complementary", { name: "Work" })
      .getByText("home server operations", { exact: true })
      .click();
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(picture(md, second)).toBeVisible();
    await settle(page);
    expect(await onBody(page)).toBe(true);
    expect(await diagramFocus(page)).toBe(0);
  });

  test("F-639: focus moved by script and taken away again while the diagrams draw again isn't taken by the diagram", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    await countDiagramFocus(page);
    // Focus moves with no press on the page, then leaves: only the move is seen.
    const find = reader(page).getByRole("button", { name: "Find in this file", exact: true });
    await find.focus();
    await expect(find).toBeFocused();
    await find.blur();
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(picture(md, second)).toBeVisible();
    await settle(page);
    expect(await onBody(page)).toBe(true);
    expect(await diagramFocus(page)).toBe(0);
  });

  test("F-639: a press on the page's text while the diagrams draw again keeps the diagram from taking focus", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    await countDiagramFocus(page);
    // Focus never leaves the page itself: only the press is seen.
    await page
      .getByRole("complementary", { name: "Work" })
      .getByText("home server operations", { exact: true })
      .click();
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(picture(md, second)).toBeVisible();
    await settle(page);
    expect(await onBody(page)).toBe(true);
    expect(await diagramFocus(page)).toBe(0);
  });

  test("F-639: a view closed once its redraw was refused gives nothing focus when a later redraw is drawn", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    // Every read reaches its deadline: each block shows its source and why.
    await expect.poll(() => heldDeadlines(page)).toEqual(Array<number>(drawing).fill(DEADLINE_MS));
    await runDeadlines(page);
    await expect(md.getByText(TOO_LONG, { exact: true })).toHaveCount(3);
    await expect(view(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    expect(await onBody(page)).toBe(true);
    await countDiagramFocus(page);
    // The theme changes back and every block is drawn: an unrelated redraw.
    await letThrough(page);
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await expect(md.locator(".md-diagram img")).toHaveCount(3);
    await expect(picture(md, second)).toBeVisible();
    await settle(page);
    expect(await onBody(page)).toBe(true);
    expect(await diagramFocus(page)).toBe(0);
  });

  test("F-639: a view closed while its redraw is under way, which is then refused, gives nothing focus when a later redraw is drawn", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    expect(await onBody(page)).toBe(true);
    await countDiagramFocus(page);
    // Every read reaches its deadline after the view has closed.
    await expect.poll(() => heldDeadlines(page)).toEqual(Array<number>(drawing).fill(DEADLINE_MS));
    await runDeadlines(page);
    await expect(md.getByText(TOO_LONG, { exact: true })).toHaveCount(3);
    await letThrough(page);
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await expect(md.locator(".md-diagram img")).toHaveCount(3);
    await expect(picture(md, second)).toBeVisible();
    await settle(page);
    expect(await onBody(page)).toBe(true);
    expect(await diagramFocus(page)).toBe(0);
  });

  test("F-639: a report left while its diagrams draw again gives nothing focus when the next one's are drawn", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    expect(await onBody(page)).toBe(true);
    // The deploy report opens in the flowcharts' place, by a click that moves no focus; the
    // reader puts focus on its preview, and that is taken away before any answer.
    await opener(page, "deploy-report.md").evaluate((button: HTMLElement) => button.click());
    const opened = reader(page).locator(".reader-body");
    await expect(opened).toBeFocused();
    await expect(
      reader(page).getByRole("heading", { name: "Deploy report", exact: true }),
    ).toBeVisible();
    await expect(picture(md, second)).toHaveCount(0);
    await opened.blur();
    expect(await onBody(page)).toBe(true);
    await countDiagramFocus(page);
    await letThrough(page);
    await expect(
      reader(page).getByRole("img", {
        name: "Sequence diagram between Build server, Registry and Home server",
        exact: true,
      }),
    ).toBeVisible();
    await settle(page);
    expect(await onBody(page)).toBe(true);
    expect(await diagramFocus(page)).toBe(0);
  });
});

test.describe("diagram redraw focus on a phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-639: Escape while the diagrams draw again gives focus back to the second one's Open larger, not its picture", async ({
    page,
  }) => {
    const { md, first, second } = await flowcharts(page);
    await larger(md, second).tap();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(larger(md, second)).toBeFocused();
    await expect(picture(md, second)).not.toBeFocused();
    await expect(picture(md, first)).not.toBeFocused();
  });
});

test.describe("diagram redraw focus in a docked pane that widens", () => {
  // A docked pane follows the window up to the width kept for it; as a drawer, a resize gives
  // the drawer focus, which is a move of its own.
  test.use(contextFor({ name: "1280", width: 1280, height: 900 }, "dark"));

  test("F-639: opened from Open larger and drawn again wider, so Open larger goes once measured, focus goes back to the second one's picture", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.panelWidth", "900"));
    const { md, first, second } = await flowcharts(page);
    await larger(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    // The window widens while the blocks are drawing: drawn again, the pipeline fits well enough
    // that its Open larger goes once the figure is measured.
    await page.setViewportSize({ width: 1600, height: 900 });
    expect(await onBody(page)).toBe(true);
    await drawnAgain(page, md, drawing);
    await expect(larger(md, second)).toHaveCount(0);
    await expect(picture(md, second)).toBeFocused();
    await expect(picture(md, first)).not.toBeFocused();
  });
});

test.describe("rows under a diagram drawn again at the end", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3144: a file's row under a message's diagram stays put in the task that draws the picture and when it loads", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-diagram&access=read&${OTTO_DISK}&panel=closed`, "dark");
    const message = page.locator(".msg-unit").filter({ has: page.getByTestId("bot-file") });
    await expect(message.locator(".md-diagram img")).toBeVisible();
    await holdAnswers(page);
    await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
    await expect(message.getByText(DRAWING, { exact: true })).toBeVisible();
    await expect.poll(() => heldAnswers(page)).toBe(1);
    await settle(page);
    // The answer is let through and the row is measured where a press would meet it: in the task
    // that puts the picture in, after the transcript's own observers, and when the picture loads.
    // Neither waits for a frame, so the transcript's resize observer can't have run yet.
    const { before, seen } = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".transcript")!;
      const top = () => {
        const rows = scroller.querySelectorAll('[data-testid="bot-file"]');
        return (
          rows[rows.length - 1]!.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        );
      };
      const before = top();
      const seen: Array<[string, number]> = [];
      const watch = new MutationObserver(() => {
        if (scroller.querySelector(".md-diagram img")) seen.push(["drawn", top()]);
      });
      watch.observe(scroller, { childList: true, subtree: true });
      return new Promise<{ before: number; seen: Array<[string, number]> }>((resolve) => {
        const loaded = (event: Event) => {
          if (!(event.target as Element).matches(".md-diagram img")) return;
          seen.push(["loaded", top()]);
          watch.disconnect();
          scroller.removeEventListener("load", loaded, true);
          resolve({ before, seen });
        };
        scroller.addEventListener("load", loaded, true);
        const { held } = window as unknown as { held: Held };
        held.holding = false;
        for (const deliver of held.answers.splice(0)) deliver();
      });
    });
    expect(seen.map(([when]) => when)).toContain("drawn");
    for (const [when, at] of seen) expect.soft(Math.abs(at - before), when).toBeLessThan(1);
  });
});
