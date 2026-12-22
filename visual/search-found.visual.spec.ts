// A message opened from search, against approved records, at 1440 and at phone width, dark and
// light (#3852): the results with the exact matches first, then the older message landed on and
// ringed; and at phone width, a message too tall to centre landed on at the words searched for. Then what the
// landing never does: shift a centred item once ringed, keep a ring after its item leaves the
// record or after its chat is left, mark anything when the item is never drawn, or move focus
// after the press, while the person types. The fixture's messages are made up
// (apps/desktop/src/fixture/search.ts); the draft is checked against a real engine in
// e2e-engine/search-return.spec.ts. Last, the colour the marked words are painted in on your own
// message (#3972), for Find's marks too.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";

const TERM = "transcode cache";
/** The older message's row, by its excerpt, cut near the match, and a line of the message itself. */
const OLDER_ROW = "/var/lib/transcode-cache";
const OLDER = "Should I clear the transcode cache?";

const palette = (page: Page) => page.getByTestId("search-palette");
const messages = (page: Page) =>
  palette(page).getByTestId("search-group-messages").getByRole("option");

/** Words found only far down the tall message, which lands at them. */
const DEEP = "pruning unused images";

async function results(page: Page, theme: (typeof THEMES)[number], term = TERM, more = "") {
  await openFixture(page, `scene=main&bot=pip&task=agent:pip:week&search=on${more}`, theme);
  await page.keyboard.press("ControlOrMeta+K");
  const field = palette(page).getByRole("combobox", { name: "Search" });
  await expect(field).toBeFocused();
  await page.keyboard.type(term);
  // Once nothing in view is pending, the live region speaks.
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3852: the results, the messages with the words as typed first, each newest first", async ({
        page,
      }) => {
        await results(page, theme);
        await expect(messages(page).first()).toHaveAttribute("aria-selected", "true");
        await settle(page);
        await expect(page).toHaveScreenshot(`search-found-results-${theme}-${size.name}.png`);
      });

      test("#3852: an older message landed on and ringed", async ({ page }) => {
        await results(page, theme);
        await messages(page).filter({ hasText: OLDER_ROW }).click();
        await expect(palette(page)).toHaveCount(0);
        const unit = page.locator(".transcript .msg-unit[data-found]");
        await expect(unit).toHaveAttribute("data-found", "ring");
        await expect(unit).toContainText(OLDER);
        await expect(unit).toBeInViewport();
        // The message is Otto's, so Pip's tasks fade out of the sidebar: recorded once they are gone.
        await expect(page.locator(".bot-chats[inert] .task")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`search-found-target-${theme}-${size.name}.png`);
      });
    });
  }
}

const PHONE = SIZES.find((each) => each.phone)!;
for (const theme of THEMES) {
  test.describe(`${PHONE.name} ${theme}, a tall message`, () => {
    test.use(contextFor(PHONE, theme));

    test("#3876: a message too tall to centre, landed on at the words searched for", async ({
      page,
    }) => {
      await results(page, theme, DEEP);
      await messages(page).first().click();
      await expect(palette(page)).toHaveCount(0);
      const unit = page.locator(".transcript .msg-unit[data-found]");
      await expect(unit).toContainText("Pruning unused images is also safe");
      const view = (await page.getByTestId("transcript").boundingBox())!;
      const header = (await page.locator(".conversation-header").boundingBox())!;
      const box = (await unit.boundingBox())!;
      // Taller than two thirds of the chat: the words in view, under the header.
      expect(box.height).toBeGreaterThan((view.height * 2) / 3);
      const words = (await unit.getByText("Pruning unused images is also safe").boundingBox())!;
      expect(words.y).toBeGreaterThanOrEqual(header.y + header.height);
      expect(words.y + words.height).toBeLessThanOrEqual(view.y + view.height);
      await expect(unit).toHaveAttribute("data-found", "ring");
      await settle(page);
      await expect(page).toHaveScreenshot(`search-found-tall-${theme}-${PHONE.name}.png`);
    });
  });
}

