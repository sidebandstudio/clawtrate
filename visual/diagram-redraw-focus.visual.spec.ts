// Closing a diagram's large view while the diagram draws again (#1592, F-639): the second of the
// flowchart report's diagrams is open larger, the theme changes, and Escape or Close closes the
// view while every block says "Drawing the diagram…". Focus goes back to what opened it, that
// diagram's picture or its Open larger, once it is drawn again; focus put somewhere in the
// meantime stays there, and a block that left the page gives nothing focus. The diagram workers'
// answers are held until the check lets them through, so the view closes while the blocks are
// drawing. The scene is `artifact-diagram` (apps/desktop/src/fixture/bot-files.ts).
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DRAWING = "Drawing the diagram…";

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
  await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
  await opener(page, "disk-flowcharts.md").scrollIntoViewIfNeeded();
  await opener(page, "disk-flowcharts.md").click();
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

type Held = { holding: boolean; answers: Array<() => void> };

/**
 * From now on, each diagram worker's answer waits in the page until `letThrough`: a block drawing
 * again stays "Drawing the diagram…" however fast its worker is.
 */
const holdAnswers = (page: Page) =>
  page.evaluate(() => {
    const held: Held = { holding: true, answers: [] };
    (window as unknown as { held: Held }).held = held;
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name !== "diagram") return;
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
const letThrough = (page: Page) =>
  page.evaluate(() => {
    const { held } = window as unknown as { held: Held };
    held.holding = false;
    for (const deliver of held.answers.splice(0)) deliver();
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

/** Every block's answer is in, then let through: the blocks are drawn again. */
async function drawnAgain(page: Page, md: Locator, drawing: number) {
  await expect.poll(() => heldAnswers(page)).toBe(drawing);
  await letThrough(page);
  await expect(md.locator(".md-diagram img")).toHaveCount(3);
  await expect(page.getByText(DRAWING, { exact: true })).toHaveCount(0);
}

const onBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);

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

  test("F-639: a report left while its diagrams draw again gives nothing focus when the next one's are drawn", async ({
    page,
  }) => {
    const { md, second } = await flowcharts(page);
    await picture(md, second).click();
    await expect(view(page)).toBeVisible();
    const drawing = await redraw(page, md);
    await page.keyboard.press("Escape");
    await expect(view(page)).toHaveCount(0);
    expect(await onBody(page)).toBe(true);
    expect(drawing).toBeGreaterThan(0);
    // The deploy report opens in the flowcharts' place, by a click that moves no focus.
    await opener(page, "deploy-report.md").evaluate((button: HTMLElement) => button.click());
    await expect(
      reader(page).getByRole("heading", { name: "Deploy report", exact: true }),
    ).toBeVisible();
    await expect(picture(md, second)).toHaveCount(0);
    await settle(page);
    await page.evaluate(() => {
      (window as unknown as { before: Element | null }).before = document.activeElement;
    });
    await letThrough(page);
    await expect(
      reader(page).getByRole("img", {
        name: "Sequence diagram between Build server, Registry and Home server",
        exact: true,
      }),
    ).toBeVisible();
    await settle(page);
    expect(
      await page.evaluate(
        () => document.activeElement === (window as unknown as { before: Element | null }).before,
      ),
    ).toBe(true);
    await expect(page.locator(".md-diagram-open:focus, .md-diagram-larger:focus")).toHaveCount(0);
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
