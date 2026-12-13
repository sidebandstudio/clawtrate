// The conversation cards against a real development gateway: approvals,
// questions, messages between bots and tool-server calls, driven through the
// scenarios and watched by the interface on a preview host of its own.
//
// Runs that ask for an approval or a question start from the host's own
// device, with the bridge's createTask command (the composer's own path; the
// composer itself is not built yet): the gateway shows a pending exec approval
// only to the device whose run asked for it (`isApprovalRecordVisibleToClient`
// in OpenClaw 2026.10.6's approval-record-lookup), never to another client
// with the same scopes. Messages between bots and tool-server calls are sent by
// a paired test client with the official gateway client, as the scenario check
// sends them. Decisions and answers are made by clicking the cards.
//
// The commands it asks approval for (`sleep 2`, 3, 4 and 6) are its own: the
// scenario check saves an "Always allow" rule for `ls` and uses `sleep 1` and
// `sleep 5`, and this spec saves one for `sleep 6`.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { openCheckClients, type ClientName } from "../tools/dev-gateway/src/scenario-check.ts";
import { devGateway, startHost, stopChild } from "./global-setup.ts";
import { leaveIdle } from "./teardown.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
/** Where to save screenshots of each card on a real gateway, when set. */
const SHOTS = process.env.CLAWTRATE_CARD_SHOTS;
const STAMP = Date.now().toString(36);

// Not serial: one check failing on timing does not keep the rest from running. Each check
// stands alone: it makes the tasks, approvals and questions it reads, and reads no other
// check's. A new worker, after a failure, pairs fresh hosts in beforeAll.

type Host = { child: ChildProcess; url: string; data: string };
const hosts: Host[] = [];
let clients: Record<ClientName, OperatorSession>;
/** The interface with interactive access, and one that stays read-only. */
let page: Page;
let reader: Page;

async function startOwnHost(): Promise<Host> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-cards-"));
  const started = startHost(INSTANCE, STATIC, data);
  started.gated.release();
  const host = { child: started.host, url: await started.url, data };
  hosts.push(host);
  return host;
}

/** The interface on a host, paired with the gateway as a new device (operator.read). */
async function pairedPage(browser: Browser, host: Host): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  // These checks are the cards and their Raw: with "Show commands" on (conversation.md, 7.11).
  await context.addInitScript(() => localStorage.setItem("clawtrate.commands", "show"));
  const next = await context.newPage();
  await next.goto(host.url);
  await next.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(next.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(next.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
  return next;
}

/** One bridge command, over the host's own bridge socket, as a viewer of `open` if given. */
async function hostCommand<T = unknown>(
  on: Page,
  command: Record<string, unknown>,
  open?: string,
): Promise<T> {
  return on.evaluate(
    ({ command, open }) =>
      new Promise<T>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as {
            type: string;
            id?: string;
            ok?: boolean;
            value?: unknown;
            error?: string;
          };
          if (message.type === "hello") {
            if (open)
              socket.send(
                JSON.stringify({
                  type: "command",
                  id: "open",
                  command: { type: "openSession", key: open },
                }),
              );
            else socket.send(JSON.stringify({ type: "command", id: "do", command }));
          } else if (message.id === "open") {
            socket.send(JSON.stringify({ type: "command", id: "do", command }));
          } else if (message.id === "do") {
            socket.close();
            if (message.ok) resolve(message.value as T);
            else reject(new Error(message.error));
          }
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
    { command, open },
  );
}

/**
 * Ask for interactive access as the access bar will (it comes with the
 * composer): the bridge's requestAccess, from a viewer that stays until the
 * owner has approved, since a viewer that goes takes its requests with it.
 */
async function requestAccess(on: Page): Promise<void> {
  await on.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        (window as unknown as { accessSocket?: WebSocket }).accessSocket = socket;
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string };
          if (message.type !== "hello") return;
          socket.send(
            JSON.stringify({ type: "command", id: "access", command: { type: "requestAccess" } }),
          );
          resolve();
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
  );
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await on.keyboard.press("ControlOrMeta+,");
  const dialog = on.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  await dialog.getByRole("button", { name: "Details", exact: true }).click();
  await expect(dialog.getByTestId("granted-scopes")).toContainText("operator.approvals", {
    timeout: 30_000,
  });
  await expect(dialog.getByTestId("granted-scopes")).toContainText("operator.questions");
  await on.keyboard.press("Escape");
  await on.evaluate(() =>
    (window as unknown as { accessSocket?: WebSocket }).accessSocket?.close(),
  );
}