test.describe("1440 dark, a found item that leaves the record", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );

  test("#3876: a found message the record no longer holds takes its ring away", async ({
    page,
  }) => {
    await results(page, "dark");
    await messages(page).filter({ hasText: OLDER_ROW }).click();
    await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
    // The history read again without that message.
    await page.evaluate((said) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const items = transcript.items.filter(
          (item) =>
            !item.blocks.some((block) => block.kind === "text" && block.text.includes(said)),
        );
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...transcript, items } } };
      });
    }, OLDER);
    await expect(page.getByTestId("transcript").getByText(OLDER)).toHaveCount(0);
    await expect(page.locator(".transcript :is([data-found], [data-found-ring])")).toHaveCount(0);
  });

  test("#3876: when the conversation is redrawn under a ringed result, the ring goes, and the next search lands and rings it", async ({
    page,
  }) => {
    await results(page, "dark");
    await messages(page).filter({ hasText: OLDER_ROW }).click();
    const landed = page.locator(".transcript [data-message][data-found]");
    await expect(landed.locator("[data-found-ring]")).toHaveCount(1);
    const id = (await landed.getAttribute("data-message"))!;
    // The same message drawn again as a new element, as a history read again under a new item id.
    await page.evaluate((message) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const items = transcript.items.map((item) =>
          item.messageId === message ||
          item.blocks.some((block) => block.kind === "text" && block.messageId === message)
            ? { ...item, id: `${item.id}@redrawn` }
            : item,
        );
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...transcript, items } } };
      });
    }, id);
    await expect(page.locator('.transcript [data-item$="@redrawn"]')).toHaveCount(1);
    await expect(page.locator(".transcript :is([data-found], [data-found-ring])")).toHaveCount(0);
    // Search opened again lands on it, drawn anew, and rings it.
    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette(page).getByRole("combobox", { name: "Search" })).toHaveValue(TERM);
    await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
    await messages(page).filter({ hasText: OLDER_ROW }).click();
    await expect(palette(page)).toHaveCount(0);
    await expect(
      page.locator(`.transcript [data-message="${id}"][data-found] [data-found-ring]`),
    ).toHaveCount(1);
    await expect(page.locator('.transcript [data-item$="@redrawn"] [data-found-ring]')).toHaveCount(
      1,
    );
  });
});

const SCENE = "scene=main&bot=pip&task=agent:pip:week&search=on";
/** The answer that fits in the chat, as landed on by its own id among messages with the same words. */
const FITS = "Yes, clear the transcode cache.";
const transcript = (page: Page) => page.getByTestId("transcript");
const composer = (page: Page) => page.getByTestId("composer-input");
const field = (page: Page) => palette(page).getByRole("combobox", { name: "Search" });
const marks = (page: Page) => page.locator(".transcript :is([data-found], [data-found-ring])");

type Watch = {
  /** What took focus inside a frame, a timeout or a queued task, by its test id or class. */
  late: string[];
  /** Hold the landing's next look for its item, until stepped. */
  hold: boolean;
  /** The landing finds no item while held. */
  absent: boolean;
  /** The chat's scroll as the landing first looked. */
  opened: number | null;
  readonly held: boolean;
  step(): void;
  drain(): void;
};

/**
 * Watches the page from now on: every focus given later than a press, and, when asked, the
 * landing's retries held one at a time and run only when stepped, never by the clock.
 */
