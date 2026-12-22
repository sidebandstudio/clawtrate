// A scroll past either end of a chat, as an elastic bounce on a trackpad reports it, adds no empty
// space below the last message. The transcript's floor (TranscriptView's pinAt) keeps the scroll
// area at least one view below where the end was put; a bounce reports positions past that end, and
// a floor taken from one made it reachable, so each bounce event added more space. No headless
// browser bounces by itself, so the scroller reads a position past the end (or above the start)
// for one scroll event each time.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const TASK = "agent:otto:disk-space";
/** Bounce events in a row, each this much further past the end than the one before. */
const BOUNCES = 8;
const STEP = 58;

type Chat = "short" | "long";

/** Otto's disk task, with its composer: its last two messages (shorter than the view), or sixty more. */
async function openChat(page: Page, chat: Chat): Promise<void> {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  await page.evaluate(
    ({ task, chat }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const at = transcript.items.at(-1)!.timestamp ?? 0;
        const more = Array.from({ length: chat === "long" ? 60 : 0 }, (_, index) => {
          const role = index % 2 === 0 ? ("user" as const) : ("assistant" as const);
          return {
            id: `row-${index}:1`,
            role,
            timestamp: at + 60_000 * (index + 1),
            blocks: [
              { kind: "text" as const, text: `Check ${index + 1}: the cache folder is in order.` },
            ],
            model: null,
            messageId: `row-${index}`,
          };
        });
        const items = chat === "long" ? [...transcript.items, ...more] : transcript.items.slice(-2);
        return {
          ...state,
          transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
        };
      });
    },
    { task: TASK, chat },
  );
  await settle(page);
  if (chat === "short") expect((await measure(page)).range).toBe(0);
  else expect((await measure(page)).range).toBeGreaterThan(1000);
  await expect.poll(async () => (await measure(page)).below).toBeLessThanOrEqual(1);
}

const transcript = (page: Page) => page.getByTestId("transcript");

/**
 * The scroll range; how far the view is above the end; and the space the scroll area has beyond
 * its messages and the view, which is the floor's alone and is none at rest.
 */
const measure = (page: Page) =>
  transcript(page).evaluate((element) => {
    const inner = element.firstElementChild!;
    const style = getComputedStyle(element);
    const end =
      inner.getBoundingClientRect().bottom -
      element.getBoundingClientRect().top +
      element.scrollTop +
      Number.parseFloat(getComputedStyle(inner).marginBottom) +
      Number.parseFloat(style.paddingBottom);
    return {
      range: element.scrollHeight - element.clientHeight,
      below: element.scrollHeight - element.scrollTop - element.clientHeight,
      extra: element.scrollHeight - Math.max(Math.ceil(end), element.clientHeight),
    };
  });

/** Scroll events reporting positions further and further past the end, or above the start. */
async function bounce(page: Page, side: "end" | "start"): Promise<void> {
  for (let index = 1; index <= BOUNCES; index++) {
    await transcript(page).evaluate(
      (element, { side, by }) => {
        const range = element.scrollHeight - element.clientHeight;
        const reported = side === "end" ? Math.max(range, element.scrollTop) + by : -by;
        const real = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
        Object.defineProperty(element, "scrollTop", {
          configurable: true,
          get: () => reported,
          set: (value: number) => real.set!.call(element, value),
        });
        try {
          element.dispatchEvent(new Event("scroll"));
        } finally {
          delete (element as unknown as { scrollTop?: number }).scrollTop;
        }
      },
      { side, by: side === "end" ? STEP : STEP * index },
    );
    await settle(page);
    expect(
      (await measure(page)).extra,
      `space past the end after bounce ${index}`,
    ).toBeLessThanOrEqual(1);
  }
}

/** At rest: no space past the end, and, followed, the view at the end. */
async function atRest(page: Page, following: boolean): Promise<void> {
  await expect.poll(async () => (await measure(page)).extra).toBeLessThanOrEqual(1);
  if (following) await expect.poll(async () => (await measure(page)).below).toBeLessThanOrEqual(1);
}

