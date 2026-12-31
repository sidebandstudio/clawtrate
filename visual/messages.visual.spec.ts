// What a person can do with a message, in the fixture mode: react, reply and
// more beside it, reactions as badges under it, and a thread assembled around
// a message and its replies (parity F-066, F-067, F-283). The gateway's half
// is proven in e2e/preview.spec.ts.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, MessageReaction } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  paintedFinal,
  repeatsAlone,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, scene = "message-actions", theme: "light" | "dark" = "light") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);

/** Otto's first answer: a bubble of its own, with a reply to it later in the task. */
const answer = (page: Page) =>
  page
    .getByTestId("transcript-turn")
    .and(page.locator('[data-role="assistant"]'))
    .filter({ hasText: "Nothing alarming that I can see" });

/** Otto's report, the one message the scene gives reactions. */
const report = (page: Page) =>
  page
    .getByTestId("transcript-turn")
    .filter({ has: page.getByTestId("reactions") })
    .first();

/** Record every command the interface sends through the bridge. */
async function record(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: Record<string, (command: unknown) => Promise<unknown>>;
      sent: unknown[];
    };
    w.sent = [];
    const fixture = w.clawtrateFixture;
    const invoke = fixture.invoke!.bind(fixture);
    const send = fixture.send!.bind(fixture);
    fixture.invoke = (command) => (w.sent.push(command), invoke(command));
    fixture.send = (command) => (w.sent.push(command), send(command));
  });
}
const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { sent: Array<Record<string, unknown>> }).sent);

/** The names of a toolbar's buttons, in order. */
const names = (locator: Locator) =>
  locator
    .getByRole("button")
    .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));

const shown = (locator: Locator) =>
  locator.evaluate((el) => Number(getComputedStyle(el).opacity) === 1);

/**
 * The points of a control's 44 px touch area, across it from its centre out to its edges, where a
 * touch does not reach the control, each with what it reaches instead: a neighbour whose own area
 * lies over part of it fails.
 */
const unreached = (control: Locator) =>
  control.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const across = [-21.5, -11, 0, 11, 21.5];
    return across.flatMap((dy) =>
      across.flatMap((dx) => {
        const hit = document.elementFromPoint(
          box.left + box.width / 2 + dx,
          box.top + box.height / 2 + dy,
        );
        if (el.contains(hit)) return [];
        const other = hit?.closest("button, [aria-label]");
        const name = other?.getAttribute("aria-label") ?? other?.textContent ?? hit?.tagName;
        return [`${dx},${dy}: ${name ?? "nothing"}`];
      }),
    );
  });

const ownedLinkPoints = (link: Locator) =>
  link.evaluate((el) =>
    [...el.getClientRects()].flatMap((box) =>
      [box.top + 1, (box.top + box.bottom) / 2, box.bottom - 1].flatMap((y) =>
        [box.left + 1, (box.left + box.right) / 2, box.right - 1]
          .filter((x) => el.contains(document.elementFromPoint(x, y)))
          .map((x) => ({ x, y })),
      ),
    ),
  );

const lostLinkPoints = (link: Locator, points: Array<{ x: number; y: number }>) =>
  link.evaluate(
    (el, points) => points.filter(({ x, y }) => !el.contains(document.elementFromPoint(x, y))),
    points,
  );

/** Set the reactions on messages of the open task, by row, as the gateway's next event would. */
async function react(page: Page, reactions: Record<string, MessageReaction[]>): Promise<void> {
  await page.evaluate((reactions) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const task = "agent:otto:disk-space";
      const transcript = state.transcripts[task]!;
      const all = { ...transcript.reactions, ...reactions };
      return {
        ...state,
        transcripts: { ...state.transcripts, [task]: { ...transcript, reactions: all } },
      };
    });
  }, reactions);
}

/** A message's reaction pills, in view, each reaching every point of its 44 px touch area. */
async function pillsReach(page: Page, row: string, count: number): Promise<void> {
  const message = page.locator(`[data-message="${row}"]`);
  const pills = message.getByTestId("reaction");
  await expect(pills).toHaveCount(count);
  await message.getByTestId("reactions").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle(page);
  for (const pill of await pills.all()) expect(await unreached(pill)).toEqual([]);
}

/** Otto's progress bubble, a row of its own: on a phone its bar has no room beside it. */
const progress = (page: Page) =>
  page.getByTestId("message").filter({ hasText: "I'll write that down so I don't forget." });

/** Touch and hold a message's last bubble until its actions open, then lift. */
async function holdOn(
  message: Locator,
  target = message.locator(".msg > .bubble").last(),
  offset = { x: 30, y: 20 },
): Promise<void> {
  const box = (await target.boundingBox())!;
  const at = {
    pointerType: "touch",
    isPrimary: true,
    clientX: box.x + offset.x,
    clientY: box.y + offset.y,
  };
  await target.dispatchEvent("pointerdown", at);
  await expect(message.getByTestId("message-actions")).toHaveAttribute("data-open", "true", {
    timeout: 3000,
  });
  await target.dispatchEvent("pointerup", at);
}

/**
 * Messages at the end of the open task, each with the gateway's id of its row, followed there by
 * the transcript. The browser reports that scroll in the next frame, and only then does the
 * transcript count them as seen: a check that scrolls away sooner leaves them new, and Jump to
 * latest shows at the foot of the transcript. So this waits for the last row and two drawn frames
 * (see settle: the page's own requestAnimationFrame runs on the fake clock).
 */
async function addMessages(
  page: Page,
  add: Array<{ id: string; role: "user" | "assistant"; text: string; replyTo?: string }>,
): Promise<void> {
  await page.evaluate((add) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const task = "agent:otto:disk-space";
      const transcript = state.transcripts[task]!;
      const at = transcript.items.at(-1)!.timestamp ?? 0;
      const items = add.map(({ id, role, text, replyTo }, index) => ({
        id: `${id}:1`,
        role,
        timestamp: at + 60_000 * (index + 1),
        blocks: [
          { kind: "text" as const, text, ...(role === "assistant" ? { messageId: id } : {}) },
        ],
        model: null,
        messageId: id,
        // A reply, as the gateway marks one: by the id of the message it answers.
        ...(replyTo ? { replyTo: { id: replyTo, text: "Earlier words.", sender: "Otto" } } : {}),
      }));
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: { ...transcript, items: [...transcript.items, ...items] },
        },
      };
    });
  }, add);
  await page.locator(`[data-message="${add.at(-1)!.id}"]`).waitFor();
  await settle(page);
}

/** Scroll the transcript until a bubble's top is at a height on the screen. */
const topAt = (bubble: Locator, y: number) =>
  bubble.evaluate((el, y) => {
    el.closest(".transcript")!.scrollTop += el.getBoundingClientRect().top - y;
  }, y);

/** A control's 44 px touch area around its centre, by its edges in the page's coordinates. */
const touchSquare = (control: Locator) =>
  control.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return { left: x - 22, top: y - 22, right: x + 22, bottom: y + 22 };
  });

/** What shows of the page, in its own coordinates: all of it, or what a pinch zoom leaves. */
const onScreen = (page: Page) =>
  page.evaluate(() => {
    const zoom = window.visualViewport!;
    return {
      left: zoom.offsetLeft,
      top: zoom.offsetTop,
      right: zoom.offsetLeft + zoom.width,
      bottom: zoom.offsetTop + zoom.height,
    };
  });

/** What a zoomed page shows, moved to its top and one side: a point at that edge, brought into view. */
const panTo = (page: Page, side: "left" | "right") =>
  page.evaluate((side) => {
    const mark = document.createElement("div");
    const style = { position: "fixed", top: "0", [side]: "0", width: "1px", height: "1px" };
    Object.assign(mark.style, style);
    document.body.append(mark);
    mark.scrollIntoView({ block: "nearest", inline: "nearest" });
    mark.remove();
  }, side);

/**
 * The page at twice its size, as a pinch zoom leaves it, showing its top and one side. The page
 * scale is set through the browser, since a headless one takes no pinch.
 */
async function pinchZoom(page: Page, side: "left" | "right"): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await panTo(page, side);
  await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBe(2);
}

/**
 * What keeps a bar's buttons from a finger: each point of a button's 44 px area that another
 * control takes, and each area that reaches past what shows on the screen.
 */
async function outOfReach(page: Page, buttons: Locator): Promise<string[]> {
  const shows = await onScreen(page);
  const lost: string[] = [];
  for (const button of await buttons.all()) {
    lost.push(...(await unreached(button)));
    const area = await touchSquare(button);
    if (
      area.left < shows.left ||
      area.right > shows.right ||
      area.top < shows.top ||
      area.bottom > shows.bottom
    )
      lost.push(`${await button.getAttribute("aria-label")} past what shows`);
  }
  return lost;
}

/** Where the transcript's text shows whole: past the fade its mask draws under the header or strip. */
const fadeEnd = (page: Page) =>
  page.getByTestId("transcript").evaluate((el) => {
    const stops = [...getComputedStyle(el).maskImage.matchAll(/([\d.]+)px/g)];
    return el.getBoundingClientRect().top + Number(stops.at(-1)![1]);
  });

/** The gateway out of reach: the status strip shows, with Retry, and write access stays. */
const loseConnection = (page: Page) =>
  page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, status: "error" },
    }));
  });

/** Record each element whose style the page reads from here on. */
const recordStyleReads = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { styled: Element[] };
    const read = window.getComputedStyle;
    w.styled = [];
    window.getComputedStyle = (el, pseudo) => (w.styled.push(el), read.call(window, el, pseudo));
  });

/** The recorded controls whose style was read, and the text of those more than 44 px off the view. */
const styleReadsFar = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector(".transcript")!.getBoundingClientRect();
    const controls = (window as unknown as { styled: Element[] }).styled.filter((el) =>
      el.matches("a[href], button, input, select, summary, textarea"),
    );
    const far = controls.filter((el) => {
      const box = el.getBoundingClientRect();
      return box.bottom < view.top - 44 || box.top > view.bottom + 44;
    });
    return { controls: controls.length, far: far.map((el) => el.textContent) };
  });

/** Change the words of the open task's rows, as the gateway's next event does while a reply streams. */
const setRows = (page: Page, rows: Record<string, string | null>) =>
  page.evaluate((rows) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const task = "agent:otto:disk-space";
      const transcript = state.transcripts[task]!;
      // A row given null is gone.
      const items = transcript.items
        .filter((item) => rows[item.messageId ?? ""] !== null)
        .map((item) => {
          const text = rows[item.messageId ?? ""];
          if (typeof text !== "string") return item;
          const blocks = item.blocks.map((block) =>
            block.kind === "text" ? { ...block, text } : block,
          );
          return { ...item, blocks };
        });
      return { ...state, transcripts: { ...state.transcripts, [task]: { ...transcript, items } } };
    });
  }, rows);

/** The points across a link's lines that a touch on it does not reach. */
const linkMissed = (link: Locator) =>
  link.evaluate((el) =>
    [...el.getClientRects()].flatMap((box) =>
      [box.top + 2, (box.top + box.bottom) / 2, box.bottom - 2].flatMap((y) =>
        [box.left + 2, (box.left + box.right) / 2, box.right - 2]
          .filter((x) => !el.contains(document.elementFromPoint(x, y)))
          .map((x) => `${Math.round(x)},${Math.round(y)}`),
      ),
    ),
  );

/**
 * From here on, the page's animation frames wait until `runFrames` runs them, and each placement
 * of a bar is counted: each one looks up its message's bubbles.
 */
