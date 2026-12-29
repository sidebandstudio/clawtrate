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
  THREAD_DRAG_TYPE,
  threadLinkMarkdown,
  type BridgeServerMessage,
  type ClawtrateState,
} from "../packages/core/src/index.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedConnection, seedTask } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.locator(".attachments .chip:not([aria-busy=true])");
const threadChips = (page: Page) => page.locator(".composer").getByTestId("thread-chip");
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
  // While `holdLinks` is on, each link check's answer waits until `releaseLinks`.
  let linksHeld = false;
  const linkChecks = new Set<string>();
  // Whether each send was taken, in the order they were answered.
  const sendIds = new Set<string>();
  const sendAnswers: boolean[] = [];
  const waiting: Array<() => void> = [];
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
      const parsed = JSON.parse(String(message)) as {
        id?: string;
        command?: { type: string; key?: string };
      };
      if (parsed.command) sent.push(parsed.command);
      if (parsed.command?.type === "sendMessage" && parsed.id) sendIds.add(parsed.id);
      // Held: each link check's answer, and each send's.
      const held = ["linkTasks", "sendMessage"].includes(parsed.command?.type ?? "");
      if (linksHeld && held && parsed.id) linkChecks.add(parsed.id);
      server.send(message);
    });
    server.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as BridgeServerMessage;
      if (parsed.type === "result") {
        if (sendIds.delete(parsed.id)) sendAnswers.push(parsed.ok);
        // A check answered while held waits; one answered after the release goes at once.
        if (linkChecks.delete(parsed.id) && linksHeld) waiting.push(() => ws.send(message));
        else ws.send(message);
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
    sendAnswers,
    /** The key of the bot's main conversation as the engine lists it, held back or not. */
    listed: (name: string) => {
      const state = socket?.real;
      const id = state?.bots.find((each) => each.name === name)?.id;
      return id && state?.tasksByBot[id]?.find((each) => each.isMain === true)?.key;
    },
    hold: (bot: string) => held.add(bot),
    holdLinks: () => {
      linksHeld = true;
    },
    releaseLinks: () => {
      linksHeld = false;
      for (const send of waiting.splice(0)) send();
    },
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
  const { bridge, standIn } = await openStandIn(page, "Sweetcicely");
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
  const { bridge, standIn } = await openStandIn(page, "Lemonbalm");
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

/** The system's file picker opened from the box, for a file chosen later. */
async function openPicker(page: Page) {
  const opened = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  const picker = await opened;
  return () =>
    picker.setFiles({ name: "beds.txt", mimeType: "text/plain", buffer: Buffer.from("Left.\n") });
}

test("#6789: a file picked from a picker opened over an empty stand-in is added as its conversation arrives meanwhile, and sent once, there", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Calamint");
  const choose = await openPicker(page);
  await expect.poll(() => bridge.listed("Calamint")).toBeTruthy();
  const listed = bridge.listed("Calamint");

  bridge.arrive();
  await arrived(bridge, standIn);
  await choose();
  await expect(chips(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove beds.txt" })).toBeVisible();
  const sends = () => bridge.sent.filter((each) => each.type.startsWith("send"));
  expect(sends()).toEqual([]);
  await field(page).press("Enter");
  await expect(chips(page)).toHaveCount(0);
  await expect.poll(() => bridge.sendAnswers).toEqual([true]);
  expect(sends().map((each) => each.key)).toEqual([listed]);
});

test("#6789: an empty stand-in's box is the same one, its focus kept, as its conversation arrives, so the next key goes in it", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Chervil");
  await field(page).click();
  const box = (await field(page).elementHandle())!;
  bridge.arrive();
  await page.keyboard.type("W");
  await arrived(bridge, standIn);
  await page.keyboard.type("ater");
  await expect(field(page)).toHaveValue("Water");
  await expect(field(page)).toBeFocused();
  expect(await box.evaluate((node) => node.isConnected)).toBe(true);
  expect(bridge.sent.filter((each) => each.type.startsWith("send"))).toEqual([]);
});

test("#6789: a file picked once another bot's chat is open goes to the chat its picker was opened from, says so, and never to the one shown", async ({
  page,
}) => {
  await seedBot(URL, "Bugloss");
  const { bridge, standIn } = await openStandIn(page, "Sneezewort");
  const choose = await openPicker(page);
  await botRow(page, "Bugloss").click();
  await expect.poll(() => bridge.opened().at(-1)).not.toBe(standIn);
  await expect(field(page)).toHaveAccessibleName("Message Bugloss");
  await choose();
  await expect(page.getByText("beds.txt is in your message to Sneezewort.").first()).toBeVisible();
  bridge.arrive();
  await expect(field(page)).toHaveAccessibleName("Message Bugloss");
  await expect(page.locator(".attachments .chip")).toHaveCount(0);
  await botRow(page, "Sneezewort").click();
  await expect(field(page)).toHaveAccessibleName("Message Sneezewort");
  await expect(chips(page)).toHaveCount(1);
  await field(page).press("Enter");
  await expect.poll(() => bridge.sendAnswers).toEqual([true]);
  const sends = bridge.sent.filter((each) => each.type.startsWith("send"));
  expect(sends.map((each) => each.key)).toEqual([bridge.listed("Sneezewort")]);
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

// A draft can be kept for the listed conversation already, as on opening the chat again before its
// conversation arrives: it stays first, and what was typed in the stand-in goes under it.
test("#3784: a draft kept for the listed conversation already is never overwritten by the stand-in's, which goes under it", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Stonecrop");
  await typeWithCaret(page, WORDS, BEFORE);
  await expect.poll(() => bridge.listed("Stonecrop")).toBeTruthy();
  const listed = bridge.listed("Stonecrop")!;
  expect(listed).not.toBe(standIn);
  const kept = "Keep this on the listed conversation";
  const { target, own } = await page.evaluate(
    ({ standIn, listed, kept }) => {
      const key = Object.keys(localStorage).find(
        (each) => each.startsWith("clawtrate.draft-entry.") && each.endsWith(`|${standIn}`),
      );
      if (!key) throw new Error("The stand-in's draft was not kept");
      const name = key.slice(0, -standIn.length) + listed;
      // A message, as the first line of a kept draft says.
      localStorage.setItem(name, `null\n${kept}`);
      return { target: name, own: key };
    },
    { standIn, listed, kept },
  );
  bridge.arrive();
  await expect.poll(() => bridge.opened()).toContain(listed);
  // Both are one draft, and a keypress adds to it.
  const both = `${kept}\n\n${WORDS}`;
  await expect(field(page)).toHaveValue(both);
  await field(page).evaluate((box: HTMLTextAreaElement) =>
    box.setSelectionRange(box.value.length, box.value.length),
  );
  await field(page).press("!");
  await expect
    .poll(() => page.evaluate((name) => localStorage.getItem(name), target))
    .toBe(`null\n${both}!`);
  // Nothing is left at the stand-in to come a second time.
  expect(await page.evaluate((name) => localStorage.getItem(name), own)).toBeNull();
  expect(bridge.sent.filter((each) => each.type.startsWith("send"))).toEqual([]);
});

test("#3784: an empty stand-in leaves the listed conversation's own draft as it was", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Waterwort");
  // Typed and cleared again: the stand-in is empty as the conversation arrives.
  await field(page).fill("x");
  const own = await page.evaluate(async (standIn) => {
    for (let tries = 0; tries < 50; tries++) {
      const key = Object.keys(localStorage).find(
        (each) => each.startsWith("clawtrate.draft-entry.") && each.endsWith(`|${standIn}`),
      );
      if (key) return key;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("The stand-in's draft was not kept");
  }, standIn);
  await field(page).fill("");
  await expect.poll(() => page.evaluate((name) => localStorage.getItem(name), own)).toBeNull();
  await expect.poll(() => bridge.listed("Waterwort")).toBeTruthy();
  const listed = bridge.listed("Waterwort")!;
  expect(listed).not.toBe(standIn);
  const kept = "Already here";
  await page.evaluate(({ name, kept }) => localStorage.setItem(name, kept), {
    name: own.slice(0, -standIn.length) + listed,
    kept,
  });
  bridge.arrive();
  await expect.poll(() => bridge.opened()).toContain(listed);
  await expect(field(page)).toHaveValue(kept);
  expect(bridge.sent.filter((each) => each.type.startsWith("send"))).toEqual([]);
});

test("#3815 review: a thread dropped on the stand-in, its link check answered after the conversation arrives, stays in the listed draft", async ({
  page,
}) => {
  // Another bot's task, listed, to drop in.
  const otherId = await seedBot(URL, "Toadflax");
  const otherKey = await seedTask(URL, otherId, "Seed list");
  const { gatewayId } = await seedConnection(URL, otherId);
  const { bridge, standIn } = await openStandIn(page, "Brooklime");
  await typeWithCaret(page, WORDS, BEFORE);

  // The drop's link check waits; the conversation arrives meanwhile, then the check answers.
  bridge.holdLinks();
  const markdown = threadLinkMarkdown({ gateway: gatewayId!, key: otherKey }, "Seed list")!;
  await field(page).evaluate(
    (box, [type, data]) => {
      const transfer = new DataTransfer();
      transfer.setData(type!, data!);
      for (const kind of ["dragenter", "dragover", "drop"])
        box.dispatchEvent(
          new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: transfer }),
        );
    },
    [THREAD_DRAG_TYPE, markdown],
  );
  await expect.poll(() => bridge.sent.filter((each) => each.type === "linkTasks").length).toBe(1);
  bridge.arrive();
  await arrived(bridge, standIn);
  bridge.releaseLinks();
  await expect(threadChips(page).filter({ hasText: "Seed list" })).toBeVisible();
  await expect(field(page)).toHaveValue(WORDS);

  // The listed draft opened again keeps the words and the link, never the stand-in's.
  await botRow(page, "Toadflax").click();
  await expect(field(page)).not.toHaveValue(WORDS);
  await botRow(page, "Brooklime").click();
  await expect(field(page)).toHaveValue(WORDS);
  await expect(threadChips(page).filter({ hasText: "Seed list" })).toBeVisible();
  const kept = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("clawtrate.draft-tasks.")),
  );
  expect(kept.some((key) => key.endsWith(`|${standIn}`))).toBe(false);
});