async function watch(page: Page) {
  await page.evaluate(() => {
    const query = Element.prototype.querySelector;
    const frame = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const timeout = window.setTimeout.bind(window);
    const queue = window.queueMicrotask.bind(window);
    const focus = HTMLElement.prototype.focus;
    const ITEM = /^\.transcript \[data-(message|item)=/;
    let later = 0;
    let looked = false;
    let held: FrameRequestCallback | undefined;
    const run =
      <A extends unknown[]>(callback: (...args: A) => void) =>
      (...args: A) => {
        later += 1;
        looked = false;
        try {
          callback(...args);
        } finally {
          later -= 1;
          looked = false;
        }
      };
    const watched: Watch = {
      late: [],
      hold: false,
      absent: false,
      opened: null,
      get held() {
        return held !== undefined;
      },
      step() {
        const next = held;
        held = undefined;
        if (next) run(next)(performance.now());
      },
      drain() {
        for (let guard = 0; held && guard < 1000; guard++) this.step();
        if (held) throw new Error("the landing never stopped retrying");
      },
    };
    (window as unknown as { watched: Watch }).watched = watched;
    window.requestAnimationFrame = (callback) => {
      if (looked && watched.hold) {
        held = callback;
        return -1;
      }
      return frame(run(callback));
    };
    window.cancelAnimationFrame = (id) => {
      if (id === -1) held = undefined;
      else cancel(id);
    };
    window.setTimeout = ((callback: TimerHandler, ms?: number, ...rest: unknown[]) =>
      typeof callback === "function"
        ? timeout(run(callback as (...args: unknown[]) => void), ms, ...rest)
        : timeout(callback, ms, ...rest)) as typeof window.setTimeout;
    window.queueMicrotask = (callback) => queue(run(callback));
    Element.prototype.querySelector = function (this: Element, selector: string) {
      if (later > 0 && watched.hold && ITEM.test(selector)) {
        looked = true;
        watched.opened ??= query.call(document.documentElement, ".transcript")?.scrollTop ?? null;
        if (watched.absent) return null;
      }
      return query.call(this, selector);
    } as typeof Element.prototype.querySelector;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
      if (later > 0) watched.late.push(this.dataset.testid ?? this.className);
      focus.call(this, options);
    };
  });
}

/** What the watch has seen so far. */
const seen = (page: Page) =>
  page.evaluate(() => {
    const { watched } = window as unknown as { watched: Watch };
    return { late: [...watched.late], held: watched.held, opened: watched.opened };
  });

