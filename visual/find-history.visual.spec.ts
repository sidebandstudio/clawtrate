import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  holdFromStart,
  NOW,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  release,
  settle,
  SIZES,
} from "./fixture.ts";

const field = (page: Page) => page.getByRole("textbox", { name: "Find in conversation" });
const count = (page: Page) => page.getByTestId("find-bar").locator(".find-count");

async function openLongChat(page: Page) {
  await holdFromStart(page);
  // Keep the latest reply well beyond the automatic read at the top, even on a tall display.
  await page.addInitScript(() => {
    document.addEventListener(
      "readystatechange",
      () => {
        const style = document.createElement("style");
        style.textContent =
          '.transcript-inner::before { content: ""; display: block; height: 200vh }';
        document.head.append(style);
      },
      { once: true },
    );
  });
  await openFixture(page, `scene=history-load-earlier&${OTTO_DISK}&panel=closed`);
  const draft = page.getByTestId("composer-input");
  await draft.fill("Keep this draft");
  await settle(page);
  const top = await page.getByTestId("transcript").evaluate((node) => node.scrollTop);
  expect(top).toBeGreaterThan(400);
  await expect(page.getByTestId("earlier-loading")).toHaveCount(0);
  await draft.press("ControlOrMeta+f");
  return draft;
}

test("#6505: Find reaches earlier words and Escape returns to the draft", async ({ page }) => {
  const draft = await openLongChat(page);
  await field(page).fill("all the trail notes");
  await expect(page.getByText("Searching earlier messages…")).toBeVisible();
  await expect(count(page)).toBeEmpty();
  await release(page);
  await expect(count(page)).toHaveText("1 of 1");
  await settle(page);
  await expect(page.getByText(/Please look through all the trail notes/).first()).toBeInViewport();
  await field(page).fill("no such trail notes");
  await expect(count(page)).toHaveText("No matches");
  await field(page).press("Escape");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Keep this draft");
});

test("#6505: Find keeps the current match as earlier matches arrive", async ({ page }) => {
  await openLongChat(page);
  await field(page).fill("of them");
  await expect(count(page)).toHaveText("1 of 1");
  await release(page);
  await expect(count(page)).toHaveText("2 of 2");
  await field(page).press("Enter");
  await expect(count(page)).toHaveText("1 of 2");
  await expect(page.getByText(/Six of them still give/).first()).toBeInViewport();
  await field(page).press("Shift+Enter");
  await expect(count(page)).toHaveText("2 of 2");
  await expect(page.getByText(/Two of them/).first()).toBeInViewport();
});

test("#6505: only an explicit request takes the words beyond the loaded chat", async ({ page }) => {
  await openFixture(page, `scene=history-earlier-not-shown&${OTTO_DISK}&panel=closed`);
  await page.getByTestId("composer-input").press("ControlOrMeta+f");
  await field(page).fill("older trail");
  await expect(page.getByText("No matches in loaded messages.")).toBeVisible();
  await expect(page.getByTestId("search-palette")).toHaveCount(0);
  await page.getByRole("button", { name: "Search all chats" }).click();
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue("older trail");
});

// The host throws away the old page on a fresh read of the same chat, even when its first
// message is identical. A new Find has to ask for that page itself.
test("#6505: Find after a reload does not wait on an earlier read the host discarded", async ({
  page,
}) => {
  const draft = await openLongChat(page);
  type Held = {
    clawtrateFixture: {
      send(command: BridgeCommand): Promise<void>;
      setState(change: (state: ClawtrateState) => ClawtrateState): void;
    };
    reads: number;
    discard?: () => void;
    publish?: () => void;
  };
  await page.evaluate(() => {
    const w = window as unknown as Held;
    const fixture = w.clawtrateFixture;
    const original = fixture.send;
    w.reads = 0;
    fixture.send = async (command) => {
      if (command.type !== "loadEarlier") return original(command);
      if (++w.reads > 1) return original(command);
      await new Promise<void>((done) => (w.discard = done));
    };
  });
  await field(page).fill("all the trail notes");
  const reads = () => page.evaluate(() => (window as unknown as Held).reads);
  await expect.poll(reads).toBe(1);
  await page.evaluate(() => {
    const w = window as unknown as Held;
    const key = "agent:otto:disk-space";
    const fixture = w.clawtrateFixture;
    fixture.setState((state) => {
      const chat = state.transcripts[key]!;
      w.publish = () =>
        fixture.setState((next) => ({
          ...next,
          transcripts: { ...next.transcripts, [key]: chat },
        }));
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...chat, status: "loading", items: [], calls: [] },
        },
      };
    });
  });
  await expect(field(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as Held).publish!());
  await expect(draft).toHaveValue("Keep this draft");
  await draft.press("ControlOrMeta+f");
  await field(page).fill("all the trail notes");
  await expect.poll(reads).toBe(2);
  await release(page);
  await expect(count(page)).toHaveText("1 of 1");
  await page.evaluate(() => (window as unknown as Held).discard!());
  await settle(page);
  await expect(count(page)).toHaveText("1 of 1");
  await expect(page.getByText(/Please look through all the trail notes/).first()).toBeInViewport();
  await field(page).press("Escape");
  await expect(draft).toHaveValue("Keep this draft");
  expect(await reads()).toBe(2);
});

/** Twenty lines of code, `words` on the lines named. */
const code = (language: string, words: Record<number, string>) =>
  [
    `\`\`\`${language}`,
    ...Array.from({ length: 20 }, (_, n) => words[n + 1] ?? `step ${n + 1}`),
    "```",
  ].join("\n");

