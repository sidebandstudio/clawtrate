// Someone partway through an answer opens another chat and comes back to the line they were reading
// (#6476), while the window is open: at any width, with messages that came meanwhile, in a chat
// whose earlier messages have to be read again, and each chat on each engine by itself. A chat left
// at its end opens at its end. A message opened from search, a link, a notification and the reader's
// own scrolling win. Measured, with no pictures; every message is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, NoticeTarget } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, showList, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DISK = "agent:otto:disk-space";
const ENDING = "That is the whole plan.";

type Fixture = {
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
    send(command: BridgeCommand): Promise<void>;
    sent: BridgeCommand[];
    openLink(raw: string): void;
  };
  clawtrateNotifications: { choose(target: NoticeTarget): void };
  /** Otto's disk task as it was left: the host drops a closed chat's messages, and reads them again. */
  left?: ClawtrateState["transcripts"][string];
  /** Lets the page before what a chat shows through (`readAgain`). */
  readEarlier?: () => void;
  /** The message with a bot's page, in the scene that has one (`afterGap`). */
  withPage?: ClawtrateState["transcripts"][string]["items"][number];
};

/** Paragraph `n` of the long answer, wrapping onto several lines at any width. */
const paragraph = (n: number) =>
  `Shelf ${n} holds the picture books. ` +
  `Leave room beside shelf ${n} for a cart, and keep the low table clear for anyone who sits. `.repeat(
    3,
  );
const ANSWER = [...Array.from({ length: 24 }, (_, n) => paragraph(n + 1)), ENDING].join("\n\n");

const transcript = (page: Page) => page.getByTestId("transcript");
const jump = (page: Page) => page.getByTestId("jump-latest");
const task = (page: Page, name: string) => page.getByTestId("task").filter({ hasText: name });

/** Otto's disk task, ending in one long answer, with `before` short messages above it. */
async function open(page: Page, before = 6, query = "", scene = "main") {
  await openFixture(page, `scene=${scene}&bot=otto&task=${DISK}&panel=closed${query}`);
  await page.evaluate(
    ({ key, answer, before }) => {
      const w = window as unknown as Fixture;
      w.clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        w.withPage = chat.items.at(-1)!;
        const at = chat.items.at(-1)!.timestamp!;
        const said = (id: string, role: "user" | "assistant", text: string) => ({
          ...{ id, role, timestamp: at, model: null, messageId: id },
          blocks: [{ kind: "text" as const, text, messageId: id }],
        });
        const items = [
          ...Array.from({ length: before }, (_, n) =>
            said(`note-${n}`, n % 2 ? "assistant" : "user", `Note ${n + 1} is filed.`),
          ),
          said("ask", "user", "Plan the reading corner."),
          said("answer", "assistant", answer),
        ];
        const next = { ...chat, items, runs: [], hasMore: false, outbox: [] };
        return { ...state, transcripts: { ...state.transcripts, [key]: next } };
      });
    },
    { key: DISK, answer: ANSWER, before },
  );
  await expect(transcript(page).getByText(ENDING)).toBeInViewport();
  await settle(page);
}

const line = (page: Page, n: number): Locator =>
  transcript(page)
    .locator("p")
    .filter({ hasText: `Shelf ${n} holds` });

/** Reads up to paragraph `n`: its second line is under the band at the top. */
async function readTo(page: Page, n: number) {
  await line(page, n).evaluate((element) => {
    const scroller = element.closest(".transcript")!;
    const band = Number.parseFloat(getComputedStyle(scroller.firstElementChild!).paddingTop);
    const top = scroller.getBoundingClientRect().top + band;
    const height = Number.parseFloat(getComputedStyle(element).lineHeight);
    scroller.scrollTop += element.getBoundingClientRect().top + height - top;
  });
  await settle(page);
}

/** The words at the top of what is read, and where their line is drawn in the window. */
const sampleReading = (page: Page) =>
  transcript(page).evaluate((scroller) => {
    const band = Number.parseFloat(getComputedStyle(scroller.firstElementChild!).paddingTop);
    const top = scroller.getBoundingClientRect().top + band;
    const block = [...scroller.querySelectorAll(".bubble p")].find(
      (each) => each.getBoundingClientRect().bottom > top + 1,
    )!;
    const box = block.getBoundingClientRect();
    const at = document.caretPositionFromPoint(box.left + 2, Math.max(top + 2, box.top + 2));
    // While earlier messages appear, hit testing can still return the history section.
    // Ending a range outside this paragraph can collapse it to a false offset of zero.
    if (!at || !block.contains(at.offsetNode)) return null;
    const range = document.createRange();
    range.setStart(block, 0);
    range.setEnd(at.offsetNode, at.offset);
    const from = range.toString().length;
    return { shelf: block.textContent!.slice(0, 9), from, y: Math.round(box.top) };
  });

