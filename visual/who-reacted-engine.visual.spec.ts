// Who reacted to a message on an engine several people share (#3617), against approved records in
// dark at 1440 and at phone width: one, two and five people's reactions, one's own among them, with
// who gave one shown on keyboard focus. And what of read and unread is sent there. The transcript is
// the engine client's fold of a made-up record; every name and text is invented.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Task, Transcript } from "../packages/core/src/index.ts";
import type { Message, PersonShown } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  picture,
  settle,
  settleRow,
  SIZES,
} from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const [SAM, ANA, KIT, BO]: PersonShown[] = ["Sam", "Ana", "Kit", "Bo"].map((name) => ({ name }));
const YOU: PersonShown = { name: "Mia", owner: true, you: true };

const message = (fields: Partial<Message> & Pick<Message, "id" | "role" | "text" | "ordinal">) =>
  ({
    ...{ taskId: TASK, status: "whole", turnId: null, fromBot: null, commandId: null, file: null },
    ...{ files: [], links: [], checkInId: null, line: null, reactions: [], createdAt: AT - 60_000 },
    ...fields,
  }) as Message;

const RECORD = {
  ...{ sequence: 9, turns: [], items: [], requests: [], earlier: false, live: {} },
  task: { botId: "otto" },
  messages: [
    message({
      ...{ id: "asked", role: "person", ordinal: 1, text: "Which folders grew this week?" },
      reactedBy: [{ emoji: "👀", by: [SAM!] }],
    }),
    message({
      ...{ id: "answer", role: "bot", ordinal: 2, text: "Photos grew by 40 GB, Backups by 12." },
      reactions: ["👍", "🎉"],
      reactedBy: [
        { emoji: "👍", by: [SAM!, YOU] },
        { emoji: "🎉", by: [SAM!, ANA!, KIT!, YOU, BO!] },
        { emoji: "❤️", by: [ANA!] },
      ],
    }),
  ],
} as unknown as TaskRecord;

/** The same two messages, each long enough to fill its lines at phone width. */
const LONG = {
  ...RECORD,
  messages: RECORD.messages.map((each) => ({
    ...each,
    text: `${each.text} Downloads and the old phone backups grew too, by a few GB each.`,
  })),
} as TaskRecord;

/**
 * Otto's disk task as the engine client folds `record`, the chats changed by `more`, on a device
 * that is nobody's with `onlyReads`.
 */
async function shared(
  page: Page,
  more: Partial<Task> = {},
  onlyReads?: true,
  record = RECORD,
): Promise<void> {
  await openFixture(page, OPEN, "dark");
  await onEngine(page);
  await page.evaluate(
    ({ task, folded, more, onlyReads }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: { ...state.connection, ...(onlyReads && { onlyReads }) },
        tasksByBot: Object.fromEntries(
          Object.entries(state.tasksByBot).map(([bot, tasks]) => [
            bot,
            tasks.map((each) => ({ ...each, ...more })),
          ]),
        ),
        transcripts: {
          ...state.transcripts,
          [task]: { ...state.transcripts[task]!, ...folded, sessionKey: task } as Transcript,
        },
      }));
    },
    { task: TASK, folded: transcriptOf(TASK, record, AT), more, onlyReads },
  );
}

/**
 * A long chat, with a reaction to the last message of a section of its history that another follows
 * and to its very last message: the ids of both.
 */
async function longChat(page: Page): Promise<string[]> {
  await openFixture(page, `${OPEN}&long=100&search=on`, "dark");
  await onEngine(page);
  await expect(page.getByTestId("transcript-turn")).toHaveCount(100);
  const ids = await page.getByTestId("transcript").evaluate((el) => {
    const section = [...el.querySelectorAll(".history-section")].at(-2)!;
    return [section, el].map(
      (each) => [...each.querySelectorAll<HTMLElement>("[data-message]")].at(-1)!.dataset.message!,
    );
  });
  await page.evaluate(
    ({ key, ids }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const given = ["👍", "🎉", "❤️", "👀"].map((emoji) => ({
        ...{ emoji, count: 2, mine: true, others: [{ name: "Sam" }] },
      }));
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...state.transcripts[key]!,
            reactions: Object.fromEntries(ids.map((id) => [id, given])),
          },
        },
      }));
    },
    { key: TASK, ids },
  );
  return ids;
}