/** Open a bot's task in the rail. */
async function openTask(on: Page, bot: string, title: string): Promise<void> {
  const row = on.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}\\b`) });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const list = on.getByRole("list", { name: `${bot}'s tasks` });
  const rows = list.getByTestId("task");
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  const showAll = list.getByRole("button", { name: /^Show all/ });
  if ((await rows.filter({ hasText: title }).count()) === 0 && (await showAll.count()) > 0)
    await showAll.click();
  await rows.filter({ hasText: title }).first().click({ timeout: 20_000 });
  // The task's history read decides the heading: seconds on a loaded machine.
  await expect(on.getByRole("heading", { level: 1, name: title })).toBeVisible({
    timeout: 20_000,
  });
}

/**
 * A new task the test clients follow, named for what it checks; its title is the key's last
 * part. New on every call, so a repeated check never meets an earlier one's task.
 */
let clientTasks = 0;
async function clientTask(botId: string, slug: string): Promise<{ key: string; title: string }> {
  clientTasks += 1;
  // The count before the stamp: no title is part of another's, as a row is found by its text.
  const title = `${slug}-${clientTasks}-${STAMP}`;
  const key = `agent:${botId}:${title}`;
  for (const op of Object.values(clients)) {
    await op.request("sessions.messages.subscribe", { key });
  }
  return { key, title };
}

/**
 * A new task started by the host's own device, labelled: its title and key. New on every call,
 * so a repeated check never meets an earlier one's task.
 */
let hostTasks = 0;
async function hostTask(
  botId: string,
  label: string,
  text: string,
): Promise<{ title: string; key: string }> {
  hostTasks += 1;
  // The count before the stamp: no title is part of another's, as a row is found by its text.
  const title = `${label} ${hostTasks} ${STAMP}`;
  const { key } = await hostCommand<{ key: string }>(page, {
    type: "createTask",
    botId,
    text,
    label: title,
  });
  return { title, key };
}

/** Reload the page: the host releases the task and reads it again from the gateway's history. */
async function reload(on: Page, bot: string, title: string): Promise<void> {
  await on.reload();
  await expect(on.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
  await openTask(on, bot, title);
}

async function shot(target: Locator | Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await target.screenshot({ path: join(SHOTS, `real-${name}.png`) });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  expect(INSTANCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  const inst = openInstance(INSTANCE);
  clients = await openCheckClients((name, scopes, caps) => openOperator(inst, name, scopes, caps));
  await clients.plain.request("sessions.subscribe", {});
  page = await pairedPage(browser, await startOwnHost());
  await requestAccess(page);
  reader = await pairedPage(browser, await startOwnHost());
});

/** When the running check began: a check that fails leaves nothing it started after this. */
let checkStarted = 0;
test.beforeEach(() => {
  checkStarted = Date.now();
});
// Playwright reads its fixtures from the first argument's pattern; this hook needs none.
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  test.setTimeout(testInfo.timeout + 120_000);
  if (testInfo.status === testInfo.expectedStatus) return;
  // The admin client sees the approvals of every device's runs, the host's included.
  const op = await adminClient();
  await leaveIdle((method, params) => op.request(method, params), checkStarted);
});

test.afterAll(async () => {
  for (const op of Object.values(clients ?? {})) await op.close();
  await admin?.close();
  await page?.context().close();
  await reader?.context().close();
  for (const host of hosts) {
    await stopChild(host.child);
    rmSync(host.data, { recursive: true, force: true });
  }
});