const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      waiting: Map<number, FrameRequestCallback>;
      asked: number[];
      cancelled: number[];
      placed: number;
    };
    w.waiting = new Map();
    w.asked = [];
    w.cancelled = [];
    w.placed = 0;
    let next = 1;
    window.requestAnimationFrame = (callback) => {
      w.waiting.set(next, callback);
      w.asked.push(next);
      return next++;
    };
    window.cancelAnimationFrame = (id) => {
      w.cancelled.push(id);
      w.waiting.delete(id);
    };
    const find = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (this: Element, selectors: string) {
      if (selectors === ".msg > .bubble") w.placed++;
      return find.call(this, selectors);
    } as typeof find;
  });

/** Run the frames waiting so far, as one frame of the browser's. */
const runFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { waiting: Map<number, FrameRequestCallback> };
    const due = [...w.waiting.values()];
    w.waiting.clear();
    for (const callback of due) callback(performance.now());
  });

/** What the held frames record: placements so far, frames asked for and called off, and waiting. */
const frameLog = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      waiting: Map<number, FrameRequestCallback>;
      asked: number[];
      cancelled: number[];
      placed: number;
    };
    return {
      placed: w.placed,
      asked: [...w.asked],
      cancelled: [...w.cancelled],
      waiting: [...w.waiting.keys()],
    };
  });

/** Four reactions, each a pill of its own. */
const FOUR: MessageReaction[] = ["👍", "❤️", "🎉", "👀"].map((emoji) => ({
  emoji,
  count: 1,
  mine: false,
}));

/**
 * Fingers on the screen, through the browser's own touch input, so that they drift, scroll and
 * lift the way real ones do. A pointer event made by hand does none of that. Each one goes down on
 * a message's bubble and moves by an offset from there.
 */
async function touchScreen(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const down = new Map<number, { x: number; y: number }>();
  const send = (type: "touchStart" | "touchMove" | "touchEnd", ids = [...down.keys()]) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: ids.map((id) => ({ id, ...down.get(id)!, radiusX: 10, radiusY: 10, force: 1 })),
    });
  return async (turn: Locator) => {
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    const id = down.size + 1;
    const at = (dx: number, dy: number) => down.set(id, { x: box.x + 30 + dx, y: box.y + 20 + dy });
    at(0, 0);
    await send("touchStart");
    return {
      move: (dx: number, dy: number) => (at(dx, dy), send("touchMove")),
      // A touchEnd lifts the points it carries, or all of them when it carries none: one finger
      // of several lifts alone, with a pointerup of its own.
      lift: async () => {
        await send("touchEnd", down.size > 1 ? [id] : []);
        down.delete(id);
      },
    };
  };
}

/** One finger down on a message's bubble. */
const fingerOn = async (turn: Locator) => (await touchScreen(turn.page()))(turn);

/**
 * Otto's answer, ready to hold. The page's timers stop, so the long press cannot end before the
 * finger has drifted, however slow the page: the check runs them.
 */
async function holdReady(page: Page) {
  await page.clock.install({ time: NOW });
  await open(page);
  const turn = answer(page);
  await turn.scrollIntoViewIfNeeded();
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  return turn;
}

/**
 * Where a short message's words end: a bot's message has no bubble and spans the column
 * (replies.css), so its actions sit past its words, not past its box.
 */
const wordsEnd = (bubble: Locator) =>
  bubble.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node.querySelector(".md > p")!);
    return range.getBoundingClientRect().right;
  });

/**
 * Otto's answer given these replies, as history marks them: yours by the message they answer, and
 * Otto's by its bubble's own row. Called again, it replaces the ones it set before.
 */
const setReplies = (page: Page, replies: Array<{ role: "user" | "assistant"; text: string }>) =>
  page.evaluate((replies) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const task = "agent:otto:disk-space";
      const transcript = state.transcripts[task]!;
      const kept = transcript.items.filter((item) => !item.id.startsWith("long-thread-"));
      const at = kept.at(-1)!.timestamp ?? 0;
      const items = replies.map(({ role, text }, index) => ({
        id: `long-thread-${index}:1`,
        role,
        timestamp: at + 60_000 * (index + 1),
        blocks: [
          {
            kind: "text" as const,
            text,
            ...(role === "assistant"
              ? { messageId: `long-thread-${index}`, replyToId: "row-2" }
              : {}),
          },
        ],
        model: null,
        messageId: `long-thread-${index}`,
        ...(role === "user"
          ? { replyTo: { id: "row-2", text: "Earlier words.", sender: "Otto" } }
          : {}),
      }));
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: { ...transcript, items: [...kept, ...items] },
        },
      };
    });
  }, replies);

/** Twelve replies, more than the thread shows at once, each a few lines long. */
const LONG_THREAD = Array.from({ length: 12 }, (_, index) => ({
  role: index % 2 ? ("assistant" as const) : ("user" as const),
  text: `Reply ${index + 1}. ${"The disk filled again overnight, so the logs need a look. ".repeat(3)}`,
}));

/** The thread open on Otto's answer, with the long thread's replies under it. */
async function openLongThread(page: Page): Promise<{ thread: Locator; body: Locator }> {
  await open(page);
  await setReplies(page, LONG_THREAD);
  await answer(page).locator(".msg > .bubble").last().hover();
  await answer(page).getByRole("button", { name: "Reply in a thread" }).click();
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread.getByTestId("thread-count")).toHaveText("13 replies");
  await settle(page);
  return { thread, body: thread.getByRole("region", { name: "Messages in the thread" }) };
}

/** How far an element reaches past the bottom of the thread's scrolling box, in pixels. */
async function pastBottom(body: Locator, element: Locator): Promise<number> {
  const box = (await body.boundingBox())!;
  const shown = (await element.boundingBox())!;
  return shown.y + shown.height - (box.y + box.height);
}

/** Where an element's top is drawn, in the page's coordinates. */
const topOf = async (element: Locator) => (await element.boundingBox())!.y;

/** The thread at its end, as a reader scrolling to the latest reply leaves it. */
async function toThreadEnd(page: Page, body: Locator): Promise<void> {
  await body.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await settle(page);
}

