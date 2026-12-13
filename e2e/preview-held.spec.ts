// Checks of the shell against a real development gateway, held from the gateway suite until their
// engine end-to-end replacements land:
// - F-669 and F-099: the engine's checks of them are in #2614.
// - F-296 F-298: Stop on a turn also stops the run of the bot that turn messaged, and the turn the
//   gateway then starts by itself. On the engine, a stop does not yet reach the task a
//   `message_bot` call started.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { devGateway } from "./global-setup.ts";
import { leaveIdle } from "./teardown.ts";

/** This run's own development gateway instance, created by global setup. */
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

/**
 * Run an OpenClaw command on this run's instance, through the dev tool's own
 * guarded runner, which adds the instance's profile and refuses any other state.
 */
async function openclaw(args: string[]): Promise<string> {
  const result = await openInstance(INSTANCE).runner.run(args);
  if (result.status !== 0) {
    throw new Error(`openclaw ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout;
}

/** A gateway method, called with the instance's own operator credentials. */
async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  return parseJsonOutput<T>(
    await openclaw(["gateway", "call", method, "--params", JSON.stringify(params), "--json"]),
  );
}

type SessionRow = {
  key: string;
  sessionId?: string;
  agentId?: string;
  updatedAt?: number | null;
  archived?: boolean;
  isMain?: boolean;
  lastMessagePreview?: string;
  totalTokens?: number;
  contextTokens?: number;
};

async function openShell(page: Page) {
  await page.goto(process.env.CLAWTRATE_E2E_URL!);
  await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 20_000 });
}

/**
 * A bot's row, by its accessible name: the name, then its number of tasks. The
 * title pill's name also starts with the bot's name, so the count is part of it.
 */
function botRow(page: Page, bot: string) {
  return page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}\\b`) });
}

/**
 * Open a bot: its row opens its main conversation and lists its tasks under it. A click never
 * folds it (docs/design/bot-opens-main.md).
 */
async function openBot(page: Page, bot: string) {
  await botRow(page, bot).click();
}

async function openTask(page: Page, bot: string, task: string) {
  await openBot(page, bot);
  const list = page.getByRole("list", { name: `${bot}'s tasks` });
  const rows = list.getByTestId("task");
  // Past six tasks the rail lists the most recent; the rest are behind "Show all".
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  const showAll = list.getByRole("button", { name: /^Show all/ });
  if ((await rows.filter({ hasText: task }).count()) === 0 && (await showAll.count()) > 0)
    await showAll.click();
  await rows.filter({ hasText: task }).first().click({ timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1, name: task })).toBeVisible({
    timeout: 20_000,
  });
  // The heading shows while the history is still being read, and a count taken then misses
  // the task's earlier turns; live runs can show before the read ends, too. The read takes
  // seconds on a loaded machine.
  await expect(page.getByTestId("transcript")).toHaveAttribute("data-status", "ready", {
    timeout: 20_000,
  });
}

/**
 * A bot's task for one check alone, made on the gateway with its label as its title: no other
 * check's run, stop or message is in it, and no seeded task changes. New on every run, so a
 * repeated check never meets an earlier run's task.
 */
async function gatewayTask(botId: string, label: string): Promise<{ key: string; title: string }> {
  const { key, title } = newTaskName(botId, label);
  await gatewayCall("sessions.create", { key, agentId: botId, label: title });
  return { key, title };
}

/** A unique key and title for a task a check makes. */
function newTaskName(botId: string, label: string): { key: string; title: string } {
  const suffix = randomBytes(4).toString("hex");
  return {
    title: `${label} ${suffix}`,
    key: `agent:${botId}:check-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${suffix}`,
  };
}

/**
 * Remove a task a check made on the gateway, so a run it left failed or stopped does not
 * stay in its bot's rail state for a later check (the bot's row reports the most urgent of
 * all its tasks, and a failed one outranks a later routine run's "working"). Stops any run,
 * archives, then deletes it with its transcript; a task already gone is left alone.
 */
async function removeGatewayTask(key: string): Promise<void> {
  const row = await gatewayCall<{ session: SessionRow & { sessionId?: string } }>(
    "sessions.describe",
    { key },
  )
    .then((result) => result.session)
    .catch(() => null);
  if (!row?.sessionId) return;
  await gatewayCall("chat.abort", { sessionKey: key }).catch(() => {});
  if (!row.archived)
    await gatewayCall("sessions.patch", {
      key,
      archived: true,
      expectedSessionId: row.sessionId,
    }).catch(() => {});
  await gatewayCall("sessions.delete", {
    key,
    archivedOnly: true,
    deleteTranscript: true,
    expectedSessionId: row.sessionId,
  }).catch(() => {});
}