const card = (on: Page, testId: string) => on.getByTestId(testId);
const transcript = (on: Page) => on.getByTestId("transcript");

/**
 * Another client that may settle this host's approvals: only an admin
 * connection sees an approval another device's run asked for.
 */
let admin: OperatorSession | null = null;
async function adminClient(): Promise<OperatorSession> {
  admin ??= await openOperator(
    openInstance(INSTANCE),
    "Clawtrate cards check (admin)",
    ["operator.read", "operator.write", "operator.approvals", "operator.admin"],
    ["tool-events", "approvals", "exec-approvals"],
  );
  return admin;
}

test.describe("approval cards on a real gateway", () => {
  test("F-163: a command that needs approval, allowed once: the card, the decision, Raw, and read again from history on a host that never saw it", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const { title } = await hostTask("otto", "Approve once", "#sleep 2");
    await openTask(page, "Otto", title);
    const approval = card(page, "approval-card");
    await expect(approval).toHaveCount(1, { timeout: 30_000 });
    await expect(approval.locator(".request-title")).toHaveText("Otto wants to run a command");
    await expect(approval.locator(".tag")).toHaveText("Needs approval");
    await expect(approval).toContainText("Run sleep 2 on the gateway's machine.");
    for (const name of ["Allow once", "Always allow…", "Deny"]) {
      await expect(approval.getByRole("button", { name })).toBeVisible();
    }
    // The gateway's expiry is 30 minutes from the request; the card counts down from then, and
    // on a loaded machine a minute can pass before the card is first drawn.
    await expect(approval).toContainText(/Expires in (29|30) minutes/);
    await shot(approval, "approval-pending");
    // On a read-only connection the gateway sends no pending approvals: none is shown.
    await openTask(reader, "Otto", title);
    await expect(transcript(reader)).toContainText("#sleep 2", { timeout: 30_000 });
    await expect(card(reader, "approval-card")).toHaveCount(0);

    await approval.getByRole("button", { name: "Allow once" }).click();
    await expect(approval.locator(".tag")).toHaveText("Allowed once", { timeout: 30_000 });
    await expect(transcript(page)).toContainText("The slow command finished.", {
      timeout: 30_000,
    });
    await approval.locator("summary").first().click();
    await approval.getByRole("button", { name: "Raw" }).click();
    const raw = approval.getByRole("region", { name: "What the gateway sent" });
    await expect(raw.locator(".code-label")).toContainText([
      "The request record, as the gateway sent it (exec.approval.requested or exec.approval.list)",
    ]);
    await expect(raw).toContainText("What this app sent (exec.approval.resolve)");
    await expect(raw).toContainText('"decision": "allow-once"');
    await expect(raw).toContainText("(exec.approval.resolved)");
    await shot(approval, "approval-allowed-once");

    // Read again from history, which keeps no approval record (the gateway lists only pending
    // requests). A reload of this page would not show that: nothing makes this host let the task
    // go, and another viewer can keep it. A host of its own never saw the approval live.
    const fresh = await pairedPage(browser, await startOwnHost());
    await openTask(fresh, "Otto", title);
    await expect(transcript(fresh)).toContainText("The slow command finished.", {
      timeout: 30_000,
    });
    await expect(card(fresh, "approval-card")).toHaveCount(0);
    await fresh.context().close();
  });
});

