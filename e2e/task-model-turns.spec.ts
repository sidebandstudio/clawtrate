// F-044, F-045: a task's own model and effort, chosen in its Details, against this run's accounts
// instance (tools/dev-gateway/README.md), on whichever OpenClaw it runs. A change between turns
// goes to the gateway at once and leaves a grey line; one made while a turn runs waits for it to
// settle and only then reaches the gateway; and each turn's record names the model it ran on and
// the effort it asked for. Its own bot, so no other bot of the instance is touched. The scripted
// model holds a reply open (`/scripted/hold`) to keep a turn running. Nothing reaches a real provider.
import { expect, type Locator, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { instancePorts, openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import { HOLD_PATH } from "../tools/dev-gateway/src/fake-provider.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const BOT = "sparrow";

test.describe.configure({ mode: "serial" });

let host: { child: ChildProcess; url: string; data: string } | null = null;
let page: Page;
let admin: OperatorSession;

type Json = Record<string, unknown>;

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

/** One bridge command, over the host's own bridge socket, as another viewer of the page sends it. */
async function hostCommand(command: Json): Promise<void> {
  await page.evaluate(
    (command) =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; id?: string };
          if (message.type === "hello")
            socket.send(JSON.stringify({ type: "command", id: "do", command }));
          else if (message.id === "do") {
            socket.close();
            resolve();
          }
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
    command,
  );
}

/** The scripted model's hold on a task's replies. */
function replyHolds() {
  const url = `http://127.0.0.1:${instancePorts(openInstance(INSTANCE)).providerPort}${HOLD_PATH}`;
  return {
    post: async (session: string, action: "hold" | "next" | "release") => {
      const response = await fetch(url, {
        method: "POST",
        body: JSON.stringify({ session, action }),
      });
      if (!response.ok)
        throw new Error(`hold ${action}: ${response.status} ${await response.text()}`);
    },
    /** Until a reply in the task waits before its end. */
    waiting: (session: string) =>
      expect
        .poll(
          async () =>
            (
              (await (await fetch(`${url}?session=${encodeURIComponent(session)}`)).json()) as {
                waiting: number;
              }
            ).waiting,
          { message: "a reply waits before its end", timeout: 60_000 },
        )
        .toBeGreaterThan(0),
  };
}

/** The task's session row as the gateway has it. */
async function row(key: string): Promise<Json> {
  const listed = await admin.request<{ sessions: Array<Json & { key: string }> }>("sessions.list", {
    agentId: BOT,
    limit: 100,
  });
  return listed.sessions.find((each) => each.key === key) ?? {};
}

const botRow = () => page.getByTestId("bot-list").getByRole("button", { name: /^Sparrow\b/ });
const runLines = () => page.getByTestId("transcript").getByTestId("run-line");
const changeLines = () => page.getByTestId("transcript").getByTestId("model-change");

/** Send a message, and wait for its run's line: one more than before, settled. */
async function turn(composer: Locator, text: string, settle = true): Promise<void> {
  const before = await runLines().count();
  await composer.fill(text);
  await composer.press("Enter");
  if (settle) await expect(runLines()).toHaveCount(before + 1, { timeout: 90_000 });
}

/** The record of the `n`th run line: its model and the effort it asked for. */
const record = (n: number) => runLines().nth(n).locator(":scope > summary");

test.beforeAll(async ({ accountsInstance, browser }) => {
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  const listed = listInstances().find((each) => each.name === INSTANCE);
  expect(listed?.gatewayRunning, "the accounts instance runs").toBe(true);
  const inst = openInstance(INSTANCE);
  admin = await openOperator(
    inst,
    "Clawtrate task model turns check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  console.log(`OpenClaw ${admin.serverVersion}`);
  const created = await admin.request<{ ok: boolean; agentId: string }>("agents.create", {
    name: "Sparrow",
    workspace: join(inst.stateDir, "workspaces", BOT),
    model: "acme/dev-2@acme:work",
  });
  expect(created).toMatchObject({ ok: true, agentId: BOT });

  const data = mkdtempSync(join(tmpdir(), "clawtrate-task-model-turns-"));
  const started = startHost(INSTANCE, STATIC, data);
  started.gated.release();
  host = { child: started.host, url: "", data };
  host.url = await started.url;
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(host.url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await approve();
  await expect(botRow()).toBeVisible({ timeout: 30_000 });
  // Sending and a task's model take the interactive tier, as a person asks for it.
  await hostCommand({ type: "requestAccess" });
  await approve();
  await expect(page.getByTestId("plus")).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  await admin?.request("agents.delete", { agentId: BOT, deleteFiles: true }).catch(() => {});
  await admin?.close();
  await page?.context().close();
  if (host) {
    await stopChild(host.child);
    rmSync(host.data, { recursive: true, force: true });
  }
});

test("F-045 F-044: a task's model and effort change from its next turn, a change during a turn waits for it, and each turn records what it asked for", async () => {
  test.setTimeout(480_000);
  await botRow().click();
  await page.locator(".rail-top").getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "New task for Sparrow" }).click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeFocused({ timeout: 20_000 });

  // A first turn, on the bot's own model, asking for no effort of the task's own.
  await turn(composer, "#read Could you check your instructions?");
  await expect(record(0)).toHaveAttribute("title", /dev-2 · effort not reported$/);

  const sessions = await admin.request<{ sessions: Array<Json & { key: string }> }>(
    "sessions.list",
    { agentId: BOT, limit: 100 },
  );
  const taskKey = sessions.sessions.find((each) => each.key !== `agent:${BOT}:main`)?.key ?? "";
  expect(taskKey).toMatch(new RegExp(`^agent:${BOT}:`));

  // The task's Details: its model, the one it inherits, and its effort.
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Details" }).click();
  const model = page.getByTestId("task-model-select");
  const effort = page.getByTestId("task-effort-select");
  await expect(model).toHaveAccessibleName("Model: dev-2", { timeout: 30_000 });
  await expect(effort).toHaveAccessibleName("Effort: Sparrow's own");

  // Between turns: the effort goes to the gateway at once, with its line.
  await expect(effort).toBeEnabled({ timeout: 30_000 });
  await effort.click();
  await page
    .getByRole("menu", { name: "Effort" })
    .getByRole("menuitemradio", { name: "High" })
    .click();
  await expect(changeLines()).toHaveText(["Effort changed to High · from the next turn"], {
    timeout: 30_000,
  });
  await expect
    .poll(async () => (await row(taskKey)).thinkingLevel, { timeout: 30_000 })
    .toBe("high");

  // During a turn: the model is held until the turn settles, and only then written.
  const holds = replyHolds();
  await holds.post(taskKey, "hold");
  await turn(composer, "#read Once more, please.", false);
  await holds.waiting(taskKey);
  await model.click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitemradio", { name: /^dev-1\b/ })
    .click();
  await expect(page.getByTestId("task-model-line")).toHaveText("Held until Sparrow's turn ends.");
  // The gateway still has the task on the bot's model while the turn runs.
  await page.waitForTimeout(3_000);
  expect((await row(taskKey)).model).toBe("dev-2");
  await holds.post(taskKey, "release");
  await expect(runLines()).toHaveCount(2, { timeout: 90_000 });
  await expect(changeLines()).toHaveText(
    [
      "Effort changed to High · from the next turn",
      "Model changed to acme/dev-1 · from the next turn",
    ],
    { timeout: 60_000 },
  );
  await expect.poll(async () => (await row(taskKey)).model, { timeout: 30_000 }).toBe("dev-1");
  await expect(model).toHaveAccessibleName("Model: dev-1");

  // The next turn runs on it; each turn's record keeps what it asked for.
  await turn(composer, "#read And a third time.");
  await expect(record(0)).toHaveAttribute("title", /dev-2 · effort not reported$/);
  await expect(record(1)).toHaveAttribute("title", /dev-2 · requested effort high$/);
  await expect(record(2)).toHaveAttribute("title", /dev-1 · requested effort high$/);
});

/** The bot's own fast mode default on the gateway, null to clear it, once the gateway runs with it. */
async function botFastDefault(value: boolean | null): Promise<void> {
  type Revision = { hash: string; configRevisionHash?: string; appliedConfigHash?: string };
  const before = await admin.request<Revision>("config.get", {});
  await admin.request("config.patch", {
    raw: JSON.stringify({ agents: { entries: { [BOT]: { fastModeDefault: value } } } }),
    baseHash: before.hash,
  });
  await expect
    .poll(
      async () => {
        const now = await admin.request<Revision & { config?: Json }>("config.get", {});
        const entry = ((now.config?.agents as Json)?.entries as Record<string, Json>)?.[BOT];
        return (
          (entry?.fastModeDefault ?? null) === value &&
          now.appliedConfigHash === now.configRevisionHash
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);
}

test("a task's fast mode: written for that task alone, read back from the gateway, and cleared when it matches what the task inherits", async () => {
  test.setTimeout(240_000);
  const sessions = await admin.request<{ sessions: Array<Json & { key: string }> }>(
    "sessions.list",
    { agentId: BOT, limit: 100 },
  );
  const taskKey = sessions.sessions.find((each) => each.key !== `agent:${BOT}:main`)?.key ?? "";
  const toggle = page.getByTestId("task-fast-mode-switch");
  const line = page.getByTestId("task-fast-mode-line");
  const composer = page.getByTestId("composer-input");

  // Nothing set: off, and no line.
  await expect(toggle).toHaveAttribute("aria-checked", "false", { timeout: 30_000 });
  await expect(line).toHaveCount(0);
  expect(await row(taskKey)).toMatchObject({
    effectiveFastMode: false,
    effectiveFastModeSource: "default",
  });

  // On, for this task: the gateway keeps it as the task's own.
  await expect(toggle).toBeEnabled({ timeout: 30_000 });
  await toggle.click();
  await expect(line).toHaveText("Set for this task", { timeout: 30_000 });
  await expect(changeLines().last()).toHaveText("Fast mode on · from the next turn");
  expect(await row(taskKey)).toMatchObject({
    fastMode: true,
    effectiveFastMode: true,
    effectiveFastModeSource: "session",
  });

  // Off again, which is what the task inherits: the task's own is cleared, not set to false.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false", { timeout: 30_000 });
  await expect(line).toHaveCount(0);
  await expect.poll(async () => (await row(taskKey)).effectiveFastModeSource).toBe("default");
  expect(await row(taskKey)).not.toHaveProperty("fastMode");

  // The bot's own default, set on the gateway: the task shows it and where it comes from. This
  // connection can't read the config, so it names both defaults it may be.
  await botFastDefault(true);
  await turn(composer, "#read One more look.");
  await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
  await expect(line).toHaveText("From Sparrow's or the gateway's default");
  // Off for this task alone, against an inherited on: written as false.
  await toggle.click();
  await expect(line).toHaveText("Set for this task", { timeout: 30_000 });
  expect(await row(taskKey)).toMatchObject({ fastMode: false, effectiveFastModeSource: "session" });
  // On again, which is what it inherits: cleared.
  await toggle.click();
  await expect(line).toHaveText("From Sparrow's or the gateway's default", { timeout: 30_000 });
  expect(await row(taskKey)).not.toHaveProperty("fastMode");
  await botFastDefault(null);
});
