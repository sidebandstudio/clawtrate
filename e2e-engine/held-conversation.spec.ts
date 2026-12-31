// The conversation's checks that ran only against a gateway and are held there until the engine
// app proves the same: what a read-only device sees of approvals, questions, Messaged cards and
// ordinary tool steps; a press of Retry during an outage; the exact line a bot's rail row reads;
// steers sent the moment the composer takes them; and the busy line's first second and a reply
// that streams. The engines are this file's own (held-engine.ts). The read-only device is a web host
// on a device session the engine's record holds with the `read` scope alone.

import { expect, test, type Browser, type Page } from "@playwright/test";
import { STEER_ME, STEERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import { answeredAs } from "./answers.ts";
import { CODER_LINK } from "./gaps-engine.ts";
import { startCrashingEngine, startHeldEngine, STREAMED, type HeldEngine } from "./held-engine.ts";
import { RETRY_FIRST_MS } from "../packages/engine-client/src/index.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";
import { openMain as viewMain, openViewer, type Viewer } from "./viewer.ts";
import { settingsPage } from "./settings-page.ts";
import { openRunActions } from "./run-actions.ts";

let own: HeldEngine;
test.beforeAll(async () => {
  own = await startHeldEngine();
});
test.afterAll(async () => {
  await own?.stop();
});

const HELLO = "Hello from the scripted bot.";
/** The strip's words while the engine is away: connecting, then still connecting, to it. */
const WAITING = /onnecting to /;
const transcript = (page: Page) => page.getByTestId("transcript");
const said = (page: Page, words: string) => transcript(page).getByText(words, { exact: true });
const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });

/** The bot's main conversation, opened from its row on the host at `url`. */
async function openMain(page: Page, bot: string, url = own.url): Promise<void> {
  await page.goto(url);
  await botRow(page, bot).click();
  // The bot opens where it was left; Main in its tasks is its main conversation.
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("main-task")
    .click();
  await expect(transcript(page)).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
}