/** The last message grows a line at a time, as a reply does while it is written. */
async function replyGrows(page: Page, lines: number): Promise<void> {
  for (let line = 0; line < lines; line++) {
    await page.evaluate((task) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const last = transcript.items.at(-1)!;
        const blocks = [...last.blocks];
        const block = blocks.at(-1) as { kind: "text"; text: string };
        blocks[blocks.length - 1] = {
          ...block,
          text: `${block.text}\n\nAnd one more line about the cache folder.`,
        };
        const grown = { ...last, blocks };
        const items = [...transcript.items.slice(0, -1), grown];
        return {
          ...state,
          transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
        };
      });
    }, TASK);
    await settle(page);
  }
}

test.describe("F-785: bouncing past the end of a chat, 1440", () => {
  test.use({ ...contextFor(SIZES.find((size) => size.name === "1440")!), reducedMotion: "reduce" });

  for (const chat of ["short", "long"] as const) {
    test(`a ${chat} chat followed at its end gains no space from bounces past either end`, async ({
      page,
    }) => {
      await openChat(page, chat);
      const before = await measure(page);
      await bounce(page, "end");
      await atRest(page, true);
      expect((await measure(page)).range).toBe(before.range);
      await bounce(page, "start");
      await transcript(page).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await atRest(page, true);
      expect((await measure(page)).range).toBe(before.range);
    });

    test(`a ${chat} chat still follows a growing reply after bounces past the end`, async ({
      page,
    }) => {
      await openChat(page, chat);
      await bounce(page, "end");
      const before = await measure(page);
      await replyGrows(page, 12);
      await atRest(page, true);
      expect((await measure(page)).range).toBeGreaterThan(before.range);
      await bounce(page, "end");
      await atRest(page, true);
    });

    test(`a ${chat} chat keeps its end through the composer growing and shrinking after bounces`, async ({
      page,
    }) => {
      await openChat(page, chat);
      await bounce(page, "end");
      const composer = page.getByTestId("composer-input");
      const view = await transcript(page).evaluate((element) => element.clientHeight);
      await composer.fill(["One", "two", "three", "four", "five", "six"].join("\n"));
      await expect
        .poll(() => transcript(page).evaluate((element) => element.clientHeight))
        .toBeLessThan(view);
      await atRest(page, true);
      await bounce(page, "end");
      await composer.fill("");
      await expect
        .poll(() => transcript(page).evaluate((element) => element.clientHeight))
        .toBe(view);
      await atRest(page, true);
    });

    test(`a ${chat} chat keeps its end through the Work pane opening and closing after bounces`, async ({
      page,
    }) => {
      await openChat(page, chat);
      await bounce(page, "end");
      await page.getByRole("button", { name: "Show work panel" }).click();
      await expect(page.getByTestId("work-panel")).toBeVisible();
      await atRest(page, true);
      await bounce(page, "end");
      await page.getByRole("button", { name: "Close work panel" }).last().click();
      await expect(page.getByTestId("work-panel")).toBeHidden();
      await atRest(page, true);
    });

    test(`a ${chat} chat keeps its end through the window resizing after bounces`, async ({
      page,
    }) => {
      await openChat(page, chat);
      await bounce(page, "end");
      await page.setViewportSize({ width: 1100, height: 640 });
      await atRest(page, true);
      await bounce(page, "end");
      await page.setViewportSize({ width: 1440, height: 900 });
      await atRest(page, true);
    });
  }

  test("reading older messages, bounces past the start keep the place; Jump to latest still reaches the end", async ({
    page,
  }) => {
    await openChat(page, "long");
    const box = (await transcript(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    while ((await transcript(page).evaluate((element) => element.scrollTop)) > 0) {
      await page.mouse.wheel(0, -2000);
      await settle(page);
    }
    const before = await measure(page);
    await bounce(page, "start");
    await atRest(page, false);
    expect(await measure(page)).toEqual(before);
    await expect(page.getByTestId("jump-latest")).toBeVisible();
    await page.getByTestId("jump-latest").click();
    await atRest(page, true);
    await bounce(page, "end");
    await atRest(page, true);
    expect((await measure(page)).range).toBe(before.range);
  });
});