async function reading(page: Page) {
  let sample: Awaited<ReturnType<typeof sampleReading>>;
  await expect.poll(async () => (sample = await sampleReading(page))).not.toBeNull();
  return sample!;
}

/** Those words are where they were, give or take the pixel a scroll is rounded to. */
async function isReading(page: Page, was: Awaited<ReturnType<typeof reading>>) {
  const now = await reading(page);
  expect(now).toEqual({ ...was, y: now.y });
  expect(Math.abs(now.y - was.y)).toBeLessThanOrEqual(1);
}

const short = (page: Page) =>
  transcript(page).evaluate((each) => each.scrollHeight - each.scrollTop - each.clientHeight);

/** The other task, then the first again, each pressed in the sidebar. */
async function away(page: Page) {
  await page.evaluate((key) => {
    const w = window as unknown as Fixture;
    w.left = w.clawtrateFixture.getState().transcripts[key] ?? w.left!;
  }, DISK);
  await task(page, "Weekly backup check").click();
  await expect(task(page, "Weekly backup check")).toHaveAttribute("aria-current", "true");
  await expect(line(page, 1)).toHaveCount(0);
  await settle(page);
}
async function back(page: Page) {
  await task(page, "Disk almost full").click();
  await expect(transcript(page).getByText(ENDING)).toHaveCount(1);
  await settle(page);
}

