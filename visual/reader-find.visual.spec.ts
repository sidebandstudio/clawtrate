// Find and Wrap lines in the reader of a file a bot handed over (work-pane.md, section 13; F-629,
// F-630): a long script with Find open and its matches marked, No matches, a text with its long
// lines wrapped and not, and what each rule keeps: the count and its bound, moving and wrapping
// round, Escape, exact copying, the code's colouring, a file shown in part, ⌘F elsewhere, and the
// kinds neither is offered for. The scene is apps/desktop/src/fixture/bot-files.ts, all made up.
import { test, type Page } from "@playwright/test";
import { READ_NOTES, READ_SCRIPT, LIMITS_NOTES } from "../apps/desktop/src/fixture/bot-files.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressRowSettled,
  settle,
  settleRow,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, scene = "artifact-read", theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const findButton = (page: Page) => reader(page).getByRole("button", { name: "Find in this file" });
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Find in this file" });
const count = (page: Page) => reader(page).getByTestId("reader-find").getByRole("status");
const wrapLines = (page: Page) => reader(page).getByRole("button", { name: "Wrap lines" });

/** Open `name` in the pane and wait for its body, coloured when it is code. */
async function show(
  page: Page,
  name: string,
  body: string,
  coloured = false,
  block: "center" | "end" = "center",
) {
  await pressRowSettled(opener(page, name), block);
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  if (coloured) await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
}

/** Nothing hovered, and the frame drawn; focus stays where the test left it. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

/** The reader's marks: how many, the current one's text, and whether it is in the pane's view. */
const marks = (page: Page) =>
  page.evaluate(() => {
    const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    const current = [...(registry.get("clawtrate-reader-find-current") ?? [])][0];
    const all = registry.get("clawtrate-reader-find");
    const box = document.querySelector(".work-sections")!.getBoundingClientRect();
    const at = current?.getBoundingClientRect();
    return {
      all: all?.size ?? null,
      current: current?.toString() ?? null,
      inView: at ? at.top >= box.top && at.bottom <= box.bottom : null,
      conversation: registry.get("clawtrate-find")?.size ?? 0,
    };
  });

/** How often `word` is in `text`, letter case ignored. */
const occurrences = (text: string, word: string) =>
  text.toLowerCase().split(word.toLowerCase()).length - 1;

