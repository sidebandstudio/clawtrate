// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5) against
// the accounts instance's real gateway, on whichever OpenClaw version it runs: the gateway's own
// schema read whole, with every setting given a kind and nothing that can hold a secret or that
// another part of Clawtrate writes offered a control; and a switch that applies at once changed
// from the part and read back. No real provider is involved.
import { expect, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offered, settingsOfSchema } from "../packages/core/src/gateway-schema.ts";
import { closedHere, sensitiveSettingPath } from "../packages/core/src/gateway-settings.ts";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
/**
 * A switch outside `gateway`, `hooks` and `plugins`, so offered, that OpenClaw 2026.10.6 applies at
 * once (its reload rules name it hot) and that nothing here uses.
 */
const SWITCH = "diagnostics.enabled";
/**
 * A closed choice outside those subtrees, so offered, that OpenClaw 2026.10.6 applies at once (its
 * reload rules name `discovery.mdns.mode` hot) and that nothing here uses: how much OpenClaw tells
 * nearby devices about itself.
 */
const CHOICE = "discovery.mdns.mode";
/**
 * A number outside those subtrees, so offered, that OpenClaw 2026.10.6 applies at once (its reload
 * rules name `attachments.ttlHours` hot) and that nothing here uses: how many hours kept media
 * files stay before a sweep removes them.
 */
const NUMBER = "attachments.ttlHours";

test.describe.configure({ mode: "serial" });

let host: { child: ChildProcess; url: string; data: string } | null = null;
let page: Page;
let admin: OperatorSession;
let initial: { set: boolean; value: unknown } | null = null;
let initialChoice: { set: boolean; value: unknown } | null = null;
let initialNumber: { set: boolean; value: unknown } | null = null;

type ConfigRead = {
  hash: string;
  config: {
    diagnostics?: { enabled?: unknown };
    discovery?: { mdns?: { mode?: unknown } };
    attachments?: { ttlHours?: unknown };
  };
};

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

