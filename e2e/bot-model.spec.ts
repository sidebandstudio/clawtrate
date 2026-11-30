// F-042, F-043: a bot's model and effort in its settings (docs/design/bots.md section 9), against
// this run's accounts instance (tools/dev-gateway/README.md), on whichever OpenClaw it runs. Below
// admin access both are shown and neither can be changed; with admin the model and the effort
// chosen there are what the gateway then has, and what the settings show when read again. Its own
// bot, so no other bot of the instance is touched. Nothing here reaches a real provider.
import { expect, type Locator, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const BOT = "wren";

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

/** The bot's entry in the gateway's config, as it has it now. */
async function entry(): Promise<Json> {
  const read = await admin.request<{ config?: Json }>("config.get", {});
  const entries = ((read.config?.agents as Json | undefined)?.entries ?? {}) as Json;
  return (entries[BOT] ?? {}) as Json;
}

const botRow = () => page.getByTestId("bot-list").getByRole("button", { name: /^Wren\b/ });

/** The bot's settings, in the Work pane's Settings tab. */
async function botSettings(): Promise<Locator> {
  await botRow().click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  const settings = page.getByTestId("bot-settings");
  await expect(settings).toBeVisible();
  return settings;
}

/** One choice from one of the pair's menus. */
async function choose(select: Locator, menu: string, item: RegExp): Promise<void> {
  await select.click();
  await page.getByRole("menu", { name: menu }).getByRole("menuitemradio", { name: item }).click();
}

test.beforeAll(async ({ accountsInstance, browser }) => {
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  const row = listInstances().find((each) => each.name === INSTANCE);
  expect(row?.gatewayRunning, "the accounts instance runs").toBe(true);
  const inst = openInstance(INSTANCE);
  admin = await openOperator(
    inst,
    "Clawtrate bot model check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  const created = await admin.request<{ ok: boolean; agentId: string }>("agents.create", {
    name: "Wren",
    workspace: join(inst.stateDir, "workspaces", BOT),
    model: "acme/dev-2@acme:work",
  });
  expect(created).toMatchObject({ ok: true, agentId: BOT });

  const data = mkdtempSync(join(tmpdir(), "clawtrate-bot-model-"));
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

test("F-042 F-043: below admin access a bot's model and effort are shown, and neither can be changed", async () => {
  const settings = await botSettings();
  const model = settings.getByTestId("model-select");
  await expect(model).toHaveAccessibleName("Model: dev-2", { timeout: 30_000 });
  await expect(model).toBeDisabled();
  const effort = settings.getByTestId("effort-select");
  await expect(effort).toHaveAccessibleName(/^Effort: \w+/);
  await expect(effort).toBeDisabled();
  await expect(settings.getByTestId("admin-bar")).toContainText(
    "Changing Wren's settings needs admin access.",
  );
});

test("F-042 F-043: with admin access the model and effort chosen in a bot's settings are the gateway's, and read back", async () => {
  test.setTimeout(240_000);
  await hostCommand({ type: "requestAccess", tier: "admin" });
  await approve();
  const settings = await botSettings();
  const model = settings.getByTestId("model-select");
  await expect(model).toBeEnabled({ timeout: 30_000 });

  await choose(model, "Model", /^dev-1\b/);
  await expect
    .poll(async () => (await entry()).model, { timeout: 30_000 })
    .toMatchObject({ primary: "acme/dev-1@acme:work" });
  await expect(page.getByTestId("b-announcer").filter({ hasText: "Model saved" })).not.toHaveCount(
    0,
  );

  const effort = settings.getByTestId("effort-select");
  await choose(effort, "Effort", /^High$/);
  await expect.poll(async () => (await entry()).thinkingDefault, { timeout: 30_000 }).toBe("high");
  await expect(page.getByTestId("b-announcer").filter({ hasText: "Effort saved" })).not.toHaveCount(
    0,
  );
  // The effort alone changed: the model stays as it was written.
  expect((await entry()).model).toMatchObject({ primary: "acme/dev-1@acme:work" });

  // A fresh page reads both back from the gateway.
  await page.reload();
  const again = await botSettings();
  await expect(again.getByTestId("model-select")).toHaveAccessibleName("Model: dev-1", {
    timeout: 30_000,
  });
  await expect(again.getByTestId("effort-select")).toHaveAccessibleName("Effort: High");
});