test.describe("beside the sidebar", () => {
  test.use(contextFor(WIDE));

  test("#6476: another task and back, and another bot and back, return to the same line", async ({
    page,
  }) => {
    await open(page);
    await readTo(page, 3);
    const before = await reading(page);
    expect(before.shelf).toBe("Shelf 3 h");
    await away(page);
    await back(page);
    await isReading(page, before);
    await page.getByTestId("bot").filter({ hasText: "Pip" }).click();
    await expect(line(page, 1)).toHaveCount(0);
    await settle(page);
    await page.getByTestId("bot").filter({ hasText: "Otto" }).click();
    await back(page);
    await isReading(page, before);
    // The way back to the end is offered, as for anyone reading further up.
    await jump(page).click();
    await expect(transcript(page).getByText(ENDING)).toBeInViewport();
  });

  test("#6476: a chat left at its end opens at its end, with what came meanwhile", async ({
    page,
  }) => {
    await open(page);
    await readTo(page, 3);
    await away(page);
    await back(page);
    await jump(page).click();
    await settle(page);
    await away(page);
    await arrives(page, "One more shelf came.");
    await back(page);
    await expect(transcript(page).getByText("One more shelf came.")).toBeInViewport();
    expect(await short(page)).toBeLessThanOrEqual(1);
  });

  test("#6476: a chat not opened before in this window opens at its latest message", async ({
    page,
  }) => {
    await open(page);
    await readTo(page, 9);
    await away(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
  });

  test("#6476: messages that came while away leave the line in place and offer the way to them", async ({
    page,
  }) => {
    await open(page);
    // Less than a screen from the end, where nothing new offers no way down.
    await readTo(page, 16);
    const before = await reading(page);
    expect(await short(page)).toBeGreaterThan(1);
    await away(page);
    await back(page);
    await isReading(page, before);
    await expect(jump(page)).toHaveCount(0);
    await away(page);
    await arrives(page, "One more shelf came.");
    await back(page);
    await isReading(page, before);
    await expect(jump(page)).toHaveText("Jump to latest");
    await jump(page).click();
    await expect(transcript(page).getByText("One more shelf came.")).toBeInViewport();
  });

  test("#6476: folding the sidebar and visiting another chat keep the original word through rewraps", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1008, height: 800 });
    await open(page);
    await readTo(page, 9);
    const before = await reading(page);
    await page.setViewportSize({ width: 800, height: 800 });
    await settle(page);
    // The original word now shares a line with earlier words. Holding the new line's first
    // word instead moves the original down a line when the sidebar folds.
    expect((await reading(page)).from).toBeLessThan(before.from);
    const rail = page.locator(".shell > .rail");
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail).toHaveAttribute("data-width", "pictures");
    await expect(rail).not.toHaveAttribute("data-folding");
    await settle(page);
    // Both layouts leave 728 pixels for the conversation.
    await isReading(page, before);
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail).not.toHaveAttribute("data-width");
    await expect(rail).not.toHaveAttribute("data-folding");
    await settle(page);
    await away(page);
    await back(page);
    await page.setViewportSize({ width: 1008, height: 800 });
    await settle(page);
    await isReading(page, before);
  });

  test("#6476: at another width the same words are at the top again", async ({ page }) => {
    await open(page);
    await readTo(page, 14);
    const before = await reading(page);
    await away(page);
    await page.setViewportSize({ width: 800, height: 900 });
    await settle(page);
    await back(page);
    const narrow = await reading(page);
    expect(narrow.shelf).toBe(before.shelf);
    // The line that holds the character read before: it starts at most a line's length earlier.
    expect(before.from - narrow.from).toBeGreaterThanOrEqual(0);
    expect(before.from - narrow.from).toBeLessThan(120);
  });

  test("#6476: a long chat drawn in batches opens at the line and holds it as the rest is drawn", async ({
    page,
  }) => {
    await open(page, 180);
    await expect(transcript(page).getByText("Note 1 is filed.")).toHaveCount(1);
    await readTo(page, 9);
    const before = await reading(page);
    await away(page);
    await task(page, "Disk almost full").click();
    await expect(line(page, 9)).toHaveCount(1);
    await settle(page);
    await isReading(page, before);
    await expect(transcript(page).getByText("Note 1 is filed.")).toHaveCount(1);
    await settle(page);
    await isReading(page, before);
  });

  test("#6476: the original word survives loading the earlier page again at a different width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1008, height: 800 });
    await open(page, 40);
    await readTo(page, 9);
    const before = await reading(page);
    await page.setViewportSize({ width: 800, height: 800 });
    await settle(page);
    expect((await reading(page)).from).toBeLessThan(before.from);
    await away(page);
    await readAgain(page);
    await task(page, "Disk almost full").click();
    await expect.poll(() => asked(page)).toBe(1);
    await page.evaluate(() => (window as unknown as Fixture).readEarlier!());
    await expect(transcript(page).getByText(ENDING)).toHaveCount(1);
    await settle(page);
    await page.setViewportSize({ width: 1008, height: 800 });
    await settle(page);
    await isReading(page, before);
    expect(await asked(page)).toBe(1);
  });
  for (const scrolls of [false, true])
    test(`#6476: a line in messages that have to be read again ${
      scrolls ? "gives way to the reader's own scrolling" : "is back once they are read"
    }`, async ({ page }) => {
      await open(page, 40);
      await readTo(page, 9);
      const before = await reading(page);
      await away(page);
      await readAgain(page);
      await task(page, "Disk almost full").click();
      await expect(transcript(page).getByText("Later 60 is filed.")).toBeInViewport();
      await expect.poll(() => asked(page)).toBe(1);
      let top = 0;
      if (scrolls) {
        await transcript(page).hover();
        await page.mouse.wheel(0, -200);
        await expect.poll(() => short(page)).toBeGreaterThan(100);
        await settle(page);
        top = await laterTop(page);
      }
      await page.evaluate(() => (window as unknown as Fixture).readEarlier!());
      await expect(transcript(page).getByText(ENDING)).toHaveCount(1);
      await settle(page);
      if (scrolls) expect(Math.abs((await laterTop(page)) - top)).toBeLessThanOrEqual(1);
      else await isReading(page, before);
      expect(await asked(page)).toBe(1);
    });

  test("#6476: a line whose message is gone opens the chat at its latest message", async ({
    page,
  }) => {
    await open(page);
    await readTo(page, 9);
    await away(page);
    await whileAway(page, (chat) => ({
      ...chat,
      items: chat.items.filter((item) => item.id !== "answer"),
    }));
    await task(page, "Disk almost full").click();
    await expect(transcript(page).getByText("Plan the reading corner.")).toBeInViewport();
    await settle(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
    expect(await asked(page)).toBe(0);
  });

  test("#6476: scrolling after coming back is the reader's, and is what the next return keeps", async ({
    page,
  }) => {
    await open(page);
    await readTo(page, 9);
    await away(page);
    await back(page);
    await transcript(page).hover();
    const before = await transcript(page).evaluate((each) => each.scrollTop);
    await page.mouse.wheel(0, -260);
    await expect
      .poll(() => transcript(page).evaluate((each) => Math.round(each.scrollTop)))
      .toBe(Math.round(before - 260));
    const moved = await reading(page);
    await away(page);
    await back(page);
    await isReading(page, moved);
  });

  test("#6476: each task keeps its own line and its own unsent words, and the box keeps them focused", async ({
    page,
  }) => {
    const box = page.locator(".composer-input");
    await open(page);
    await readTo(page, 9);
    await box.fill("Use low shelves.");
    const disk = await reading(page);
    await away(page);
    await box.fill("Check the tapes.");
    await transcript(page).evaluate((each) => (each.scrollTop = 0));
    await settle(page);
    await back(page);
    await isReading(page, disk);
    await expect(box).toHaveValue("Use low shelves.");
    await box.click();
    await box.press("End");
    await page.keyboard.type(" Two of them.");
    await isReading(page, disk);
    await task(page, "Weekly backup check").click();
    await expect(box).toHaveValue("Check the tapes.");
    await settle(page);
    expect(await transcript(page).evaluate((each) => each.scrollTop)).toBe(0);
  });

  test("#6476: with a card open above the line, and with that card gone since, the line is where it was", async ({
    page,
  }) => {
    // A gateway's, whose cards stand in the message with the bot's words.
    await openFixture(
      page,
      `scene=composer&bot=otto&task=${DISK}&panel=closed&commands=show&gateway=on`,
    );
    await page.evaluate(
      ({ key, answer }) =>
        (window as unknown as Fixture).clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const last = chat.items.at(-1)!;
          const blocks = [...last.blocks, { kind: "text" as const, text: answer }];
          const next = { ...chat, items: [...chat.items.slice(0, -1), { ...last, blocks }] };
          return { ...state, transcripts: { ...state.transcripts, [key]: next } };
        }),
      { key: DISK, answer: ANSWER },
    );
    const card = transcript(page)
      .locator("details.card.action")
      .filter({ hasText: "Edited disk-2026-11-16.md" });
    await card.locator("summary").click();
    await expect(card).toHaveAttribute("open", "");
    await expect(line(page, 9)).toHaveCount(1);
    await readTo(page, 9);
    const before = await reading(page);
    expect(before.shelf).toBe("Shelf 9 h");
    await away(page);
    await back(page);
    await isReading(page, before);
    // One card fewer above it in the same message: the line's own words are found again.
    await away(page);
    await whileAway(page, (chat) => {
      const last = chat.items.at(-1)!;
      const blocks = last.blocks.slice(1);
      return { ...chat, items: [...chat.items.slice(0, -1), { ...last, blocks }] };
    });
    await back(page);
    await expect(card).toHaveCount(0);
    await isReading(page, before);
  });

  test("#6476: a message opened from search is shown, not the line left in its chat", async ({
    page,
  }) => {
    await open(page, 6, "&search=on");
    await readTo(page, 9);
    await away(page);
    await whileAway(page, (chat) => chat);
    await page.keyboard.press("ControlOrMeta+K");
    await page.getByRole("combobox", { name: "Search" }).fill("reading corner");
    await page
      .getByTestId("search-group-messages")
      .getByRole("option")
      .filter({ hasText: "Plan the reading corner." })
      .click();
    const found = page.locator(".transcript .msg-unit[data-found]");
    await expect(found).toContainText("Plan the reading corner.");
    await settle(page);
    await expect(found).toBeInViewport({ ratio: 1 });
  });

  test("#6476: a chosen notification shows the latest message, not the line left there", async ({
    page,
  }) => {
    await open(page, 6, "&notify=on");
    await readTo(page, 9);
    await away(page);
    await chooseNotice(page);
    await expect(transcript(page).getByText(ENDING)).toBeInViewport();
    await settle(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
  });

  test("#6600: a notification chosen in its open chat keeps the reply in view when earlier messages come late", async ({
    page,
  }) => {
    await open(page, 40, "&notify=on");
    await readTo(page, 9);
    await away(page);
    await readAgain(page);
    await task(page, "Disk almost full").click();
    await staysAtReply(page);
  });

  test("#6476: a link to the task shows its latest message, not the line left there", async ({
    page,
  }) => {
    // A chat link names its engine and its task by the ids an engine gives them.
    const engine = "0f1e2d3c-4b5a-4968-8776-655443322110";
    const linked = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
    await open(page, 6, "&engine=on");
    await page.evaluate(
      ({ key, engine, linked }) =>
        (window as unknown as Fixture).clawtrateFixture.setState((state) => {
          const connection = { ...state.connection, gatewayId: engine };
          const read = { ...state.discovery.tasksRead!, gatewayId: engine };
          const otto = state.tasksByBot.otto!.map((each) =>
            each.key === key ? { ...each, key: linked } : each,
          );
          const chat = { ...state.transcripts[key]!, key: linked };
          return {
            ...{ ...state, connection },
            discovery: { ...state.discovery, botsRead: read, tasksRead: read },
            tasksByBot: { ...state.tasksByBot, otto },
            transcripts: { ...state.transcripts, [linked]: chat },
          };
        }),
      { key: DISK, engine, linked },
    );
    await back(page);
    await readTo(page, 9);
    const before = await reading(page);
    await away(page);
    await back(page);
    await isReading(page, before);
    await away(page);
    await page.evaluate(
      (raw) => (window as unknown as Fixture).clawtrateFixture.openLink(raw),
      `clawtrate://chat?bot=otto&gateway=${engine}&task=${linked}&text=Hi`,
    );
    await expect(page.locator(".composer-input")).toHaveValue("Hi");
    await expect(transcript(page).getByText(ENDING)).toBeInViewport();
    await settle(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
  });

  test("#6476: a task's link in a message shows its latest message, not the line left there", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page);
    await task(page, "Disk almost full").focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").getByRole("menuitem", { name: "Copy link" }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain("clawtrate://thread/");
    await readTo(page, 9);
    await away(page);
    await page.locator(".composer-input").fill(`See ${copied} first.`);
    await page.keyboard.press("Enter");
    await page.getByTestId("outgoing").last().locator("button.thread-link").click();
    await expect(transcript(page).getByText(ENDING)).toBeInViewport();
    await settle(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
  });

  test("#6476: the same task on another engine opens at its own end, and each keeps its line", async ({
    page,
  }) => {
    await open(page, 6, "&engine=on");
    await toEngine(page, "here");
    await readTo(page, 9);
    const here = await reading(page);
    await toEngine(page, "studio");
    expect(await short(page)).toBeLessThanOrEqual(1);
    await readTo(page, 4);
    const studio = await reading(page);
    await toEngine(page, "here");
    await isReading(page, here);
    await toEngine(page, "studio");
    await isReading(page, studio);
  });

  test("#6476: nothing of it is kept on this device, so a new window opens at the latest message", async ({
    page,
  }) => {
    await open(page);
    const stored = () => page.evaluate(() => Object.keys(localStorage).sort());
    await away(page);
    await back(page);
    const before = await stored();
    await readTo(page, 9);
    await away(page);
    await back(page);
    expect(await stored()).toEqual(before);
    await open(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
  });
});