/** Turns on Show commands, this device's setting in Advanced (#3888): Raw is shown with it. */
async function showCommands(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  const commands = settings.getByRole("switch", { name: "Show commands" });
  if ((await commands.getAttribute("aria-checked")) !== "true") await commands.click();
  await expect(commands).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

/** A viewer of the owner's host holding the bot's main conversation open; its key. */
async function watching(botId: string): Promise<{ viewer: Viewer; key: string }> {
  const viewer = await openViewer(own.url);
  return { viewer, key: await viewMain(viewer, botId) };
}

/** The task `key` as the owner's viewer folds it from the engine's record. */
const folded = (viewer: Viewer, key: string) => viewer.state().transcripts[key];

/** A bridge command as a screen sends it. */
type Sent = { type: string; [field: string]: unknown };

/**
 * What a read-only page may send: reads, and opening and closing a conversation. Anything else it
 * sends is not allowed. The read mark of opening a task (`markTask` with `opened`) is a screen's
 * navigation, which the engine client sends on only for a connection that writes; a person's own
 * mark has no `opened`.
 */
const READ_ONLY_COMMANDS = new Set([
  "openSession",
  "closeSession",
  "readBotJob",
  "readExchange",
  "readStepRaw",
  // Settings reads what is kept about the person as it opens: General has a row for it.
  "listProfileItems",
  // Usage reads what the bots used, and each one's week for its limit.
  "readUsageHistory",
  "readBotWeek",
  "readUsageLimits",
  "refreshAccounts",
  // The bots others deleted, read as the app reaches the engine: none to anyone but its owner.
  "listDeletedBots",
]);
const allowedRead = (command: Sent) =>
  READ_ONLY_COMMANDS.has(command.type) || (command.type === "markTask" && command.opened === true);

/**
 * A page of its own on the read-only host, which keeps every command it sends over the bridge;
 * the bot's main conversation open there, with Show commands on.
 */
async function readerOn(browser: Browser, bot: string) {
  const reader = await (await browser.newContext()).newPage();
  const sent: Sent[] = [];
  await reader.routeWebSocket(/\/bridge/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as { type?: string; command?: Sent };
      if (parsed.type === "command" && parsed.command !== undefined) sent.push(parsed.command);
      server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  await openMain(reader, bot, own.readerUrl);
  // The page's commands pass through here: the conversation it opened is one of them.
  await expect.poll(() => sent.map((command) => command.type)).toContain("openSession");
  await showCommands(reader);
  /** Every command it sent that is not a read it may make: none, on a read-only device. */
  const writes = () => sent.filter((command) => !allowedRead(command));
  return { reader, writes };
}

/** The reader's connection, as its screens read it: read alone, and nothing to answer with. */
async function expectReadOnly(): Promise<void> {
  const viewer = await openViewer(own.readerUrl);
  try {
    expect(viewer.state().connection).toMatchObject({
      scopes: ["read"],
      canAnswer: false,
      canApprove: false,
    });
  } finally {
    viewer.close();
  }
}

test.describe("on a read-only device", () => {
  test("F-163: a pending approval reads whole with its Raw, offers no decision and sends none, and how it ended reads live and after a reload", async ({
    page,
    browser,
  }) => {
    await expectReadOnly();
    const botId = await seedBot(own.url, "Ptarmigan");
    const { viewer, key } = await watching(botId);
    const { reader, writes } = await readerOn(browser, "Ptarmigan");
    try {
      await openMain(page, "Ptarmigan");
      await send(page, "A one-off approval, please");
      await expect(page.getByTestId("approval-card")).toContainText("Empty the rain barrel?");

      const card = reader.getByTestId("approval-card");
      await expect(card).toContainText("Empty the rain barrel?");
      await expect(reader.getByTestId("read-only-wait")).toContainText(
        "This device can read it but not answer it.",
      );
      await expect(card).toContainText(
        "You can read this request but not answer it from this device.",
      );
      await expect(card.getByRole("button", { name: /^(Allow|Allow once|Deny)$/ })).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Always allow…" })).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Request access" })).toHaveCount(0);
      // ⌘↵ in the card, which allows on a device that may, does nothing here.
      await card.locator("summary").first().focus();
      await reader.keyboard.press("ControlOrMeta+Enter");
      // Raw reads what the engine holds of the request.
      await card.getByRole("button", { name: "Raw" }).click();
      const raw = card.getByRole("region", { name: /^What .+ sent$/ });
      await expect(raw).toContainText("Empty the rain barrel?");

      // Nothing was sent: the request is still open in the record, and the agent still waits.
      expect(writes()).toEqual([]);
      await expect
        .poll(() => folded(viewer, key)?.approvals.map((each) => each.status))
        .toEqual(["pending"]);
      expect(own.turns.filter((turn) => /one-off approval/.test(turn.text))).toHaveLength(1);
      await expect(said(page, "The barrel is empty.")).toHaveCount(0);

      // The owner allows it: the reader reads how it ended, live and after a reload.
      await page
        .getByTestId("approval-card")
        .getByRole("button", { name: "Allow", exact: true })
        .click();
      await expect(card.locator(".tag")).toHaveText("Allowed once");
      await expect(said(reader, "The barrel is empty.")).toHaveCount(1);
      await reader.reload();
      await botRow(reader, "Ptarmigan").click();
      const after = reader.getByTestId("approval-card");
      await expect(after.locator(".tag")).toHaveText("Allowed once");
      await after.locator("summary").first().click();
      await after.getByRole("button", { name: "Raw" }).click();
      await expect(after.getByRole("region", { name: /^What .+ sent$/ })).toContainText(
        "Empty the rain barrel?",
      );
      await expect(said(reader, "A one-off approval, please")).toHaveCount(1);
      await expect(said(reader, "The barrel is empty.")).toHaveCount(1);
      expect(writes()).toEqual([]);
    } finally {
      viewer.close();
      await reader.context().close();
    }
  });

  test("F-112 F-113: a pending question reads whole, can't be answered, typed into or skipped, sends nothing, and its answer reads as the person's message, live and after a reload", async ({
    page,
    browser,
  }) => {
    const botId = await seedBot(own.url, "Kittiwake");
    const { viewer, key } = await watching(botId);
    const { reader, writes } = await readerOn(browser, "Kittiwake");
    try {
      await openMain(page, "Kittiwake");
      await send(page, "Please pick a trail with me");
      await expect(page.getByTestId("question-card")).toHaveAttribute("data-state", "pending");

      const question = reader.getByTestId("question-card");
      await expect(question).toHaveAttribute("data-state", "pending");
      await expect(question.locator(".request-title")).toHaveText("Which trail should I map?");
      await expect(question.getByRole("group").getByRole("button")).toHaveText([
        /Lake loop/,
        /Ridge trail/,
      ]);
      await expect(question).toContainText(
        "You can read this question but not answer it from this device.",
      );
      await expect(question.getByRole("button", { name: /^Dismiss/ })).toHaveCount(0);
      await expect(question.getByPlaceholder("Type your own answer")).toHaveCount(0);
      await expect(question.getByRole("button", { name: /^Send answer/ })).toHaveCount(0);
      // The options say they can't be chosen; a press of one, its letter, Enter and Escape
      // answer nothing and skip nothing.
      const lake = question.getByRole("button", { name: /Lake loop/ });
      await expect(lake).toHaveAttribute("aria-disabled", "true");
      await lake.click({ force: true });
      await lake.focus();
      for (const key of ["b", "Enter", "ControlOrMeta+Enter", "Escape"])
        await reader.keyboard.press(key);
      await expect(question).toHaveAttribute("data-state", "pending");

      expect(writes()).toEqual([]);
      await expect
        .poll(() => folded(viewer, key)?.questions.map((each) => each.status))
        .toEqual(["pending"]);
      await expect(said(page, "Mapped the trail you chose.")).toHaveCount(0);

      // The owner answers: the reader reads the answer, live and after a reload.
      await page
        .getByTestId("question-card")
        .getByRole("button", { name: /Ridge trail/ })
        .click();
      await answeredAs(reader, "Which trail should I map?", "Ridge trail");
      await expect(said(reader, "Mapped the trail you chose.")).toHaveCount(1);
      await reader.reload();
      await botRow(reader, "Kittiwake").click();
      await answeredAs(reader, "Which trail should I map?", "Ridge trail");
      await expect(said(reader, "Mapped the trail you chose.")).toHaveCount(1);
      expect(writes()).toEqual([]);
    } finally {
      viewer.close();
      await reader.context().close();
    }
  });

  test("F-119 F-121: a Messaged card reads Replied once the reply came back, live and after a reload; the other bot's task, its message and its reply read there too; nothing is sent", async ({
    page,
    browser,
  }) => {
    await seedBot(own.url, "Fulmar", "full");
    await seedBot(own.url, "Gannet");
    const { reader, writes } = await readerOn(browser, "Fulmar");
    try {
      await openMain(page, "Fulmar");
      await send(page, "Please message Gannet about the gate code by the shed");
      await expect(said(page, "I messaged Gannet.")).toHaveCount(1);

      const messaged = reader.getByTestId("messaged-card");
      const summary = messaged.locator(":scope > summary");
      for (const reloaded of [false, true]) {
        if (reloaded) {
          await reader.reload();
          await botRow(reader, "Fulmar").click();
        }
        await expect(said(reader, "I messaged Gannet.")).toHaveCount(1);
        await expect(messaged).toHaveCount(1);
        // The call did not wait: Gannet's reply came back to this task.
        await expect(summary).toHaveAttribute(
          "aria-label",
          "Messaged Gannet: the gate code by the shed. Replied.",
        );
      }
      // The reply has evidence of its own: in Gannet's task, the message from Fulmar and the
      // answer Gannet's agent gave it, read on the read-only device.
      await summary.click();
      await expect(messaged.locator(".exchange-text")).toHaveText([
        "the gate code by the shed",
        HELLO,
      ]);
      await messaged.getByRole("button", { name: "Open this message in Gannet's task" }).click();
      const received = reader.getByTestId("received-card");
      await expect(received).toHaveCount(1);
      await expect(received).toContainText("the gate code by the shed");
      await expect(said(reader, HELLO)).toHaveCount(1);
      expect(writes()).toEqual([]);
    } finally {
      await reader.context().close();
    }
  });

  test("F-132 F-138: an ordinary tool step reads with its link and its Raw, live and after a reload; nothing is sent", async ({
    page,
    browser,
  }) => {
    await seedBot(own.url, "Merganser");
    const { reader, writes } = await readerOn(browser, "Merganser");
    try {
      await openMain(page, "Merganser");
      await send(page, "Please call the coder");
      await expect(said(page, "The coder has it.")).toHaveCount(1);
      const step = reader.locator('[data-testid="tool-call"][data-call="coder-send"]');
      for (const reloaded of [false, true]) {
        if (reloaded) {
          await reader.reload();
          await botRow(reader, "Merganser").click();
        }
        await expect(said(reader, "The coder has it.")).toHaveCount(1);
        await openRunActions(reader);
        await expect(step).toHaveCount(1);
        // Done: the engine recorded that the service's call ended well.
        await expect(step).toHaveAttribute("data-status", "done");
        await expect(reader.getByTestId("t3-card")).toHaveCount(0);
        await expect(reader.getByTestId("messaged-card")).toHaveCount(0);
        await step.locator(":scope > summary").click();
        const readable = step.getByRole("tabpanel", { name: "Readable" });
        await expect(readable).toBeVisible();
        await expect(readable).toContainText(CODER_LINK);
        await step.getByRole("tab", { name: "Raw" }).click();
        // The Raw panel itself, shown, with the call and its result in it.
        const raw = step.getByRole("tabpanel", { name: "Raw" });
        await expect(raw).toBeVisible();
        await expect(readable).toBeHidden();
        await expect(raw).toContainText("coder: send_message");
        await expect(raw).toContainText(CODER_LINK);
        await step.getByRole("tab", { name: "Readable" }).click();
        await expect(raw).toBeHidden();
      }
      expect(writes()).toEqual([]);
    } finally {
      await reader.context().close();
    }
  });
});