/**
 * A task of Otto's for one check alone, opened in the page: no other check's run, stop or
 * queued message can be in it. Its title is its label.
 */
async function ownTask(page: Page, label: string): Promise<{ key: string; title: string }> {
  return ownTaskOf(page, "otto", "Otto", label);
}

/** A new task of a bot's own, opened in the page. */
async function ownTaskOf(
  page: Page,
  botId: string,
  bot: string,
  label: string,
): Promise<{ key: string; title: string }> {
  const { key, title } = await gatewayTask(botId, label);
  await openNewTask(page, bot, title);
  return { key, title };
}

/** Open a task the gateway has just made, once the bot's list shows it. */
async function openNewTask(page: Page, bot: string, title: string): Promise<void> {
  await expect(
    page.getByRole("list", { name: `${bot}'s tasks` }).or(page.getByTestId("bot-list")),
  ).not.toHaveCount(0);
  await expect
    .poll(
      async () => {
        await openBot(page, bot);
        const list = page.getByRole("list", { name: `${bot}'s tasks` });
        const showAll = list.getByRole("button", { name: /^Show all/ });
        if ((await showAll.count()) > 0) await showAll.click();
        return list.getByTestId("task").filter({ hasText: title }).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: title })
    .first()
    .click();
  // A task with no message yet has no title heading ("Nothing here yet"); its title pill names it.
  await expect(page.getByRole("button", { name: `${bot}, ${title}. Show details.` })).toBeVisible();
}

/** The id of the run the gateway has in flight in a task: the exact run a check acts on. */
async function inFlightRunId(key: string): Promise<string> {
  let runId = "";
  await expect
    .poll(
      async () => {
        const history = await gatewayCall<{ inFlightRun?: { runId?: string } }>("chat.history", {
          sessionKey: key,
          limit: 1,
        });
        runId = history.inFlightRun?.runId ?? "";
        return runId;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  return runId;
}

/** When the running check began: a check that fails leaves nothing it started after this. */
let checkStarted = 0;
test.beforeEach(() => {
  checkStarted = Date.now();
});
// A device request another check's device left on screen, already settled on the gateway ("This
// request is no longer pending."), covers the page and takes every click a check makes (#1374).
// Whenever one is in the way, it is closed first. A request still pending is left to the check.
test.beforeEach(async ({ page }) => {
  await page.addLocatorHandler(
    page.getByTestId("device-request").filter({ hasText: "This request is no longer pending." }),
    async (dialog) => {
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
    },
  );
});
// Playwright reads its fixtures from the first argument's pattern; this hook needs none.
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  test.setTimeout(testInfo.timeout + 120_000);
  if (testInfo.status !== testInfo.expectedStatus) await leaveIdle(gatewayCall, checkStarted);
});
// The check runs with "Show commands" on, as the file it came from ran it (conversation.md, 7.11).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("clawtrate.commands", "show"));
});

/** Pair a page's host with the gateway, as its owner approves the request. */
async function pairOn(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
}

/**
 * The shared preview host, paired and with interactive access, whichever checks run and in
 * whatever order: done here when it is not done yet, so no check relies on another's having
 * done it.
 */
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(process.env.CLAWTRATE_E2E_URL!);
    const connect = page.getByRole("button", { name: "Use the development gateway" });
    const bots = page.getByTestId("bot");
    await expect
      .poll(async () => (await connect.isVisible()) || (await bots.count()) === 4, {
        timeout: 30_000,
      })
      .toBe(true);
    if (await connect.isVisible()) await pairOn(page, process.env.CLAWTRATE_E2E_URL!);
    await openTask(page, "Otto", "Disk almost full on the media box");
    const bar = page.getByRole("region", { name: "Access" });
    const asking = bar.getByRole("button", { name: /^Request (access|again)$/ });
    if ((await asking.count()) > 0) {
      await asking.click();
      await expect
        .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
        .toMatch(/^Approved /m);
    }
    await expect(composer(page)).toBeVisible({ timeout: 30_000 });
  } finally {
    await context.close();
  }
});

/** The stop note of one run, by its id: never another run's note left from earlier. */
const stopNote = (page: Page, runId: string) =>
  page.locator(`[data-testid="stop-note"][data-run="${runId}"]`);