/**
 * The open chat with these replies alone, oldest first. `earlier` is the page before them: it comes
 * once it is asked for and `letEarlier` lets it.
 */
async function openReplies(page: Page, replies: string[], earlier?: string) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
  await page.evaluate(
    ({ replies, earlier, at }) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: {
          send(command: BridgeCommand): Promise<void>;
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      const key = "agent:otto:disk-space";
      const item = (id: string, text: string, n: number) => ({
        id,
        role: "assistant" as const,
        messageId: id,
        timestamp: at + n * 1000,
        model: null,
        blocks: [{ kind: "text" as const, text, messageId: id }],
      });
      const show = (texts: [string, string][], hasMore: boolean) =>
        fixture.setState((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...state.transcripts[key]!,
              items: texts.map(([id, text], n) => item(id, text, n)),
              runs: [],
              calls: [],
              live: null,
              hasMore,
            },
          },
        }));
      const now = replies.map((text, n): [string, string] => [`reply-${n}`, text]);
      const original = fixture.send;
      fixture.send = async (command) => {
        if (command.type !== "loadEarlier" || earlier === undefined) return original(command);
        await new Promise<void>((done) => ((window as unknown as Waiting).letEarlier = done));
        show([["earlier", earlier], ...now], false);
      };
      show(now, earlier !== undefined);
    },
    { replies, earlier, at: NOW.getTime() - 600_000 },
  );
  await expect(
    page.locator('[data-item^="reply-"], [data-message^="reply-"]').first(),
  ).toBeVisible();
  await settle(page);
}

type Waiting = { letEarlier?: () => void };

/** The current match: its words as drawn, and whether they are in the chat's view. */
const currentMatch = (page: Page) =>
  page.evaluate(() => {
    const marks = (CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights;
    const [range] = marks.get("clawtrate-find-current") ?? [];
    if (!range) return null;
    const at = range.getBoundingClientRect();
    const view = document.querySelector(".transcript")!.getBoundingClientRect();
    return { words: range.toString(), seen: at.top >= view.top && at.bottom <= view.bottom };
  });

for (const size of SIZES.filter(({ name, phone }) => phone || name === "1440")) {
  test.describe(`Find in folded code at ${size.name}`, () => {
    test.use(contextFor(size));
    const showAll = (page: Page) => page.getByRole("button", { name: "Show all 20 lines" });

    test(`#6601: Find opens the code that hides the word and shows it (${size.name})`, async ({
      page,
    }) => {
      await openReplies(page, [code("", { 16: "open the quarry gate" }), "Walk on from there."]);
      await expect(showAll(page)).toBeVisible();
      await page.keyboard.press("ControlOrMeta+f");
      // What the button says is no part of the chat.
      await field(page).fill("Show all 20");
      await expect(count(page)).toHaveText("No matches");
      await expect(showAll(page)).toBeVisible();
      await field(page).fill("quarry");
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`find-in-folded-code-dark-${size.name}.png`);
      await expect(count(page)).toHaveText("1 of 1");
      await expect(showAll(page)).toHaveCount(0);
      // With the lines round it.
      await expect(page.getByTestId("reply-code")).toContainText(
        /step 15\s+open the quarry gate\s+step 17/,
      );
      await expect.poll(() => currentMatch(page)).toEqual({ words: "quarry", seen: true });
      await expect(field(page)).toBeFocused();
      await settle(page);
      await expect(count(page)).toHaveText("1 of 1");
    });

    test(`#6601: folded code stays folded until its match, and each match counts once (${size.name})`, async ({
      page,
    }) => {
      await openReplies(page, [
        code("ts", { 2: "latch(1);", 17: "latch(2);" }),
        "Close the latch behind you.",
      ]);
      await page.keyboard.press("ControlOrMeta+f");
      await field(page).fill("latch");
      await expect(count(page)).toHaveText("1 of 3");
      await expect(showAll(page)).toBeVisible();
      await field(page).press("Shift+Enter");
      await expect(count(page)).toHaveText("3 of 3");
      await expect(showAll(page)).toBeVisible();
      await field(page).press("Shift+Enter");
      await expect(count(page)).toHaveText("2 of 3");
      await expect(showAll(page)).toHaveCount(0);
      await expect.poll(() => currentMatch(page)).toEqual({ words: "latch", seen: true });
      await field(page).press("Enter");
      await expect(count(page)).toHaveText("3 of 3");
      await field(page).press("Enter");
      await expect(count(page)).toHaveText("1 of 3");
      await expect(field(page)).toBeFocused();
      // Searched afresh with the code whole.
      await field(page).press("Escape");
      await page.keyboard.press("ControlOrMeta+f");
      await field(page).fill("latch");
      await expect(count(page)).toHaveText("1 of 3");
    });

    test(`#6601: Find reaches folded code in an earlier page (${size.name})`, async ({ page }) => {
      await openReplies(page, ["Walk on from there."], code("", { 16: "open the quarry gate" }));
      await page.keyboard.press("ControlOrMeta+f");
      await field(page).fill("quarry");
      await expect(page.getByText("Searching earlier messages…")).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as Waiting).letEarlier !== undefined))
        .toBe(true);
      await page.evaluate(() => (window as unknown as Waiting).letEarlier!());
      await expect(count(page)).toHaveText("1 of 1");
      await expect.poll(() => currentMatch(page)).toEqual({ words: "quarry", seen: true });
    });
  });
}