/** The stand-in's own kept words and tasks: none once its conversation arrived. */
async function keptAtStandIn(page: Page, standIn: string) {
  return page.evaluate(
    (key) =>
      Object.keys(localStorage).filter(
        (each) =>
          (each.startsWith("clawtrate.draft-entry.") ||
            each.startsWith("clawtrate.draft-tasks.")) &&
          each.endsWith(`|${key}`),
      ),
    standIn,
  );
}

test("#3815 review: a thread dropped on an empty stand-in, its link check answered after the conversation arrives, shows in the arrived chat", async ({
  page,
}) => {
  const otherId = await seedBot(URL, "Bugleweed");
  const otherKey = await seedTask(URL, otherId, "Pot list");
  const { gatewayId } = await seedConnection(URL, otherId);
  const { bridge, standIn } = await openStandIn(page, "Speedwell");
  await expect(field(page)).toHaveValue("");

  // Nothing typed, so nothing to carry: the arrived chat draws a composer of its own.
  bridge.holdLinks();
  const markdown = threadLinkMarkdown({ gateway: gatewayId!, key: otherKey }, "Pot list")!;
  await field(page).evaluate(
    (box, [type, data]) => {
      const transfer = new DataTransfer();
      transfer.setData(type!, data!);
      for (const kind of ["dragenter", "dragover", "drop"])
        box.dispatchEvent(
          new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: transfer }),
        );
    },
    [THREAD_DRAG_TYPE, markdown],
  );
  await expect.poll(() => bridge.sent.filter((each) => each.type === "linkTasks").length).toBe(1);
  bridge.arrive();
  await arrived(bridge, standIn);
  bridge.releaseLinks();
  await expect(threadChips(page).filter({ hasText: "Pot list" })).toBeVisible();

  // Opened again, the chip is the arrived chat's.
  await botRow(page, "Bugleweed").click();
  await expect(threadChips(page)).toHaveCount(0);
  await botRow(page, "Speedwell").click();
  await expect(threadChips(page).filter({ hasText: "Pot list" })).toBeVisible();
  expect(await keptAtStandIn(page, standIn)).toEqual([]);
});