async function land(page: Page, row = OLDER_ROW) {
  await messages(page).filter({ hasText: row }).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark, a fitting result`, () => {
    test.use(contextFor(size, "dark"));

    test("#3876: a fitting result stays centred once ringed, the same room above and below", async ({
      page,
    }) => {
      await results(page, "dark");
      await land(page, FITS);
      const item = page.locator(".transcript [data-found]");
      await expect(item).toContainText(FITS);
      await settle(page);
      const room = await item.evaluate((element) => {
        const view = element.closest(".transcript")!;
        const style = getComputedStyle(view);
        const bounds = view.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return {
          above: box.top - (bounds.top + Number.parseFloat(style.scrollPaddingTop)),
          below: bounds.bottom - Number.parseFloat(style.scrollPaddingBottom) - box.bottom,
        };
      });
      expect(room.above).toBeGreaterThan(30);
      expect(room.below).toBeGreaterThan(30);
      expect(Math.abs(room.above - room.below)).toBeLessThanOrEqual(2);
    });
  });
}

test.describe("1440 dark, what landing never does", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "dark",
    ),
  );

  test("#3876: a landing that waits leaves the keys typed meanwhile in the draft, and takes no focus", async ({
    page,
  }) => {
    await openFixture(page, `${SCENE}&access=admin`, "dark");
    await page.keyboard.press("ControlOrMeta+K");
    await field(page).fill(TERM);
    await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
    await watch(page);
    await page.evaluate(() => {
      const { watched } = window as unknown as { watched: Watch };
      watched.hold = true;
      watched.absent = true;
    });
    await messages(page).filter({ hasText: OLDER_ROW }).click();
    await expect.poll(async () => (await seen(page)).held).toBe(true);
    await expect(marks(page)).toHaveCount(0);
    await composer(page).click();
    await page.keyboard.type("A draft in progress");
    await page.evaluate(() => {
      const { watched } = window as unknown as { watched: Watch };
      watched.absent = false;
      watched.step();
    });
    await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
    await page.keyboard.type(" still typing");
    await settle(page);
    await expect(composer(page)).toBeFocused();
    await expect(composer(page)).toHaveValue("A draft in progress still typing");
    expect((await seen(page)).late).toEqual([]);
  });

  test("#3876: a result never drawn runs out its retries with no ring, no scroll and no focus", async ({
    page,
  }) => {
    await results(page, "dark");
    await watch(page);
    await page.evaluate(() => {
      const { watched } = window as unknown as { watched: Watch };
      watched.hold = true;
      watched.absent = true;
    });
    await messages(page).filter({ hasText: OLDER_ROW }).click();
    await expect.poll(async () => (await seen(page)).held).toBe(true);
    await page.evaluate(() => (window as unknown as { watched: Watch }).watched.drain());
    await settle(page);
    const { held, opened, late } = await seen(page);
    expect(held).toBe(false);
    expect(opened).not.toBeNull();
    expect(await transcript(page).evaluate((view) => view.scrollTop)).toBe(opened);
    expect(late).toEqual([]);
    await expect(
      page.locator(".transcript :is([data-found], [data-found-ring], [data-search-focus])"),
    ).toHaveCount(0);
  });

  test("#3876: Escape from Search opened again over a result gives focus back in the press", async ({
    page,
  }) => {
    await openFixture(page, `${SCENE}&access=admin`, "dark");
    await page.keyboard.press("ControlOrMeta+K");
    await field(page).fill(TERM);
    await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
    await land(page);
    await expect(transcript(page)).toBeFocused();
    await watch(page);
    // Back to the results: Search opens with the words kept, selected.
    await page.keyboard.press("ControlOrMeta+K");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue(TERM);
    await field(page).press("Escape");
    await expect(palette(page)).toHaveCount(0);
    await expect(transcript(page)).toBeFocused();
    await composer(page).click();
    await page.keyboard.type("Typed after Escape");
    await settle(page);
    await expect(composer(page)).toBeFocused();
    await expect(composer(page)).toHaveValue("Typed after Escape");
    expect((await seen(page)).late).toEqual([]);
  });

  test("#3876: leaving for Routines ends the mark, and coming back shows no ring", async ({
    page,
  }) => {
    await openFixture(page, `${SCENE}&routines=on`, "dark");
    await page.keyboard.press("ControlOrMeta+K");
    await field(page).fill(TERM);
    await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
    await land(page);
    await page.locator(".rail-routines").getByRole("button", { name: "Routines" }).click();
    await expect(page.getByTestId("routines-view")).toBeVisible();
    await page.getByRole("button", { name: "Back to conversation" }).click();
    await expect(page.getByTestId("routines-view")).toHaveCount(0);
    await expect(transcript(page)).toBeVisible();
    await settle(page);
    await expect(marks(page)).toHaveCount(0);
    // Search still opens with the words last opened.
    await page.keyboard.press("ControlOrMeta+K");
    await expect(field(page)).toHaveValue(TERM);
  });
});

/**
 * The word at `mark` as painted: how far its ground is from its bubble's colour (0) to its text's
 * (1), in red, green and blue, how far its letters are, and the contrast of the two. Read from the
 * screen: the style the page reports is not always the one it paints.
 */
async function painted(page: Page, mark: string) {
  const at = await page.evaluate((name) => {
    const registry = CSS.highlights as unknown as Map<string, Set<Range>>;
    const range = [...registry.get(name)!][0]!;
    const { x, y, width, height } = range.getBoundingClientRect();
    const bubble = getComputedStyle(range.startContainer.parentElement!.closest(".bubble")!);
    const rgb = (color: string) => color.match(/\d+/g)!.slice(0, 3).map(Number);
    return {
      clip: { x, y, width, height },
      bubble: rgb(bubble.backgroundColor),
      ink: rgb(bubble.color),
    };
  }, mark);
  const png = (await page.screenshot({ clip: at.clip })).toString("base64");
  const colors = await page.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(picture, 0, 0);
    const pixels = context.getImageData(0, 0, picture.width, picture.height).data;
    const seen = new Map<string, number>();
    for (let i = 0; i < pixels.length; i += 4) {
      const each = pixels.slice(i, i + 3).join();
      seen.set(each, (seen.get(each) ?? 0) + 1);
    }
    // Behind a word, its ground covers more than any one shade of its letters.
    return [...seen].sort((a, b) => b[1] - a[1]).map(([each]) => each.split(",").map(Number));
  }, png);
  const ground = colors[0]!;
  const share = (color: number[]) =>
    color.map((value, i) => (value - at.bubble[i]!) / (at.ink[i]! - at.bubble[i]!));
  const green = colors.map((color) => share(color)[1]!);
  const swapped = share(ground)[1]! > 0.5;
  // The strongest shade of its letters, which small ones reach only in part.
  const letters = swapped ? Math.min(...green) : Math.max(...green);
  return {
    ground: share(ground),
    letters,
    contrast: contrast(ground, swapped ? at.bubble : at.ink),
  };
}

/** WCAG's contrast of two colours. */
function contrast(a: number[], b: number[]): number {
  const luminance = (color: number[]) => {
    const [red, green, blue] = color.map((value) => {
      const part = value / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [dark, light] = [luminance(a), luminance(b)].sort((one, other) => one - other);
  return (light! + 0.05) / (dark! + 0.05);
}

/**
 * The mark is `share` of the way to its text's own colour, in every channel, and the text on it
 * is readable: its letters have the other of the bubble's two colours, at 4.5:1 or more.
 */
async function expectMark(page: Page, mark: string, share: number) {
  await settle(page);
  const seen = await painted(page, mark);
  for (const each of seen.ground) expect(Math.abs(each - share)).toBeLessThan(0.02);
  if (share > 0.5) expect(seen.letters).toBeLessThan(0.3);
  else expect(seen.letters).toBeGreaterThan(0.7);
  expect(seen.contrast).toBeGreaterThanOrEqual(4.5);
}

// The Mac app takes the marks' style over from the chat, and a browser reads it for each element
// (app.css), so both are checked.
for (const host of ["mac", "web"]) {
  for (const theme of THEMES) {
    test.describe(`1440 ${theme}, host ${host}`, () => {
      const wide = SIZES.find((each) => each.name === "1440")!;
      test.use(contextFor(wide, theme));

      test("#3972: words marked in your own message are painted in its own colours and stay readable, by Search and by Find, in either theme and at any width", async ({
        page,
      }) => {
        await results(page, theme, "Yes, clear the transcode cache", `&host=${host}`);
        await messages(page).first().click();
        await expect(
          page.locator('.transcript .msg[data-role="user"] [data-found-ring]'),
        ).toHaveCount(1);
        await expectMark(page, "clawtrate-found", 0.14);
        await page.setViewportSize({ width: 800, height: wide.height });
        await expectMark(page, "clawtrate-found", 0.14);
        await page.setViewportSize({ width: wide.width, height: wide.height });
        const other = theme === "dark" ? "light" : "dark";
        await page.evaluate((next) => (document.documentElement.dataset.theme = next), other);
        await expectMark(page, "clawtrate-found", 0.14);

        // Find's current match has the bubble's two colours swapped.
        await openFixture(page, `scene=main&bot=otto&panel=closed&host=${host}`, theme);
        await page.getByTestId("transcript").focus();
        await page.keyboard.press("ControlOrMeta+F");
        await page
          .getByRole("textbox", { name: "Find in conversation" })
          .fill("Yes, clear the transcode cache");
        await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
        await expectMark(page, "clawtrate-find-current", 1);
      });
    });
  }
}