test.describe("question cards on a real gateway", () => {
  const asked = async (label: string, text: string) => {
    const { title } = await hostTask("pip", label, text);
    await openTask(page, "Pip", title);
    const question = card(page, "question-card");
    await expect(question).toHaveCount(1, { timeout: 30_000 });
    await expect(question).toHaveAttribute("data-state", "pending");
    return { title, question };
  };

  test("F-112 F-113: one question with options, answered by choosing one; read-only and history", async () => {
    const { title, question } = await asked("Ask one", "ask me a question");
    await expect(question.locator(".request-title")).toHaveText(
      "Which route should I plan for Saturday?",
    );
    await expect(question.getByRole("radio")).toHaveText([
      /^ALake loop3 miles, mostly flat$/,
      /^BRidge trail6 miles, one steep climb$/,
      /^CTown walk$/,
    ]);
    await shot(question, "question-pending");
    // On a read-only connection the gateway sends no question events: none is shown.
    await openTask(reader, "Pip", title);
    await expect(transcript(reader)).toContainText("ask me a question");
    await expect(card(reader, "question-card")).toHaveCount(0);

    await question.getByRole("radio", { name: /Lake loop/ }).click();
    await expect(question).toHaveAttribute("data-state", "answered", { timeout: 30_000 });
    await expect(question.locator(".answer")).toHaveText(["ALake loop"]);
    await expect(transcript(page)).toContainText("route: Lake loop", { timeout: 30_000 });
    await shot(question, "question-answered");
  });
});

test.describe("Messaged cards on a real gateway", () => {
  /** A message from Pip, sent by a test client; the page and the read-only page watch it. */
  const sent = async (slug: string, directive: string) => {
    const t = await clientTask("pip", slug);
    const run = await clients.plain.send(t.key, directive);
    return { ...t, runId: String(run.runId) };
  };
  const state = (on: Page) => card(on, "messaged-card").locator("summary .state");

  test("F-119 F-121: answered in the same call: Replied, live, read-only and from history", async () => {
    const t = await sent("message", "#message");
    await clients.plain.terminal(t.runId);
    await openTask(page, "Pip", t.title);
    const messaged = card(page, "messaged-card");
    await expect(messaged.locator(".messaged-who")).toContainText("Marlow");
    await expect(state(page)).toHaveText("Replied");
    await shot(messaged, "messaged-replied");
    await openTask(reader, "Pip", t.title);
    await expect(state(reader)).toHaveText("Replied");
    // Read again from history, where the send's status and reply are only in its text.
    await reload(page, "Pip", t.title);
    await expect(state(page)).toHaveText("Replied");
    await reload(reader, "Pip", t.title);
    await expect(state(reader)).toHaveText("Replied");
  });
});

test.describe("tool-server calls on a real gateway", () => {
  /** A call from Juniper to the stand-in coding agent, sent by a test client. */
  const called = async (slug: string, directive: string) => {
    const t = await clientTask("clawtrate-main-bot", slug);
    const run = await clients.plain.send(t.key, directive);
    return { ...t, runId: String(run.runId) };
  };
  /** The stand-in names its own tools (`coder__send_message`, …), none of T3 Code's: no card. */
  const ordinaryStep = async (on: Page, text: string) => {
    await expect(card(on, "t3-card")).toHaveCount(0);
    // Its action card: a tool server's call (by the gateway's map or its result), else the general card.
    const step = on.getByTestId("tool-call").first();
    await expect(step).toHaveAttribute("data-kind", /^(server|tool)$/);
    await step.locator(":scope > summary").click();
    await expect(step).toContainText(text);
    await step.getByRole("tab", { name: "Raw" }).click();
    await expect(step.locator(".tool-name")).toHaveText(/^coder__/);
    await step.getByRole("tab", { name: "Readable" }).click();
    return step;
  };

  test("F-132 F-138: a call with a link is an ordinary tool step: the stand-in is not T3 Code", async () => {
    const t = await called("mcp", "#mcp");
    await clients.plain.terminal(t.runId);
    await openTask(page, "Juniper", t.title);
    await ordinaryStep(page, "https://coding-agent.example/threads/");
    await shot(page, "tool-server-link");
    await openTask(reader, "Juniper", t.title);
    await ordinaryStep(reader, "https://coding-agent.example/threads/");
    await reload(page, "Juniper", t.title);
    await ordinaryStep(page, "https://coding-agent.example/threads/");
  });
});