for (const size of [WIDE, PHONE]) {
  test.describe(`reader find ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-629: a long script with Find open and several matches marked matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "trail_stats.py", "code", true);
      await findButton(page).click();
      await expect(field(page)).toBeFocused();
      await field(page).fill("elevation");
      const total = occurrences(READ_SCRIPT, "elevation");
      await expect(count(page)).toHaveText(`1 of ${total}`);
      await page.keyboard.press("Enter");
      await expect(count(page)).toHaveText(`2 of ${total}`);
      expect(await marks(page)).toMatchObject({ all: total, current: "elevation", inView: true });
      await still(page);
      await expect(page).toHaveScreenshot(`reader-find-dark-${size.name}.png`);
    });

    test("F-629: No matches matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail_stats.py", "code", true);
      await findButton(page).click();
      await field(page).fill("glacier");
      await expect(count(page)).toHaveText("No matches");
      await expect(reader(page).getByRole("button", { name: "Next match" })).toBeDisabled();
      await expect(reader(page).getByRole("button", { name: "Previous match" })).toBeDisabled();
      expect(await marks(page)).toMatchObject({ all: 0, current: null });
      await still(page);
      await expect(page).toHaveScreenshot(`reader-find-none-dark-${size.name}.png`);
    });

    test("F-630: a text of long lines, not wrapped and wrapped, matches its baselines", async ({
      page,
    }) => {
      await open(page);
      // At the foot of the view, the end is more than a screen below: "Jump to latest" shows.
      await show(page, "trip-notes.txt", "code", false, "end");
      await expect(page.getByTestId("jump-latest")).toBeVisible();
      await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "false");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
      await expect(page).toHaveScreenshot(`reader-unwrapped-dark-${size.name}.png`);
      await wrapLines(page).click();
      await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "true");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
      await expect(page).toHaveScreenshot(`reader-wrapped-dark-${size.name}.png`);
    });
  });
}

test.describe("reader find light 1440", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-629: a long script with Find open, in light, matches its baseline", async ({ page }) => {
    await open(page, "artifact-read", "light");
    await show(page, "trail_stats.py", "code", true);
    await findButton(page).click();
    await field(page).fill("climb");
    const total = occurrences(READ_SCRIPT, "climb");
    await expect(count(page)).toHaveText(`1 of ${total}`);
    await page.keyboard.press("Enter");
    await expect(count(page)).toHaveText(`2 of ${total}`);
    await still(page);
    await expect(page).toHaveScreenshot("reader-find-light-1440.png");
  });
});

test.describe("reader find behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("#4262: a file's row is left as far from the end whether or not the preview above it had loaded", async ({
    page,
  }) => {
    const transcript = page.getByTestId("transcript");
    const script = transcript.getByTestId("handed-code").last();
    const below = async (loadedFirst: boolean) => {
      await open(page);
      if (loadedFirst) {
        await settleRow(script);
        await expect(script).toHaveAttribute("data-state", "shown");
        await transcript.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      }
      await settleRow(opener(page, "trip-notes.txt"), "end");
      await expect(page.getByTestId("jump-latest")).toBeVisible();
      return transcript.evaluate(
        (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
      );
    };
    const first = await below(true);
    expect(Math.abs((await below(false)) - first)).toBeLessThan(1);
  });

  test("#1490: a selection copied by hand from a code file in the chat gives its text exactly", async ({
    page,
  }) => {
    await open(page);
    const code = page.getByTestId("transcript").getByTestId("handed-code").last();
    await settleRow(code);
    await expect(code).toHaveAttribute("data-state", "shown");
    const lines = READ_SCRIPT.split("\n");
    const blank = lines.findIndex((line, at) => at > 0 && line === "");
    const drawn = await code.locator(".code-line").count();
    expect(blank).toBeGreaterThan(0);
    expect(drawn).toBeGreaterThan(blank + 1);
    // Every line drawn, a blank one among them, with the file's end still behind Show all.
    await code.locator(".code-view").evaluate((view) => getSelection()!.selectAllChildren(view));
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const text = await (await item!.getType("text/plain")).text();
      return { types: item!.types, text: text.replace(/\r\n/g, "\n") };
    });
    expect(copied).toEqual({
      types: ["text/plain"],
      text: `${lines.slice(0, drawn).join("\n")}\n`,
    });
  });

  test("F-629: typing marks every match, letter case ignored, and shows the count", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    await findButton(page).click();
    await expect(count(page)).toHaveText("");
    await field(page).fill("ELEVATION");
    const total = occurrences(READ_SCRIPT, "elevation");
    expect(total).toBeGreaterThan(20);
    await expect(count(page)).toHaveText(`1 of ${total}`);
    expect(await marks(page)).toMatchObject({ all: total, current: "elevation" });
    // Plain text: nothing typed is a pattern.
    await field(page).fill("e.e");
    await expect(count(page)).toHaveText("No matches");
    await field(page).fill("[0]");
    await expect(count(page)).toHaveText(`1 of ${occurrences(READ_SCRIPT, "[0]")}`);
    expect((await marks(page)).current).toBe("[0]");
    // A line number is never found: line 9 holds "elevation", not "9".
    await field(page).fill("9");
    await expect(count(page)).toHaveText(`1 of ${occurrences(READ_SCRIPT, "9")}`);
  });

  test("F-629: Next and Previous, Enter and Shift+Enter, move through the matches, wrap round and bring each into view", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    await findButton(page).click();
    await field(page).fill("pace");
    const total = occurrences(READ_SCRIPT, "pace");
    await expect(count(page)).toHaveText(`1 of ${total}`);
    const next = reader(page).getByRole("button", { name: "Next match" });
    const previous = reader(page).getByRole("button", { name: "Previous match" });
    await previous.click();
    await expect(count(page)).toHaveText(`${total} of ${total}`);
    // The last one is near the end of the script: it was scrolled to.
    expect(await marks(page)).toMatchObject({ current: "pace", inView: true });
    await next.click();
    await expect(count(page)).toHaveText(`1 of ${total}`);
    expect((await marks(page)).inView).toBe(true);
    await field(page).focus();
    await page.keyboard.press("Enter");
    await expect(count(page)).toHaveText(`2 of ${total}`);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await expect(count(page)).toHaveText(`${total} of ${total}`);
    // A match past the pane's right edge, on the long line, is scrolled to sideways.
    await field(page).fill("lake again");
    await expect(count(page)).toHaveText("1 of 1");
    const sideways = await page.evaluate(() => {
      const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
      const current = [...registry.get("clawtrate-reader-find-current")!][0]!;
      const code = document.querySelector(".artifact-reader .code-view")!;
      const at = current.getBoundingClientRect();
      const box = code.getBoundingClientRect();
      return {
        scrolled: code.scrollLeft > 0,
        inside: at.left >= box.left && at.right <= box.right,
      };
    });
    expect(sideways).toEqual({ scrolled: true, inside: true });
  });

  test("F-629: Escape closes Find, clears the marks and gives focus back to where it was", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    // From the text, with ⌘F (Ctrl+F): focus goes back to the text.
    const body = reader(page).locator(".reader-body");
    await body.focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(field(page)).toBeFocused();
    await field(page).fill("legs");
    expect((await marks(page)).all).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    await expect(body).toBeFocused();
    expect(await marks(page)).toMatchObject({ all: null, current: null });
    // The reader is still open: Escape closed Find alone.
    await expect(reader(page)).toBeVisible();
    // From the button, and from Next inside the bar: back to the button.
    await findButton(page).click();
    await field(page).fill("legs");
    await reader(page).getByRole("button", { name: "Next match" }).focus();
    await page.keyboard.press("Escape");
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    await expect(findButton(page)).toBeFocused();
    expect((await marks(page)).all).toBeNull();
    // Close does the same.
    await findButton(page).click();
    await reader(page).getByRole("button", { name: "Close find" }).click();
    await expect(findButton(page)).toBeFocused();
  });

  test("#1504: Preview after a Find in a table's Source closes Find and leaves no mark", async ({
    page,
  }) => {
    await open(page, "artifact-table");
    await show(page, "trail-log.csv", "table");
    const view = (name: string) => reader(page).getByRole("tab", { name, exact: true });
    await view("Source").click();
    await findButton(page).click();
    await field(page).fill("L1");
    await expect(count(page)).toHaveText("1 of 4");
    expect((await marks(page)).all).toBeGreaterThan(0);
    await view("Preview").click();
    await expect(reader(page).getByRole("grid")).toBeVisible();
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    expect(await marks(page)).toMatchObject({ all: null, current: null });
    // Back in Source, it opens only when asked.
    await view("Source").click();
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    expect(await marks(page)).toMatchObject({ all: null, current: null });
  });

  test("F-629: with marks on, Copy and a selection copied by hand give the file's text exactly, with no line numbers", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    const code = reader(page).locator(".code-view");
    const byHand = async () => {
      await code.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
      await page.keyboard.press("ControlOrMeta+C");
      const text = await page.evaluate(() => navigator.clipboard.readText());
      await page.evaluate(() => getSelection()!.removeAllRanges());
      return text;
    };
    const before = await byHand();
    await findButton(page).click();
    await field(page).fill("elevation");
    await expect(count(page)).toHaveText(/^1 of /);
    expect(await byHand()).toBe(before);
    // Every line as the file has it, each in its place, and no line's number before it.
    expect(
      before
        .trimEnd()
        .split("\n")
        .map((line) => line.trimEnd()),
    ).toEqual(
      READ_SCRIPT.trimEnd()
        .split("\n")
        .map((line) => line.trimEnd()),
    );
    await reader(page).getByRole("button", { name: "Copy the text of trail_stats.py" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(READ_SCRIPT);
  });

  for (const wrap of [false, true])
    test(`#1490: a selection copied by hand gives the file's text exactly, blank lines too, ${wrap ? "wrapped" : "not wrapped"}`, async ({
      page,
    }) => {
      await open(page);
      await show(page, "trail_stats.py", "code", true);
      if ((await wrapLines(page).getAttribute("aria-pressed")) !== String(wrap))
        await wrapLines(page).click();
      const code = reader(page).locator(".code-view");
      await expect(code).toHaveAttribute("data-wrap", String(wrap));
      const lines = READ_SCRIPT.split("\n");
      const blank = lines.findIndex((line, at) => at > 0 && line === "" && lines[at + 1] === "");
      expect(blank).toBeGreaterThan(0);
      /** Copy from a place in one line to a place in another, each a line and a column. */
      const byHand = async (from: [number, number], to: [number, number]) => {
        await page.evaluate(() => navigator.clipboard.writeText("before the copy"));
        await code.evaluate(
          (view, [from, to]) => {
            const place = ([row, column]: [number, number]): [Node, number] => {
              const words = view.children[row]!.querySelector(".lc")!;
              const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
              let left = column;
              for (let text = walker.nextNode() as Text; ; text = walker.nextNode() as Text) {
                if (left <= text.length) return [text, left];
                left -= text.length;
              }
            };
            getSelection()!.setBaseAndExtent(...place(from), ...place(to));
          },
          [from, to] as const,
        );
        await page.keyboard.press("ControlOrMeta+C");
        return page.evaluate(() => navigator.clipboard.readText());
      };
      const before = lines[blank - 1]!;
      const after = lines[blank + 2]!;
      // From inside the line before two blank ones to inside the line after, and the other way.
      const across = `${before.slice(2)}\n\n\n${after.slice(0, 5)}`;
      expect(await byHand([blank - 1, 2], [blank + 2, 5])).toBe(across);
      expect(await byHand([blank + 2, 5], [blank - 1, 2])).toBe(across);
      // Ending on a blank line, past the space it is drawn with.
      expect(await byHand([blank - 1, 0], [blank, 1])).toBe(`${before}\n`);
      // Inside one line.
      expect(await byHand([blank + 2, 1], [blank + 2, 4])).toBe(after.slice(1, 4));
      // The whole view.
      await code.evaluate((view) => getSelection()!.selectAllChildren(view));
      await page.keyboard.press("ControlOrMeta+C");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(READ_SCRIPT);
    });

  test("F-629: coloured code keeps every one of its colouring nodes with marks on", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    const code = reader(page).locator(".code-view");
    const drawn = () => code.evaluate((element) => element.innerHTML);
    const before = await drawn();
    expect(await code.locator("[class^='hljs-']").count()).toBeGreaterThan(50);
    await findButton(page).click();
    // "readings" is coloured as a name in some lines and plain in others.
    await field(page).fill("readings");
    await expect(count(page)).toHaveText(/^1 of /);
    await page.keyboard.press("Enter");
    expect(await drawn()).toBe(before);
    expect(await code.locator("mark").count()).toBe(0);
  });

  test("F-629: rendered Markdown is found in across its bold and list, never in a button or a line number", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trip-report.md", "markdown");
    await expect(reader(page).locator(".reader-preview")).toBeVisible();
    await expect(wrapLines(page)).toHaveCount(0);
    await findButton(page).click();
    await field(page).fill("ridge");
    await expect(count(page)).toHaveText("1 of 6");
    await field(page).fill("31 km, and");
    await expect(count(page)).toHaveText("1 of 1");
    expect((await marks(page)).current).toBe("31 km, and");
    // The fenced block's Copy is a button: it is not the report's text.
    await field(page).fill("copy");
    await expect(count(page)).toHaveText("No matches");
    // Source: the same words, as lines, and Find stays open on them.
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await field(page).fill("ridge");
    await expect(count(page)).toHaveText("1 of 6");
    await expect(wrapLines(page)).toBeVisible();
  });

  test("F-629: a file shown only in part says so in the bar, and the count stops at its bound", async ({
    page,
  }) => {
    await open(page, "artifact-limits");
    await show(page, "field-log.txt", "code");
    await findButton(page).click();
    await expect(reader(page).getByTestId("reader-find")).toContainText("In the part shown");
    await expect(field(page)).toHaveAccessibleDescription("In the part shown");
    // Every line of the part shown has "lake": the first 1,000 are marked and counted.
    expect(occurrences(LIMITS_NOTES, "lake loop")).toBe(6_000);
    await field(page).fill("lake loop");
    await expect(count(page)).toHaveText("1 of the first 1,000");
    expect((await marks(page)).all).toBe(1_000);
    await page.keyboard.press("Shift+Enter");
    await expect(count(page)).toHaveText("1,000 of the first 1,000");
    // Under the bound, the count is the count.
    await field(page).fill("0042 lake");
    await expect(count(page)).toHaveText("1 of 1");
    // Past the part shown, nothing is found: line 5,001 is not drawn.
    await field(page).fill("5001 lake");
    await expect(count(page)).toHaveText("No matches");
    // A whole file says nothing of parts.
    await open(page);
    await show(page, "trail_stats.py", "code");
    await findButton(page).click();
    await expect(reader(page).getByTestId("reader-find")).not.toContainText("In the part shown");
  });

  test("F-629: ⌘F (Ctrl+F) outside the reader finds in the conversation, as before; inside it, in the file", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    // In the conversation: its own Find, and nothing of the reader's.
    await page.locator(".transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toBeFocused();
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    // In the reader: the reader's, and the conversation's stays closed.
    await reader(page).locator(".reader-body").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(field(page)).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toHaveCount(0);
    // Again inside it: the field keeps focus, its words selected.
    await field(page).fill("legs");
    await reader(page).getByRole("button", { name: "Next match" }).focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(field(page)).toBeFocused();
    expect(
      await field(page).evaluate((input: HTMLInputElement) => [
        input.selectionStart,
        input.selectionEnd,
      ]),
    ).toEqual([0, 4]);
    // Each Find keeps its own marks.
    await page.locator(".transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await page.getByRole("textbox", { name: "Find in conversation" }).fill("disk");
    const both = await marks(page);
    expect(both.conversation).toBeGreaterThan(0);
    expect(both.all).toBeGreaterThan(0);
  });

  test("#3433: focus moved into the reader as the conversation's Find closes stays there, and ⌘F (Ctrl+F) finds in the file", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    await page.locator(".transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toBeFocused();
    // The next frame is held, as on a busy machine, so the keyboard moves into the reader before it.
    await page.evaluate(() => {
      const w = window as unknown as {
        held: FrameRequestCallback[];
        own: typeof requestAnimationFrame;
      };
      w.held = [];
      w.own = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (run) => (w.held.push(run), 0);
    });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    const body = reader(page).locator(".reader-body");
    await body.focus();
    // The frame comes: focus that moved on stays where it went.
    await page.evaluate(() => {
      const w = window as unknown as {
        held: FrameRequestCallback[];
        own: typeof requestAnimationFrame;
      };
      window.requestAnimationFrame = w.own;
      for (const run of w.held.splice(0)) run(performance.now());
    });
    await expect(body).toBeFocused();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(field(page)).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toHaveCount(0);
  });

  test("#3433: Escape in the conversation's Find with the keyboard left nowhere gives it back to what opened it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    const transcript = page.locator(".transcript");
    await transcript.focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await expect(transcript).toBeFocused();
  });

  test("F-629 F-630: neither Find nor Wrap lines is offered for a picture or a page, and ⌘F there finds in the conversation; a PDF has Find over its pages and no Wrap lines", async ({
    page,
  }) => {
    // A picture handed over as a file is a gateway's: the engine draws one in the conversation.
    await openFixture(page, `gateway=on&scene=artifact-read&${OTTO_DISK}&panel=closed`, "dark");
    const none = async () => {
      await expect(reader(page).getByRole("heading")).toBeVisible();
      await expect(findButton(page)).toHaveCount(0);
      await expect(wrapLines(page)).toHaveCount(0);
    };
    await show(page, "ridge.png", "picture");
    await expect(reader(page).locator(".reader-image img")).toBeVisible();
    await none();
    await reader(page).locator(".reader-body").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toBeFocused();
    await page.keyboard.press("Escape");
    await show(page, "ridge-day.html", "html");
    await expect(reader(page).getByTestId("artifact-page")).toBeVisible();
    await none();
    // Its Source is text: both are there.
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(findButton(page)).toBeVisible();
    await expect(wrapLines(page)).toBeVisible();
    await open(page, "artifact-pane");
    await show(page, "reviews-draft.pdf", "pdf");
    await expect(findButton(page)).toBeVisible();
    await expect(wrapLines(page)).toHaveCount(0);
  });

  test("F-630: Wrap lines is kept on this device for code and for plain text, each starting as before, with line numbers beside their lines", async ({
    page,
  }) => {
    // The pane at 392 px, as one dragged narrow: there the script's long line wraps to several rows.
    await page.addInitScript(() => localStorage.setItem("clawtrate.readingWidth", "392"));
    await open(page);
    await show(page, "trail_stats.py", "code", true);
    const lc = reader(page).locator(".code-line .lc").first();
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "false");
    await expect(lc).toHaveCSS("white-space", "pre");
    await wrapLines(page).click();
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "true");
    await expect(reader(page).locator(".code-view")).toHaveAttribute("data-wrap", "true");
    await expect(lc).toHaveCSS("white-space", "pre-wrap");
    expect(
      await page.evaluate(() => [
        localStorage.getItem("clawtrate.wrapLines.code"),
        localStorage.getItem("clawtrate.wrapLines.text"),
      ]),
    ).toEqual(["on", null]);
    // The long line wraps within the pane; its number stays at its first row, out of the text.
    const long = reader(page).locator(".code-line").filter({ hasText: "LEGS = [" });
    const [one, line, number, text, view] = await Promise.all([
      reader(page).locator(".code-line").first().boundingBox(),
      long.boundingBox(),
      long.locator(".ln").evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().toJSON() as DOMRect;
      }),
      long.locator(".lc").boundingBox(),
      reader(page).locator(".code-view").boundingBox(),
    ]);
    expect(line!.height).toBeGreaterThan(one!.height * 1.5);
    // The number's own text is on the line's first row.
    expect(Math.abs(number.y - text!.y)).toBeLessThan(one!.height / 2);
    expect(text!.x + text!.width).toBeLessThanOrEqual(view!.x + view!.width);
    await expect(long.locator(".ln")).toHaveCSS("user-select", "none");
    // Plain text is a choice of its own, and starts unwrapped.
    await show(page, "trip-notes.txt", "code");
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "false");
    await expect(reader(page).locator(".code-view")).toHaveAttribute("data-wrap", "false");
    // Kept on this device: after a reload, code wraps and plain text doesn't.
    await page.reload();
    await page.locator(".app").waitFor();
    await show(page, "trail_stats.py", "code");
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "true");
    await show(page, "trip-notes.txt", "code");
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "false");
    await wrapLines(page).click();
    await show(page, "trail_stats.py", "code");
    await wrapLines(page).click();
    expect(
      await page.evaluate(() => [
        localStorage.getItem("clawtrate.wrapLines.code"),
        localStorage.getItem("clawtrate.wrapLines.text"),
      ]),
    ).toEqual([null, "on"]);
  });

  test("F-629 F-630: Find's marks stay on their words with lines wrapped and not", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trip-notes.txt", "code");
    await findButton(page).click();
    await field(page).fill("scree");
    await expect(count(page)).toHaveText(`1 of ${occurrences(READ_NOTES, "scree")}`);
    const onItsWord = () =>
      page.evaluate(() => {
        const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
        const current = [...registry.get("clawtrate-reader-find-current")!][0]!;
        const line = current.startContainer.parentElement!.closest(".lc")!;
        const at = current.getBoundingClientRect();
        const box = line.getBoundingClientRect();
        return {
          text: current.toString(),
          inside: at.top >= box.top && at.bottom <= box.bottom && at.left >= box.left,
          width: Math.round(at.width),
        };
      });
    const unwrapped = await onItsWord();
    expect(unwrapped).toMatchObject({ text: "scree", inside: true });
    await wrapLines(page).click();
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "true");
    expect(await onItsWord()).toEqual(unwrapped);
    expect((await marks(page)).inView).toBe(true);
  });
});
