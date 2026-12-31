// A comparison unwrapped scrolls sideways only as far as its lines reach (#1608, F-638): the rows
// the browser hasn't drawn yet add no width of their own, and Find still brings a match on a long
// line there into view. The 1,600-line pair of short lines
// (apps/desktop/src/fixture/bot-compare.ts), and the same pair with one far line made long here.
// Dark, at 1440 and phone width.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const reader = (page: Page) => page.getByTestId("artifact-reader");

/** "Compare with…": in the head when it has room, else in More. */
async function compareWith(page: Page) {
  const button = reader(page).getByTestId("reader-compare");
  if (await button.isVisible()) await button.click();
  else {
    await reader(page).getByTestId("reader-more").click();
    await page.getByRole("menuitem", { name: "Compare with…" }).click();
  }
  await expect(reader(page).getByTestId("compare-choose")).toBeVisible();
}

/** The other gauge log chosen, and all 2,400 rows there. */
async function compareGauges(page: Page) {
  await compareWith(page);
  await reader(page).locator(".compare-choice").nth(0).click();
  const lines = reader(page).getByTestId("compare-lines");
  await expect(lines.locator(".diff-line")).toHaveCount(2_400, { timeout: 20_000 });
  return lines;
}

/** The long-lines scene with a gauge log open in the reader. */
async function openGauge(page: Page, prepare?: (page: Page) => Promise<void>) {
  await openFixture(page, `scene=artifact-compare-long&${OTTO_DISK}&panel=closed`, "dark");
  await prepare?.(page);
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("gauge-log.txt", { exact: true }) })
    .nth(1)
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page).locator(".reader-body")).toBeVisible({ timeout: 20_000 });
}

/** Line 1,501 of each gauge log as the host hands it over, 30 words long and ending "summit". */
async function farLongLine(page: Page) {
  await page.evaluate(() => {
    type Read = { status: string; bytes: number; transfer: { data: string } };
    type Bridge = { invoke: (command: { type: string }) => Promise<unknown> };
    const bridge = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
    const invoke = bridge.invoke;
    bridge.invoke = async (command) => {
      const read = (await invoke(command)) as Read | null;
      if (command.type !== "readChatFile" || read?.status !== "content") return read;
      const lines = atob(read.transfer.data).split("\n");
      const letter = /^([AB]) ! /.exec(lines[1_500] ?? "")?.[1];
      if (lines.length !== 1_600 || !letter) return read;
      lines[1_500] = `${letter} ${"ridge ".repeat(30)}summit`;
      const text = lines.join("\n");
      return { ...read, bytes: text.length, transfer: { ...read.transfer, data: btoa(text) } };
    };
  });
}

/**
 * The list's sideways scroll, which chunks are drawn, and how far their rows reach: a chunk the
 * browser hasn't drawn is passed over, never read, so reading doesn't lay it out.
 */
const reach = (lines: Locator) =>
  lines.evaluate((list) => {
    const box = list.getBoundingClientRect();
    const start = box.left - list.scrollLeft;
    const pane = document.querySelector(".work-sections")!.getBoundingClientRect();
    let needed = 0;
    let textInView = false;
    const drawn = [...list.querySelectorAll(".compare-chunk")].map((chunk) => {
      const on = (chunk.firstElementChild as HTMLElement).checkVisibility({
        contentVisibilityAuto: true,
      });
      if (on)
        for (const row of chunk.querySelectorAll(".diff-line")) {
          const text = row.querySelector(".lc")!.getBoundingClientRect();
          needed = Math.max(
            needed,
            text.right - start + parseFloat(getComputedStyle(row).paddingRight),
          );
          // On screen, its text past the pinned number and sign.
          if (text.bottom > pane.top && text.top < pane.bottom && text.right > box.left + 49)
            textInView = true;
        }
      return on;
    });
    return {
      scrollWidth: list.scrollWidth,
      clientWidth: list.clientWidth,
      scrollLeft: list.scrollLeft,
      needed: Math.ceil(needed),
      textInView,
      drawn,
      first: drawn[0],
      last: drawn[drawn.length - 1],
    };
  });

/** The sideways scroll no wider than the widest row drawn, or than the list if each is narrower. */
function noWiderThan(seen: { scrollWidth: number; clientWidth: number }, widest: number) {
  expect(seen.scrollWidth).toBeLessThanOrEqual(Math.max(seen.clientWidth, widest) + 1);
}