test.describe("message actions", () => {
  test.use(contextFor(WIDE, "light"));

  test("#1123: with a mouse as the primary pointer, holding a message by touch gives each action 44 px until dismissed", async ({
    page,
  }) => {
    await open(page);
    expect(await page.evaluate(() => matchMedia("(pointer: fine)").matches)).toBe(true);
    const turn = answer(page);
    const bubble = turn.locator(".msg > .bubble").last();
    const actions = turn.getByTestId("message-actions");
    await bubble.hover();
    await expect(actions).toHaveCSS("gap", "2px");
    await holdOn(turn);
    const buttons = actions.getByRole("button");
    await expect(buttons).toHaveCount(3);
    for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
    await page.locator(".conversation-header").dispatchEvent("pointerdown", {
      pointerType: "touch",
    });
    await expect(actions).not.toHaveAttribute("data-open", "true");
    await bubble.hover();
    await expect.poll(() => shown(actions)).toBe(true);
    await expect(actions).toHaveCSS("gap", "2px");
  });

  test("F-066: hovering a bot message whose words fill the column shows react, reply and more under its corner, and only while it is hovered", async ({
    page,
  }) => {
    await open(page);
    const turn = answer(page);
    await turn.scrollIntoViewIfNeeded();
    const actions = turn.getByTestId("message-actions");
    expect(await shown(actions)).toBe(false);
    const bubble = turn.locator(".msg > .bubble").last();
    await bubble.hover();
    await expect.poll(() => shown(actions)).toBe(true);
    expect(await names(actions)).toEqual([
      "Add a reaction to Otto's message",
      "Reply in a thread to Otto's message",
      "More for Otto's message",
    ]);
    const bar = (await actions.boundingBox())!;
    const box = (await bubble.boundingBox())!;
    // No room past its words: below where they end, as a long reply's.
    const end = await wordsEnd(bubble);
    expect(end).toBeGreaterThan(box.x + box.width - bar.width);
    expect(bar.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(Math.abs(bar.x + bar.width - end)).toBeLessThan(1);
    await page.getByRole("heading", { name: "Disk almost full on the media box" }).hover();
    await expect.poll(() => shown(actions)).toBe(false);
  });

  test("F-066: the transcript is one Tab stop: Tab from the header reaches the message field in as many stops however long the chat", async ({
    page,
  }) => {
    await open(page);
    const field = page.locator(".composer-input");
    const stops = async () => {
      await page.locator(".conversation-header .title-pill").focus();
      await expect(page.locator(".conversation-header .title-pill")).toBeFocused();
      let count = 0;
      for (let pressed = 1; pressed <= 100; pressed++) {
        await page.keyboard.press("Tab");
        // Jump to latest (F-752) shows once Tab has moved the view a screen back, in any chat.
        const jumped = await page.evaluate(
          () => document.activeElement?.matches('[data-testid="jump-latest"]') === true,
        );
        if (!jumped) count++;
        if (await field.evaluate((el) => el === document.activeElement)) return count;
      }
      return Infinity;
    };
    const short = await stops();
    expect(short).toBeLessThan(Infinity);
    await addMessages(
      page,
      Array.from({ length: 30 }, (_, index) => ({
        id: `row-many-${index}`,
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: `Message ${index + 1} of a long chat.`,
      })),
    );
    expect(await stops()).toBe(short);
  });

  test("F-066: Up and Down move between messages, and Tab from a message reaches what it offers, named for whose message it is", async ({
    page,
  }) => {
    await open(page);
    const units = page.getByTestId("message");
    const group = (index: number) => units.nth(index).locator(".msg").first();
    const at = await units.evaluateAll((all) =>
      all.findIndex((each) => each.textContent?.includes("Nothing alarming that I can see")),
    );
    // From the transcript, Down goes to the first message in view, its top clear of the header.
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ArrowDown");
    expect(
      await page.evaluate(() => document.activeElement?.matches(".msg-unit .msg") === true),
    ).toBe(true);
    const header = await page
      .locator(".conversation-header")
      .evaluate((el) => el.getBoundingClientRect().bottom);
    expect(
      await page.evaluate(() => document.activeElement!.getBoundingClientRect().top),
    ).toBeGreaterThanOrEqual(header);
    await group(at).focus();
    await page.keyboard.press("ArrowDown");
    await expect(group(at + 1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(group(at)).toBeFocused();
    // Its replies link, then its actions, each named for Otto's message.
    await page.keyboard.press("Tab");
    await expect(units.nth(at).getByTestId("replies-link")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      units.nth(at).getByRole("button", { name: "Add a reaction to Otto's message", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await units.nth(at).evaluate((el) => el.contains(document.activeElement))).toBe(false);
  });

  test("F-066: the actions are one tab stop; Left and Right move between them and they show while focused", async ({
    page,
  }) => {
    await open(page);
    const actions = answer(page).getByTestId("message-actions");
    const react = actions.getByRole("button", { name: "Add a reaction" });
    // Not a Tab stop of its own until focus is on its message.
    await expect(react).toHaveAttribute("tabindex", "-1");
    await react.focus();
    await expect(react).toHaveAttribute("tabindex", "0");
    await expect(actions.getByRole("button", { name: "More" })).toHaveAttribute("tabindex", "-1");
    await expect.poll(() => shown(actions)).toBe(true);
    await page.keyboard.press("ArrowRight");
    await expect(actions.getByRole("button", { name: "Reply in a thread" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(actions.getByRole("button", { name: "More" })).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "More" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Copy text", "Copy message ID"]);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(actions.getByRole("button", { name: "More" })).toBeFocused();
  });

  test("F-066: in a message's menu, focus stays on the item the person moved to, through the toolbar's and the conversation's re-renders", async ({
    page,
  }) => {
    await open(page);
    const actions = answer(page).getByTestId("message-actions");
    await actions.getByRole("button", { name: "More" }).focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "More" });
    await expect(menu.getByRole("menuitem", { name: "Copy text" })).toBeFocused();
    // Focus moving inside the menu re-measures the toolbar, which re-renders the menu's parent.
    await page.keyboard.press("ArrowDown");
    const later = menu.getByRole("menuitem", { name: "Copy message ID" });
    await expect(later).toBeFocused();
    // A new state from the host re-renders the conversation, and the menu's parent hands it a new
    // `onClose`.
    await page.evaluate(async () => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object) },
      }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(await page.evaluate(() => document.activeElement?.textContent)).toContain(
      "Copy message ID",
    );
  });

  test("F-066: when write access goes while Reply holds the tab stop, More takes it", async ({
    page,
  }) => {
    await open(page);
    const actions = answer(page).getByTestId("message-actions");
    await actions.getByRole("button", { name: "Add a reaction" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(actions.getByRole("button", { name: "Reply in a thread" })).toBeFocused();
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object), canOperate: false },
      }));
    });
    await expect(actions.getByRole("button")).toHaveCount(1);
    await expect(actions.getByRole("button", { name: "More" })).toHaveAttribute("tabindex", "0");
  });

  test("F-066: in a turn of a progress bubble and a final one, each bubble's actions act on its own message", async ({
    page,
  }) => {
    await open(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await record(page);
    const turn = page
      .getByTestId("transcript-turn")
      .filter({ hasText: "I'll write that down so I don't forget." });
    const progress = turn.getByTestId("message").filter({ hasText: "I'll write that down" });
    const final = turn.getByTestId("message").filter({ hasText: "Will do." });
    await expect(progress).toHaveAttribute("data-message", "row-4-1");
    await expect(final).toHaveAttribute("data-message", "row-4");
    await progress.scrollIntoViewIfNeeded();
    // The progress bubble's own actions, beside it, and only its own.
    const bubble = progress.locator(".msg > .bubble");
    await bubble.hover();
    const actions = progress.getByTestId("message-actions");
    await expect.poll(() => shown(actions)).toBe(true);
    expect(await shown(final.getByTestId("message-actions"))).toBe(false);
    const bar = (await actions.boundingBox())!;
    const box = (await bubble.boundingBox())!;
    expect(bar.x).toBeGreaterThanOrEqual(await wordsEnd(bubble));
    expect(Math.abs(bar.y - box.y)).toBeLessThan(4);
    await actions.getByRole("button", { name: "Add a reaction" }).click();
    await page
      .getByRole("menu", { name: "Add a reaction" })
      .getByRole("menuitem", { name: /Party/ })
      .click();
    expect((await sent(page)).at(-1)).toMatchObject({ type: "setReaction", messageId: "row-4-1" });
    await expect(progress.getByTestId("reaction")).toHaveText("🎉1");
    await expect(final.getByTestId("reactions")).toHaveCount(0);
    await actions.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy message ID" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("row-4-1");
    // The final bubble's actions name the final row.
    await final.locator(".msg > .bubble").hover();
    const finalActions = final.getByTestId("message-actions");
    await expect.poll(() => shown(finalActions)).toBe(true);
    await finalActions.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("Will do. I added a note so I check the disk each morning and tell you above 90%.");
    await finalActions.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy message ID" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("row-4");
    // Reply on the progress bubble opens its thread and names its row.
    await bubble.hover();
    await actions.getByRole("button", { name: "Reply in a thread" }).click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await expect(thread.getByTestId("thread-message").first()).toContainText(
      "I'll write that down so I don't forget.",
    );
    await thread.getByTestId("thread-input").fill("Thanks.");
    await page.keyboard.press("Enter");
    expect((await sent(page)).at(-1)).toMatchObject({
      type: "sendMessage",
      text: "Thanks.",
      replyToId: "row-4-1",
    });
  });

  test("F-283: a reaction chosen from the react button shows as a badge under the message, and choosing the badge takes it away", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    const turn = answer(page);
    await expect(turn.getByTestId("reactions")).toHaveCount(0);
    await turn.locator(".msg > .bubble").last().hover();
    await turn.getByRole("button", { name: "Add a reaction" }).click();
    await page
      .getByRole("menu", { name: "Add a reaction" })
      .getByRole("menuitem", { name: /Looking/ })
      .click();
    const badge = turn.getByTestId("reaction");
    await expect(badge).toHaveText("👀1");
    await expect(badge).toHaveAccessibleName("👀 1 reaction, yours among them. Remove yours");
    await expect(badge).toHaveAttribute("aria-pressed", "true");
    // Under the message: below its last bubble, at its left edge.
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    const at = (await badge.boundingBox())!;
    expect(at.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(Math.abs(at.x - box.x)).toBeLessThan(2);
    expect((await sent(page)).at(-1)).toMatchObject({
      type: "setReaction",
      messageId: "row-2",
      emoji: "👀",
      remove: false,
    });
    await badge.click();
    await expect(turn.getByTestId("reactions")).toHaveCount(0);
    expect((await sent(page)).at(-1)).toMatchObject({
      type: "setReaction",
      messageId: "row-2",
      emoji: "👀",
      remove: true,
    });
    await expect(page.getByTestId("announcer")).toHaveText("Removed 👀");
  });

  test("F-283: another person's reaction counts beside yours; adding yours to it raises the count", async ({
    page,
  }) => {
    await open(page);
    const badges = report(page).getByTestId("reaction");
    await expect(badges).toHaveText(["👍2", "🎉1"]);
    await expect(badges.nth(1)).toHaveAttribute("aria-pressed", "false");
    await badges.nth(1).click();
    await expect(badges).toHaveText(["👍2", "🎉2"]);
    await expect(badges.nth(1)).toHaveAttribute("aria-pressed", "true");
  });

  test("F-067: Reply opens the thread on that message; a reply sent there names it, and Escape returns to Reply", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    const turn = answer(page);
    await turn.locator(".msg > .bubble").last().hover();
    const reply = turn.getByRole("button", { name: "Reply in a thread" });
    await reply.click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    const messages = thread.getByTestId("thread-message");
    await expect(messages.first()).toContainText("Nothing alarming that I can see from here.");
    await expect(messages.nth(1)).toContainText("Could you read the system log another way?");
    await expect(thread.getByTestId("thread-input")).toBeFocused();
    await thread.getByTestId("thread-input").fill("Or ask me for a copy of it.");
    await page.keyboard.press("Enter");
    // On its way, shown as the transcript shows it; sent once the gateway answered.
    const mine = thread.getByTestId("outgoing");
    await expect(mine).toContainText("Or ask me for a copy of it.");
    await expect(mine).toHaveAttribute("data-status", "sent");
    await expect(thread).toContainText("2 replies");
    expect((await sent(page)).at(-1)).toMatchObject({
      type: "sendMessage",
      text: "Or ask me for a copy of it.",
      replyToId: "row-2",
    });
    await page.keyboard.press("Escape");
    await expect(thread).toHaveCount(0);
    await expect(reply).toBeFocused();
  });

  test("F-067 F-468: a reply typed in a thread while a question is pending is held and shown as held, and is neither counted nor announced as sent", async ({
    page,
  }) => {
    await open(page, "message-thread-question");
    await record(page);
    await page.getByTestId("reply-quote").click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await expect(thread.getByTestId("thread-count")).toHaveText("1 reply");
    await thread.getByTestId("thread-input").fill("And the backups?");
    await page.keyboard.press("Enter");
    expect((await sent(page)).at(-1)).toMatchObject({
      type: "sendMessage",
      text: "And the backups?",
      replyToId: "row-2",
    });
    const row = thread.getByTestId("shelf-row");
    await expect(row).toContainText("Held until you answer");
    await expect(row).toContainText("And the backups?");
    await expect(row.getByRole("button", { name: "Tell it now" })).toHaveCount(0);
    await expect(thread.getByTestId("thread-count")).toHaveText("1 reply");
    await expect(page.getByTestId("replies-link")).toHaveText("1 reply");
    await expect(page.getByTestId("announcer")).not.toHaveText("Reply sent");
  });

  test("F-067: a reply the gateway refused shows in its thread as failed, with Resend and Delete, and is not counted", async ({
    page,
  }) => {
    await open(page, "message-thread-failed");
    await record(page);
    // Yours and the bot's answer delivered as a reply; the refused one is not among them.
    await expect(page.getByTestId("replies-link")).toHaveText("2 replies");
    await page.getByTestId("reply-quote").first().click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await expect(thread.getByTestId("thread-count")).toHaveText("2 replies");
    const failed = thread.getByTestId("outgoing");
    await expect(failed).toHaveAttribute("data-status", "failed");
    await expect(failed).toContainText("Failed to send");
    await failed.getByRole("button", { name: "Resend" }).click();
    expect((await sent(page)).at(-1)).toMatchObject({
      type: "retryMessage",
      messageId: "msg-reply",
    });
  });

  test("F-067: a thread holds the message and each row the gateway marks as a reply to it: yours, and a bot's bubble by its own row, never the rest of its turn", async ({
    page,
  }) => {
    await open(page, "message-thread-failed");
    await page.getByTestId("reply-quote").first().click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    const messages = thread.getByTestId("thread-message");
    await expect(messages).toHaveText([
      /Nothing alarming that I can see from here\./,
      /Could you read the system log another way\?/,
      /Otto\s*I can read it through the journal instead\./,
    ]);
    await expect(messages.last()).toHaveAttribute("data-role", "assistant");
    await expect(thread.getByTestId("thread-count")).toHaveText("2 replies");
    // The progress bubble of the same turn, and an answer with no reference of its own, stay out.
    await expect(thread).not.toContainText("Let me see which logs I can reach.");
    await expect(thread).not.toContainText("Starting the nightly rotation now.");
  });

  test("F-067: a reply refused after newer words were typed in the thread keeps both", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> };
        refuse?: () => void;
      };
      const original = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command: unknown) =>
        (command as { type: string }).type === "sendMessage"
          ? new Promise((_, reject) => {
              w.refuse = () => reject(new Error("The gateway refused it."));
            })
          : original(command);
    });
    await page.getByTestId("reply-quote").click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    const input = thread.getByTestId("thread-input");
    await input.fill("The first reply");
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("");
    await input.fill("typed meanwhile");
    await page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
    await expect(thread.locator(".thread-error")).toContainText("The gateway refused it.");
    await expect(input).toHaveValue("The first reply\ntyped meanwhile");
  });

  test("#5578: a held Enter sends no reply in a thread, and a new one does", async ({ page }) => {
    await open(page);
    await record(page);
    await page.getByTestId("reply-quote").click();
    const input = page.getByRole("dialog", { name: "Thread" }).getByTestId("thread-input");
    const replies = async () => (await sent(page)).filter(({ type }) => type === "sendMessage");
    await input.fill("Thanks.");
    await repeatsAlone(page, "Enter");
    await settle(page);
    expect(await replies()).toEqual([]);
    await expect(input).toHaveValue("Thanks.");
    await page.keyboard.press("Enter");
    await expect.poll(replies).toMatchObject([{ text: "Thanks." }]);
  });

  test("F-067: a reply refused after another thread was opened comes back to its own thread, not the one shown", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> };
        refuse?: () => void;
      };
      const original = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command: unknown) =>
        (command as { type: string }).type === "sendMessage"
          ? new Promise((_, reject) => {
              w.refuse = () => reject(new Error("The gateway refused it."));
            })
          : original(command);
    });
    await page.getByTestId("reply-quote").click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    const input = thread.getByTestId("thread-input");
    await input.fill("The first reply");
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("");
    // Another message's thread is opened from the keyboard (the panel covers its toolbar) while
    // the first reply is still being taken.
    await report(page).getByRole("button", { name: "Reply in a thread" }).last().focus();
    await page.keyboard.press("Enter");
    await expect(thread.getByTestId("thread-message").first()).not.toContainText(
      "Nothing alarming that I can see from here.",
    );
    await page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
    await page.waitForTimeout(200);
    await expect(input).toHaveValue("");
    await expect(thread.locator(".thread-error")).toHaveCount(0);
    // Back in the first thread, the refused words and the reason are there.
    await answer(page).getByRole("button", { name: "Reply in a thread" }).last().focus();
    await page.keyboard.press("Enter");
    await expect(thread.getByTestId("thread-message").first()).toContainText(
      "Nothing alarming that I can see from here.",
    );
    await expect(input).toHaveValue("The first reply");
    await expect(thread.locator(".thread-error")).toContainText("The gateway refused it.");
  });

  test("F-067: on a read-only connection the thread takes focus, so Escape closes it", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object), canOperate: false },
      }));
    });
    const quote = page.getByTestId("reply-quote");
    await quote.click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await expect(thread).toBeVisible();
    await expect(thread.getByTestId("thread-input")).toHaveCount(0);
    await expect(thread).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(thread).toHaveCount(0);
    await expect(quote).toBeFocused();
  });

  test("F-067: when write access ends while the reply field has focus, the thread takes it, so Escape closes it", async ({
    page,
  }) => {
    await open(page);
    const quote = page.getByTestId("reply-quote");
    await quote.click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await expect(thread.getByTestId("thread-input")).toBeFocused();
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object), canOperate: false },
      }));
    });
    await expect(thread.getByTestId("thread-input")).toHaveCount(0);
    await expect(thread).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(thread).toHaveCount(0);
    await expect(quote).toBeFocused();
  });

  test("F-067: a reply that leaves the outbox without history holding it is never announced as sent", async ({
    page,
  }) => {
    await open(page);
    await page.getByTestId("reply-quote").click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await thread.getByTestId("thread-input").fill("Deleted before it lands");
    await page.keyboard.press("Enter");
    // The reply is removed, as Delete removes it: no history row ever holds it.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const transcripts = state.transcripts as Record<string, { outbox: unknown[] }>;
        const key = "agent:otto:disk-space";
        return {
          ...state,
          transcripts: { ...transcripts, [key]: { ...transcripts[key]!, outbox: [] } },
        };
      });
    });
    await page.waitForTimeout(300);
    await expect(page.getByTestId("announcer")).not.toHaveText("Reply sent");
  });

  test("F-067: a reply is announced as sent once history holds the row the gateway stored under its key, and not for a look-alike", async ({
    page,
  }) => {
    await open(page);
    await page.getByTestId("reply-quote").click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await thread.getByTestId("thread-input").fill("Or ask me for a copy of it.");
    await page.keyboard.press("Enter");
    await expect(thread.getByTestId("outgoing")).toHaveAttribute("data-status", "sent");
    const announcer = page.getByTestId("announcer");
    await expect(announcer).not.toHaveText("Reply sent");
    // History holds a row of the same words, replying to the same message, under another key.
    const land = (own: boolean) =>
      page.evaluate((own) => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: {
              setState: (f: (s: Record<string, unknown>) => Record<string, unknown>) => void;
            };
          }
        ).clawtrateFixture;
        fixture.setState((state) => {
          type Sent = { id: string; text: string; replyToId?: string };
          const transcripts = state.transcripts as Record<
            string,
            { outbox: Sent[]; items: unknown[] }
          >;
          const key = "agent:otto:disk-space";
          const transcript = transcripts[key]!;
          const mine = transcript.outbox.find((each) => each.replyToId)!;
          const row = {
            id: `row-landed:${transcript.items.length}`,
            role: "user",
            timestamp: Date.now(),
            blocks: [{ kind: "text", text: mine.text }],
            model: null,
            messageId: `row-landed-${transcript.items.length}`,
            replyTo: { id: mine.replyToId, text: null, sender: null },
            idempotencyKey: own ? `${mine.id}:user` : "another-client:user",
          };
          const outbox = own
            ? transcript.outbox.filter((each) => each !== mine)
            : transcript.outbox;
          return {
            ...state,
            transcripts: {
              ...transcripts,
              [key]: { ...transcript, items: [...transcript.items, row], outbox },
            },
          };
        });
      }, own);
    await land(false);
    await page.waitForTimeout(300);
    await expect(announcer).not.toHaveText("Reply sent");
    await land(true);
    await expect(announcer).toHaveText("Reply sent");
  });

  test("F-067: a reply's line says what it answers, and opens the thread on that message", async ({
    page,
  }) => {
    await open(page);
    const quote = page.getByTestId("reply-quote");
    await expect(quote).toContainText("Otto: Nothing alarming that I can see from here.");
    await expect(page.getByTestId("replies-link")).toHaveText("1 reply");
    await quote.click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await expect(thread.getByTestId("thread-message").first()).toContainText(
      "Nothing alarming that I can see from here.",
    );
    await thread.getByRole("button", { name: "Close the thread" }).click();
    await expect(thread).toHaveCount(0);
    await expect(quote).toBeFocused();
  });

  test("F-066 F-283: on a read-only connection the badges are only shown, and More is the one action", async ({
    page,
  }) => {
    await open(page, "message-actions-read");
    const turn = report(page);
    await expect(turn.getByRole("button", { name: /reaction/ })).toHaveCount(0);
    await expect(turn.getByRole("img", { name: "👍 2 reactions" })).toBeVisible();
    expect(await names(turn.getByTestId("message-actions"))).toEqual(["More for Otto's message"]);
  });
});