/** Holds a finger on a message's last line until its actions show, then opens More. */
async function holdMore(page: Page, message: Locator): Promise<Locator> {
  const box = (await message.locator(".bubble").last().boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const at = { x: box.x + 30, y: box.y + box.height - 10, id: 1 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await expect(message.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await message.getByRole("button", { name: /^More for/ }).tap();
  return page.getByRole("menu", { name: "More" });
}

const badge = (page: Page, name: string) =>
  page.getByTestId("transcript").getByRole("button", { name, exact: true });
const LARGE = "🎉 Sam, Ana, you and 2 others. Remove yours";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`who reacted at ${size.name}, dark`, () => {
    test.use(contextFor(size, "dark"));

    test("#3617: one, two and five people's reactions say who gave them, one's own among them", async ({
      page,
    }) => {
      await shared(page);
      await expect(badge(page, "👀 Sam. Add yours")).toHaveText("👀1👀 Sam. Add yours");
      await expect(badge(page, "👍 Sam and you. Remove yours")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(badge(page, "❤️ Ana. Add yours")).toHaveAttribute("aria-pressed", "false");
      await badge(page, LARGE).scrollIntoViewIfNeeded();
      await picture(page, `who-reacted-dark-${size.name}.png`);
    });
  });
}

test.describe("who reacted, by touch", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "phone")!,
      "dark",
    ),
  );

  test("#3617: the menu touch and hold leads to says who gave each reaction", async ({ page }) => {
    await shared(page);
    const menu = await holdMore(page, page.locator('[data-message="answer"]'));
    await expect(menu.locator(".menu-line")).toHaveText([
      "👍 Sam and you",
      "🎉 Sam, Ana, you and 2 others",
      "❤️ Ana",
    ]);
    await expect(menu.getByRole("menuitem")).toHaveText(["Copy text", "Copy message ID"]);
    await expect(menu).toBeInViewport({ ratio: 1 });
  });

  test("#6243: More's menu shows whole at phone width, on a short or long message, yours or the bot's", async ({
    page,
  }) => {
    for (const record of [RECORD, LONG]) {
      await shared(page, {}, undefined, record);
      for (const id of ["asked", "answer"]) {
        const menu = await holdMore(page, page.locator(`[data-message="${id}"]`));
        await expect(menu).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      }
    }
  });

  test("#3617: that menu shows whole where a section of the history ends", async ({ page }) => {
    const [between] = await longChat(page);
    const message = page.locator(`[data-message="${between}"]`);
    const badges = message.getByTestId("reactions");
    // The messages above are measured as they come into view, which can move it once more.
    await expect(async () => {
      await badges.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page);
      await expect(badges).toBeInViewport({ timeout: 100 });
    }).toPass();
    const menu = await holdMore(page, message);
    await expect(menu.locator(".menu-line")).toHaveCount(4);
    const last = menu.getByRole("menuitem", { name: "Copy message ID" });
    expect(
      await last.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + 20, box.bottom - 4);
        return at !== null && el.contains(at);
      }),
    ).toBe(true);
  });
});