/** One bridge command, over the host's own bridge socket. */
async function hostCommand(command: Record<string, unknown>): Promise<void> {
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

async function current(): Promise<unknown> {
  const read = await admin.request<ConfigRead>("config.get", {});
  return read.config.diagnostics?.enabled ?? null;
}

async function currentNumber(): Promise<unknown> {
  const read = await admin.request<ConfigRead>("config.get", {});
  return read.config.attachments?.ttlHours ?? null;
}

async function currentChoice(): Promise<unknown> {
  const read = await admin.request<ConfigRead>("config.get", {});
  return read.config.discovery?.mdns?.mode ?? null;
}

test.beforeAll(async ({ accountsInstance, browser }) => {
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  expect(listInstances().find((each) => each.name === INSTANCE)?.gatewayRunning).toBe(true);
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate all settings check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  const read = await admin.request<ConfigRead>("config.get", {});
  const diagnostics = read.config.diagnostics;
  initial = {
    set: diagnostics !== undefined && Object.hasOwn(diagnostics, "enabled"),
    value: diagnostics?.enabled ?? null,
  };
  const attachments = read.config.attachments;
  initialNumber = {
    set: attachments !== undefined && Object.hasOwn(attachments, "ttlHours"),
    value: attachments?.ttlHours ?? null,
  };
  const mdns = read.config.discovery?.mdns;
  initialChoice = {
    set: mdns !== undefined && Object.hasOwn(mdns, "mode"),
    value: mdns?.mode ?? null,
  };
  const data = mkdtempSync(join(tmpdir(), "clawtrate-all-settings-"));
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
  // The instance is shared with the other accounts specs: the switch goes back.
  try {
    if (admin && initial && (await current()) !== initial.value) {
      const read = await admin.request<ConfigRead>("config.get", {});
      await admin.request("config.patch", {
        raw: JSON.stringify({
          diagnostics: { enabled: initial.set ? initial.value : null },
        }),
        baseHash: read.hash,
      });
    }
    // And so does the number.
    if (admin && initialNumber && (await currentNumber()) !== initialNumber.value) {
      const read = await admin.request<ConfigRead>("config.get", {});
      await admin.request("config.patch", {
        raw: JSON.stringify({
          attachments: { ttlHours: initialNumber.set ? initialNumber.value : null },
        }),
        baseHash: read.hash,
      });
    }
    // And so does the choice.
    if (admin && initialChoice && (await currentChoice()) !== initialChoice.value) {
      const read = await admin.request<ConfigRead>("config.get", {});
      await admin.request("config.patch", {
        raw: JSON.stringify({
          discovery: { mdns: { mode: initialChoice.set ? initialChoice.value : null } },
        }),
        baseHash: read.hash,
      });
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

test("F-623: the gateway's whole schema is listed, and only a switch or a choice that holds no secret is offered", async () => {
  const schema = await admin.request<{ uiHints: Record<string, { sensitive?: boolean }> }>(
    "config.schema",
    {},
  );
  const settings = settingsOfSchema(schema);
  expect(settings.length).toBeGreaterThan(2_000);
  const kinds = new Set(["switch", "choice", "number", "text", "list", "listed"]);
  for (const each of settings) expect(kinds.has(each.kind), each.path).toBe(true);
  const sensitive = Object.entries(schema.uiHints)
    .filter(([, hint]) => hint.sensitive === true)
    .map(([path]) => path);
  const shown = settings.filter(offered);
  expect(shown.length).toBeGreaterThan(50);
  expect(shown.map((each) => each.path)).toContain(SWITCH);
  for (const each of shown) {
    expect(["switch", "choice", "number"], each.path).toContain(each.kind);
    expect(each.secret || each.owner !== null || sensitiveSettingPath(each.path), each.path).toBe(
      false,
    );
    expect(sensitive.some((path) => path === each.path || each.path.startsWith(`${path}.`))).toBe(
      false,
    );
    // Nothing under gateway, hooks or plugins, nor anything else that decides who can reach
    // OpenClaw, has a control.
    expect(closedHere(each.path), each.path).toBe(false);
  }
  for (const path of ["gateway.bind", "gateway.tls.enabled", "gateway.auth.mode"]) {
    const setting = settings.find((each) => each.path === path)!;
    expect(["switch", "choice"], path).toContain(setting.kind);
    expect(offered(setting), path).toBe(false);
  }
  expect(settings.find((each) => each.path === "gateway.auth.token")).toMatchObject({
    secret: true,
    kind: "listed",
  });
  expect(settings.find((each) => each.path === "gateway.bind")?.check.choices).toContain(
    "loopback",
  );
});

test("F-623: a switch that applies at once is changed from the part and read back", async () => {
  test.setTimeout(120_000);
  const before = (await current()) === true;
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "OpenClaw settings", exact: true }).click();
  await settings.getByRole("searchbox", { name: "Search OpenClaw's settings" }).fill(SWITCH);
  const control = settings.getByTestId(`all-${SWITCH.replace(/\./g, "-")}-control`);
  await expect(control).toHaveAttribute("aria-checked", String(before), { timeout: 30_000 });
  // A secret's value is never on the page.
  await expect(settings).not.toContainText("__OPENCLAW_REDACTED__");
  await control.click();
  await expect.poll(current, { timeout: 30_000 }).toBe(!before);
  await expect(settings.getByTestId("settings-foot").getByRole("status")).toContainText(
    ` is now ${before ? "Off" : "On"}.`,
    { timeout: 30_000 },
  );
  await expect(control).toHaveAttribute("aria-checked", String(!before), { timeout: 30_000 });
});

test("F-623: an option of a choice that applies at once is chosen from the part and read back", async () => {
  test.setTimeout(120_000);
  const before = await currentChoice();
  const next = before === "minimal" ? "off" : "minimal";
  const settings = page.getByRole("dialog", { name: "Settings" });
  // Settings may still be open from the check before.
  if (!(await settings.isVisible())) await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "OpenClaw settings", exact: true }).click();
  await settings.getByRole("searchbox", { name: "Search OpenClaw's settings" }).fill(CHOICE);
  const control = settings.getByTestId(`all-${CHOICE.replace(/\./g, "-")}-control`);
  await expect(control).toBeVisible({ timeout: 30_000 });
  await control.click();
  await page.getByRole("menuitemradio", { name: next, exact: true }).click();
  await expect.poll(currentChoice, { timeout: 30_000 }).toBe(next);
  await expect(settings.getByTestId("settings-foot").getByRole("status")).toContainText(
    ` is now ${next}.`,
    { timeout: 30_000 },
  );
  await expect(control).toContainText(next, { timeout: 30_000 });
  await page.keyboard.press("Escape");
});

test("F-623: a number that applies at once is set from the part with Enter and read back", async () => {
  test.setTimeout(120_000);
  const before = await currentNumber();
  const next = before === 48 ? 72 : 48;
  const settings = page.getByRole("dialog", { name: "Settings" });
  // Settings may still be open from the check before.
  if (!(await settings.isVisible())) await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "OpenClaw settings", exact: true }).click();
  await settings.getByRole("searchbox", { name: "Search OpenClaw's settings" }).fill(NUMBER);
  const field = settings.getByTestId(`all-${NUMBER.replace(/\./g, "-")}-control`);
  await expect(field).toBeVisible({ timeout: 30_000 });
  await field.fill(String(next));
  // Typing alone sends nothing.
  await page.waitForTimeout(500);
  expect(await currentNumber()).toBe(before);
  await field.press("Enter");
  await expect.poll(currentNumber, { timeout: 30_000 }).toBe(next);
  await expect(settings.getByTestId("settings-foot").getByRole("status")).toContainText(
    ` is now ${next}.`,
    { timeout: 30_000 },
  );
  await expect(field).toHaveValue(String(next), { timeout: 30_000 });
  await page.keyboard.press("Escape");
});
