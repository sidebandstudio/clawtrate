// A message sent to a task another device deleted or archived goes into no new task by itself
// (#157, parity F-616), against this run's own development gateway. A plain `chat.send` to a
// deleted task's key makes a new, empty task there on OpenClaw 2026.10.6; the app's message names
// the session on screen, so the gateway refuses it instead, and the app keeps its words, says why
// and offers "Start a new task with this message".
//
// The page hears of the deletion only after the send: what the host tells it is held while
// another client deletes the task and the person sends, so the send meets the gateway with
// nothing but the gateway's own check in its way. Released, the page gets the frames the host
// wrote before it took the send first: the task out of the list with nothing waiting in it, so
// the send itself has to keep the task on screen until its message shows. One preview host and
// device of its own, and a
// paired operator with read and write access that makes, deletes and archives the spec's tasks
// as another device of the person's would, and removes them afterwards.
import { expect, test, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { devGateway, startHost, stopChild } from "./global-setup.ts";
import { leaveIdle } from "./teardown.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const SINCE = Date.now();
const STAMP = SINCE.toString(36);
const DELETED = `agent:marlow:e2e-gone-${STAMP}`;
const ARCHIVED = `agent:marlow:e2e-archived-${STAMP}`;

let host: { child: ChildProcess; data: string } | null = null;
let page: Page;
let other: OperatorSession;
/** Tasks this spec made, removed afterwards. */
const made = new Set<string>([DELETED, ARCHIVED]);
/** What the host sends the page, held while `holding` and then passed on in order. */
let holding = false;
const held: Array<() => void> = [];
/** What the page sent the host, as it went. */
const toHost: string[] = [];

async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  const result = await openInstance(INSTANCE).runner.run([
    "gateway",
    "call",
    method,
    "--params",
    JSON.stringify(params),
    "--json",
  ]);
  if (result.status !== 0) throw new Error(`${method} failed:\n${result.stdout}${result.stderr}`);
  return parseJsonOutput<T>(result.stdout);
}

function release(): void {
  holding = false;
  for (const send of held.splice(0)) send();
}

/** Once the page's send of these words has reached the host: from there the host sends it on. */
const sentToHost = (words: string) =>
  expect
    .poll(
      () =>
        toHost.some(
          (frame) => frame.includes('"sendMessage"') && frame.includes(JSON.stringify(words)),
        ),
      { timeout: 30_000 },
    )
    .toBe(true);

const botRow = () =>
  page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Marlow\b/ })
    .first();
async function openTask(key: string): Promise<void> {
  const row = botRow();
  await row.click();
  if ((await row.getAttribute("aria-expanded")) === "false") {
    await row.focus();
    await page.keyboard.press("ArrowRight");
  }
  const showAll = page
    .getByRole("list", { name: "Marlow's tasks" })
    .getByRole("button", { name: /^Show all/ });
  if (await showAll.count()) await showAll.click();
  await page.locator(`.task[data-key="${key}"]`).click({ timeout: 30_000 });
}

/** The session a key holds now, as another client reads it; null when it holds none. */
async function sessionOf(key: string): Promise<string | null> {
  const row = await other.request<{ session: { sessionId?: string } | null }>("sessions.describe", {
    key,
  });
  return row.session?.sessionId ?? null;
}

/** Marlow's task keys as the gateway lists them, archived ones too. */
async function marlowTasks(): Promise<string[]> {
  const rows = await other.request<{ sessions: { key: string }[] }>("sessions.list", {
    agentId: "marlow",
    archived: "all",
    limit: 200,
  });
  return rows.sessions.map((row) => row.key);
}

/** The words of every user message a task's history holds, as another client reads it. */
async function userTexts(key: string): Promise<string[]> {
  const history = await other.request<{ messages?: { role: string; content: unknown }[] }>(
    "chat.history",
    { sessionKey: key, limit: 50 },
  );
  return (history.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : (message.content as { text?: string }[]).map((part) => part.text ?? "").join(""),
    );
}

/** A task of Marlow's with one exchange in it, open on the page. */
async function taskWithAnExchange(key: string, title: string, words: string): Promise<void> {
  await other.request("sessions.create", { key, agentId: "marlow", label: title });
  await openTask(key);
  await page.getByTestId("composer-input").fill(words);
  await page.getByTestId("composer-input").press("Enter");
  // The scripted model answers an unscripted message by quoting it: the message went, checked.
  await expect(
    page.getByTestId("transcript").getByText("It has no reply written for").first(),
  ).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => userTexts(key), { timeout: 30_000 }).toEqual([words]);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  expect(INSTANCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  other = await openOperator(
    openInstance(INSTANCE),
    "Another device",
    ["operator.read", "operator.write"],
    [],
  );
  const data = mkdtempSync(join(tmpdir(), "clawtrate-task-gone-"));
  const started = startHost(INSTANCE, STATIC, data);
  host = { child: started.host, data };
  started.gated.release();
  const url = await started.url;
  page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await page.routeWebSocket(/\/bridge$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      toHost.push(String(message));
      server.send(message);
    });
    server.onMessage((message) => {
      if (holding) held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
  // Interactive access, asked as the person asks it: Request access in the access bar.
  await botRow().click();
  await page
    .getByRole("region", { name: "Access" })
    .getByRole("button", { name: "Request access" })
    .click();
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  release();
  if (host) {
    await stopChild(host.child).catch(() => host!.child.kill("SIGKILL"));
    rmSync(host.data, { recursive: true, force: true });
  }
  await leaveIdle(gatewayCall, SINCE).catch(() => {});
  for (const key of made) {
    const sessionId = await sessionOf(key).catch(() => null);
    if (!sessionId) continue;
    await gatewayCall("sessions.patch", { key, archived: true, expectedSessionId: sessionId })
      .catch(() => {})
      .then(() =>
        gatewayCall("sessions.delete", {
          key,
          archivedOnly: true,
          deleteTranscript: true,
          expectedSessionId: sessionId,
        }),
      )
      .catch(() => {});
  }
  await other?.close();
});

