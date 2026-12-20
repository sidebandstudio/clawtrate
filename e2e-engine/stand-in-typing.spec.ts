// A new bot's chat opens before the engine has listed its main conversation: the app shows a
// stand-in at the bot's own key until it arrives under the engine's id (#3784). What is typed in the
// stand-in's message box, with its caret, and a file added to it, are still there once the
// conversation arrives, unsent; the words and the file also across a lost connection while waiting. The page's bridge is
// passed through here, with the new bot's main conversation left out of every state the page is
// given until the check lets it in.

import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import {
  applyStatePatch,
  diffState,
  type BridgeServerMessage,
  type ClawtrateState,
} from "../packages/core/src/index.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.locator(".attachments .chip:not([aria-busy=true])");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });

/** The engine's state as the page is given it: the held bots' main conversations left out. */
function without(state: ClawtrateState, held: ReadonlySet<string>): ClawtrateState {
  const ids = new Set(state.bots.filter((bot) => held.has(bot.name)).map((bot) => bot.id));
  if (ids.size === 0) return state;
  const tasksByBot = Object.fromEntries(
    Object.entries(state.tasksByBot).map(([botId, tasks]) => [
      botId,
      ids.has(botId) ? tasks.filter((task) => task.isMain !== true) : tasks,
    ]),
  );
  return { ...state, tasksByBot };
}

type Socket = { page: WebSocketRoute; real: ClawtrateState | null; shown: ClawtrateState | null };

/**
 * The page's bridge, passed through, with the main conversation of each bot named in `held` left
 * out of what the page is given; `arrive` lets them in.
 */
async function holdMain(page: Page) {
  const held = new Set<string>();
  const sent: Array<{ type: string; key?: string }> = [];
  /** The page's latest socket: the engine's state as given, and as the page was given it. */
  let socket: Socket | null = null;
  const show = () => {
    if (socket === null || socket.real === null || socket.shown === null) return;
    const next = without(socket.real, held);
    const patch = diffState(socket.shown, next);
    socket.shown = next;
    if (patch !== null) socket.page.send(JSON.stringify({ type: "patch", patch }));
  };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const own: Socket = { page: ws, real: null, shown: null };
    socket = own;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as { command?: { type: string; key?: string } };
      if (parsed.command) sent.push(parsed.command);
      server.send(message);
    });
    server.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as BridgeServerMessage;
      if (parsed.type === "result") {
        ws.send(message);
      } else if (parsed.type === "patch") {
        if (own.real === null) return;
        own.real = applyStatePatch(own.real, parsed.patch);
        if (socket === own) show();
      } else {
        own.real = parsed.state;
        own.shown = without(parsed.state, held);
        ws.send(JSON.stringify({ ...parsed, state: own.shown }));
      }
    });
  });
  return {
    sent,
    hold: (bot: string) => held.add(bot),
    arrive: () => {
      held.clear();
      show();
    },
    /** The keys the page opened, in order. */
    opened: () => sent.filter((each) => each.type === "openSession").map((each) => each.key),
  };
}

/** A bot made as New bot makes one, open on its stand-in: its main conversation held back. */
async function openStandIn(page: Page, bot: string, url = URL) {
  const bridge = await holdMain(page);
  bridge.hold(bot);
  await page.goto(url);
  const botId = await seedBot(url, bot);
  await botRow(page, bot).click();
  const standIn = `agent:${botId}:main`;
  await expect.poll(() => bridge.opened()).toContain(standIn);
  await expect(field(page)).toBeEditable();
  return { bridge, standIn };
}

/** Words typed into the box, the caret then put after `before`. */
async function typeWithCaret(page: Page, words: string, before: string) {
  await field(page).click();
  await page.keyboard.type(words);
  await field(page).evaluate(
    (box: HTMLTextAreaElement, at) => box.setSelectionRange(at, at),
    before.length,
  );
}

/** The conversation arrived: the page opened a key other than the stand-in's. */
async function arrived(bridge: Awaited<ReturnType<typeof holdMain>>, standIn: string) {
  await expect
    .poll(() => bridge.opened().filter((key) => key !== undefined && key !== standIn).length)
    .toBeGreaterThan(0);
}

const WORDS = "Water the beds on the left";
const BEFORE = "Water the beds";

test("#3784: words typed in a new bot's stand-in chat stay, caret and focus kept, as its conversation arrives", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Sorrel");
  await typeWithCaret(page, WORDS, BEFORE);

  bridge.arrive();
  await arrived(bridge, standIn);
  await expect(field(page)).toHaveValue(WORDS);
  await expect(field(page)).toBeFocused();
  expect(
    await field(page).evaluate((box: HTMLTextAreaElement) => [
      box.selectionStart,
      box.selectionEnd,
    ]),
  ).toEqual([BEFORE.length, BEFORE.length]);
  // Typing goes on where the caret was.
  await page.keyboard.type(" now");
  await expect(field(page)).toHaveValue("Water the beds now on the left");
  expect(bridge.sent.filter((each) => each.type.startsWith("send"))).toEqual([]);
  await expect(page.getByTestId("shelf-row")).toHaveCount(0);
});

test("#3784: a file added in a new bot's stand-in chat stays with the words as its conversation arrives", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Chervil");
  await typeWithCaret(page, WORDS, BEFORE);
  await page.locator('.composer input[type="file"]').setInputFiles({
    name: "beds.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Left: tomatoes. Right: beans.\n"),
  });
  await expect(chips(page)).toHaveCount(1);
  await field(page).evaluate((box: HTMLTextAreaElement, at) => {
    box.focus();
    box.setSelectionRange(at, at);
  }, BEFORE.length);

  bridge.arrive();
  await arrived(bridge, standIn);
  await expect(field(page)).toHaveValue(WORDS);
  await expect(chips(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove beds.txt" })).toBeVisible();
  await expect(field(page)).toBeFocused();
  expect(
    await field(page).evaluate((box: HTMLTextAreaElement) => [
      box.selectionStart,
      box.selectionEnd,
    ]),
  ).toEqual([BEFORE.length, BEFORE.length]);
  expect(bridge.sent.filter((each) => each.type.startsWith("send"))).toEqual([]);
  await expect(page.getByTestId("shelf-row")).toHaveCount(0);
});

test("#3784: words and a file typed in a new bot's stand-in chat stay across a lost connection while it waits", async ({
  page,
}) => {
  const own = await startScriptEngine();
  try {
    // A bot already there, as on the shared engine.
    await seedBot(own.url, "Fennel");
    const { bridge, standIn } = await openStandIn(page, "Lovage", own.url);
    await typeWithCaret(page, WORDS, BEFORE);
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: "beds.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Left: tomatoes. Right: beans.\n"),
    });
    await expect(chips(page)).toHaveCount(1);

    // The engine goes while the conversation is still on its way, and comes back. The box isn't
    // shown while the engine is away, as for any chat it hasn't confirmed, so it comes back without
    // focus; what it held comes back with it.
    const strip = page.getByTestId("status-strip").filter({ hasText: /onnecting to / });
    await own.drop();
    try {
      await expect(strip).toHaveCount(1);
    } finally {
      await own.back();
    }
    await expect(strip).toHaveCount(0);
    bridge.arrive();
    await arrived(bridge, standIn);
    await expect(field(page)).toHaveValue(WORDS);
    await expect(chips(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Remove beds.txt" })).toBeVisible();
    expect(bridge.sent.filter((each) => each.type.startsWith("send"))).toEqual([]);
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
  } finally {
    await own.stop();
  }
});