test("F-387: during an outage a press of Retry now tries at once, the strip still says it reconnects while that try fails, and a press once the engine can start brings the connection back", async ({
  page,
}) => {
  const engine = await startCrashingEngine();
  try {
    await seedBot(engine.url, "Razorbill");
    await openMain(page, "Razorbill", engine.url);
    await send(page, "Say hello");
    await expect(said(page, HELLO)).toHaveCount(1);
    expect(engine.starts()).toBe(1);
    // From here, every state of the strip, and each time the page says it is connected.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { strips: string[] }).strips = seen;
      const look = () => {
        const strip = document.querySelector('[data-testid="status-strip"]');
        const now = strip === null ? "none" : (strip.textContent ?? "");
        if (seen.at(-1) !== now) seen.push(now);
      };
      look();
      new MutationObserver(look).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    const strips = () => page.evaluate(() => (window as unknown as { strips: string[] }).strips);

    engine.outage(true);
    await engine.crash();
    const strip = page.getByTestId("status-strip");
    await expect(strip).toContainText(WAITING);
    const retry = strip.getByRole("button", { name: "Retry now" });
    await expect(retry).toBeVisible();
    // The desktop's engine code saw the process end, and set its next start for after a wait,
    // whose timer never fires here.
    await expect.poll(() => engine.exitsHandled()).toBe(1);
    expect(engine.restartsSet()).toEqual([{ ms: RETRY_FIRST_MS, afterExit: 1 }]);
    expect(engine.starts()).toBe(1);

    // A press tries at once: a start, before that timer, which ends while the outage lasts.
    await retry.click();
    await expect.poll(() => engine.starts()).toBe(2);
    // That end was seen by the desktop's engine code: it set the next start for a longer wait.
    await expect.poll(() => engine.exitsHandled()).toBe(2);
    expect(engine.restartsSet()).toEqual([
      { ms: RETRY_FIRST_MS, afterExit: 1 },
      { ms: RETRY_FIRST_MS * 2, afterExit: 2 },
    ]);
    // Still failed, and said so: the strip stays, Retry now is still offered, and what was
    // read before stays on screen.
    await expect(strip).toContainText(WAITING);
    await expect(retry).toBeVisible();
    await expect(said(page, HELLO)).toHaveCount(1);
    expect((await strips()).slice(1).every((each) => WAITING.test(each))).toBe(true);

    // The outage over, the next press brings the engine back and the connection with it.
    engine.outage(false);
    await expect(strip).toContainText(WAITING);
    await retry.click();
    await expect.poll(() => engine.starts()).toBe(3);
    await expect(strip.filter({ hasText: WAITING })).toHaveCount(0);
    // The strip goes with the connection. The composer holds the draft until the engine answers
    // the chat's follow on it (reconnect-hold.ts), and an Enter before that sends nothing.
    await field(page).fill("Say hello again");
    await expect(page.getByTestId("send")).toBeEnabled();
    await field(page).press("Enter");
    await expect(said(page, HELLO)).toHaveCount(2);
    expect(engine.exitsHandled()).toBe(2);
    // From the crash to the recovery the strip said it was connecting and never went away between;
    // then it went, and it never came back.
    const seen = await strips();
    expect(seen[0]).toBe("none");
    const back = seen.findIndex((each, at) => at > 0 && !WAITING.test(each));
    expect(back, seen.join(" → ")).toBeGreaterThan(1);
    expect(seen.slice(1, back).every((each) => WAITING.test(each))).toBe(true);
    expect(
      seen.slice(back).some((each) => WAITING.test(each)),
      seen.join(" → "),
    ).toBe(false);
  } finally {
    await engine.stop();
  }
});