test.describe("a long reply thread", () => {
  test.use(contextFor(WIDE, "light"));

  test("#3403: a reply sent at the end of a long thread shows whole in the thread", async ({
    page,
  }) => {
    const { thread, body } = await openLongThread(page);
    await toThreadEnd(page, body);
    await thread
      .getByTestId("thread-input")
      .fill(`My reply. ${"Clear the old logs first, then watch tonight's run. ".repeat(4)}`);
    await page.keyboard.press("Enter");
    const mine = thread.getByTestId("outgoing");
    await expect(mine).toHaveAttribute("data-status", "sent");
    await settle(page);
    expect(await pastBottom(body, mine)).toBeLessThanOrEqual(0);
  });

  test("#3403: a bot's reply growing at the end of a thread stays in view", async ({ page }) => {
    const { thread, body } = await openLongThread(page);
    await toThreadEnd(page, body);
    const last = thread.getByTestId("thread-message").last();
    for (const lines of [4, 8, 12]) {
      await setReplies(page, [
        ...LONG_THREAD.slice(0, -1),
        { role: "assistant", text: "The journal says why. ".repeat(lines * 4) },
      ]);
      await settle(page);
      expect(await pastBottom(body, last)).toBeLessThanOrEqual(0);
    }
  });

  test("#3489: a scroll up of a pixel or more stops a thread following its reply, however near the end", async ({
    page,
  }) => {
    const { thread, body } = await openLongThread(page);
    let lines = 4;
    const grow = async () => {
      lines += 4;
      await setReplies(page, [
        ...LONG_THREAD.slice(0, -1),
        { role: "assistant", text: "The journal says why. ".repeat(lines * 4) },
      ]);
      await settle(page);
    };
    for (const px of [1, 12, 48, 97]) {
      await toThreadEnd(page, body);
      const top = await body.evaluate((el, px) => {
        el.scrollTop -= px;
        return el.scrollTop;
      }, px);
      await settle(page);
      await grow();
      expect(await body.evaluate((el) => el.scrollTop), `scrolled up ${px} px`).toBe(top);
    }
    // Back at the end, the thread follows its reply again, and rounding there is not the reader's.
    await toThreadEnd(page, body);
    await body.evaluate((el) => (el.scrollTop -= 0.4));
    await settle(page);
    await grow();
    expect(await pastBottom(body, thread.getByTestId("thread-message").last())).toBeLessThanOrEqual(
      0,
    );
  });

  test("#3403: scrolled up in a thread, a reply added below and words changing above keep the reader's place", async ({
    page,
  }) => {
    const { thread } = await openLongThread(page);
    const read = thread.getByTestId("thread-message").nth(6);
    await read.evaluate((el) => {
      const box = el.closest(".thread-body")!;
      box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 40;
    });
    await settle(page);
    const before = await topOf(read);
    await setReplies(page, [...LONG_THREAD, { role: "assistant", text: "One more thing." }]);
    await expect(thread.getByTestId("thread-count")).toHaveText("14 replies");
    await settle(page);
    expect(Math.abs((await topOf(read)) - before)).toBeLessThanOrEqual(1);
    await setReplies(page, [
      LONG_THREAD[0]!,
      { role: "assistant", text: "Longer now. ".repeat(60) },
      ...LONG_THREAD.slice(2),
      { role: "assistant", text: "One more thing." },
    ]);
    await expect(thread.getByTestId("thread-message").nth(3)).toContainText("Longer now.");
    await settle(page);
    expect(Math.abs((await topOf(read)) - before)).toBeLessThanOrEqual(1);
  });

  test("#3403: wheeling past a thread's top and bottom leaves the chat under it where it was, and so does closing it", async ({
    page,
  }) => {
    const { thread, body } = await openLongThread(page);
    const transcript = page.getByTestId("transcript");
    // The chat partway, so it could move either way.
    await transcript.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
    await settle(page);
    const chatAt = () => transcript.evaluate((el) => el.scrollTop);
    const before = await chatAt();
    await body.hover();
    await page.mouse.wheel(0, -2000);
    await settle(page);
    await page.mouse.wheel(0, -600);
    await settle(page);
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
    expect(await chatAt()).toBe(before);
    await page.mouse.wheel(0, 4000);
    await settle(page);
    await page.mouse.wheel(0, 600);
    await settle(page);
    expect(
      await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    ).toBeLessThanOrEqual(1);
    expect(await chatAt()).toBe(before);
    await thread.getByRole("button", { name: "Close the thread" }).click();
    await expect(thread).toHaveCount(0);
    await settle(page);
    expect(await chatAt()).toBe(before);
  });
});

