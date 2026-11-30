// Settings › OpenClaw's gathered Save and restart (docs/design/gateway-settings.md sections 5, 7
// and 10 item 2) against the accounts instance's real gateway: a change to
// `gateway.controlUi.basePath`, which OpenClaw restarts to apply, waits in the section's foot
// with the version's words for running work; Save and restart sends it, OpenClaw restarts by
// itself, and the foot says it is applied once the saved and applied revisions agree and the
// setting holds what this device wrote. No real provider is involved.
import { expect, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restartSentence } from "../packages/core/src/gateway-settings.ts";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const PATH = "gateway.controlUi.basePath";
/**
 * From Save and restart to the foot's "is now": OpenClaw restarts in about 8 s on either version
 * (the design's runs), and Clawtrate waits up to 60 s on 2026.11.x and 6 minutes on 2026.10.6,
 * which has no running work to drain here. Two minutes is the check's own choice.
 */
const APPLIED_MS = 120_000;

test.describe.configure({ mode: "serial" });

let host: { child: ChildProcess; url: string; data: string } | null = null;
let page: Page;
let admin: OperatorSession;
let initial: { set: boolean; value: unknown } | null = null;

type ConfigRead = {
  hash: string;
  configRevisionHash?: string;
  appliedConfigHash?: string;
  config: { gateway?: { controlUi?: { basePath?: unknown } } };
};

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

/** One bridge command from another viewer of the host, stamped with the state the host sent. */
async function hostCommand(command: Record<string, unknown>): Promise<unknown> {
  return page.evaluate(
    (command) =>
      new Promise<unknown>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as {
            type: string;
            id?: string;
            state?: { connection: { gatewayId: string | null; target: number } };
          };
          if (message.type === "hello") {
            const connection = message.state?.connection;
            const stamp = connection && {
              gatewayId: connection.gatewayId,
              target: connection.target,
            };
            const sent = command.stamp === "now" ? { ...command, stamp } : command;
            socket.send(JSON.stringify({ type: "command", id: "do", command: sent }));
          } else if (message.id === "do") {
            socket.close();
            resolve(message);
          }
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
    command,
  );
}

/** The setting as the gateway holds it now, and whether what it saved is what it runs. */
async function basePath(): Promise<{ value: unknown; applied: boolean }> {
  const read = await admin.request<ConfigRead>("config.get", {});
  return {
    value: read.config.gateway?.controlUi?.basePath ?? null,
    applied: read.configRevisionHash === read.appliedConfigHash,
  };
}

test.beforeAll(async ({ accountsInstance, browser }) => {
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  expect(listInstances().find((each) => each.name === INSTANCE)?.gatewayRunning).toBe(true);
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate settings restart check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  const read = await admin.request<ConfigRead>("config.get", {});
  const controlUi = read.config.gateway?.controlUi;
  initial = {
    set: controlUi !== undefined && Object.hasOwn(controlUi, "basePath"),
    value: controlUi?.basePath ?? null,
  };
  const data = mkdtempSync(join(tmpdir(), "clawtrate-restart-"));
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
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  // Changing OpenClaw's settings takes admin access.
  await hostCommand({ type: "requestAccess", tier: "admin" });
  await approve();
  await expect(page.getByTestId("plus")).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  // The instance is shared with the other accounts specs: the setting goes back, and the gateway
  // is up again with it applied before the next spec starts.
  try {
    if (admin && initial) {
      const now = await basePath();
      if (now.value !== initial.value) {
        const read = await admin.request<ConfigRead>("config.get", {});
        await admin.request("config.patch", {
          raw: JSON.stringify({
            gateway: { controlUi: { basePath: initial.set ? initial.value : null } },
          }),
          baseHash: read.hash,
        });
        await expect
          .poll(() => basePath().catch(() => null), { timeout: APPLIED_MS, intervals: [1000] })
          .toEqual({ value: initial.value, applied: true });
      }
    }
  } finally {
    await admin?.close();
    await page?.context().close();
    if (host) {
      await stopChild(host.child);
      rmSync(host.data, { recursive: true, force: true });
    }
  }
});

test("#794: a change that restarts OpenClaw waits for Save and restart, and comes back applied", async () => {
  test.setTimeout(APPLIED_MS + 60_000);
  const next = `/c794-${randomBytes(3).toString("hex")}`;
  // The edit, as a control in Settings › OpenClaw sends it.
  const staged = (await hostCommand({
    type: "changeGatewaySetting",
    path: PATH,
    value: next,
    stamp: "now",
  })) as { ok: boolean; value?: unknown; error?: string };
  expect(staged).toMatchObject({ ok: true, value: "staged" });
  // Nothing is written until the press.
  expect((await basePath()).value).toBe(initial!.value);

  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "OpenClaw", exact: true }).click();
  const foot = settings.getByTestId("settings-foot");
  await expect(foot).toContainText(`1 change · ${restartSentence(admin.serverVersion)}`);
  await foot.getByRole("button", { name: "Save and restart", exact: true }).click();

  // The foot says it applied only once OpenClaw is back with what this device wrote.
  await expect(foot.getByRole("status")).toContainText(` is now ${next}.`, {
    timeout: APPLIED_MS,
  });
  await expect(foot.getByRole("button", { name: "Save and restart" })).toHaveCount(0);
  expect(await basePath()).toEqual({ value: next, applied: true });
});