test("F-017: a bot's rail row reads its name, then its label where it has one, and nothing else", async ({
  page,
}) => {
  const labelled = await seedBot(own.url, "Guillemot");
  await seedBot(own.url, "Puffin");
  await seedCommand(own.url, (stamp) => ({
    type: "setBotLabel",
    botId: labelled,
    label: "seabirds",
    seen: null,
    stamp,
  }));
  await page.goto(own.url);
  await expect(botRow(page, "Guillemot").locator(".bot-line")).toHaveText("Guillemotseabirds");
  await expect(botRow(page, "Puffin").locator(".bot-line")).toHaveText("Puffin");
  for (const bot of ["Guillemot", "Puffin"]) {
    await expect(botRow(page, bot).locator("time")).toHaveCount(0);
    await expect(botRow(page, bot).locator(".presence")).toBeVisible();
  }
});

test("F-106: under Steer, each quick message is sent once the composer takes it, before the one ahead of it reaches the agent; each is answered once, in the order the engine records, again after a reload", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Grebe");
  const key = await seedTask(own.url, botId, "Quick messages, steered");
  await page.goto(own.url);
  await botRow(page, "Grebe").click();
  await page.getByRole("list", { name: "Grebe's tasks" }).getByTestId("task").click();
  await send(page, "Please steer me thrice");
  await expect(said(page, STEER_ME)).toBeVisible();
  const quick = ["Only the photos.", "From this year.", "Skip the blurry ones."];
  // No steer reaches the agent until all three are sent.
  own.holdSteers();
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key });
    const inRecord = () =>
      (folded(viewer, key)?.items ?? []).flatMap((item) =>
        item.blocks.flatMap((block) => ("text" in block ? [String(block.text)] : [])),
      );
    for (const text of quick) {
      await field(page).fill(text);
      await expect(page.getByRole("button", { name: "How to send: Now" })).toBeVisible();
      await field(page).press("Enter");
      // Taken by the composer, and the next typed at once: none before it has reached the agent.
      await expect(field(page)).toHaveValue("");
      expect(own.steers).toEqual([]);
    }
    expect(own.steers).toEqual([]);
    // All three are the engine's before any reached the agent.
    await expect.poll(() => quick.filter((text) => inRecord().includes(text))).toEqual(quick);
    own.letSteersGo();
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    expect(own.steers).toEqual(quick);
    expect(own.turns.filter((turn) => turn.text === "Please steer me thrice")).toHaveLength(1);
    for (const text of quick) {
      await expect(said(page, text)).toHaveCount(1);
      await expect(said(page, `${STEERED}${text}`)).toHaveCount(1);
    }
    const shown = () =>
      transcript(page)
        .locator(".msg .bubble")
        .evaluateAll((nodes) => nodes.map((node) => node.textContent!.trim()));
    // The record read once all three replies are in it, then held as it is.
    await expect
      .poll(() => quick.filter((text) => inRecord().includes(`${STEERED}${text}`)))
      .toEqual(quick);
    const recorded = inRecord().filter((text) => text !== "");
    expect(recorded.filter((text) => quick.includes(text))).toEqual(quick);
    await expect.poll(shown).toEqual(recorded);
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    await page.reload();
    await botRow(page, "Grebe").click();
    await page.getByRole("list", { name: "Grebe's tasks" }).getByTestId("task").click();
    await expect.poll(shown).toEqual(recorded);
  } finally {
    own.letSteersGo();
    viewer.close();
  }
});