test.describe("one pane at a time", () => {
  test.use(contextFor(PHONE));

  for (const held of [false, true])
    test(`#6476: through the list, another task and back return to the same line, its messages ${
      held ? "still here" : "read again"
    }`, async ({ page }) => {
      await open(page);
      await readTo(page, 9);
      const before = await reading(page);
      expect(before.shelf).toBe("Shelf 9 h");
      await showList(page);
      await away(page);
      if (held) await whileAway(page, (chat) => chat);
      await showList(page);
      await task(page, "Disk almost full").click();
      await expect(line(page, 9)).toBeInViewport();
      await settle(page);
      await isReading(page, before);
      await expect(page.locator(".conversation h1")).toBeFocused();
    });

  test("#6476: the list and the same task again return to the same line", async ({ page }) => {
    await open(page);
    await readTo(page, 9);
    const before = await reading(page);
    await showList(page);
    await expect(transcript(page)).toBeHidden();
    await task(page, "Disk almost full").click();
    await expect(line(page, 9)).toBeInViewport();
    await settle(page);
    await isReading(page, before);
  });

  test("#6600: through the list, a notification chosen in its open chat keeps the reply in view when earlier messages come late", async ({
    page,
  }) => {
    await open(page, 40, "&notify=on");
    await readTo(page, 9);
    await showList(page);
    await away(page);
    await readAgain(page);
    await showList(page);
    await task(page, "Disk almost full").click();
    await staysAtReply(page);
  });
});