const composer = (page: Page) => page.getByTestId("composer-input");

/**
 * Whether the gateway has nothing in flight or waiting in a task, so a check leaves it as it found
 * it. An input it withdrew stays listed, `cancelled`, and is not waiting.
 */
async function gatewayIdle(key: string): Promise<boolean> {
  const history = await gatewayCall<{
    inFlightRun?: unknown;
    pendingInputs?: { items?: Array<{ state?: string }> };
  }>("chat.history", { sessionKey: key, limit: 1 });
  return (
    !history.inFlightRun &&
    (history.pendingInputs?.items ?? []).every((item) => item.state === "cancelled")
  );
}

/** Whether a run's tool call is under way on the gateway: its in-flight run's events show the tool started. */
async function toolStarted(key: string, runId: string): Promise<boolean> {
  type Event = { stream?: string; data?: { phase?: string; kind?: string } };
  const history = await gatewayCall<{ inFlightRun?: { runId?: string; events?: Event[] } }>(
    "chat.history",
    { sessionKey: key, limit: 1 },
  );
  return (
    history.inFlightRun?.runId === runId &&
    (history.inFlightRun.events ?? []).some(
      (event) =>
        (event.stream === "tool" && event.data?.phase === "start") ||
        (event.stream === "item" && event.data?.kind === "tool" && event.data.phase === "start"),
    )
  );
}