test("#3815 review: words heard by Dictate in the stand-in go into the arrived chat's draft as its conversation arrives, never the stand-in's", async ({
  page,
}) => {
  await page.addInitScript(() => Object.assign(window, { clawtrateScriptedCall: "on" }));
  await seedBot(URL, "Brookweed");
  const { bridge, standIn } = await openStandIn(page, "Toadrush");
  await typeWithCaret(page, WORDS, WORDS);

  const composer = page.getByTestId("composer");
  await composer.getByRole("button", { name: "Dictate", exact: true }).click();
  const bar = composer.getByRole("group", { name: "Dictation" });
  await expect(bar).toBeVisible();
  const speech = () =>
    page.evaluate(
      () =>
        (window as unknown as { clawtrateScriptedCall: { speech: { microphoneOn: boolean } } })
          .clawtrateScriptedCall.speech.microphoneOn,
    );
  await expect.poll(speech).toBe(true);
  await page.evaluate(() =>
    (
      window as unknown as { clawtrateScriptedCall: { speech: { say(text: string): boolean } } }
    ).clawtrateScriptedCall.speech.say("and the pots"),
  );
  await expect(page.getByTestId("dictation-words")).toContainText("and the pots");

  // The conversation arrives after the words were heard: they go into the arrived chat's draft,
  // after the words typed, as the stand-in's box goes.
  bridge.arrive();
  await arrived(bridge, standIn);
  await expect(field(page)).toHaveValue(/^Water the beds on the left\s*and the pots/);
  await expect(bar).toHaveCount(0);

  // Opened again, the words are the arrived chat's, and nothing was written for the stand-in.
  await botRow(page, "Brookweed").click();
  await botRow(page, "Toadrush").click();
  await expect(field(page)).toHaveValue(/^Water the beds on the left\s*and the pots/);
  expect(await keptAtStandIn(page, standIn)).toEqual([]);
});