test.describe("a chat read again while it is open", () => {
  test.use(contextFor(WIDE));
  const said = (page: Page, text: string) => transcript(page).getByText(text);
  const lets = (page: Page) => page.evaluate(() => (window as unknown as Fixture).readEarlier!());

  for (const [where, pages] of [
    ["in the page before", ["held"]],
    ["two pages before", ["other", "held"]],
    ["in a page that comes after its read has ended", ["late"]],
  ] as const)
    test(`#7275: after a long gap the line being read is back, its message ${where}`, async ({
      page,
    }) => {
      await open(page, 40);
      await readTo(page, 9);
      const before = await reading(page);
      await afterGap(page, pages);
      await expect(said(page, ENDING)).toHaveCount(0);
      await lets(page);
      await expect(said(page, ENDING)).toHaveCount(1);
      await settle(page);
      await isReading(page, before);
      expect(await asked(page)).toBe(pages.length);
    });

  for (const [where, at] of [
    ["near the end of", 58],
    ["in the middle of", 30],
    ["near the start of", 2],
  ] as const)
    test(`#8912: after a long gap the line being read is back with a bot's page ${where} what came`, async ({
      page,
    }) => {
      await open(page, 40, "", "page-budget");
      await readTo(page, 9);
      const before = await reading(page);
      await afterGap(page, ["held"], at);
      await expect(said(page, ENDING)).toHaveCount(0);
      await expect(page.getByTestId("interactive-page")).toHaveCount(1);
      await settle(page);
      await lets(page);
      await expect(said(page, ENDING)).toHaveCount(1);
      await settle(page);
      await isReading(page, before);
      expect(await asked(page)).toBe(1);
    });

  test("#7275: a second gap that leaves the same newest messages brings the line back too", async ({
    page,
  }) => {
    await open(page, 40);
    await readTo(page, 9);
    const before = await reading(page);
    for (const times of [1, 2]) {
      await afterGap(page, ["held"]);
      await expect(said(page, ENDING)).toHaveCount(0);
      await lets(page);
      await expect(said(page, ENDING)).toHaveCount(1);
      await settle(page);
      await isReading(page, before);
      expect(await asked(page)).toBe(times);
    }
  });

  for (const how of ["scrolls", "presses a message"])
    test(`#7275: a reader who ${how} meanwhile stays where they are`, async ({ page }) => {
      await open(page, 40);
      await readTo(page, 9);
      await afterGap(page, ["held"]);
      await expect.poll(() => asked(page)).toBe(1);
      await settle(page);
      await transcript(page).hover();
      if (how === "scrolls") {
        const top = await laterTop(page);
        await page.mouse.wheel(0, -200);
        await expect.poll(async () => (await laterTop(page)) - top).toBeGreaterThan(100);
      } else await page.mouse.click(...(await inSight(page)));
      await settle(page);
      const top = await laterTop(page);
      await lets(page);
      await expect(said(page, ENDING)).toHaveCount(1);
      await settle(page);
      expect(Math.abs((await laterTop(page)) - top)).toBeLessThanOrEqual(1);
    });

  test("#7275: a reader at the end stays there, and nothing earlier is read", async ({ page }) => {
    await open(page, 40);
    await afterGap(page, ["held"]);
    await expect(said(page, "Later 60 is filed.")).toBeInViewport();
    await settle(page);
    expect(await short(page)).toBeLessThanOrEqual(1);
    expect(await asked(page)).toBe(0);
  });

  for (const [why, pages] of [
    ["the chat holds no more messages", ["other", "other"]],
    ["the page before can't be read", ["fails"]],
  ] as const)
    test(`#7275: where ${why}, the search for the line ends and nothing moves`, async ({
      page,
    }) => {
      await open(page, 40);
      await readTo(page, 9);
      await afterGap(page, pages);
      await expect.poll(() => asked(page)).toBe(1);
      await settle(page);
      const top = await laterTop(page);
      await lets(page);
      await expect.poll(() => asked(page)).toBe(pages.length);
      await settle(page);
      expect(Math.abs((await laterTop(page)) - top)).toBeLessThanOrEqual(1);
      // Nor later, as the next message comes.
      await replies(page, "The cart fits too.");
      await settle(page);
      expect(Math.abs((await laterTop(page)) - top)).toBeLessThanOrEqual(1);
      expect(await asked(page)).toBe(pages.length);
    });
});

