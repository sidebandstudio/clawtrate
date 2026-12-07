// Settings › OpenClaw's gathered Save and restart (docs/design/gateway-settings.md sections 5, 7
// and 10 item 2) against the accounts instance's real gateway: a change to
// `diagnostics.otel.enabled`, a switch outside the subtrees All OpenClaw settings never changes
// that OpenClaw restarts to apply on 2026.10.6 and 2026.11.12 (no core rule, plugin or service
// names `diagnostics.otel`, so both fall back to a restart) and that nothing here uses, waits in
// the section's foot
// with the version's words for running work; Save and restart sends it, OpenClaw restarts by
// itself, and the foot says it is applied once a read shows this write's own revision running
// with what this device wrote. Two Saves sent together write once, and a Save from before a
// reconnect sends nothing on the connection that replaced it. No real provider is involved.
import { expect, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restartSentence, SAVE_UNDER_WAY } from "../packages/core/src/gateway-settings.ts";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const PATH = "diagnostics.otel.enabled";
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
  config: { diagnostics?: { otel?: { enabled?: unknown } } };
};

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

type Result = { type: string; id: string; ok: boolean; value?: unknown; error?: string };
type Stamp = { gatewayId: string | null; target: number; hello: number | null };

/**
 * Bridge commands from another viewer of the host, all sent at once on one socket, and their
 * results in order. A command whose stamp is "now" takes the stamp of the state the host sent
 * (the gateway, the target and the connection's hello count the screen would be drawn on).
 */
async function hostCommands(commands: Array<Record<string, unknown>>): Promise<Result[]> {
  return page.evaluate(
    (commands) =>
      new Promise<Result[]>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        const results = new Map<string, Result>();
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as Result & {
            state?: { connection: Stamp };
          };
          if (message.type === "hello") {
            const connection = message.state?.connection;
            const stamp = connection && {
              gatewayId: connection.gatewayId,
              target: connection.target,
              hello: connection.hello,
            };
            commands.forEach((command, i) => {
              const sent = command.stamp === "now" ? { ...command, stamp } : command;
              socket.send(JSON.stringify({ type: "command", id: `do-${i}`, command: sent }));
            });
          } else if (message.type === "result") {
            results.set(message.id, message);
            if (results.size === commands.length) {
              socket.close();
              resolve(commands.map((_, i) => results.get(`do-${i}`)!));
            }
          }
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
    commands,
  );
}

const hostCommand = async (command: Record<string, unknown>) => (await hostCommands([command]))[0]!;

/** The connection the host has now, as a screen drawn now would stamp it. */
async function stampNow(): Promise<Stamp> {
  return page.evaluate(
    () =>
      new Promise<Stamp>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as {
            type: string;
            state?: { connection: Stamp & { status: string } };
          };
          if (message.type !== "hello") return;
          socket.close();
          const connection = message.state!.connection;
          resolve({
            gatewayId: connection.status === "connected" ? connection.gatewayId : null,
            target: connection.target,
            hello: connection.status === "connected" ? connection.hello : null,
          });
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
  );
}

/** An edit of the setting, as a control drawn from what the gateway holds now sends it. */
async function stage(value: boolean): Promise<Result> {
  const now = await current();
  return hostCommand({
    type: "changeGatewaySetting",
    path: PATH,
    value,
    shown: now.value === null ? { value: null, set: false } : { value: now.value, set: true },
    stamp: "now",
  });
}