test("#3815 review: a send from the stand-in refused after its conversation arrives puts back its words above what was typed since, and its file", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Lovegrass");
  await field(page).fill("Please read this");
  await page
    .getByTestId("composer")
    .locator('input[type="file"]')
    .setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("The notes."),
    });
  await expect(chips(page)).toHaveCount(1);
  // The send leaves the field at once; its answer waits while the conversation arrives.
  bridge.holdLinks();
  await field(page).press("Enter");
  await expect
    .poll(() => bridge.sent.some((each) => each.type === "sendMessage" && each.key === standIn))
    .toBe(true);
  await expect(field(page)).toHaveValue("");
  bridge.arrive();
  await arrived(bridge, standIn);
  await field(page).fill("New typing");
  bridge.releaseLinks();
  await expect.poll(() => bridge.sendAnswers).toEqual([false]);
  await expect(field(page)).toHaveValue("Please read this\nNew typing");
  await expect(page.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
});

test("#3815 review: a send whose link check answers after its conversation arrives never clears what was typed since", async ({
  page,
}) => {
  const other = await seedBot(URL, "Milfoil");
  await seedTask(URL, other, "Second pot");
  const { bridge, standIn } = await openStandIn(page, "Quaking");
  await field(page).fill("@Second");
  await page.getByRole("option", { name: /Second pot/ }).click();
  await expect(threadChips(page).filter({ hasText: "Second pot" })).toBeVisible();
  await field(page).fill("Original words");
  const checks = bridge.sent.filter((each) => each.type === "linkTasks").length;
  bridge.holdLinks();
  await field(page).press("Enter");
  await expect
    .poll(() => bridge.sent.filter((each) => each.type === "linkTasks").length)
    .toBe(checks + 1);
  await expect(field(page)).toHaveValue("Original words");
  bridge.arrive();
  await arrived(bridge, standIn);
  await field(page).press("End");
  await page.keyboard.type(" and new words");
  await expect(field(page)).toHaveValue("Original words and new words");
  bridge.releaseLinks();
  await expect
    .poll(() => bridge.sent.some((each) => each.type === "sendMessage" && each.key === standIn))
    .toBe(true);
  await expect.poll(() => bridge.sendAnswers).toEqual([false]);
  await expect(field(page)).toHaveValue("Original words and new words");
});

/** A second window over the same storage, its bridge held back as the first one's. */
async function secondWindow(page: Page, bot: string) {
  const other = await page.context().newPage();
  const bridge = await holdMain(other);
  bridge.hold(bot);
  await other.goto(URL);
  await botRow(other, bot).click();
  await expect(field(other)).toBeEditable();
  return { other, bridge };
}

/** What the browser keeps of the words at the task `key`. */
const keptWordsAt = (page: Page, key: string) =>
  page.evaluate((task) => {
    const name = Object.keys(localStorage).find(
      (each) => each.startsWith("clawtrate.draft-entry.") && each.endsWith(`|${task}`),
    );
    // The first line says what the words are for.
    const value = name === undefined ? null : localStorage.getItem(name);
    return value && value.slice(value.indexOf("\n") + 1);
  }, key);