test.describe("message actions on a phone", () => {
  test.use(contextFor(PHONE, "light"));

  test("F-066: a second finger on a message is no touch and hold: nothing opens once the fingers lift", async ({
    page,
  }) => {
    await open(page);
    const turn = answer(page);
    await turn.scrollIntoViewIfNeeded();
    const bubble = turn.locator(".msg > .bubble").last();
    const box = (await bubble.boundingBox())!;
    const actions = turn.getByTestId("message-actions");
    const at = { clientX: box.x + 30, clientY: box.y + 20 };
    await bubble.dispatchEvent("pointerdown", {
      pointerType: "touch",
      pointerId: 1,
      isPrimary: true,
      ...at,
    });
    await bubble.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 2, ...at });
    await bubble.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 2, ...at });
    await bubble.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 1, ...at });
    await page.waitForTimeout(900);
    await expect(actions).not.toHaveAttribute("data-open", "true");
  });

  test("F-066: touch and hold shows a message's actions though the finger drifts a few px", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const finger = await fingerOn(turn);
    for (const dx of [3, 0, 3, 1]) await finger.move(dx, 2);
    await page.clock.runFor(600);
    await expect(turn.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
    await finger.lift();
  });

  test("F-066: a finger that moves 30 px is a scroll, not a touch and hold: nothing opens", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const finger = await fingerOn(turn);
    for (const dy of [10, 20, 30]) await finger.move(0, -dy);
    await page.clock.runFor(600);
    await finger.lift();
    await expect(turn.getByTestId("message-actions")).not.toHaveAttribute("data-open", "true");
  });

  test("F-066: a finger held on a message keeps its text from being selected until it lifts", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const text = turn.locator(".msg > .bubble").last();
    const finger = await fingerOn(turn);
    await expect(text).toHaveCSS("user-select", "none");
    await page.clock.runFor(600);
    await expect(turn.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
    // Still, once the actions show, though the finger drifts past the slop: the system's own long
    // press can come a little later.
    await finger.move(11, 0);
    await expect(text).toHaveCSS("user-select", "none");
    await expect(turn.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
    await finger.lift();
    await expect(text).toHaveCSS("user-select", "auto");
  });

  test("F-066: a finger that moves 11 px before the long press ends its wait: nothing opens", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const text = turn.locator(".msg > .bubble").last();
    const finger = await fingerOn(turn);
    await finger.move(0, 11);
    await page.clock.runFor(600);
    // The browser has not taken the finger, so this slop is what ended the wait.
    await expect(text).toHaveCSS("user-select", "none");
    await expect(turn.getByTestId("message-actions")).not.toHaveAttribute("data-open", "true");
    await finger.lift();
    await expect(text).toHaveCSS("user-select", "auto");
  });

  test("F-066: a second finger down anywhere is no touch and hold, nor the start of one, while both stay down", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const finger = await touchScreen(page);
    const first = await finger(turn);
    // On another message: outside the first one, and a hold of its own if a second finger could start one.
    const second = await finger(
      page.getByTestId("transcript-turn").filter({ hasText: "Keep an eye on it" }),
    );
    await page.clock.runFor(600);
    await expect(turn.locator(".msg > .bubble").last()).toHaveCSS("user-select", "none");
    await expect(page.locator('[data-testid="message-actions"][data-open="true"]')).toHaveCount(0);
    await second.lift();
    // The first finger is still down, and still keeps its message's text unselectable.
    await expect(turn.locator(".msg > .bubble").last()).toHaveCSS("user-select", "none");
    await first.lift();
    await expect(turn.locator(".msg > .bubble").last()).toHaveCSS("user-select", "auto");
  });

  test("F-066: a mouse moving over a held message leaves the touch and hold to the finger", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    const finger = await fingerOn(turn);
    await page.mouse.move(box.x + 120, box.y + 40);
    await page.mouse.move(box.x + 160, box.y + 60);
    await page.clock.runFor(600);
    await expect(turn.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
    await finger.lift();
  });

  test("F-066: when the text under a held finger goes, the hold ends with it: nothing opens, and the text is selectable", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    // By its id, since the text that finds it goes.
    const id = await turn.getByTestId("message").last().getAttribute("data-message");
    const message = page.locator(`[data-testid="message"][data-message="${id}"]`);
    const text = message.locator(".msg > .bubble");
    const finger = await fingerOn(turn);
    // A move: from there the browser holds the finger to the text it went down on.
    await finger.move(1, 1);
    await text
      .locator("p")
      .first()
      .evaluate((el) => el.remove());
    // The browser lets go of the finger before its next event.
    await finger.move(2, 1);
    await page.clock.runFor(600);
    await expect(text).toHaveCSS("user-select", "auto");
    await expect(message.getByTestId("message-actions")).not.toHaveAttribute("data-open", "true");
    await finger.lift();
  });

  test("F-066: the transcript scrolling under a held finger ends its wait: nothing opens", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const text = turn.locator(".msg > .bubble").last();
    const finger = await fingerOn(turn);
    // Away and back: the message is where it started by the time the long press would open. Down
    // first: below the header, the message can sit at the transcript's top, with no room above.
    for (const dy of [40, -40])
      await page.getByTestId("transcript").evaluate(
        (el, by) =>
          new Promise((scrolled) => {
            el.addEventListener("scroll", scrolled, { once: true });
            el.scrollTop += by;
          }),
        dy,
      );
    await page.clock.runFor(600);
    await expect(text).toHaveCSS("user-select", "none");
    await expect(turn.getByTestId("message-actions")).not.toHaveAttribute("data-open", "true");
    await finger.lift();
  });

  test("F-066: the browser's own long press on a held message opens its actions, and not the browser's menu", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const finger = await fingerOn(turn);
    // As Chromium sends it, before this long press is due: the page's timers stay stopped.
    const shut = await turn
      .locator(".msg > .bubble")
      .last()
      .evaluate(
        (el) =>
          !el.dispatchEvent(
            new PointerEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              pointerType: "touch",
            }),
          ),
      );
    expect(shut).toBe(true);
    await expect(turn.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
    await finger.lift();
  });

  test("F-066: a right-click on a held message is the mouse's own: it opens nothing and keeps the browser's menu", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    // Seen after the page's own handlers: a prevented menu is one the browser does not show.
    await page.evaluate(() =>
      window.addEventListener("contextmenu", (event) => {
        (window as unknown as { menuShut: boolean }).menuShut = event.defaultPrevented;
      }),
    );
    const finger = await fingerOn(turn);
    await page.mouse.click(box.x + 120, box.y + 20, { button: "right" });
    expect(await page.evaluate(() => (window as unknown as { menuShut: boolean }).menuShut)).toBe(
      false,
    );
    await expect(turn.getByTestId("message-actions")).not.toHaveAttribute("data-open", "true");
    await finger.lift();
  });

  test("F-066: on a touch screen, a mouse over a message shows its actions, and a touch hides them", async ({
    page,
  }) => {
    await open(page);
    const turn = answer(page);
    await turn.scrollIntoViewIfNeeded();
    const actions = turn.getByTestId("message-actions");
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    // This screen reports no hover, as Chromium can for a touch screen in tablet mode with a mouse.
    expect(await page.evaluate(() => matchMedia("(any-hover: hover)").matches)).toBe(false);
    await page.mouse.move(box.x + 30, box.y + 20);
    await expect.poll(() => shown(actions)).toBe(true);
    await page.touchscreen.tap(box.x + 30, box.y + 20);
    // pointer-events changes at once, where the opacity fades.
    await expect(actions).toHaveCSS("pointer-events", "none");
    // The mouse moving on over the same message shows them again, without leaving it first.
    await page.mouse.move(box.x + 40, box.y + 24);
    await expect.poll(() => shown(actions)).toBe(true);
  });

  test("F-066: a finger lifting from a message leaves its actions to a mouse still over it", async ({
    page,
  }) => {
    const turn = await holdReady(page);
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    const finger = await fingerOn(turn);
    // The mouse comes onto the message while the finger is down; the finger lifts before the hold.
    await page.mouse.move(box.x + 120, box.y + 40);
    await page.mouse.move(box.x + 160, box.y + 60);
    await finger.lift();
    // pointer-events changes at once, where the opacity fades.
    await expect(turn.getByTestId("message-actions")).toHaveCSS("pointer-events", "auto");
  });

  test("F-066: a mouse still over a message once a touch and hold on it ends has its actions where a mouse has them", async ({
    page,
  }) => {
    await open(page);
    // Your message before Otto's progress bubble, which has no room beside it on a phone, its top
    // 10 px under the header: a mouse's actions lie above it, and a finger's below it.
    const message = page.locator('[data-message="row-3"]');
    const bubble = message.locator(".msg > .bubble");
    const header = (await page.locator(".conversation-header").boundingBox())!;
    await topAt(bubble, header.y + header.height + 10);
    await settle(page);
    const actions = message.getByTestId("message-actions");
    const box = (await bubble.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 20);
    await expect.poll(() => shown(actions)).toBe(true);
    const mouses = (await actions.boundingBox())!;
    await holdOn(message);
    await expect.poll(async () => (await actions.boundingBox())!.y).toBeGreaterThan(mouses.y);
    // The mouse moves on within the message, and a finger taps elsewhere.
    await page.mouse.move(box.x + 40, box.y + 24);
    await page.locator(".conversation-header").dispatchEvent("pointerdown", {
      pointerType: "touch",
      isPrimary: true,
    });
    await expect(actions).not.toHaveAttribute("data-open", "true");
    await expect.poll(() => shown(actions)).toBe(true);
    await expect.poll(() => actions.boundingBox()).toEqual(mouses);
  });

  test("F-066: a tap on a message leaves its actions hidden", async ({ page }) => {
    await open(page);
    const turn = answer(page);
    await turn.scrollIntoViewIfNeeded();
    const box = (await turn.locator(".msg > .bubble").last().boundingBox())!;
    await page.touchscreen.tap(box.x + 30, box.y + 20);
    // The tap leaves :hover on the message, as iOS does, until the next tap elsewhere.
    await expect.poll(() => turn.evaluate((el) => el.matches(":hover"))).toBe(true);
    // pointer-events changes at once, where the opacity fades.
    await expect(turn.getByTestId("message-actions")).toHaveCSS("pointer-events", "none");
  });
});

/** Scroll a message up from the transcript's foot until what is under it shows too. */
const showBelow = async (message: Locator) => {
  await message.evaluate((unit) => {
    const transcript = unit.closest(".transcript")!;
    transcript.scrollTop +=
      unit.getBoundingClientRect().bottom + 120 - transcript.getBoundingClientRect().bottom;
  });
  await settle(message.page());
};

/**
 * What a shown bar lies over: another message's bubble, a line of its own message's words, or,
 * at its centre, something else that takes the pointer there.
 */
const barCovers = (message: Locator) =>
  message.evaluate((unit) => {
    const bar = unit.querySelector(".msg-actions")!.getBoundingClientRect();
    const over = (box: DOMRect) =>
      box.width > 0 &&
      box.right > bar.left &&
      box.left < bar.right &&
      box.bottom > bar.top &&
      box.top < bar.bottom;
    const covered: string[] = [];
    for (const bubble of unit.closest(".transcript")!.querySelectorAll(".msg > .bubble")) {
      if (unit.contains(bubble)) {
        const walk = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let text = walk.nextNode(); text; text = walk.nextNode()) {
          range.selectNodeContents(text);
          if ([...range.getClientRects()].some(over)) covered.push(`own: ${text.textContent}`);
        }
      } else if (over(bubble.getBoundingClientRect()))
        covered.push(`other: ${bubble.textContent?.slice(0, 40)}`);
    }
    for (const file of unit.querySelectorAll(".bot-files"))
      if (over(file.getBoundingClientRect())) covered.push("attached file");
    const hit = document.elementFromPoint((bar.left + bar.right) / 2, (bar.top + bar.bottom) / 2);
    if (!hit?.closest(".msg-actions")) covered.push(`centre: ${hit?.className}`);
    return covered;
  });

test.describe("scrolling with the pointer over a reply", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1100")!,
      "dark",
    ),
  );

  test("#6656: a tall reply's actions move below it when scrolling makes room", async ({
    page,
  }) => {
    await open(page, "message-actions", "dark");
    const message = page
      .getByTestId("message")
      .filter({ hasText: "Done. The disk is now at 61%." });
    const bubble = message.locator(".msg > .bubble").last();
    const actions = message.getByTestId("message-actions");
    // Leave too little room for the bar under the table.
    await bubble.evaluate((el) => {
      const chat = el.closest(".transcript")!;
      chat.scrollTop +=
        el.getBoundingClientRect().bottom + 32 - chat.getBoundingClientRect().bottom;
    });
    await settle(page);
    const box = (await bubble.boundingBox())!;
    await page.mouse.move(box.x + 24, box.y + 64);
    await expect.poll(() => shown(actions)).toBe(true);
    expect((await actions.boundingBox())!.y).toBeLessThan(box.y + box.height / 2);

    // The same reply stays under the mouse. No second hover should be needed.
    await page.mouse.wheel(0, 96);
    await expect
      .poll(async () => {
        const reply = (await bubble.boundingBox())!;
        return (await actions.boundingBox())!.y - (reply.y + reply.height);
      })
      .toBeGreaterThan(0);
    expect(await shown(actions)).toBe(true);
    expect(await barCovers(message)).toEqual([]);
    await expect(actions).toHaveScreenshot("messages-scrolled-actions-dark-1100.png");
  });
});