test("F-616: a message sent to a task deleted on another device starts nothing, keeps its words and offers a new task, which only the person's press makes", async () => {
  test.setTimeout(300_000);
  const first = `Plan the bike route, ${STAMP}`;
  const later = `And add a coffee stop, ${STAMP}`;
  await taskWithAnExchange(DELETED, `Bike route ${STAMP}`, first);
  const before = await marlowTasks();

  // Another device deletes the task, as Clawtrate does: archive, then delete the archived task.
  holding = true;
  const session = await sessionOf(DELETED);
  expect(session).not.toBeNull();
  await other.request("sessions.patch", {
    key: DELETED,
    archived: true,
    expectedSessionId: session,
  });
  await other.request("sessions.delete", {
    key: DELETED,
    archivedOnly: true,
    deleteTranscript: true,
    expectedSessionId: session,
  });
  expect(await sessionOf(DELETED)).toBeNull();

  // The page still shows the task, and the person sends.
  await expect(page.getByTestId("transcript").getByText(first).first()).toBeVisible();
  await page.getByTestId("composer-input").fill(later);
  await page.getByTestId("composer-input").press("Enter");
  await sentToHost(later);
  release();

  // Only the gateway's refusal parks a message for this reason: the page says why, keeps the
  // words, and offers the choice; nothing is sent again, and no task was made.
  const row = page.getByTestId("shelf-row").filter({ hasText: later });
  await expect(row).toHaveAttribute("data-reason", "task-gone", { timeout: 30_000 });
  await expect(row).toContainText("This task was deleted, so this message wasn't sent.");
  await expect(row.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  const start = row.getByRole("button", { name: "Start a new task with this message" });
  await expect(start).toBeVisible();
  await expect(page.getByTestId("transcript").getByText(first).first()).toBeVisible();
  expect(await sessionOf(DELETED)).toBeNull();
  expect((await marlowTasks()).filter((key) => !before.includes(key))).toEqual([]);

  // Only the press starts a task, with the words; the host moves the message, and the page stays
  // where the person is.
  await start.click();
  let started: string[] = [];
  await expect
    .poll(
      async () => {
        started = (await marlowTasks()).filter((key) => !before.includes(key));
        return started.length;
      },
      { timeout: 30_000 },
    )
    .toBe(1);
  for (const key of started) made.add(key);
  expect(started[0]).not.toBe(DELETED);
  await expect.poll(() => userTexts(started[0]!), { timeout: 60_000 }).toEqual([later]);
  expect(await sessionOf(DELETED)).toBeNull();
  await expect(page.getByTestId("shelf-row").filter({ hasText: later })).toHaveCount(0, {
    timeout: 30_000,
  });
  // The new task is in the list, and holds the words.
  await openTask(started[0]!);
  await expect(page.locator('.msg[data-role="user"]').filter({ hasText: later })).toHaveCount(1, {
    timeout: 30_000,
  });
});

test("F-616: a message sent to a task archived on another device isn't added to it, and waits for the person's choice", async () => {
  test.setTimeout(300_000);
  const first = `Draft the packing list, ${STAMP}`;
  const later = `Include the tent pegs, ${STAMP}`;
  await taskWithAnExchange(ARCHIVED, `Packing list ${STAMP}`, first);
  const before = await marlowTasks();

  holding = true;
  const session = await sessionOf(ARCHIVED);
  await other.request("sessions.patch", {
    key: ARCHIVED,
    archived: true,
    expectedSessionId: session,
  });
  await page.getByTestId("composer-input").fill(later);
  await page.getByTestId("composer-input").press("Enter");
  await sentToHost(later);
  release();

  const row = page.getByTestId("shelf-row").filter({ hasText: later });
  await expect(row).toHaveAttribute("data-reason", "task-archived", { timeout: 30_000 });
  await expect(row).toContainText("This task was archived, so this message wasn't sent.");
  await expect(
    row.getByRole("button", { name: "Start a new task with this message" }),
  ).toBeVisible();
  // The archived task holds only its first message, in the session it had, and no task is new.
  expect(await userTexts(ARCHIVED)).toEqual([first]);
  expect(await sessionOf(ARCHIVED)).toBe(session);
  expect((await marlowTasks()).filter((key) => !before.includes(key))).toEqual([]);

  // Removing it sends nothing anywhere.
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("shelf-row").filter({ hasText: later })).toHaveCount(0);
  expect(await userTexts(ARCHIVED)).toEqual([first]);
  expect((await marlowTasks()).filter((key) => !before.includes(key))).toEqual([]);
});