type Chat = ClawtrateState["transcripts"][string];

/** Otto's disk task with a change made to it while it isn't open. */
async function whileAway(page: Page, change: (chat: Chat) => Chat) {
  const chat = change(await page.evaluate(() => (window as unknown as Fixture).left!));
  await page.evaluate(
    ({ key, chat }) =>
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: chat },
      })),
    { key: DISK, chat },
  );
}
/** A reply that ends there meanwhile. */
const arrives = (page: Page, text: string) =>
  whileAway(page, (chat) => {
    const newer = { ...chat.items.at(-1)!, id: "newer", messageId: "newer" };
    const blocks = [{ kind: "text" as const, text, messageId: "newer" }];
    return { ...chat, items: [...chat.items, { ...newer, blocks }] };
  });

/** How many times the page before what a chat shows was asked for. */
const asked = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as Fixture).clawtrateFixture.sent.filter(
        (each) => each.type === "loadEarlier",
      ).length,
  );
const laterTop = (page: Page) =>
  transcript(page)
    .getByText("Later 60 is filed.")
    .evaluate((each) => each.getBoundingClientRect().top);

/**
 * Otto's disk task as the engine sends one read again: 60 messages came, and only they are there
 * until the page before them is let through (`readEarlier`).
 */
const readAgain = (page: Page) =>
  page.evaluate((key) => {
    const w = window as unknown as Fixture;
    const fixture = w.clawtrateFixture;
    const { send } = fixture;
    const put = (change: (chat: Chat) => Partial<Chat>) =>
      fixture.setState((state) => {
        const chat = state.transcripts[key] ?? w.left!;
        const next = { ...chat, ...change(chat) };
        return { ...state, transcripts: { ...state.transcripts, [key]: next } };
      });
    const held = w.left!.items;
    const later = Array.from({ length: 60 }, (_, n) => ({
      ...{ ...held.at(-1)!, id: `later-${n}`, messageId: `later-${n}` },
      role: n % 2 ? ("assistant" as const) : ("user" as const),
      blocks: [{ kind: "text" as const, text: `Later ${n + 1} is filed.` }],
    }));
    put(() => ({ items: later, hasMore: true }));
    const read = new Promise<void>((done) => (w.readEarlier = done));
    fixture.send = async (command) => {
      if (command.type !== "loadEarlier") return send(command);
      fixture.sent.push(command);
      await read;
      put((chat) => ({ items: [...held, ...chat.items], hasMore: false }));
    };
  }, DISK);