test("F-081 F-089 F-095 F-433: the busy line shows within a second of a send; while the reply streams it waits behind three dots with none of its words; then the reply shows once, whole, and the line leaves", async ({
  page,
}) => {
  await seedBot(own.url, "Redpoll");
  await openMain(page, "Redpoll");
  await expect(field(page)).toBeVisible();
  // Every look of the turn while it lasts.
  await page.evaluate(() => {
    const seen: Array<Record<string, unknown>> = [];
    (window as unknown as { seen: typeof seen }).seen = seen;
    new MutationObserver(() => {
      const live = document.querySelector("[data-testid=live-turn]");
      seen.push({
        status: document.querySelector("[data-testid=status-line]") !== null,
        phrase: document.querySelector("[data-testid=status-phrase]")?.textContent ?? null,
        writing: live?.hasAttribute("data-writing") ?? false,
        words: live?.textContent ?? null,
      });
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const samples = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            seen: Array<{
              status: boolean;
              phrase: string | null;
              writing: boolean;
              words: string | null;
            }>;
          }
        ).seen,
    );
  // Its turn's start holds this process, the host's too, for 1.5 s (held-engine.ts): the line
  // shows first.
  const words = "How full is the backup disk? Start slowly, stream slowly";
  await field(page).fill(words);
  // Timed in the page, from the key to the frame that shows the line: on a busy runner,
  // Playwright's own press can take over a second (#2831).
  await page.evaluate(() => {
    const shown = new Promise<number>((resolve) => {
      document.addEventListener(
        "keydown",
        () => {
          const sent = performance.now();
          const look = () =>
            document.querySelector("[data-testid=status-line]")?.checkVisibility()
              ? resolve(performance.now() - sent)
              : requestAnimationFrame(look);
          look();
        },
        { capture: true, once: true },
      );
    });
    (window as unknown as { shown: Promise<number> }).shown = shown;
  });
  await field(page).press("Enter");
  await expect(page.getByTestId("status-line")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { shown: Promise<number> }).shown),
  ).toBeLessThan(1000);

  // The reply has begun: its first words are the engine's, and the turn goes on.
  await expect.poll(() => own.streamHeld()).toBe(true);
  await expect(page.getByTestId("reply-writing")).toBeVisible();
  await expect(page.getByTestId("status-line")).toBeVisible();
  await expect(transcript(page)).not.toContainText(STREAMED.first.trim());
  own.letStreamGo();
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  const whole = `${STREAMED.first}${STREAMED.rest}`;
  await expect(said(page, whole)).toHaveCount(1);
  await expect(said(page, words)).toHaveCount(1);
  await expect(page.getByTestId("outgoing")).toHaveCount(0);
  await expect(page.getByTestId("live-turn")).toHaveCount(0);

  const seen = await samples();
  // While it streamed, the reply waited behind the dots with the line beside it, no word shown.
  expect(seen.some((each) => each.writing && each.status)).toBe(true);
  expect(seen.every((each) => !each.words?.includes(STREAMED.first.trim()) || !each.writing)).toBe(
    true,
  );
  expect(
    seen.every(
      (each) =>
        each.words === null ||
        !each.words.includes(STREAMED.first.trim()) ||
        each.words.includes(STREAMED.rest),
    ),
  ).toBe(true);
  // The phrase was never empty and never named the bot.
  const phrases = seen.flatMap((each) => (each.phrase === null ? [] : [each.phrase]));
  expect(phrases.length).toBeGreaterThan(0);
  expect(phrases.every((phrase) => phrase.trim() !== "" && !/Redpoll/.test(phrase))).toBe(true);
});

test("#5081: what is typed while the connection drops and comes back goes on where the message was", async ({
  page,
}) => {
  const engine = await startCrashingEngine();
  try {
    await seedBot(engine.url, "Razorbill");
    await openMain(page, "Razorbill", engine.url);
    const strip = page.getByTestId("status-strip");
    await field(page).click();
    await page.keyboard.type("at ");
    // The field itself, to see that it is never drawn anew.
    const drawn = await field(page).elementHandle();

    engine.outage(true);
    await engine.crash();
    await expect(strip).toContainText(WAITING);
    await page.keyboard.type("11");
    await expect(field(page)).toHaveValue("at 11");

    // Retry's own press would take the keyboard from the message: it is pressed without the pointer.
    engine.outage(false);
    await strip.getByRole("button", { name: "Retry now" }).evaluate((button) => {
      (button as HTMLButtonElement).click();
    });
    await expect(strip.filter({ hasText: WAITING })).toHaveCount(0);
    await expect(page.getByTestId("send")).toBeEnabled();
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("30");
    await expect(field(page)).toHaveValue("at 1130");
    expect(await field(page).evaluate((now, before) => now === before, drawn)).toBe(true);
  } finally {
    await engine.stop();
  }
});
