// The gap of a chat being read back (#5979): what its line says while the page there loads, once
// that failed, and what waits for the reader.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";

type Asked = { asked: BridgeCommand[]; answer: { came(): void; failed(): void } };

/**
 * The open chat with 120 notes in two parts, notes 31 to 50 let go between them. Each page asked for
 * waits: `came` brings the notes let go, `failed` refuses it.
 */
async function openGap(page: Page) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
  await page.evaluate((at) => {
    const it = window as unknown as Asked & {
      clawtrateFixture: {
        send(command: BridgeCommand): Promise<void>;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const { clawtrateFixture: fixture } = it;
    const key = "agent:otto:disk-space";
    const note = (n: number) => ({
      id: `note-${n}`,
      role: "assistant" as const,
      messageId: `note-${n}`,
      timestamp: at + n * 1000,
      model: null,
      blocks: [{ kind: "text" as const, text: `Note number ${n}.`, messageId: `note-${n}` }],
    });
    const show = (from: number, to: number) =>
      fixture.setState((state) => {
        const { gapBefore: _, ...chat } = state.transcripts[key]!;
        const items = Array.from({ length: 120 }, (_, n) => n + 1)
          .filter((n) => n < from || n > to)
          .map(note);
        const gap = from <= to && { gapBefore: `note-${to + 1}` };
        const drawn = { ...chat, items, runs: [], calls: [], live: null, ...gap };
        const limit = { hasMore: from <= to, ...(from <= to && { earlierLimit: true as const }) };
        return {
          ...state,
          transcripts: { ...state.transcripts, [key]: { ...drawn, ...limit } },
        };
      });
    const original = fixture.send;
    it.asked = [];
    fixture.send = (command) => {
      if (command.type !== "loadEarlier") return original(command);
      it.asked.push(command);
      return new Promise<void>((done, refuse) => {
        it.answer = {
          came: () => {
            show(1, 0);
            done();
          },
          failed: () => refuse(new Error("Not now.")),
        };
      });
    };
    show(31, 50);
  }, NOW.getTime() - 600_000);
  await expect(page.locator('[data-message="note-120"]')).toBeVisible();
  await settle(page);
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as Asked).asked);
const answer = (page: Page, how: "came" | "failed") =>
  page.evaluate((which) => (window as unknown as Asked).answer[which](), how);
const note = (page: Page, n: number) => page.locator(`[data-message="note-${n}"]`);
const topOf = (page: Page, n: number) =>
  note(page, n).evaluate((each) => each.getBoundingClientRect().top);

/** The reader scrolls to a note: it is at the middle of the view, and the wheel turned last. */
async function readAt(page: Page, n: number) {
  await note(page, n).evaluate((each) => each.scrollIntoView({ block: "center" }));
  await settle(page);
  await page
    .getByTestId("transcript")
    .evaluate((element) => void element.dispatchEvent(new WheelEvent("wheel", { bubbles: true })));
}

for (const size of SIZES.filter(({ name, phone }) => phone || name === "1440")) {
  test.describe(`a chat being read back at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#5979: its gap says that it loads, and what to press once that failed (${size.name})`, async ({
      page,
    }) => {
      await openGap(page);
      expect(await asked(page)).toEqual([]);
      const gap = page.getByTestId("gap");
      // A page comes for the reader's own scroll, never for the view moving by itself.
      await note(page, 29).evaluate((each) => each.scrollIntoView({ block: "center" }));
      await settle(page);
      expect(await asked(page)).toEqual([]);
      await readAt(page, 29);
      await expect(gap.getByRole("status")).toHaveText("Loading messages…");
      const key = "agent:otto:disk-space";
      expect(await asked(page)).toEqual([{ type: "loadEarlier", key, way: "down" }]);
      await answer(page, "failed");
      await expect(gap.getByRole("alert")).toContainText("Couldn't load these messages.");
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`5979-gap-failed-dark-${size.name}.png`);

      // It waits for the press, however the reader scrolls.
      await readAt(page, 28);
      await settle(page);
      expect(await asked(page)).toHaveLength(1);
      await gap.getByRole("button", { name: "Try again" }).click();
      await expect(gap.getByRole("status")).toHaveText("Loading messages…");
      const before = await topOf(page, 29);
      await answer(page, "came");
      await expect(note(page, 31)).toHaveCount(1);
      await expect(gap).toHaveCount(0);
      await settle(page);
      expect(Math.abs((await topOf(page, 29)) - before)).toBeLessThanOrEqual(1);
    });
  });
}

test("#5979: from the newest messages the gap is read upwards, and what is read stays in place", async ({
  page,
}) => {
  await openGap(page);
  await readAt(page, 54);
  await expect.poll(async () => (await asked(page)).length).toBe(1);
  expect(await asked(page)).toMatchObject([{ way: "newest" }]);
  await settle(page);
  const before = await topOf(page, 54);
  await answer(page, "came");
  await expect(note(page, 40)).toHaveCount(1);
  await settle(page);
  expect(Math.abs((await topOf(page, 54)) - before)).toBeLessThanOrEqual(1);
});

test("#5979: a page of the gap tried again as the reader scrolls on moves the view by their scroll alone", async ({
  page,
}) => {
  await openGap(page);
  await readAt(page, 54);
  await expect.poll(async () => (await asked(page)).length).toBe(1);
  await settle(page);
  await answer(page, "failed");
  await page.getByTestId("gap").getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => (await asked(page)).length).toBe(2);
  expect((await asked(page))[1]).toMatchObject({ way: "newest" });
  await settle(page);
  const before = await topOf(page, 54);
  await page.evaluate(() => {
    document.querySelector('[data-testid="transcript"]')!.scrollTop -= 40;
    (window as unknown as Asked).answer.came();
  });
  await expect(note(page, 40)).toHaveCount(1);
  await settle(page);
  expect(Math.abs((await topOf(page, 54)) - before - 40)).toBeLessThanOrEqual(1);
});

test("#5979: nothing is let go while text is selected, and a press loads it all the same", async ({
  page,
}) => {
  await openGap(page);
  await page.evaluate(() => {
    const words = document.querySelector('[data-message="note-28"]')!;
    document.getSelection()!.selectAllChildren(words);
  });
  await readAt(page, 29);
  await settle(page);
  expect(await asked(page)).toEqual([]);
  await page.getByTestId("gap").getByRole("button", { name: "Load messages" }).click();
  await expect.poll(async () => (await asked(page)).length).toBe(1);
});

test("#5979: the arrow keys stop at the gap until its messages are there, then go on", async ({
  page,
}) => {
  await openGap(page);
  const focused = () =>
    page.evaluate(
      () => document.activeElement?.closest<HTMLElement>("[data-message]")?.dataset.message,
    );
  // With the gap in the lower half of the view, the reader is above it.
  await note(page, 30).evaluate((each) => {
    each.scrollIntoView({ block: "center" });
    each.querySelector<HTMLElement>(".msg")!.focus({ preventScroll: true });
  });
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await asked(page)).length).toBe(1);
  expect(await asked(page)).toMatchObject([{ way: "down" }]);
  await page.keyboard.press("ArrowDown");
  expect(await focused()).toBe("note-30");
  await answer(page, "came");
  await expect(note(page, 31)).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect.poll(focused).toBe("note-31");
});