/**
 * Find's current match as drawn: its words, its row, whether it is inside the list's clip past the
 * pinned numbers and signs, and whether it is inside the pane below the Find bar.
 */
const currentMatch = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get("clawtrate-reader-find-current") ?? [])] as Range[];
    if (!range) return null;
    const at = range.getBoundingClientRect();
    const list = document.querySelector<HTMLElement>('[data-testid="compare-lines"]')!;
    const box = list.getBoundingClientRect();
    const bar = document.querySelector('[data-testid="reader-find"]')!.getBoundingClientRect();
    const pane = document.querySelector(".work-sections")!.getBoundingClientRect();
    return {
      words: range.toString(),
      row: range.startContainer.parentElement?.closest(".diff-line")?.getAttribute("data-kind"),
      across: at.left >= box.left + 48 && at.right <= box.left + list.clientWidth,
      down: at.top >= bar.bottom && at.bottom <= pane.bottom,
    };
  });

/**
 * "summit" typed into the open Find bar and `key` pressed there by one script, so both land before
 * a frame can draw the far long line's chunk. Says whether the first match was marked, the list's
 * sideways scroll then, whether the key took effect, and whether the chunk was still undrawn.
 */
const typedThen = (page: Page, key: "Enter" | "Escape") =>
  page.evaluate(async (key) => {
    const settled = async (done: () => boolean) => {
      for (let turn = 0; turn < 20 && !done(); turn++) await Promise.resolve();
      return done();
    };
    const bar = () => document.querySelector('[data-testid="reader-find"]');
    const field = bar()!.querySelector("input")!;
    const list = document.querySelector('[data-testid="compare-lines"]')!;
    const row = [...list.querySelectorAll('.diff-line[data-kind="del"]')].find((line) =>
      line.textContent!.includes("summit"),
    )!;
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    value.set!.call(field, "summit");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const marked = await settled(() => CSS.highlights.has("clawtrate-reader-find-current"));
    const left = list.scrollLeft;
    field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const took = await settled(() =>
      key === "Escape"
        ? bar() === null
        : bar()?.querySelector(".find-count")?.textContent === "2 of 2",
    );
    return { marked, left, took, drawn: row.checkVisibility({ contentVisibilityAuto: true }) };
  }, key);

/**
 * Wheel turns over the middle of the rows on screen, `dx` and `dy` a turn, until the list and the
 * pane stop moving or `each` says to stop.
 */
async function wheel(
  page: Page,
  lines: Locator,
  dx: number,
  dy: number,
  each?: () => Promise<boolean | void>,
) {
  const shown = await lines.evaluate((list) => {
    const box = list.getBoundingClientRect();
    const pane = document.querySelector(".work-sections")!.getBoundingClientRect();
    const top = Math.max(box.top, pane.top);
    return { x: box.left + box.width / 2, y: (top + Math.min(box.bottom, pane.bottom)) / 2 };
  });
  await page.mouse.move(shown.x, shown.y);
  const place = () =>
    page.evaluate(() => {
      const list = document.querySelector('[data-testid="compare-lines"]')!;
      return `${list.scrollLeft} ${document.querySelector(".work-sections")!.scrollTop}`;
    });
  for (let turn = 0, before = await place(); turn < 200; turn++) {
    await page.mouse.wheel(dx, dy);
    await settle(page);
    if (await each?.()) return;
    const after = await place();
    if (after === before) return;
    before = after;
  }
  throw new Error("still scrolling after 200 turns");
}