/** The setting as the gateway holds it now, and whether what it saved is what it runs. */
async function current(): Promise<{ value: unknown; applied: boolean }> {
  const read = await admin.request<ConfigRead>("config.get", {});
  return {
    value: read.config.diagnostics?.otel?.enabled ?? null,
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
  const otel = read.config.diagnostics?.otel;
  initial = {
    set: otel !== undefined && Object.hasOwn(otel, "enabled"),
    value: otel?.enabled ?? null,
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
      const now = await current();
      if (now.value !== initial.value) {
        const read = await admin.request<ConfigRead>("config.get", {});
        await admin.request("config.patch", {
          raw: JSON.stringify({
            diagnostics: { otel: { enabled: initial.set ? initial.value : null } },
          }),
          baseHash: read.hash,
        });
        await expect
          .poll(() => current().catch(() => null), { timeout: APPLIED_MS, intervals: [1000] })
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

test("F-620: a change that restarts OpenClaw waits for Save and restart, and comes back applied", async () => {
  test.setTimeout(APPLIED_MS + 60_000);
  const next = (await current()).value !== true;
  expect(await stage(next)).toMatchObject({ ok: true, value: "staged" });
  // Nothing is written until the press.
  expect((await current()).value).toBe(initial!.value);

  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await settings.getByRole("button", { name: /^Default model/ }).click();
  const foot = settings.getByTestId("settings-foot");
  await expect(foot).toContainText(`1 change · ${restartSentence(admin.serverVersion)}`);
  await foot.getByRole("button", { name: "Save and restart", exact: true }).click();

  // "Is now" only once a read from this gateway shows this write's own revision running.
  await expect(foot.getByRole("status")).toContainText(` is now ${next ? "On" : "Off"}.`, {
    timeout: APPLIED_MS,
  });
  await expect(foot.getByRole("button", { name: "Save and restart" })).toHaveCount(0);
  expect(await current()).toEqual({ value: next, applied: true });
  await page.keyboard.press("Escape");
});

test("F-620: two Saves sent together write once", async () => {
  test.setTimeout(APPLIED_MS + 60_000);
  const next = (await current()).value !== true;
  expect(await stage(next)).toMatchObject({ ok: true, value: "staged" });
  const results = await hostCommands([
    { type: "saveGatewaySettings", stamp: "now" },
    { type: "saveGatewaySettings", stamp: "now" },
  ]);
  // One is taken; the other is refused at once and sends nothing.
  expect(results.filter((each) => each.ok)).toHaveLength(1);
  expect(results.filter((each) => !each.ok).map((each) => each.error)).toEqual([SAVE_UNDER_WAY]);
  await expect
    .poll(() => current().catch(() => null), { timeout: APPLIED_MS, intervals: [1000] })
    .toEqual({ value: next, applied: true });
});

test("F-620: a Save from before a reconnect sends nothing on the connection that replaced it", async () => {
  test.setTimeout(APPLIED_MS * 2 + 60_000);
  // Back on a settled connection after the last restart.
  await expect.poll(async () => (await stampNow()).hello, { timeout: APPLIED_MS }).not.toBeNull();
  const held = (await current()).value !== true;
  expect(await stage(held)).toMatchObject({ ok: true, value: "staged" });
  const before = await stampNow();
  // Another device restarts OpenClaw; the host reconnects to the same gateway.
  const theirs = held;
  const read = await admin.request<ConfigRead>("config.get", {});
  await admin.request("config.patch", {
    raw: JSON.stringify({ diagnostics: { otel: { enabled: theirs } } }),
    baseHash: read.hash,
  });
  await expect
    .poll(
      async () => {
        const now = await stampNow();
        return now.hello !== null && now.hello !== before.hello ? now.gatewayId : null;
      },
      { timeout: APPLIED_MS, intervals: [1000] },
    )
    .toBe(before.gatewayId);
  await expect
    .poll(() => current().catch(() => null), { timeout: APPLIED_MS, intervals: [1000] })
    .toEqual({ value: theirs, applied: true });
  // The press from the screen drawn before the reconnect.
  const refused = await hostCommand({ type: "saveGatewaySettings", stamp: before });
  expect(refused.ok).toBe(false);
  expect((await current()).value).toBe(theirs);
  // The change still waits; it is set aside here.
  expect(await hostCommand({ type: "discardGatewaySettings" })).toMatchObject({ ok: true });
});