for (const size of [WIDE, SIZES.find((each) => each.name === "1100")!, PHONE]) {
  test.describe(`bot message actions at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-066: holding or hovering a reply ending in a study page leaves its controls clickable", async ({
      page,
    }) => {
      await open(page, "page-study", "dark");
      const sheet = page.getByTestId("interactive-page");
      const message = page.getByTestId("message").filter({ has: sheet });
      await expect(sheet.frameLocator("iframe").getByRole("heading")).toBeVisible();
      await settle(page);
      await holdOn(message);
      expect(await barCovers(message)).toEqual([]);
      await page.getByTestId("transcript").dispatchEvent("pointerdown", { pointerType: "touch" });
      await expect(message.getByTestId("message-actions")).not.toHaveAttribute("data-open", "true");
      await message.locator(".msg > .bubble").hover();
      await expect.poll(() => shown(message.getByTestId("message-actions"))).toBe(true);
      expect(await barCovers(message)).toEqual([]);
      await sheet.getByRole("button", { name: "Expand page" }).click();
      await expect(sheet.locator("dialog:modal")).toBeVisible();
    });

    test(`F-066: at ${size.name}, a bot message's actions never cover its words, and with no room beside a reply's end sit below it or beside its first line`, async ({
      page,
    }) => {
      await open(page, "message-actions", "dark");
      const bots = page
        .getByTestId("message")
        .filter({ has: page.locator('[data-role="assistant"]') });
      for (const message of await bots.all()) {
        await showBelow(message);
        const bubble = message.locator(".msg > .bubble").last();
        await bubble.hover({ position: { x: 8, y: 8 } });
        await expect.poll(() => shown(message.getByTestId("message-actions"))).toBe(true);
        expect((await barCovers(message)).filter((each) => !each.startsWith("centre"))).toEqual([]);
      }
      // "Done." ends in a table that fills the column, and "Nothing alarming" in a line that does.
      for (const words of ["Done. The disk is now at 61%.", "Nothing alarming that I can see"]) {
        const message = bots.filter({ hasText: words });
        await showBelow(message);
        // Hover near the foot in the view we just made. Aiming at the top of a tall
        // reply lets the browser scroll the very action line under test off screen.
        const target = (await message.locator(".msg > .bubble").last().boundingBox())!;
        await page.mouse.move(target.x + 24, target.y + target.height - 8);
        await expect.poll(() => shown(message.getByTestId("message-actions"))).toBe(true);
        if (words.startsWith("Done") && size.name !== "1100")
          await expect(page).toHaveScreenshot(`messages-reply-actions-dark-${size.name}.png`);
        expect(await barCovers(message)).toEqual([]);
        const bar = (await message.getByTestId("message-actions").boundingBox())!;
        const reply = (await message.locator(".msg > .bubble").last().boundingBox())!;
        // No run line follows a reply now (#3888). At phone width the next message sits right under
        // "Done.", and a tall reply doesn't move it down (#3123): the bar sits beside the reply's
        // short first line. Elsewhere it sits under the reply.
        if (size === PHONE && words.startsWith("Done")) {
          expect(bar.y).toBeGreaterThanOrEqual(reply.y - 1);
          expect(bar.y + bar.height).toBeLessThan(reply.y + reply.height / 2);
        } else expect(bar.y).toBeGreaterThan(reply.y + reply.height);
        expect(bar.x + bar.width).toBeLessThanOrEqual(reply.x + reply.width + 1);
        expect(bar.x).toBeGreaterThan(reply.x + reply.width / 2);
        // The mouse moving straight down from the reply to the bar keeps it shown.
        const x = bar.x + bar.width / 2;
        await page.mouse.move(x, reply.y + reply.height - 4);
        await page.mouse.move(x, bar.y + bar.height / 2, { steps: 12 });
        expect(await shown(message.getByTestId("message-actions"))).toBe(true);
      }
    });

    test(`#3123: at ${size.name}, a bot message's actions keep off the next message, which moves down only under a short reply with no room for them`, async ({
      page,
    }) => {
      await open(page, "message-actions", "dark");
      const bots = page
        .getByTestId("message")
        .filter({ has: page.locator('[data-role="assistant"]') });
      // The next message's bubble, and how far below this message's top it starts, which a
      // scroll leaves as it is.
      const nextOf = (message: Locator) =>
        message.evaluate((unit) => {
          const all = [...unit.closest(".transcript")!.querySelectorAll(".msg-unit")];
          const box = all[all.indexOf(unit) + 1]!.querySelector(".msg > .bubble")!;
          const { top, bottom, left, right } = box.getBoundingClientRect();
          return { top, bottom, left, right, gap: top - unit.getBoundingClientRect().top };
        });
      const moved: string[] = [];
      for (const message of (await bots.all()).slice(0, -1)) {
        await showBelow(message);
        const before = await nextOf(message);
        const bubble = message.locator(".msg > .bubble").last();
        // Near its foot, under the header, and not with hover(), which can scroll the transcript.
        const box = (await bubble.boundingBox())!;
        await page.mouse.move(box.x + 24, box.y + box.height - 8);
        await expect.poll(() => shown(message.getByTestId("message-actions"))).toBe(true);
        const bar = (await message.getByTestId("message-actions").boundingBox())!;
        const next = await nextOf(message);
        expect(
          bar.y + bar.height <= next.top + 0.5 ||
            bar.y >= next.bottom ||
            bar.x + bar.width <= next.left ||
            bar.x >= next.right,
        ).toBe(true);
        expect((await barCovers(message)).filter((each) => !each.startsWith("centre"))).toEqual([]);
        // On the message or flush with it, where the mouse reaches it without leaving the message.
        const unit = (await message.boundingBox())!;
        expect(bar.y).toBeLessThanOrEqual(unit.y + unit.height + 0.5);
        expect(bar.y + bar.height).toBeGreaterThanOrEqual(unit.y);
        if (next.gap !== before.gap) {
          moved.push((await bubble.textContent())!);
          // Only as far as the bar needs, and back once it hides.
          expect(next.gap - before.gap).toBeLessThanOrEqual(bar.height);
          await page.mouse.move(1, 1);
          await expect.poll(async () => (await nextOf(message)).gap).toBe(before.gap);
        }
      }
      expect(moved).toEqual(size.phone ? ["I'll write that down so I don't forget."] : []);
      // A finger's bar, under the same short reply, keeps off the next message too.
      const message = progress(page);
      await showBelow(message);
      await holdOn(message);
      await expect.poll(() => shown(message.getByTestId("message-actions"))).toBe(true);
      const bar = (await message.getByTestId("message-actions").boundingBox())!;
      const next = await nextOf(message);
      expect(bar.y + bar.height).toBeLessThanOrEqual(next.top + 0.5);
      expect(await barCovers(message)).toEqual([]);
    });
  });
}