for (const size of [WIDE, PHONE])
  test.describe(`compare unwrapped width ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1608: Find reaches a far change when long lines wrap", async ({ page }) => {
      await openGauge(page);
      const lines = await compareGauges(page);
      await expect(lines).toHaveAttribute("data-wrap", "true");
      expect((await reach(lines)).last).toBe(false);
      await page.keyboard.press("ControlOrMeta+f");
      await reader(page).getByRole("textbox", { name: /^Find/ }).fill("A ! 1598");
      await expect(reader(page).locator(".find-count")).toHaveText("1 of 1");
      await settle(page);
      expect(await currentMatch(page)).toEqual({
        words: "A ! 1598",
        row: "del",
        across: true,
        down: true,
      });
    });

    test("F-638: unwrapped, a comparison of short lines scrolls sideways only as far as its lines reach: as it opens, by wheel, and down through it and back", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await openGauge(page);
      const lines = await compareGauges(page);
      const wrap = reader(page).getByTestId("compare-wrap");
      await expect(wrap).toHaveAttribute("aria-pressed", "true");
      const wrapped = await reach(lines);
      expect(wrapped.scrollWidth).toBe(wrapped.clientWidth);

      // Wrap lines off: as wide as the rows drawn, the far ones still left undrawn.
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      const opened = await reach(lines);
      expect([opened.first, opened.last]).toEqual([true, false]);
      noWiderThan(opened, opened.needed);
      expect(opened.scrollWidth).toBeGreaterThanOrEqual(opened.needed - 1);

      // Turned right as far as it goes: the rows' ends in view, not an empty stretch past them.
      await wheel(page, lines, 600, 0);
      const right = await reach(lines);
      expect(right.scrollLeft).toBeGreaterThanOrEqual(right.scrollWidth - right.clientWidth - 1);
      expect(right.textInView).toBe(true);
      await wheel(page, lines, -600, 0);
      expect((await reach(lines)).scrollLeft).toBe(0);

      // Down to the last line and back: never wider than the widest row drawn on the way. A turn is
      // a chunk's height and the pane's together, less a little: each chunk is still on screen, so
      // drawn and read, at one turn or the next.
      const turn = await lines.evaluate((list) => {
        const chunk = list.querySelector(".compare-chunk")!.getBoundingClientRect();
        const pane = document.querySelector(".work-sections")!.getBoundingClientRect();
        const shown = Math.min(pane.bottom, innerHeight) - Math.max(pane.top, 0);
        return Math.floor(chunk.height + shown) - 100;
      });
      let widest = opened.needed;
      const read = new Set<number>();
      const step = async () => {
        const now = await reach(lines);
        widest = Math.max(widest, now.needed);
        noWiderThan(now, widest);
        for (const [at, on] of now.drawn.entries()) if (on) read.add(at);
      };
      await step();
      await wheel(page, lines, 0, turn, step);
      await expect(lines.locator(".diff-line").last().locator(".ln")).toHaveText("1600");
      await expect(lines.locator(".diff-line").last()).toBeInViewport();
      // Every chunk was read while drawn on the way down.
      expect(read.size).toBe(opened.drawn.length);
      await wheel(page, lines, 0, -turn, step);
      expect(await page.locator(".work-sections").evaluate((pane) => pane.scrollTop)).toBe(0);
    });

    test("F-638: unwrapped, Find from the top brings a line far down a comparison of short lines into view, and compared again it is no wider than its lines", async ({
      page,
    }) => {
      await openGauge(page);
      const lines = await compareGauges(page);
      const wrap = reader(page).getByTestId("compare-wrap");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      // At the top, the far chunks aren't drawn yet; line 1,597 is in the last of them.
      const opened = await reach(lines);
      expect([opened.first, opened.last]).toEqual([true, false]);
      expect(await page.locator(".work-sections").evaluate((pane) => pane.scrollTop)).toBe(0);

      // Find a line far down from the top: brought into view.
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: /^Find/ });
      await field.fill("keep 1597");
      await expect(reader(page).locator(".find-count")).toHaveText("1 of 1");
      await expect(
        lines.locator(".diff-line").filter({ hasText: "keep 1597" }).locator(".lc"),
      ).toBeInViewport();
      await field.press("Escape");

      // Compared again, unwrapped from the start: the same.
      await reader(page).getByTestId("compare-close").click();
      const again = await compareGauges(page);
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      const reopened = await reach(again);
      noWiderThan(reopened, reopened.needed);
    });

    test("F-638: unwrapped, a long line far down a comparison of short lines scrolls sideways to its end once it is reached, and no further", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await openGauge(page, farLongLine);
      const lines = await compareGauges(page);
      const wrap = reader(page).getByTestId("compare-wrap");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      const opened = await reach(lines);
      expect(opened.last).toBe(false);
      noWiderThan(opened, opened.needed);

      // Down to the long line by wheel: the scroll as wide as it is.
      const long = lines.locator('.diff-line[data-kind="add"]').filter({ hasText: "summit" });
      const drawn = () =>
        long.evaluate((row) => row.checkVisibility({ contentVisibilityAuto: true }));
      const onScreen = () =>
        long.evaluate((row) => {
          if (!row.checkVisibility({ contentVisibilityAuto: true })) return false;
          const box = row.getBoundingClientRect();
          const pane = document.querySelector(".work-sections")!.getBoundingClientRect();
          return box.top > pane.top && box.bottom < pane.bottom;
        });
      // Long turns until its chunk is drawn, still below the view; then turns shorter than the
      // pane, so none passes over the line.
      await wheel(page, lines, 0, 1_500, drawn);
      const pane = await page.locator(".work-sections").evaluate((box) => box.clientHeight);
      await wheel(page, lines, 0, Math.floor(pane * 0.6), onScreen);
      expect(await onScreen()).toBe(true);
      const there = await reach(lines);
      expect(there.needed).toBeGreaterThan(1_000);
      noWiderThan(there, there.needed);
      expect(there.scrollWidth).toBeGreaterThanOrEqual(there.needed - 1);

      // Turned right as far as it goes: its last word at the right edge, still in view.
      await wheel(page, lines, 600, 0);
      const end = await long.evaluate((row) => {
        const list = row.closest(".compare-lines")!.getBoundingClientRect();
        const word = row.querySelector(".lc")!.getBoundingClientRect();
        return {
          word: word.right,
          right: list.right - parseFloat(getComputedStyle(row).paddingRight),
        };
      });
      expect(Math.abs(end.word - end.right)).toBeLessThanOrEqual(2);
    });

    test("F-638: unwrapped, Find's first match on a long line far down is brought into view sideways as well as down, with nothing more pressed", async ({
      page,
    }) => {
      await openGauge(page, farLongLine);
      const lines = await compareGauges(page);
      const wrap = reader(page).getByTestId("compare-wrap");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      // The long line's chunk isn't drawn yet; nothing in it is measured to say so.
      const long = lines.locator('.diff-line[data-kind="del"]').filter({ hasText: "summit" });
      expect(
        await long.evaluate((row) => row.checkVisibility({ contentVisibilityAuto: true })),
      ).toBe(false);

      // Typed once: the first match, on the removed line, in view across and down.
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: /^Find/ });
      await field.fill("summit");
      const count = reader(page).locator(".find-count");
      await expect(count).toHaveText("1 of 2");
      await expect
        .poll(() => currentMatch(page))
        .toEqual({ words: "summit", row: "del", across: true, down: true });
      await expect(field).toHaveValue("summit");
      await expect(count).toHaveText("1 of 2");
    });

    test("F-638: unwrapped, the next match chosen before a long line far down is drawn is the one brought into view", async ({
      page,
    }) => {
      await openGauge(page, farLongLine);
      await compareGauges(page);
      const wrap = reader(page).getByTestId("compare-wrap");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: /^Find/ });
      await expect(field).toBeFocused();

      const next = await typedThen(page, "Enter");
      expect(next).toMatchObject({ marked: true, took: true, drawn: false });
      await expect
        .poll(() => currentMatch(page))
        .toEqual({ words: "summit", row: "add", across: true, down: true });
      await expect(field).toHaveValue("summit");
      await expect(reader(page).locator(".find-count")).toHaveText("2 of 2");
    });

    test("F-638: unwrapped, Find closed before a long line far down is drawn leaves the sideways scroll where it was", async ({
      page,
    }) => {
      await openGauge(page, farLongLine);
      const lines = await compareGauges(page);
      const wrap = reader(page).getByTestId("compare-wrap");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      // Opened from the head's button, so closing gives focus back without scrolling.
      await reader(page).getByRole("button", { name: "Find in this file" }).click();
      await expect(reader(page).getByRole("textbox", { name: /^Find/ })).toBeFocused();

      const closed = await typedThen(page, "Escape");
      expect(closed).toMatchObject({ marked: true, took: true, drawn: false });

      // The chunk is drawn after that, and the sideways scroll stays put.
      const long = lines.locator('.diff-line[data-kind="del"]').filter({ hasText: "summit" });
      await expect
        .poll(() => long.evaluate((row) => row.checkVisibility({ contentVisibilityAuto: true })))
        .toBe(true);
      await settle(page);
      expect(await lines.evaluate((list) => list.scrollLeft)).toBe(closed.left);
    });
  });