test("F-669: a bot's draft for somewhere else is a card; discarded, it stays folded when the conversation is opened again", async ({
  page,
}) => {
  await openShell(page);
  const { key, title } = await ownTask(page, "Draft a reply");
  await composer(page).fill("#draft-reply");
  await page.keyboard.press("Enter");
  await expect.poll(() => gatewayIdle(key), { timeout: 60_000 }).toBe(true);
  const card = page.locator('[data-testid="draft-card"][data-kind="reply"]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.locator(".draft-head")).toHaveText("DraftReply on XNot sent");
  await expect(card.getByTestId("draft-text")).toHaveText(
    "Fair. Mine sits on two open projects and says so in the readme.",
  );
  // The bot's own words are bubbles of their own, outside the card.
  await expect(card).not.toContainText("Want it shorter?");
  await expect(page.locator(".bubble").filter({ hasText: "Want it shorter?" })).toHaveCount(1);
  // Discard is on the saved row: one reaction, kept on the gateway with the conversation. Its
  // control shows once the reply is saved, so history holds the row by then.
  await expect(card.getByTestId("draft-discard")).toBeVisible({ timeout: 30_000 });
  const [row] = (
    await gatewayCall<{ messages: Array<{ role: string; __openclaw?: { id?: string } }> }>(
      "chat.history",
      { sessionKey: key, limit: 5 },
    )
  ).messages.filter((each) => each.role === "assistant");
  const id = row!.__openclaw!.id!;
  await card.getByTestId("draft-discard").click();
  await expect(page.getByTestId("draft-folded")).toHaveText("Draft discardedreply to @rin", {
    timeout: 30_000,
  });
  const listed = async () =>
    (
      await gatewayCall<{ reactions: Record<string, Array<{ emoji: string }>> }>(
        "session.reactions.list",
        { sessionKey: key },
      )
    ).reactions[id]?.map((each) => each.emoji) ?? [];
  await expect.poll(listed, { timeout: 30_000 }).toEqual(["🗑️"]);
  // Opened again from nothing: the conversation comes back with it folded.
  await page.reload();
  await openShell(page);
  await openTask(page, "Otto", title);
  await expect(page.getByTestId("draft-folded")).toHaveText("Draft discardedreply to @rin", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("draft-card")).toHaveCount(0);
  // Opened to read here, then brought back and discarded again in another window: it follows,
  // and folds again.
  await page.getByTestId("draft-folded").click();
  await expect(card.getByTestId("draft-state")).toHaveText("Discarded");
  const other = await page.context().newPage();
  await openShell(other);
  await openTask(other, "Otto", title);
  await other.getByTestId("draft-folded").click({ timeout: 30_000 });
  await other.getByTestId("draft-bring-back").click();
  await expect(card.getByTestId("draft-state")).toHaveText("Not sent", { timeout: 30_000 });
  await other.getByTestId("draft-discard").click();
  await expect(page.getByTestId("draft-folded")).toHaveText("Draft discardedreply to @rin", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("draft-card")).toHaveCount(0);
  await other.close();
  await removeGatewayTask(key);
});

test("F-099: a run stuck on a tool call that never returns reaches stopped within 30 seconds of Stop", async ({
  page,
}) => {
  await openShell(page);
  const { key } = await ownTask(page, "Stuck tool");
  // The stand-in coding agent's call that does not finish for an hour.
  await composer(page).fill("Start the long coding task. #mcp-stop");
  await page.keyboard.press("Enter");
  const runId = await inFlightRunId(key);
  await expect.poll(() => toolStarted(key, runId), { timeout: 60_000 }).toBe(true);
  const pressed = Date.now();
  await page.getByRole("button", { name: "Stop Otto" }).click();
  const note = stopNote(page, runId);
  await expect(note).toContainText("Completed actions are not undone.", { timeout: 30_000 });
  expect(Date.now() - pressed).toBeLessThan(30_000);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect.poll(() => gatewayIdle(key), { timeout: 30_000 }).toBe(true);
});

test("F-296 F-298: Stop also stops the exact run of the bot this run messaged, and the turn the gateway then starts by itself, and the notes name them", async ({
  page,
}) => {
  await openShell(page);
  const { key } = await ownTaskOf(page, "pip", "Pip", "Stop the messaged bot");
  // Pip messages Marlow, whose answer takes 15 seconds, then keeps writing.
  await composer(page).fill("Ask Marlow, then write slowly. #message-slow #slow 30");
  await page.keyboard.press("Enter");
  const runId = await inFlightRunId(key);
  type Row = { role: string; toolName?: string; details?: { runId?: string; sessionKey?: string } };
  // The recipient's run, as the send's result names it.
  let recipient: { runId: string; sessionKey: string } | null = null;
  await expect
    .poll(
      async () => {
        const history = await gatewayCall<{
          inFlightRun?: {
            events?: Array<{
              stream?: string;
              data?: { phase?: string; name?: string; result?: { details?: Row["details"] } };
            }>;
          };
        }>("chat.history", { sessionKey: key, limit: 5 });
        const result = (history.inFlightRun?.events ?? []).find(
          (event) =>
            event.stream === "tool" &&
            event.data?.phase === "result" &&
            event.data.name === "sessions_send",
        );
        const details = result?.data?.result?.details;
        if (details?.runId && details.sessionKey)
          recipient = { runId: details.runId, sessionKey: details.sessionKey };
        return recipient !== null;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  const peer = recipient as unknown as { runId: string; sessionKey: string };
  // Marlow is working on it when Stop is pressed.
  await expect.poll(() => gatewayIdle(peer.sessionKey), { timeout: 30_000 }).toBe(false);
  await page.getByRole("button", { name: "Stop Pip" }).click();
  const note = stopNote(page, runId);
  await expect(note).toContainText("Completed actions are not undone.", { timeout: 30_000 });
  await expect(note.getByTestId("stopped-with")).toContainText(
    "Stopped with it: Marlow's run for this message.",
    { timeout: 30_000 },
  );
  // Marlow's own run, the one the send named, ended on the gateway by an abort request (`rpc`),
  // long before its 15 seconds.
  const ended = await gatewayCall<{ runId?: string; stopReason?: string; endedAt?: number }>(
    "agent.wait",
    { runId: peer.runId, timeoutMs: 10_000 },
  );
  expect(ended).toMatchObject({ runId: peer.runId, stopReason: "rpc" });
  // Marlow's run ended without a reply, so the gateway starts a turn of Pip's by itself, sent as
  // Marlow's: the note that the message failed, which a bot may retry (#645). The scripted bot
  // works on it for twenty seconds; Clawtrate stops it at once, by its id, and both notes say so.
  const followUp = page
    .getByTestId("stop-note")
    .filter({ hasText: "The gateway started this turn on its own after your Stop" });
  await expect(followUp).toHaveCount(1, { timeout: 30_000 });
  await expect(note.getByTestId("stopped-with")).toContainText(
    "Then stopped: the turn the gateway started here on its own once Marlow's run was stopped.",
  );
  const followUpRun = await followUp.getAttribute("data-run");
  expect(followUpRun).not.toBe(runId);
  expect(
    await gatewayCall<{ runId?: string; stopReason?: string }>("agent.wait", {
      runId: followUpRun,
      timeoutMs: 10_000,
    }),
  ).toMatchObject({ runId: followUpRun, stopReason: "rpc" });
  await expect.poll(() => gatewayIdle(peer.sessionKey), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => gatewayIdle(key), { timeout: 30_000 }).toBe(true);
});