test("#3877: words dictated in one window's stand-in go under a draft typed for the chat in a second window, never into it", async ({
  page,
}) => {
  await page.addInitScript(() => Object.assign(window, { clawtrateScriptedCall: "on" }));
  const { bridge, standIn } = await openStandIn(page, "Goosefoot");
  const { other, bridge: second } = await secondWindow(page, "Goosefoot");
  second.arrive();
  await arrived(second, standIn);
  await field(other).fill("Pick the beans");
  const listed = second.listed("Goosefoot")!;
  await expect.poll(() => keptWordsAt(other, listed)).toBe("Pick the beans");

  await page.bringToFront();
  const composer = page.getByTestId("composer");
  await composer.getByRole("button", { name: "Dictate", exact: true }).click();
  type Scripted = {
    clawtrateScriptedCall: { speech: { microphoneOn: boolean; say(text: string): boolean } };
  };
  const listening = () =>
    page.evaluate(() => (window as unknown as Scripted).clawtrateScriptedCall.speech.microphoneOn);
  await expect.poll(listening).toBe(true);
  await page.evaluate(() =>
    (window as unknown as Scripted).clawtrateScriptedCall.speech.say("and the pots"),
  );
  await expect(page.getByTestId("dictation-words")).toContainText("and the pots");

  bridge.arrive();
  await arrived(bridge, standIn);
  await expect(field(page)).toHaveValue(/^Pick the beans\n\nand the pots/i);
  await expect.poll(() => keptWordsAt(page, listed)).toMatch(/^Pick the beans\n\nand the pots/i);
  expect(await keptWordsAt(page, standIn)).toBeNull();
  await expect(field(other)).toHaveValue("Pick the beans");
});

test("#5866: with one chat open in two windows, a letter typed and taken out in one leaves the words of the other", async ({
  page,
}) => {
  await page.goto(URL);
  await seedBot(URL, "Gromwell");
  const other = await page.context().newPage();
  await other.goto(URL);
  for (const window of [page, other]) {
    await botRow(window, "Gromwell").click();
    await expect(field(window)).toBeEditable();
  }
  await field(page).fill("Water the beds");
  await field(other).pressSequentially("a");
  await field(other).press("Backspace");
  await expect(field(other)).toHaveValue("");
  await other.reload();
  await botRow(other, "Gromwell").click();
  await expect(field(other)).toHaveValue("Water the beds");
  await expect(field(page)).toHaveValue("Water the beds");
});

test("#3877: words typed for a new bot in two windows are one draft, and clearing it brings neither back", async ({
  page,
}) => {
  await seedBot(URL, "Selfheal");
  const { bridge, standIn } = await openStandIn(page, "Butterbur");
  const { other, bridge: second } = await secondWindow(page, "Butterbur");
  await field(page).fill("Water the beds");
  await field(other).fill("Pick the beans");
  await expect.poll(() => keptWordsAt(other, standIn)).toBe("Water the beds\nPick the beans");
  bridge.arrive();
  await arrived(bridge, standIn);
  await expect(field(page)).toHaveValue("Water the beds\n\nPick the beans");
  second.arrive();
  await arrived(second, standIn);
  await expect(field(other)).toHaveValue("Water the beds\n\nPick the beans");

  // Cleared, left and opened again, and after a reload: the box stays empty.
  await field(other).fill("");
  await botRow(other, "Selfheal").click();
  await expect(field(other)).toHaveAccessibleName(/Selfheal/);
  await botRow(other, "Butterbur").click();
  await expect(field(other)).toHaveAccessibleName(/Butterbur/);
  await expect(field(other)).toHaveValue("");
  await other.reload();
  await botRow(other, "Butterbur").click();
  await expect(field(other)).toBeEditable();
  await expect(field(other)).toHaveValue("");
});

test("#3877: with the browser's storage full as a new bot's chat arrives, its draft is there, also after a reload", async ({
  page,
}) => {
  const { bridge, standIn } = await openStandIn(page, "Hawkbit");
  await field(page).fill(WORDS);
  await expect.poll(() => keptWordsAt(page, standIn)).toBe(WORDS);
  // Filled to the last character it takes.
  await page.evaluate(() => {
    let text = "";
    for (let size = 1 << 23; size >= 1; size >>= 1)
      try {
        localStorage.setItem("filler", text + "x".repeat(size));
        text += "x".repeat(size);
      } catch {
        // No room for that much more: half of it next.
      }
  });
  bridge.arrive();
  await arrived(bridge, standIn);
  await expect(field(page)).toHaveValue(WORDS);
  await page.reload();
  await botRow(page, "Hawkbit").click();
  await expect(field(page)).toHaveValue(WORDS);
  // Typed on, sent or cleared there, it is that chat's: cleared, it stays so.
  await field(page).fill("");
  await page.reload();
  await botRow(page, "Hawkbit").click();
  await expect(field(page)).toBeEditable();
  await expect(field(page)).toHaveValue("");
});
