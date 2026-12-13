// The rail's task actions against a real development gateway: this run's own
// instance, two preview hosts of their own (two devices of the gateway's
// owner), one granted the interactive tier and one left read-only. What the
// check creates is removed afterwards.
//
// F-672 is held from the gateway suite until its engine end-to-end check, in #2614, lands.
import { expect, test, type Browser, type Page } from "@playwright/test";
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
const STAMP = Date.now().toString(36);

type Host = { child: ChildProcess; url: string; data: string };
const hosts: Host[] = [];
/** The interface with interactive access, and a second device that stays read-only. */
let page: Page;
let second: Page;
/** A paired operator that watches the gateway's events. */
let watcher: OperatorSession;
/** Tasks this spec made, removed afterwards. */
const made = new Set<string>();

async function openclaw(args: string[]): Promise<string> {
  const result = await openInstance(INSTANCE).runner.run(args);
  if (result.status !== 0)
    throw new Error(`openclaw ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

/** A gateway method with the instance's own operator credentials. */
async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  return parseJsonOutput<T>(
    await openclaw(["gateway", "call", method, "--params", JSON.stringify(params), "--json"]),
  );
}

type Row = {
  key: string;
  sessionId?: string;
  label?: string;
  autoLabel?: string;
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  hasActiveRun?: boolean;
  isMain?: boolean;
};
const describe = async (key: string) =>
  (await gatewayCall<{ session: Row | null }>("sessions.describe", { key })).session;

async function startOwnHost(): Promise<Host> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-rail-"));
  const started = startHost(INSTANCE, STATIC, data);
  started.gated.release();
  const host = { child: started.host, url: await started.url, data };
  hosts.push(host);
  return host;
}

async function pairedPage(browser: Browser, host: Host): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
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

const botRow = (on: Page, name: string) =>
  on.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });
const taskRow = (on: Page, title: string) =>
  on.getByTestId("task").filter({ hasText: title }).first();

/** Show a bot's tasks, every one of them. */
async function unfold(on: Page, name: string): Promise<void> {
  const row = botRow(on, name).first();
  if ((await row.getAttribute("aria-expanded")) === "false") {
    await row.focus();
    await on.keyboard.press("ArrowRight");
  }
  const showAll = on
    .getByRole("list", { name: `${name}'s tasks` })
    .getByRole("button", { name: /^Show all/ });
  if (await showAll.count()) await showAll.click();
}

/** A task of its own for one check, made on the gateway and listed by both pages. */
async function ownTask(
  botId: string,
  bot: string,
  label: string,
): Promise<{ key: string; title: string }> {
  const title = `${label} ${STAMP}`;
  const created = await gatewayCall<{ key: string }>("sessions.create", {
    agentId: botId,
    label: title,
  });
  made.add(created.key);
  for (const on of [page, second]) {
    await unfold(on, bot);
    await expect(taskRow(on, title)).toBeVisible({ timeout: 20_000 });
  }
  return { key: created.key, title };
}

async function reload(on: Page): Promise<void> {
  await on.reload();
  await expect(on.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
}

/** Send a message in a task as the person does: the composer of the task open on the page. */
async function sendInTask(on: Page, title: string, text: string): Promise<void> {
  await taskRow(on, title).click();
  await on.getByTestId("composer-input").fill(text);
  await on.getByTestId("composer-input").press("Enter");
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  expect(INSTANCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  watcher = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate rail check",
    ["operator.read"],
    ["tool-events"],
  );
  await watcher.request("sessions.subscribe", {});
  page = await pairedPage(browser, await startOwnHost());
  // Interactive access, asked as the person asks it: Request access in the access bar.
  await botRow(page, "Pip").first().click();
  const bar = page.getByRole("region", { name: "Access" });
  await bar.getByRole("button", { name: "Request access" }).click();
  await expect(bar).toContainText("Waiting for the gateway's owner.");
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
  second = await pairedPage(browser, await startOwnHost());
});

/** Stop every preview host this spec started, and remove its folder. */
async function stopHosts(): Promise<void> {
  for (const host of hosts.splice(0)) {
    await stopChild(host.child).catch(() => host.child.kill("SIGKILL"));
    rmSync(host.data, { recursive: true, force: true });
  }
}
// A worker that leaves without its hooks (a timeout, an interrupt) takes its hosts with it.
process.once("exit", () => {
  for (const host of hosts) host.child.kill("SIGKILL");
});

/** A step of the teardown, given at most `ms`; one that takes longer is left, not waited on. */
const within = <T>(ms: number, work: Promise<T>): Promise<T | undefined> =>
  Promise.race([
    work,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms)),
  ]);

