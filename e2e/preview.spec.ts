// The shell against a real development gateway: the checks held from the gateway suite until
// their engine end-to-end replacements land (the rail's rows, Settings' Disconnect and Reconnect,
// the status line, a bubble's actions, a draft's card, Stop on a stuck call and on a messaged
// bot's run, and quick sends under Steer).
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, recordedStartOptions } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { devGateway, FORBIDDEN_PORTS, startHost, stopChild } from "./global-setup.ts";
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
type AgentRow = {
  id: string;
  kind?: string;
  name?: string;
  identity?: { name?: string; theme?: string };
};

const SESSION_LIST = {
  limit: 200,
  includeDerivedTitles: true,
  includeLastMessage: true,
  excludeCron: true,
  excludeSubagents: true,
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
 * A bot's task rows, all of them: past six the rail lists the newest, the rest behind Show all.
 * The bot is unfolded without being opened, so the conversation on screen stays.
 */
async function allTasks(page: Page, bot: string) {
  const row = botRow(page, bot);
  if ((await row.getAttribute("aria-expanded")) === "false") {
    await row.focus();
    await page.keyboard.press("ArrowRight");
  }
  const list = page.getByRole("list", { name: `${bot}'s tasks` });
  const showAll = list.getByRole("button", { name: /^Show all/ });
  if ((await showAll.count()) > 0) await showAll.click();
  return list.getByTestId("task");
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
  // A task with no message yet says "Nothing here yet" under its title heading, which is hidden;
  // its title pill names it.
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
/** The preview hosts the running check started for itself, stopped when it ends. */
let ownHosts: Array<() => Promise<void>> = [];
/** Tasks the running check made that must be gone when it ends (`ownTaskRemovedAfter`). */
type MadeTask = { key: string; sessionId: string | null };
let madeTasks: MadeTask[] = [];
test.beforeEach(() => {
  checkStarted = Date.now();
  ownHosts = [];
  madeTasks = [];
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
  try {
    for (const stop of ownHosts) await stop();
    if (testInfo.status !== testInfo.expectedStatus) await leaveIdle(gatewayCall, checkStarted);
  } finally {
    for (const made of madeTasks) await removeTask(made);
  }
});

/**
 * Remove a task a check made: stop its run, archive it, delete it with its transcript, each
 * step held to the session id it was made with, then wait until the gateway lists it nowhere,
 * archived tasks included. Fails the check if the task is still there after 60 seconds.
 */
async function removeTask(made: MadeTask): Promise<void> {
  const listed = async () =>
    (
      await gatewayCall<{ sessions: SessionRow[] }>("sessions.list", {
        ...SESSION_LIST,
        archived: "all",
      })
    ).sessions.find((s) => s.key === made.key);
  const deadline = Date.now() + 60_000;
  // A creation that failed before answering still has its unique key to find the row by.
  const sessionId = made.sessionId ?? (await listed())?.sessionId ?? null;
  if (sessionId) {
    await gatewayCall("chat.abort", { sessionKey: made.key }).catch(() => {});
    await gatewayCall("sessions.patch", {
      key: made.key,
      archived: true,
      expectedSessionId: sessionId,
    }).catch(() => {});
    await gatewayCall("sessions.delete", {
      key: made.key,
      archivedOnly: true,
      deleteTranscript: true,
      expectedSessionId: sessionId,
    });
  }
  while ((await listed()) !== undefined) {
    if (Date.now() > deadline) throw new Error(`The gateway still lists ${made.key}.`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * A preview host of the running check's own, with no device and no pairing yet: a check that
 * pairs, or that asks for access, does it here, and leaves the shared host as it was.
 */
async function freshHost(): Promise<string> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-e2e-fresh-"));
  const started = startHost(INSTANCE, process.env.CLAWTRATE_E2E_STATIC!, data);
  started.gated.release();
  ownHosts.push(async () => {
    await stopChild(started.host);
    rmSync(data, { recursive: true, force: true });
  });
  const url = await started.url;
  expect(FORBIDDEN_PORTS).not.toContain(Number(new URL(url).port));
  return url;
}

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

// Not serial: the checks run in file order on one worker (playwright.config.ts), each in a
// task of its own or on seeded tasks it leaves as it found them, so one failing on timing
// does not keep the others from running.

test("F-015 F-017 F-019 F-031 F-425: the rail lists the gateway's bots by recent activity, each its picture and name with the primary bot's star and labels, and no preview or time", async ({
  page,
}) => {
  await openShell(page);
  // The gateway's own bot, which carries the star, is out of view by default (F-562): shown for
  // this check, and out of view again afterwards, as the other checks on this host expect.
  await showGatewayBot(page, true);
  try {
    await railOfEveryBot(page);
  } finally {
    await showGatewayBot(page, false);
  }
});

async function showGatewayBot(page: Page, on: boolean): Promise<void> {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await settings.getByRole("button", { name: "Other chats", exact: true }).click();
  const toggle = settings.getByRole("switch", { name: "The gateway's own bot" });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(page.getByTestId("bot")).toHaveCount(on ? 5 : 4);
}

async function railOfEveryBot(page: Page): Promise<void> {
  const [{ sessions }, agents] = await Promise.all([
    gatewayCall<{ sessions: SessionRow[] }>("sessions.list", SESSION_LIST),
    gatewayCall<{ defaultId: string; agents: AgentRow[] }>("agents.list", {}),
  ]);
  const latest = new Map<string, number>();
  for (const row of sessions) {
    if (row.archived || !row.agentId) continue;
    latest.set(row.agentId, Math.max(latest.get(row.agentId) ?? 0, row.updatedAt ?? 0));
  }
  const bots = agents.agents.filter((agent) => agent.kind !== "system");
  const name = (agent: AgentRow) => agent.identity?.name ?? agent.name ?? agent.id;
  // F-031: recent activity, the default order: the latest message in any task, newest first.
  const expected = [...bots]
    .sort((a, b) => (latest.get(b.id) ?? -Infinity) - (latest.get(a.id) ?? -Infinity))
    .map(name);
  await expect(page.locator(".bot-list > .bot-group > .bot .bot-name")).toHaveText(expected);
  await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
    "Sort bots: Recent activity",
  );

  for (const agent of bots) {
    const row = botRow(page, name(agent));
    // F-015: the gateway's default bot carries the star, and only it.
    await expect(row.getByTestId("primary-star")).toHaveCount(
      agent.id === agents.defaultId ? 1 : 0,
    );
    // F-019: the label is the agent's identity theme; the gateway's own bot has none.
    if (agent.identity?.theme)
      await expect(row.locator(".bot-label")).toHaveText(agent.identity.theme);
    else await expect(row.locator(".bot-label")).toHaveCount(0);
    // F-017: the picture and the name, and no preview of the latest message or time.
    await expect(row.locator(".presence")).toBeVisible();
    await expect(row.locator(".bot-name")).toHaveText(name(agent));
    await expect(row.locator("time")).toHaveCount(0);
    await expect(row.locator(".bot-line")).toHaveText(
      `${name(agent)}${agent.identity?.theme ?? ""}`,
    );
  }
  expect(agents.defaultId).toBe("main");
  await expect(page.getByTestId("primary-star")).toHaveCount(1);

  // F-425: a bot's tasks show their titles and times, and its fold is remembered.
  const ottoTasks = await allTasks(page, "Otto");
  await expect(ottoTasks.first()).toBeVisible();
  await expect(ottoTasks.locator(".task-time")).toHaveText(
    Array(await ottoTasks.count()).fill(/^(\d{1,2}:\d{2}\s[AP]M|Yesterday)$/),
  );
  await botRow(page, "Pip").focus();
  await page.keyboard.press("ArrowRight");
  await page.reload();
  // The gateway's own bot is still shown: the switch is kept on this device.
  await expect(page.getByTestId("bot")).toHaveCount(5, { timeout: 20_000 });
  await expect(botRow(page, "Pip")).toHaveAttribute("aria-expanded", "true");
}

test("F-227 F-387 F-457: Settings shows the gateway, this device and its granted scopes; Disconnect keeps the pairing until Reconnect", async ({
  page,
}) => {
  // A host of this check's own, paired for reading only: its scopes are exactly that.
  await pairOn(page, await freshHost());
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  const state = dialog.getByTestId("gateway-state");
  await expect(state).toHaveText("Connected");
  // The connection's facts are one level down, on Details.
  await dialog.getByRole("button", { name: "Details", exact: true }).click();
  await expect(dialog.getByTestId("gateway-facts")).toContainText(
    `Address${process.env.CLAWTRATE_E2E_GATEWAY ?? "ws://127.0.0.1:"}`,
  );
  await expect(dialog.getByTestId("gateway-facts")).toContainText("This deviceClawtrate Web · ");
  // The scopes the gateway granted, from its hello.
  await expect(dialog.getByTestId("granted-scopes")).toHaveText("operator.read");
  // The version this run's gateway runs, as its start recorded it (#609).
  const version = recordedStartOptions(openInstance(INSTANCE)).openclaw;
  expect(version, "the instance records the OpenClaw it runs").toBeTruthy();
  await expect(dialog.getByTestId("gateway-facts")).toContainText(
    `OpenClaw ${version} · protocol 4`,
  );

  await dialog.getByRole("button", { name: "Back to Gateway" }).click();
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(state).toHaveText("Disconnected");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("status-strip")).toContainText("Disconnected");
  await expect(page.getByTestId("bot")).toHaveCount(4);
  // It stays disconnected, and reconnects with its own device token: no new pairing request.
  await page.waitForTimeout(1500);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(state).toHaveText("Disconnected");
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await expect(state).toHaveText("Connected", { timeout: 15_000 });
  const listed = parseJsonOutput<{ pending?: unknown[] }>(
    await openclaw(["devices", "list", "--json"]),
  );
  expect(listed.pending ?? []).toEqual([]);
});

// The live conversation against this run's real development gateway. The
// scripted model answers a message sent from the app with a short reply and
// a reasoning segment; it cannot yet stream slowly, ask or need approval.

/** Record, on every change, what the live turn and the status line show. */
async function watchRun(page: Page) {
  await page.evaluate(() => {
    const seen: Array<Record<string, unknown>> = [];
    (window as unknown as { __seen: unknown }).__seen = seen;
    new MutationObserver(() => {
      const live = document.querySelector("[data-testid=live-turn] .bubble");
      seen.push({
        at: performance.now(),
        live: live?.textContent ?? null,
        writing: !!document.querySelector("[data-testid=live-turn][data-writing]"),
        status: !!document.querySelector("[data-testid=status-line]"),
        phrase: document.querySelector("[data-testid=status-phrase]")?.textContent ?? null,
        steer: [...document.querySelectorAll("[data-testid=outgoing] .msg-caption")].some(
          (caption) => caption.textContent === "Steer requested",
        ),
        // Steer on your bubble once the run took it in, or on its row once history shows that.
        joined: [
          ...document.querySelectorAll(
            "[data-testid=outgoing] .msg-caption, [data-testid=transcript-turn] .msg-caption",
          ),
        ].some((caption) => caption.textContent === "Steer"),
      });
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return () =>
    page.evaluate(
      () =>
        (window as unknown as { __seen: Array<Record<string, unknown>> }).__seen as Array<{
          at: number;
          live: string | null;
          writing: boolean;
          status: boolean;
          phrase: string | null;
          steer: boolean;
          joined: boolean;
        }>,
    );
}

const composer = (page: Page) => page.getByTestId("composer-input");

test("F-081 F-082 F-083 F-085 F-089 F-095 F-433: a sent message shows the status line within a second, its reply waits behind three dots, and the line leaves when the run completes", async ({
  page,
}) => {
  await openShell(page);
  await ownTask(page, "Status line");
  const seen = await watchRun(page);
  // A reply that streams for a few seconds, so it is on screen while the run goes on.
  await composer(page).fill("How full is the backup disk this week? #stream 3");
  const sent = Date.now();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("status-line")).toBeVisible({ timeout: 1000 });
  expect(Date.now() - sent).toBeLessThan(1000);
  await expect(page.getByTestId("status-line")).toHaveCount(0, { timeout: 30_000 });

  const samples = await seen();
  // The phrase was never empty, never named the bot, and started at Thinking.
  const phrases = samples.flatMap((sample) => (sample.phrase === null ? [] : [sample.phrase]));
  expect(phrases[0]).toBe("Thinking");
  expect(phrases.every((phrase) => phrase.trim().length > 0 && !/Otto/.test(phrase))).toBe(true);
  // While the run was still going, the reply waited behind three dots, none of its words shown.
  expect(samples.some((sample) => sample.writing && sample.live === "" && sample.status)).toBe(
    true,
  );
  // Once complete, history holds the message and its reply once each.
  await expect(
    page.getByText("How full is the backup disk this week? #stream 3", { exact: true }),
  ).toHaveCount(1);
  await expect(
    page
      .getByTestId("transcript-turn")
      .filter({ hasText: "Here is a long answer, streamed slowly." }),
  ).toHaveCount(1);
  await expect(page.getByTestId("outgoing")).toHaveCount(0);
  await expect(page.getByTestId("live-turn")).toHaveCount(0);
});

test("F-066 F-283 F-067: on a real turn of a progress bubble and a final one, each bubble's actions name its own row: a reaction is set and taken back on the gateway, and a reply sent from its thread names it", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openShell(page);
  const { key } = await ownTask(page, "React and reply");
  // Text beside a call, then the answer: one turn, two rows of the gateway's, two bubbles.
  await composer(page).fill("Say something short. #text #read");
  await page.keyboard.press("Enter");
  await expect.poll(() => gatewayIdle(key), { timeout: 60_000 }).toBe(true);
  type Row = {
    role: string;
    content?: unknown;
    __openclaw?: { id?: string; replyToId?: string };
  };
  const rows = async () =>
    (await gatewayCall<{ messages: Row[] }>("chat.history", { sessionKey: key, limit: 20 }))
      .messages;
  const hasText = (row: Row) =>
    typeof row.content === "string"
      ? row.content.trim() !== ""
      : Array.isArray(row.content) &&
        row.content.some(
          (part: { type?: string; text?: string }) => part.type === "text" && part.text?.trim(),
        );
  const answers = (await rows()).filter((row) => row.role === "assistant" && hasText(row));
  expect(answers).toHaveLength(2);
  const progressId = answers[0]!.__openclaw!.id!;
  const finalId = answers[1]!.__openclaw!.id!;
  expect(progressId).not.toBe(finalId);
  const progress = page.locator(`[data-testid="message"][data-message="${progressId}"]`);
  const final = page.locator(`[data-testid="message"][data-message="${finalId}"]`);
  await expect(progress).toBeVisible({ timeout: 30_000 });
  await expect(final).toBeVisible();
  await expect(progress).toContainText("Here is a plain reply");
  await expect(final).toContainText("I read my instructions file.");
  const opacity = (actions: ReturnType<typeof progress.getByTestId>) =>
    actions.evaluate((el) => Number(getComputedStyle(el).opacity));
  const actions = progress.getByTestId("message-actions");
  await progress.locator(".msg > .bubble").hover();
  await expect.poll(() => opacity(actions)).toBe(1);

  // F-283: a reaction on the progress bubble, as the gateway records it under its row, and taken back.
  const listed = async (id: string) => {
    const answer = await gatewayCall<{ reactions: Record<string, Array<{ emoji: string }>> }>(
      "session.reactions.list",
      { sessionKey: key },
    );
    return (answer.reactions[id] ?? []).map((each) => each.emoji);
  };
  await actions.getByRole("button", { name: "Add a reaction" }).click();
  await page
    .getByRole("menu", { name: "Add a reaction" })
    .getByRole("menuitem", { name: /Thumbs up/ })
    .click();
  const badge = progress.getByTestId("reaction");
  await expect(badge).toHaveText("👍1", { timeout: 30_000 });
  await expect(badge).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => listed(progressId), { timeout: 30_000 }).toEqual(["👍"]);
  expect(await listed(finalId)).toEqual([]);
  await expect(final.getByTestId("reactions")).toHaveCount(0);
  await badge.click();
  await expect(progress.getByTestId("reactions")).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => listed(progressId), { timeout: 30_000 }).toEqual([]);

  // F-066: the final bubble's More copies the final row's id.
  await final.locator(".msg > .bubble").hover();
  const finalActions = final.getByTestId("message-actions");
  await expect.poll(() => opacity(finalActions)).toBe(1);
  await finalActions.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Copy message ID" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(finalId);

  // F-067: Reply on the progress bubble opens its thread, and the reply names its row.
  await progress.locator(".msg > .bubble").hover();
  await actions.getByRole("button", { name: "Reply in a thread" }).click();
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread.getByTestId("thread-message").first()).toContainText("Here is a plain reply");
  await thread.getByTestId("thread-input").fill("A reply to that. #text");
  await page.keyboard.press("Enter");
  await expect
    .poll(
      async () =>
        (await rows()).some(
          (row) => row.role === "user" && row.__openclaw?.replyToId === progressId,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect(thread).toContainText("1 reply", { timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("reply-quote")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => gatewayIdle(key), { timeout: 60_000 }).toBe(true);
});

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

/** A task's rows on the gateway: each row's role and visible text, in order. */
async function historyRows(key: string): Promise<Array<{ role: string; text: string }>> {
  const history = await gatewayCall<{
    messages: Array<{ role: string; content?: unknown }>;
  }>("chat.history", { sessionKey: key, limit: 60 });
  const textOf = (content: unknown): string =>
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((part: { type?: string; text?: string }) =>
              part.type === "text" ? (part.text ?? "") : "",
            )
            .join("")
        : "";
  return history.messages
    .map((row) => ({ role: row.role, text: textOf(row.content).trim() }))
    .filter((row) => (row.role === "user" || row.role === "assistant") && row.text !== "");
}

/** The transcript's turns as the page shows them: each one's role and text, in order. */
async function shownTurns(page: Page): Promise<Array<{ role: string; text: string }>> {
  return page.getByTestId("transcript-turn").evaluateAll((all) =>
    all.map((turn) => ({
      role: turn.getAttribute("data-role") ?? "",
      text: (turn.textContent ?? "").trim(),
    })),
  );
}

/** Where each message is among a task's rows of that role: once, and in the order sent. */
function placesOf(rows: Array<{ role: string; text: string }>, texts: string[]): number[] {
  return texts.map((text) => {
    const at = rows.flatMap((row, index) =>
      row.role === "user" && row.text.includes(text) ? [index] : [],
    );
    expect(at, `"${text}" appears once`).toHaveLength(1);
    return at[0]!;
  });
}

const QUICK = ["Also the photos folder.", "And the music folder.", "Then send me a summary."];

/**
 * Enter on the words in the composer until it takes them. The field empties as a send starts,
 * before the host has taken it; an Enter in that moment is not taken, the words stay with a
 * notice, and the person sends them again, as this does.
 */
async function enterUntilTaken(page: Page): Promise<void> {
  await expect(async () => {
    if ((await composer(page).inputValue()) !== "") await page.keyboard.press("Enter");
    await expect(composer(page)).toHaveValue("", { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

test("F-106: under Steer, a slow message and three quick ones are each answered, and appear once each in the order the gateway records them; again after a reload", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openShell(page);
  const { key, title } = await ownTask(page, "Quick messages, steered");
  await composer(page).fill("Look at the disk use. #slow 15");
  await page.keyboard.press("Enter");
  // The run is under way on the gateway: the next three go as steers, the default.
  const runId = await inFlightRunId(key);
  for (const text of QUICK) {
    await composer(page).fill(text);
    await expect(page.getByRole("button", { name: "How to send: Steer" })).toBeVisible();
    // The next message is typed only once the composer took this one.
    await enterUntilTaken(page);
  }
  await expect.poll(() => gatewayIdle(key), { timeout: 120_000 }).toBe(true);
  await expect(page.getByTestId("status-line")).toHaveCount(0, { timeout: 60_000 });
  const all = ["Look at the disk use.", ...QUICK];
  /** The messages in the order these rows hold them, each once, the first one first. */
  const check = (rows: Array<{ role: string; text: string }>) => {
    const places = placesOf(rows, all);
    expect(Math.min(...places)).toBe(places[0]);
    expect(
      rows.slice(Math.max(...places) + 1).filter((row) => row.role === "assistant").length,
      "a reply after the last message",
    ).toBeGreaterThan(0);
    return [...all].sort((a, b) => places[all.indexOf(a)]! - places[all.indexOf(b)]!);
  };
  await expect
    .poll(async () => (await historyRows(key)).length, { timeout: 30_000 })
    .toBeGreaterThan(4);
  const recorded = check(await historyRows(key));
  // By the gateway's record each steer's own id ended without an error, and each was answered.
  // Whether a steer joined the running turn or ran as a turn of its own is the gateway's: it takes
  // them in one boundary at a time, and one still waiting when the turn finishes runs after it,
  // stored after a later one that joined (docs/research/steer-stop.md). So the order recorded is
  // the gateway's too, and the page shows that order.
  for (const text of QUICK) {
    expect(await answeredInsideRun(key, text, runId), text).not.toBe("none");
    const id = await sendIdOf(key, text);
    expect(id, text).not.toBeNull();
    expect(await runRecord(id!), text).toMatchObject({ status: "ok" });
  }
  await expect
    .poll(async () => (await shownTurns(page)).filter((t) => t.role === "user").length, {
      timeout: 30_000,
    })
    .toBe(4);
  // The page shows them as the gateway's history records them.
  await expect
    .poll(async () => check(await shownTurns(page)), { timeout: 30_000 })
    .toEqual(recorded);
  // No message the gateway took is shown as not sent, and none is left on the shelf.
  await expect(page.getByTestId("shelf-row")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 20_000 });
  await openTask(page, "Otto", title);
  await expect
    .poll(async () => (await shownTurns(page)).filter((t) => t.role === "user").length, {
      timeout: 30_000,
    })
    .toBe(4);
  expect(check(await shownTurns(page))).toEqual(recorded);
});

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

/** The send id (its idempotency key, the gateway's run id for it) of a message history holds. */
async function sendIdOf(key: string, text: string): Promise<string | null> {
  type Row = {
    role: string;
    content?: unknown;
    idempotencyKey?: string;
    __openclaw?: { idempotencyKey?: string };
  };
  const history = await gatewayCall<{ messages: Row[] }>("chat.history", {
    sessionKey: key,
    limit: 40,
  });
  const row = history.messages.find(
    (each) => each.role === "user" && JSON.stringify(each.content ?? "").includes(text),
  );
  const id = row?.__openclaw?.idempotencyKey ?? row?.idempotencyKey;
  return id?.endsWith(":user") ? id.slice(0, -":user".length) : null;
}

/** The gateway's record of how a run ended, or that it has not. */
const runRecord = (runId: string) =>
  gatewayCall<{ status?: string; stopReason?: string }>("agent.wait", {
    runId,
    timeoutMs: 10_000,
  });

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

/**
 * Where the gateway's history answers a message of yours: "inside" when the first reply after
 * it belongs to `runId` (it was steered into that run), "own" when it belongs to another run (a
 * turn of its own), "none" while history holds no reply after it, or no such message.
 */
async function answeredInsideRun(
  key: string,
  text: string,
  runId: string,
): Promise<"inside" | "own" | "none"> {
  type Row = { role: string; content?: unknown; __openclaw?: { runId?: string } };
  const history = await gatewayCall<{ messages: Row[] }>("chat.history", {
    sessionKey: key,
    limit: 40,
  });
  const asked = history.messages.findIndex(
    (row) => row.role === "user" && JSON.stringify(row.content ?? "").includes(text),
  );
  if (asked < 0) return "none";
  const reply = history.messages
    .slice(asked + 1)
    .find((row) => row.role !== "user" && typeof row.__openclaw?.runId === "string");
  if (!reply) return "none";
  return reply.__openclaw!.runId === runId ? "inside" : "own";
}

// The checks here read the action cards themselves, so they run with "Show commands" on
// (conversation.md, 7.11).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("clawtrate.commands", "show"));
});