for (const width of [320, 390]) {
  test.describe(`touch areas on a ${width}px phone`, () => {
    test.use(contextFor({ ...PHONE, width }, "light"));
    const longText = Array.from({ length: 24 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
    // After a message held at the foot: room to scroll by, short of the screen back where Jump to
    // latest shows with nothing new (F-752).
    const footText = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}.`).join("\n\n");

    test("F-066: touch and hold on a message shows its actions, each with a 44 px hit area of its own", async ({
      page,
    }) => {
      await open(page);
      const turn = answer(page);
      await turn.scrollIntoViewIfNeeded();
      const bubble = turn.locator(".msg > .bubble").last();
      const box = (await bubble.boundingBox())!;
      const actions = turn.getByTestId("message-actions");
      const x = box.x + 30;
      const y = box.y + 20;
      await page.touchscreen.tap(x, y);
      expect(await shown(actions)).toBe(false);
      // Held: a pointer down that lasts past the long press.
      await bubble.dispatchEvent("pointerdown", {
        pointerType: "touch",
        isPrimary: true,
        clientX: x,
        clientY: y,
      });
      await expect(actions).toHaveAttribute("data-open", "true", { timeout: 3000 });
      await bubble.dispatchEvent("pointerup", { pointerType: "touch", clientX: x, clientY: y });
      await expect.poll(() => shown(actions)).toBe(true);
      const buttons = actions.getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      // Within the screen.
      const bar = (await actions.boundingBox())!;
      expect(bar.x).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width).toBeLessThanOrEqual(width);
    });

    test("#1123: a tap at the edge of Reply beside More opens the held message's thread", async ({
      page,
    }) => {
      await open(page);
      const turn = answer(page);
      await turn.scrollIntoViewIfNeeded();
      await holdOn(turn);
      const reply = turn.getByRole("button", { name: "Reply in a thread" });
      const area = await touchSquare(reply);
      await page.touchscreen.tap(area.right - 2, (area.top + area.bottom) / 2);
      await expect(page.getByTestId("thread-message").first()).toContainText(
        "Nothing alarming that I can see from here.",
      );
    });

    test("#1123: a held reply's quote still opens the original message's thread", async ({
      page,
    }) => {
      await open(page);
      const quote = page.getByTestId("reply-quote");
      const turn = page.getByTestId("transcript-turn").filter({ has: quote });
      await turn.scrollIntoViewIfNeeded();
      const before = await unreached(quote);
      const points = await ownedLinkPoints(quote);
      expect(points).toHaveLength(9);
      await holdOn(turn);
      expect(await lostLinkPoints(quote, points)).toEqual([]);
      expect(await unreached(quote)).toEqual(before);
      await quote.tap();
      await expect(page.getByTestId("thread-message").first()).toContainText(
        "Nothing alarming that I can see from here.",
      );
    });

    test("F-283: reaction pills that wrap onto a second row each keep a 44 px hit area of their own", async ({
      page,
    }) => {
      await open(page);
      // Otto's report takes six reactions with three-digit counts: more than one row holds.
      await react(page, {
        "row-9": ["👍", "❤️", "😂", "🎉", "👀", "🙏"].map((emoji, i) => ({
          emoji,
          count: 120 + i,
          mine: i === 0,
        })),
      });
      await pillsReach(page, "row-9", 6);
      const rows = await page
        .locator('[data-message="row-9"]')
        .getByTestId("reaction")
        .evaluateAll((all) => new Set(all.map((each) => each.getBoundingClientRect().top)).size);
      expect(rows).toBe(2);
    });

    test("F-283: a reaction pill keeps its 44 px hit area over the replies link under it", async ({
      page,
    }) => {
      await open(page);
      // Otto's first answer has a reply, so its replies link is under the reaction it takes here.
      await react(page, { "row-2": [{ emoji: "👀", count: 1, mine: false }] });
      await pillsReach(page, "row-2", 1);
    });

    test("F-283: narrow reaction pills side by side each keep a 44 px hit area of their own", async ({
      page,
    }) => {
      await open(page);
      // Glyphs narrower than an emoji, with one reaction each: drawn, their pills are under 44 px.
      await react(page, {
        "row-9": ["☹", "☺"].map((emoji) => ({ emoji, count: 1, mine: false })),
      });
      await pillsReach(page, "row-9", 2);
    });

    test("F-066: a held message just under the header, with no room beside it or above it, shows its actions where each button keeps its 44 px hit area", async ({
      page,
    }) => {
      await open(page);
      const message = progress(page);
      const bubble = message.locator(".msg > .bubble");
      // Its top 10 px under the header: above it, the bar would lie under the header.
      const header = (await page.locator(".conversation-header").boundingBox())!;
      await bubble.evaluate(
        (el, top) => {
          el.closest(".transcript")!.scrollTop += el.getBoundingClientRect().top - top;
        },
        header.y + header.height + 10,
      );
      await settle(page);
      await holdOn(message);
      const actions = message.getByTestId("message-actions");
      await expect.poll(() => shown(actions)).toBe(true);
      const buttons = actions.getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
    });

    test("F-066: when write access comes back while a held message's actions show, the wider bar moves so each button keeps its 44 px hit area", async ({
      page,
    }) => {
      await open(page, "message-actions-read");
      const message = progress(page);
      await message.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page);
      await holdOn(message);
      const actions = message.getByTestId("message-actions");
      await expect(actions.getByRole("button")).toHaveCount(1);
      await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
          }
        ).clawtrateFixture;
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, canOperate: true },
        }));
      });
      const buttons = actions.getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all())
        await expect.poll(() => unreached(button)).toEqual([]);
    });

    for (const role of ["user", "assistant"] as const) {
      const whose = role === "user" ? "of yours" : "of Otto's";
      /** A short message, with room beside it, and a long one after it to scroll by. */
      const shortThenLong = (page: Page) =>
        addMessages(page, [
          { id: "row-short", role, text: "Done." },
          {
            id: "row-long",
            role: role === "user" ? "assistant" : "user",
            text: footText,
          },
        ]);

      test(`F-066: a short held message ${whose} at the transcript's foot keeps its actions beside it and on screen, each button with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page);
        await shortThenLong(page);
        const message = page.locator('[data-message="row-short"]');
        const bubble = message.locator(".msg > .bubble");
        // Its top 30 px above the transcript's foot: beside its top, the bar would reach past it.
        const view = (await page.getByTestId("transcript").boundingBox())!;
        await topAt(bubble, view.y + view.height - 30);
        await settle(page);
        await expect(page.getByTestId("jump-latest")).toHaveCount(0);
        await holdOn(message);
        const actions = message.getByTestId("message-actions");
        const buttons = actions.getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        // Beside the bubble, where there is room for it: moved up, not across.
        const bar = (await actions.boundingBox())!;
        const box = (await bubble.boundingBox())!;
        if (role === "user") expect(bar.x + bar.width).toBeLessThanOrEqual(box.x);
        else expect(bar.x).toBeGreaterThanOrEqual(await wordsEnd(bubble));
      });

      test(`F-066: when a reply comes while a short held message ${whose} at the transcript's foot shows its actions, they move off Jump to latest, each button with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page);
        await shortThenLong(page);
        const message = page.locator('[data-message="row-short"]');
        const view = (await page.getByTestId("transcript").boundingBox())!;
        await topAt(message.locator(".msg > .bubble"), view.y + view.height - 30);
        await settle(page);
        const jump = page.getByTestId("jump-latest");
        await expect(jump).toHaveCount(0);
        await holdOn(message);
        const actions = message.getByTestId("message-actions");
        const buttons = actions.getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        // Otto's reply, while they show: far from the end, the transcript keeps its place, and
        // Jump to latest shows over its foot.
        await addMessages(page, [{ id: "row-late", role: "assistant", text: "One more thing." }]);
        await expect(jump).toBeVisible();
        await expect(actions).toHaveAttribute("data-open", "true");
        for (const button of await buttons.all())
          await expect.poll(() => unreached(button)).toEqual([]);
      });

      test(`F-066: at a 2× pinch zoom, a held message ${whose} shows its actions within what the screen shows, each button with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page);
        // Your message before Otto's progress bubble, or that bubble: on a phone, neither has room
        // beside it.
        const row = role === "user" ? "row-3" : "row-4-1";
        const message = page.locator(`[data-message="${row}"]`);
        const bubble = message.locator(".msg > .bubble");
        await topAt(bubble, 200);
        await settle(page);
        // A quarter of the page shows: its top, on the bubble's side.
        await pinchZoom(page, role === "user" ? "right" : "left");
        const shows = await onScreen(page);
        // Held 30 px in from the bubble's shown side, where a finger reaches it.
        const box = await bubble.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
        const x = role === "user" ? box.width - 30 : 30;
        expect(box.left + x).toBeGreaterThan(shows.left);
        expect(box.left + x).toBeLessThan(shows.right);
        await holdOn(message, bubble, { x, y: 20 });
        const buttons = message.getByTestId("message-actions").getByRole("button");
        await expect(buttons).toHaveCount(3);
        expect(await outOfReach(page, buttons)).toEqual([]);
      });

      test(`F-066: when the screen is zoomed 2× and then panned while a held message ${whose} shows its actions, they move within what shows, each button with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page);
        const row = role === "user" ? "row-3" : "row-4-1";
        const message = page.locator(`[data-message="${row}"]`);
        const bubble = message.locator(".msg > .bubble");
        await topAt(bubble, 200);
        await settle(page);
        await holdOn(message);
        const actions = message.getByTestId("message-actions");
        const buttons = actions.getByRole("button");
        await expect(buttons).toHaveCount(3);
        expect(await outOfReach(page, buttons)).toEqual([]);
        // Zoomed in on the bubble's side, then panned to the page's other half, where part of the
        // bubble still shows.
        await pinchZoom(page, role === "user" ? "right" : "left");
        await expect.poll(() => outOfReach(page, buttons)).toEqual([]);
        await panTo(page, role === "user" ? "left" : "right");
        await expect
          .poll(() => page.evaluate(() => window.visualViewport!.offsetLeft))
          .toBe(role === "user" ? 0 : width / 2);
        await expect.poll(() => outOfReach(page, buttons)).toEqual([]);
        await expect(actions).toHaveAttribute("data-open", "true");
      });

      test(`F-066 F-283: a held message ${whose} just under the header keeps its actions off its four reaction pills, each button and pill with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page);
        // Your message before Otto's progress bubble, or that bubble: on a phone, neither has room
        // beside it.
        const row = role === "user" ? "row-3" : "row-4-1";
        await react(page, { [row]: FOUR });
        const message = page.locator(`[data-message="${row}"]`);
        const pills = message.getByTestId("reaction");
        await expect(pills).toHaveCount(4);
        // Let the new reactions finish moving the transcript before positioning it by hand.
        await paintedFinal(page);
        const header = (await page.locator(".conversation-header").boundingBox())!;
        await topAt(message.locator(".msg > .bubble"), header.y + header.height + 10);
        await settle(page);
        for (const pill of await pills.all()) expect(await unreached(pill)).toEqual([]);
        await holdOn(message);
        const buttons = message.getByTestId("message-actions").getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        for (const pill of await pills.all()) expect(await unreached(pill)).toEqual([]);
      });

      test(`F-066 F-283: a held message ${whose} between links keeps both links, four reactions and its actions tappable`, async ({
        page,
      }) => {
        await open(page);
        await addMessages(page, [
          {
            id: "row-held",
            role,
            text: "[The whole first line is this link](https://example.com/one)\n\nPlain words held below it.",
          },
          {
            id: "row-next",
            role,
            text: "[A link right after the pills](https://example.com/two) and more.",
          },
          {
            id: "row-long",
            role: role === "user" ? "assistant" : "user",
            text: longText,
          },
        ]);
        await react(page, { "row-held": FOUR });
        const message = page.locator('[data-message="row-held"]');
        const header = (await page.locator(".conversation-header").boundingBox())!;
        await topAt(message.locator(".msg > .bubble"), header.y + header.height + 10);
        await settle(page);

        const links = [
          message.locator(".bubble").getByRole("link"),
          page.locator('[data-message="row-next"] .bubble').getByRole("link"),
        ];
        const points = await Promise.all(links.map(ownedLinkPoints));
        for (const owned of points) expect(owned.length).toBeGreaterThan(0);
        const pills = message.getByTestId("reaction");
        await expect(pills).toHaveCount(4);
        for (const pill of await pills.all()) expect(await unreached(pill)).toEqual([]);

        await holdOn(message, message.getByText("Plain words held below it."), { x: 30, y: 4 });
        for (const [index, link] of links.entries())
          expect(await lostLinkPoints(link, points[index]!)).toEqual([]);
        for (const pill of await pills.all()) expect(await unreached(pill)).toEqual([]);
        const buttons = message.getByTestId("message-actions").getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      });

      test(`F-066: a short held message ${whose} just under the status strip keeps its actions where the transcript shows, off Retry, each button and Retry with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page, "message-actions&gateway=on");
        await shortThenLong(page);
        await loseConnection(page);
        const strip = page.getByTestId("status-strip");
        const retry = strip.getByRole("button", { name: "Retry now" });
        await expect(retry).toBeVisible();
        const message = page.locator('[data-message="row-short"]');
        // Its top 6 px under the strip: clear of what the strip draws, not of what Retry takes.
        const drawn = (await strip.boundingBox())!;
        await topAt(message.locator(".msg > .bubble"), drawn.y + drawn.height + 6);
        await settle(page);
        await expect(page.getByTestId("jump-latest")).toHaveCount(0);
        expect(await unreached(retry)).toEqual([]);
        await holdOn(message);
        const buttons = message.getByTestId("message-actions").getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        expect(await unreached(retry)).toEqual([]);
        // And where they show: past the fade the transcript's mask draws under the strip.
        const shown = await fadeEnd(page);
        for (const button of await buttons.all()) {
          const box = (await button.boundingBox())!;
          expect(box.y + box.height / 2 - 22).toBeGreaterThanOrEqual(shown);
        }
      });

      test(`F-066: when the connection drops while a short held message ${whose} just under the header shows its actions, they move past the status strip's fade and off Retry, each button and Retry with its 44 px hit area`, async ({
        page,
      }) => {
        await open(page, "message-actions&gateway=on");
        await shortThenLong(page);
        const message = page.locator('[data-message="row-short"]');
        const header = (await page.locator(".conversation-header").boundingBox())!;
        await topAt(message.locator(".msg > .bubble"), header.y + header.height + 10);
        await settle(page);
        const strip = page.getByTestId("status-strip");
        await expect(strip).toHaveCount(0);
        await holdOn(message);
        const actions = message.getByTestId("message-actions");
        const buttons = actions.getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        const before = await fadeEnd(page);
        // The drop, while they show: the strip comes over the top of the transcript, whose mask
        // fades further down while its box keeps its size.
        await loseConnection(page);
        const retry = strip.getByRole("button", { name: "Retry now" });
        await expect(retry).toBeVisible();
        const shown = await fadeEnd(page);
        expect(shown).toBeGreaterThan(before);
        await expect(actions).toHaveAttribute("data-open", "true");
        for (const button of await buttons.all()) {
          await expect
            .poll(async () => (await touchSquare(button)).top)
            .toBeGreaterThanOrEqual(shown);
          expect(await unreached(button)).toEqual([]);
        }
        expect(await unreached(retry)).toEqual([]);
      });
    }

    test("F-066 F-283: when four reactions come to a held message of yours just under the header, its actions move off them, each button and pill with its 44 px hit area", async ({
      page,
    }) => {
      await open(page);
      // Your message before Otto's progress bubble: on a phone it has no room beside it, and under
      // the header none above it, so its actions show below it, where its reactions are to come.
      const message = page.locator('[data-message="row-3"]');
      const bubble = message.locator(".msg > .bubble");
      await expect(message.getByTestId("reactions")).toHaveCount(0);
      const header = (await page.locator(".conversation-header").boundingBox())!;
      await topAt(bubble, header.y + header.height + 10);
      await settle(page);
      await holdOn(message);
      const actions = message.getByTestId("message-actions");
      await expect.poll(() => shown(actions)).toBe(true);
      const box = (await bubble.boundingBox())!;
      expect((await actions.boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
      // The gateway's next event, while the actions show.
      await react(page, { "row-3": FOUR });
      const pills = message.getByTestId("reaction");
      await expect(pills).toHaveCount(4);
      for (const pill of await pills.all()) await expect.poll(() => unreached(pill)).toEqual([]);
      await expect(actions).toHaveAttribute("data-open", "true");
      const buttons = actions.getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      for (const pill of await pills.all()) expect(await unreached(pill)).toEqual([]);
    });

    test("F-066 F-283: a held message's actions keep off a reaction pill past the transcript's foot whose 44 px hit area reaches into it", async ({
      page,
    }) => {
      await open(page);
      await addMessages(page, [
        { id: "row-held", role: "user", text: "Done." },
        { id: "row-next", role: "assistant", text: "Noted." },
        { id: "row-long", role: "assistant", text: footText },
      ]);
      await react(page, { "row-next": [{ emoji: "👀", count: 1, mine: false }] });
      const message = page.locator('[data-message="row-held"]');
      const bubble = message.locator(".msg > .bubble");
      const view = (await page.getByTestId("transcript").boundingBox())!;
      const foot = view.y + view.height;
      // Its top 30 px above the foot: its actions go beside it, as low as the view lets them.
      await topAt(bubble, foot - 30);
      await settle(page);
      await expect(page.getByTestId("jump-latest")).toHaveCount(0);
      // Otto's pill, moved to 2 px past the foot, under where those actions would go: drawn
      // outside the view, with the top of its hit area inside it. Touches 4 px inside the foot
      // reach it, clear of where an edge gives way.
      const pill = page.locator('[data-message="row-next"]').getByTestId("reaction");
      const bar = await message
        .getByTestId("message-actions")
        .evaluate((el: HTMLElement) => el.offsetWidth);
      const owned = await pill.evaluate(
        (el: HTMLElement, { at, foot }) => {
          const box = el.getBoundingClientRect();
          el.style.left = `${at - box.width / 2 - box.left}px`;
          el.style.top = `${foot + 2 - box.top}px`;
          const moved = el.getBoundingClientRect();
          const xs = [moved.left + 2, (moved.left + moved.right) / 2, moved.right - 2];
          return xs.filter((x) => el.contains(document.elementFromPoint(x, foot - 4)));
        },
        { at: (await bubble.boundingBox())!.x - 6 - bar / 2, foot },
      );
      expect(owned).toHaveLength(3);
      await holdOn(message);
      const buttons = message.getByTestId("message-actions").getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      expect(
        await pill.evaluate(
          (el, { xs, foot }) =>
            xs.filter((x) => !el.contains(document.elementFromPoint(x, foot - 4))),
          { xs: owned, foot },
        ),
      ).toEqual([]);
    });

    test("F-066: placing a held message's actions reads the style of no control far outside the transcript's view", async ({
      page,
    }) => {
      await open(page);
      // Links in 120 messages, most of them far above the view.
      await addMessages(
        page,
        Array.from({ length: 120 }, (_, i) => ({
          id: `row-link-${i}`,
          role: i % 2 ? ("user" as const) : ("assistant" as const),
          text: `[Link ${i}](https://example.com/${i}) and a few words.`,
        })),
      );
      const message = page.locator('[data-message="row-link-110"]');
      await message.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page);
      await recordStyleReads(page);
      await holdOn(message);
      await expect(message.getByTestId("message-actions").getByRole("button")).toHaveCount(3);
      const read = await styleReadsFar(page);
      expect(read.controls).toBeGreaterThan(0);
      expect(read.far).toEqual([]);
    });

    test("F-066 F-283: holding the top of a long message reads the style of none of its reactions or its replies link far below the transcript's view", async ({
      page,
    }) => {
      await open(page);
      await addMessages(page, [
        { id: "row-tall", role: "assistant", text: longText },
        { id: "row-tall-reply", role: "user", text: "About that.", replyTo: "row-tall" },
      ]);
      await react(page, { "row-tall": FOUR });
      const message = page.locator('[data-message="row-tall"]');
      await expect(message.getByTestId("reaction")).toHaveCount(4);
      await expect(message.getByTestId("replies-link")).toHaveCount(1);
      const header = (await page.locator(".conversation-header").boundingBox())!;
      await topAt(message.locator(".msg > .bubble"), header.y + header.height + 100);
      await settle(page);
      // Its reactions and replies link, under the bubble, lie more than 44 px below the view.
      const view = (await page.getByTestId("transcript").boundingBox())!;
      const under = (await message.getByTestId("reactions").boundingBox())!;
      expect(under.y).toBeGreaterThan(view.y + view.height + 44);
      await recordStyleReads(page);
      await holdOn(message);
      const buttons = message.getByTestId("message-actions").getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      const read = await styleReadsFar(page);
      expect(read.controls).toBeGreaterThan(0);
      expect(read.far).toEqual([]);
    });

    if (width === 320) {
      test("F-066: a held one-letter message at the foot keeps its actions on screen and off a 4 px link", async ({
        page,
      }) => {
        await open(page);
        await addMessages(page, [
          {
            id: "row-before",
            role: "assistant",
            text: "A short note with [i](https://example.com/i) and a few words.",
          },
          { id: "row-held", role: "user", text: "k" },
          {
            id: "row-long",
            role: "assistant",
            text: footText,
          },
        ]);
        const message = page.locator('[data-message="row-held"]');
        const bubble = message.locator(".msg > .bubble");
        const view = (await page.getByTestId("transcript").boundingBox())!;
        await topAt(bubble, view.y + view.height - 8);
        await settle(page);
        await expect(page.getByTestId("jump-latest")).toHaveCount(0);

        const link = page
          .locator('[data-message="row-before"]')
          .getByRole("link", { name: "i", exact: true });
        await link.evaluate(
          (el: HTMLElement, y) => {
            Object.assign(el.style, {
              display: "inline-block",
              width: "4px",
              position: "relative",
            });
            const box = el.getBoundingClientRect();
            el.style.left = `${139.4 - box.left}px`;
            el.style.top = `${y - box.top}px`;
          },
          view.y + view.height - 47,
        );
        const points = await ownedLinkPoints(link);
        expect(points).toHaveLength(9);

        expect(
          await bubble.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(box.left + 18, box.top + 4));
          }),
        ).toBe(true);
        await holdOn(message, bubble, { x: 18, y: 4 });
        expect(await lostLinkPoints(link, points)).toEqual([]);
        const buttons = message.getByTestId("message-actions").getByRole("button");
        await expect(buttons).toHaveCount(3);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      });

      /**
       * A wide message of Otto's held just under the header, with no room beside it or above it, so
       * its actions open below it, over the top of Otto's next reply: plain words so far.
       */
      const holdOverReply = async (page: Page) => {
        await open(page);
        await addMessages(page, [
          {
            id: "row-wide",
            role: "assistant",
            text: "A wide answer that takes the whole width of its column, so its actions have no room beside it.",
          },
          { id: "row-next", role: "assistant", text: "Working on it." },
          { id: "row-long", role: "user", text: longText },
        ]);
        const message = page.locator('[data-message="row-wide"]');
        const bubble = message.locator(".msg > .bubble");
        const header = (await page.locator(".conversation-header").boundingBox())!;
        await topAt(bubble, header.y + header.height + 10);
        await settle(page);
        await expect(page.getByTestId("jump-latest")).toHaveCount(0);
        await holdOn(message);
        const actions = message.getByTestId("message-actions");
        const buttons = actions.getByRole("button");
        await expect(buttons).toHaveCount(3);
        const box = (await bubble.boundingBox())!;
        expect((await actions.boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        return {
          message,
          actions,
          buttons,
          link: page.locator('[data-message="row-next"] .bubble').getByRole("link"),
        };
      };
      /** The reply's next words: a link on its first line, then a paragraph. */
      const LINKED =
        "[A link on the first line](https://example.com/next) and a few more words.\n\nA second paragraph.";

      test("F-066: when the reply under a wide held message of Otto's gains a link and a paragraph while its actions show below it, they move off the link, each button with its 44 px hit area", async ({
        page,
      }) => {
        const { buttons, link } = await holdOverReply(page);
        await setRows(page, { "row-next": LINKED });
        await expect(link).toBeVisible();
        await expect.poll(() => linkMissed(link)).toEqual([]);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
      });

      test("F-066: while a held message's actions show, the screen's zoom and pan and a growing reply under it place them once, in the next frame", async ({
        page,
      }) => {
        const { buttons, link } = await holdOverReply(page);
        await holdFrames(page);
        // In one go: what shows on the screen resized and moved, twice each, and the reply grows.
        await page.evaluate(() => {
          for (const type of ["resize", "scroll", "resize", "scroll"])
            window.visualViewport!.dispatchEvent(new Event(type));
        });
        await setRows(page, { "row-next": LINKED });
        await expect(link).toBeVisible();
        await settle(page);
        expect((await frameLog(page)).placed).toBe(0);
        await runFrames(page);
        expect((await frameLog(page)).placed).toBe(1);
        await expect.poll(() => linkMissed(link)).toEqual([]);
        for (const button of await buttons.all()) expect(await unreached(button)).toEqual([]);
        // Moving the bar asks for nothing more.
        await settle(page);
        await runFrames(page);
        expect((await frameLog(page)).placed).toBe(1);
      });

      test("F-066: once a held message's actions close, the screen and a growing reply place them no more, and a placement waiting when the message goes is called off", async ({
        page,
      }) => {
        const { message, actions } = await holdOverReply(page);
        const errors: Error[] = [];
        page.on("pageerror", (error) => errors.push(error));
        // A tap elsewhere closes the actions; then nothing asks for a frame or places them.
        await page.getByTestId("transcript").dispatchEvent("pointerdown", { pointerType: "touch" });
        await expect(actions).not.toHaveAttribute("data-open", "true");
        await settle(page);
        await holdFrames(page);
        await page.evaluate(() => {
          for (const type of ["resize", "scroll"])
            window.visualViewport!.dispatchEvent(new Event(type));
        });
        await setRows(page, { "row-next": LINKED });
        await settle(page);
        await runFrames(page);
        expect(await frameLog(page)).toEqual({ placed: 0, asked: [], cancelled: [], waiting: [] });
        // Held again, it is placed at once, and asks for a frame as what shows moves. The message
        // goes before that frame: the frame is called off, and nothing is placed.
        await holdOn(message);
        await page.evaluate(() => window.visualViewport!.dispatchEvent(new Event("resize")));
        await settle(page);
        const held = await frameLog(page);
        expect(held.placed).toBe(1);
        expect(held.waiting).toHaveLength(1);
        await setRows(page, { "row-wide": null });
        await expect(message).toHaveCount(0);
        const gone = await frameLog(page);
        expect(gone.cancelled).toEqual(held.waiting);
        expect(gone.waiting).toEqual([]);
        await runFrames(page);
        expect((await frameLog(page)).placed).toBe(1);
        expect(errors).toEqual([]);
      });
    }
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`thread drafts ${size.name} dark`, () => {
    test.use(contextFor(size));

    test("F-073 F-067: a reply survives switching tasks until it is sent or cleared", async ({
      page,
    }) => {
      await open(page, "message-actions&gateway=on&gatewayName=Studio", "dark");
      const quote = page.getByTestId("reply-quote").first();
      const input = page.getByTestId("thread-input");
      const close = page.getByRole("button", { name: "Close the thread" });
      const words = "Can I send you the log?";
      await quote.click();
      await input.fill(words);
      await close.click();
      await showList(page);
      await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
      await showList(page);
      await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
      await quote.click();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`messages-thread-draft-dark-${size.name}.png`);
      await expect(input).toHaveValue(words);
      await page.getByRole("button", { name: "Send reply" }).click();
      await expect(page.getByTestId("thread").getByTestId("outgoing")).toContainText(words);
      await close.click();
      await quote.click();
      await expect(input).toHaveValue("");
      await input.fill(words);
      await input.clear();
      await close.click();
      await quote.click();
      await expect(input).toHaveValue("");
    });
  });
}

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`messages ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-067: the thread open on a message", async ({ page }) => {
        await open(page, "message-actions", theme);
        await page.getByTestId("reply-quote").click();
        await expect(page.getByRole("dialog", { name: "Thread" })).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`messages-thread-${theme}-${size.name}.png`);
      });
    });
  }
}