test.describe("who reacted, by keyboard and pointer", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("#3617: who gave a reaction shows as the keyboard comes to it and on pointing at it, inside the chat", async ({
    page,
  }) => {
    await shared(page);
    const tip = badge(page, LARGE).locator(".reaction-tip");
    await expect(tip).toBeHidden();
    await badge(page, "👍 Sam and you. Remove yours").focus();
    await page.keyboard.press("Tab");
    await expect(badge(page, LARGE)).toBeFocused();
    await expect(tip).toBeVisible();
    await expect(tip).toHaveText(LARGE);
    await settle(page);
    const within = await tip.evaluate((el) => {
      const chat = el.closest('[data-testid="transcript"]')!.getBoundingClientRect();
      const at = el.getBoundingClientRect();
      return at.left >= chat.left && at.right <= chat.right && at.bottom <= chat.bottom;
    });
    expect(within).toBe(true);
    await page.keyboard.press("Tab");
    await expect(tip).toBeHidden();
    await badge(page, LARGE).hover();
    await expect(tip).toBeVisible();
    // At the right edge too, under one's own message.
    const own = badge(page, "👀 Sam. Add yours");
    await own.hover();
    await expect(own.locator(".reaction-tip")).toBeVisible();
    await expect(tip).toBeHidden();
  });

  test("#3617: who gave a reaction opens below it, over the messages after it, and above it only at the chat's end", async ({
    page,
  }) => {
    const ids = await longChat(page);
    const transcript = page.getByTestId("transcript");
    await settle(page);
    const [between, last] = ids.map((id) =>
      page.locator(`[data-message="${id}"]`).getByTestId("reaction").first(),
    );
    const placed = (each: Locator) =>
      each.evaluate((el) => {
        const tip = el.querySelector<HTMLElement>(".reaction-tip")!;
        const [badge, box] = [el, tip].map((one) => one.getBoundingClientRect());
        tip.style.pointerEvents = "auto";
        const over = document.elementsFromPoint(box!.left + 20, box!.bottom - 3);
        tip.style.pointerEvents = "";
        return {
          place: box!.top >= badge!.bottom ? "below" : box!.bottom <= badge!.top ? "above" : "over",
          first: over[0] === tip,
          covers: over.some((one) => one.matches(".history-section") && !one.contains(tip)),
        };
      });
    const length = () => transcript.evaluate((el) => el.scrollHeight);
    const before = await length();
    await last!.hover();
    await expect(last!.locator(".reaction-tip")).toBeVisible();
    expect(await placed(last!)).toEqual({ place: "above", first: true, covers: false });
    expect(await length()).toBe(before);
    await settleRow(between!);
    await between!.hover();
    await expect(between!.locator(".reaction-tip")).toBeVisible();
    // Its place is chosen in the frame after the pointer came.
    await expect
      .poll(() => placed(between!))
      .toEqual({ place: "below", first: true, covers: true });
  });

  test("#3617: Find comes to a name only where a message says it, never to who reacted", async ({
    page,
  }) => {
    await shared(page);
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    const count = page.getByTestId("find-bar").getByRole("status");
    await page.getByRole("textbox", { name: "Find in conversation" }).fill("Sam");
    await expect(count).toHaveText("No matches");
    // Read again as the chat changes.
    await page.evaluate((task) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[task]!;
        const items = chat.items.map((item) =>
          item.role === "user"
            ? { ...item, blocks: [{ ...item.blocks[0]!, text: "Did Sam empty the bin?" }] }
            : item,
        ) as Transcript["items"];
        return { ...state, transcripts: { ...state.transcripts, [task]: { ...chat, items } } };
      });
    }, TASK);
    await expect(page.getByTestId("transcript")).toContainText("Did Sam empty the bin?");
    await expect(count).toHaveText("1 of 1");
  });

  test("#3617: a device nobody marked sends no mark of its own, and offers no React and no Mark as unread", async ({
    page,
  }) => {
    await shared(page, { cantWrite: true }, true);
    await expect(page.getByTestId("transcript").getByRole("img", { name: "👀 Sam" })).toBeVisible();
    await expect(page.getByTestId("transcript").getByTestId("reaction").first()).toBeVisible();
    await expect(page.getByTestId("transcript").locator("button.reaction")).toHaveCount(0);
    // The keyboard comes to who gave it all the same: back from the message's one button.
    const shown = page.getByRole("img", { name: "👍 Sam and you" });
    await page.getByRole("button", { name: "More for Otto's message" }).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+Tab");
    await expect(shown).toBeFocused();
    await expect(shown.locator(".reaction-tip")).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.length = 0;
    });
    const row = page.getByTestId("bot-list").getByRole("button", { name: /^Otto(,|$)/ });
    await row.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^Mark as/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Juniper(,|$)/ })
      .click();
    await settle(page);
    expect(await marks(page)).toEqual([]);
  });

  for (const { title, older, theirs, unread, sends } of [
    {
      title: "#3617: a reply in a chat held open unseen marks it unread on an older engine",
      older: true,
      sends: true,
    },
    {
      title:
        "#3617: a reply in a chat held open unseen marks nothing when the chat is someone else's",
      older: true,
      theirs: true,
    },
    {
      title: "#6646: a reply in a chat held open unseen leaves the mark to the current engine",
      older: false,
    },
    {
      title: "#6646: a reply in a chat held open unseen needs no second mark on an older engine",
      older: true,
      unread: true,
    },
  ])
    test(title, async ({ page }) => {
      const left = "agent:pip:week";
      await openFixture(page, `scene=main&bot=pip&task=${left}&search=on&routines=on`, "dark");
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByTestId("search-palette").getByRole("combobox")).toBeFocused();
      await page.keyboard.type("clear the transcode");
      await page
        .getByTestId("search-palette")
        .getByRole("option")
        .filter({ hasText: "· You to Otto" })
        .click();
      await expect(page.getByTestId("way-back")).toHaveCount(1);
      await page.evaluate(
        ({ left, older, theirs, unread }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.sent.length = 0;
          clawtrateFixture.setState((state) => {
            const chat = state.transcripts[left]!;
            const reply = {
              ...{ id: "news", messageId: "news", role: "assistant", timestamp: Date.now() },
              ...{ model: null, blocks: [{ kind: "text", text: "Done." }] },
            } as Transcript["items"][number];
            const mark = theirs ? { cantWrite: true as const, whose: { name: "Sam" } } : {};
            return {
              ...state,
              connection: older ? { ...state.connection, needsUnreadMark: true } : state.connection,
              tasksByBot: {
                ...state.tasksByBot,
                pip: state.tasksByBot.pip!.map((each) =>
                  each.key === left ? { ...each, ...mark, unread } : each,
                ),
              },
              transcripts: {
                ...state.transcripts,
                [left]: { ...chat, items: [...chat.items, reply] },
              },
            };
          });
        },
        { left, older, theirs: !!theirs, unread: !!unread },
      );
      await settle(page);
      const own = [{ key: left, unread: true }];
      const sent = (await marks(page)).filter(({ key }) => key === left);
      expect(sent).toEqual(sends ? own : []);
    });
});

/** The chats the page asked to be marked, and as what. */
const marks = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((each) =>
      each.type === "markTask" ? [{ key: each.key, unread: each.unread }] : [],
    ),
  );