test.afterAll(async () => {
  test.setTimeout(180_000);
  // The hosts go first, whatever happens to the rest.
  await page?.context().close();
  await second?.context().close();
  await stopHosts();
  // What the checks made on the gateway, removed in parallel within a deadline.
  await within(
    90_000,
    Promise.allSettled(
      [...made].map(async (key) => {
        const row = await describe(key).catch(() => null);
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
      }),
    ),
  );
  await within(5_000, watcher?.close() ?? Promise.resolve());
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
  if (testInfo.status !== testInfo.expectedStatus) await leaveIdle(gatewayCall, checkStarted);
});

test("F-672: a question that needs an answer stays open past its wait, keeps its task waiting, takes one late answer from two windows, and a reset task no longer waits", async () => {
  test.setTimeout(420_000);
  const task = await ownTask("pip", "Pip", "Needs me");
  await sendInTask(page, task.title, "#ask-needs");
  // Nobody answers in the gateway's 30 seconds: the bot says it is waiting, the card stays open.
  await expect(page.getByText("I'll wait for your answer before I plan the route.")).toBeVisible({
    timeout: 90_000,
  });
  const card = page.getByTestId("late-question-card");
  await expect(card).toHaveAttribute("data-late", "open");
  await expect(page.getByTestId("transcript")).not.toContainText("Expired");
  // Once its run has ended, which can take a while after its reply on a busy machine.
  await expect(taskRow(page, task.title)).toHaveAccessibleName(/, needs you$/, {
    timeout: 90_000,
  });
  // The app starts again: the card is drawn from the conversation's own record.
  await reload(page);
  await unfold(page, "Pip");
  await taskRow(page, task.title).click();
  await expect(card).toHaveAttribute("data-late", "open", { timeout: 30_000 });
  await expect(taskRow(page, task.title)).toHaveAccessibleName(/, needs you$/);
  // A second window of the same app shows the same open card.
  const window2 = await page.context().newPage();
  await window2.goto(page.url());
  await expect(window2.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
  await unfold(window2, "Pip");
  await taskRow(window2, task.title).click();
  const other = window2.getByTestId("late-question-card");
  await expect(other).toHaveAttribute("data-late", "open", { timeout: 30_000 });
  // Both press, one after the other before either has seen the other's message: one message.
  // Whichever lands first closes the card in both windows, so the other press may find no option.
  await Promise.all([
    card
      .getByRole("radio", { name: /Lake loop/ })
      .click({ timeout: 10_000 })
      .catch(() => {}),
    other
      .getByRole("radio", { name: /Ridge trail/ })
      .click({ timeout: 10_000 })
      .catch(() => {}),
  ]);
  await expect(page.locator('.msg[data-role="user"]').last()).toContainText(
    'About your question "Which route should I plan for Saturday?":',
    { timeout: 30_000 },
  );
  await expect(
    page.getByText(/^Got it: (Lake loop|Ridge trail)\. Planning that now\.$/),
  ).toBeVisible({
    timeout: 60_000,
  });
  const history = await gatewayCall<{ messages: Array<{ role: string; content: unknown }> }>(
    "chat.history",
    { sessionKey: task.key, limit: 40 },
  );
  const late = history.messages.filter(
    (each) => each.role === "user" && JSON.stringify(each.content).includes("About your question"),
  );
  expect(late).toHaveLength(1);
  // Closed for good: one line, nothing offered.
  await expect(card).toHaveAttribute("data-late", "closed");
  await expect(card).toHaveText(/^Pip asked·Which route should I plan for Saturday\?$/);
  await expect(taskRow(page, task.title)).not.toHaveAccessibleName(/, needs you$/, {
    timeout: 30_000,
  });
  await window2.close();

  // Another task waits the same way, and is reset on the gateway: its new session isn't waiting.
  const again = await ownTask("pip", "Pip", "Needs me again");
  await sendInTask(page, again.title, "#ask-needs");
  // Past its wait, so only the hint keeps it waiting.
  await expect(page.getByText("I'll wait for your answer before I plan the route.")).toBeVisible({
    timeout: 90_000,
  });
  await expect(taskRow(page, again.title)).toHaveAccessibleName(/, needs you$/, {
    timeout: 90_000,
  });
  await gatewayCall("sessions.reset", { key: again.key });
  await expect(taskRow(page, again.title)).not.toHaveAccessibleName(/, needs you$/, {
    timeout: 30_000,
  });
});