/**
 * Otto's disk task, open, as the engine sends it after more came than it sends one by one: 60 newer
 * messages and none of those before. Once let through (`readEarlier`), each page asked for brings
 * what it held (`held`, and `late` a moment after its answer), 60 other messages (`other`, the last
 * of them all that the chat can hold), or nothing (`fails`). `pageAt`: how many of the newer messages
 * come before one with a bot's page.
 */
const afterGap = (
  page: Page,
  pages: readonly ("held" | "late" | "other" | "fails")[],
  pageAt?: number,
) =>
  page.evaluate(
    ({ key, pages, pageAt }) => {
      const w = window as unknown as Fixture;
      const fixture = w.clawtrateFixture;
      const { send } = fixture;
      const put = (change: (chat: Chat) => Partial<Chat>) =>
        fixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const next = { ...chat, ...change(chat) };
          return { ...state, transcripts: { ...state.transcripts, [key]: next } };
        });
      const held = fixture
        .getState()
        .transcripts[key]!.items.filter(({ id }) => !id.startsWith("later-"));
      const filed = (id: string, words: string) =>
        Array.from({ length: 60 }, (_, n) => ({
          ...{ ...held.at(-1)!, id: `${id}-${n}`, messageId: `${id}-${n}` },
          role: n % 2 ? ("assistant" as const) : ("user" as const),
          blocks: [{ kind: "text" as const, text: `${words} ${n + 1} is filed.` }],
        }));
      const newer: Chat["items"] = filed("later", "Later");
      if (pageAt !== undefined) newer.splice(pageAt, 0, w.withPage!);
      put(() => ({ items: newer, hasMore: true }));
      const read = new Promise<void>((done) => (w.readEarlier = done));
      let at = 0;
      fixture.send = async (command) => {
        if (command.type !== "loadEarlier") return send(command);
        fixture.sent.push(command);
        const brings = pages[at++];
        await read;
        if (brings === "fails" || brings === undefined) throw new Error("Not read.");
        const back = () => put((chat) => ({ items: [...held, ...chat.items], hasMore: false }));
        if (brings === "held") return back();
        if (brings === "late") return void setTimeout(back, 100);
        const last = at === pages.length;
        put((chat) => ({
          items: [...filed(`other-${at}`, `Page ${at}, other`), ...chat.items],
          ...(last && { earlierLimit: true as const }),
        }));
        // Let the scroll that keeps the same words in view arrive before the read completes.
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      };
    },
    { key: DISK, pages, pageAt },
  );
/** A point on a message in the middle of the view. */
const inSight = (page: Page) =>
  transcript(page).evaluate((scroller): [number, number] => {
    const view = scroller.getBoundingClientRect();
    const middle = view.top + view.height / 2;
    const box = [...scroller.querySelectorAll(".bubble p")]
      .map((each) => each.getBoundingClientRect())
      .find((each) => each.top > middle)!;
    return [box.left + 4, box.top + box.height / 2];
  });

/** The person chooses the notification of a reply in Otto's disk task. */
const chooseNotice = (page: Page) =>
  page.evaluate((taskKey) => {
    const { clawtrateFixture, clawtrateNotifications } = window as unknown as Fixture;
    const { connection, tasksByBot } = clawtrateFixture.getState();
    const { sessionId } = tasksByBot.otto!.find((each) => each.key === taskKey)!;
    const target = { botId: "otto", taskKey, sessionId: sessionId!, card: null };
    clawtrateNotifications.choose({ ...target, gatewayId: connection.gatewayId! });
  }, DISK);

/**
 * Otto's disk task, just reopened with its earlier page held back (`readAgain`): a reply comes, its
 * notification is chosen, and then the page is let through.
 */
async function staysAtReply(page: Page) {
  const said = (text: string) => transcript(page).getByText(text);
  await expect(said("Later 60 is filed.")).toBeInViewport();
  await expect.poll(() => asked(page)).toBe(1);
  await replies(page, "The shelves fit.");
  await chooseNotice(page);
  await expect(said("The shelves fit.")).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => (window as unknown as Fixture).readEarlier!());
  await expect(said(ENDING)).toHaveCount(1);
  await settle(page);
  await expect(said("The shelves fit.")).toBeInViewport({ ratio: 1 });
  expect(await short(page)).toBeLessThanOrEqual(1);
  // The chat still follows what comes next.
  await replies(page, "The cart fits too.");
  await settle(page);
  await expect(said("The cart fits too.")).toBeInViewport({ ratio: 1 });
  expect(await short(page)).toBeLessThanOrEqual(1);
}

/** Otto says `text` in his disk task while it is open. */
const replies = (page: Page, text: string) =>
  page.evaluate(
    ({ key, text }) =>
      (window as unknown as Fixture).clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const reply = {
          ...{ ...chat.items.at(-1)!, id: text, messageId: text, role: "assistant" as const },
          blocks: [{ kind: "text" as const, text, messageId: text }],
        };
        const next = { ...chat, items: [...chat.items, reply] };
        return { ...state, transcripts: { ...state.transcripts, [key]: next } };
      }),
    { key: DISK, text },
  );

/** Another engine in use, with bots, tasks and messages of the same ids. */
async function toEngine(page: Page, id: string) {
  await page.evaluate((id) => {
    const { clawtrateFixture } = window as unknown as Fixture;
    clawtrateFixture.setState((state) => {
      const connection = { ...state.connection, gatewayId: `engine-${id}` };
      const { gatewayId, target, connectedAt } = connection;
      const read = { gatewayId, target, connectedAt };
      const discovery = { ...state.discovery, botsRead: read, tasksRead: read };
      return { ...state, connection, discovery, botHomeId: id };
    });
  }, id);
  const row = task(page, "Disk almost full");
  if ((await row.getAttribute("aria-current")) !== "true") {
    await page.getByTestId("bot").filter({ hasText: "Otto" }).click();
    await row.click();
  }
  await expect(transcript(page).getByText(ENDING)).toHaveCount(1);
  await settle(page);
}
