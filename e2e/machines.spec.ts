// Where a bot runs and Settings, Machines (docs/design/controls.md sections 14
// and 15) against a real development gateway: this run's accounts instance,
// started with a paired machine (`--with-node`: the gateway's own node host,
// media-box, declaring only its two approvals commands). One preview host
// writes, as a person drives it; a second, pinned read-only, reads what the
// first saved. What landed is read from the gateway by a paired admin client.
// Everything changed on the gateway is put back afterwards, so no later check
// of the run meets another arrangement.
//
// With CLAWTRATE_MACHINE_SHOTS=<folder outside the repository>, it also saves
// screenshots of what it checked there, at 1440 light and dark and 390 light.
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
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
const SHOTS = process.env.CLAWTRATE_MACHINE_SHOTS ?? null;

test.describe.configure({ mode: "serial" });

type Json = Record<string, unknown>;
type Host = { child: ChildProcess; url: string; data: string; page: Page };

let admin: OperatorSession;
let writer: Host;
let reader: Host;
let nodeId: string;
/** What the checks change, as it was before, to put back. */
let ottoTools: Json;
let ottoWorkspace: string;
/** Otto's name as the interface shows it: "otto" on an instance that was not seeded. */
let OTTO = "Otto";

async function config(timeoutMs?: number): Promise<Json> {
  return ((await admin.request<{ config: Json }>("config.get", {}, timeoutMs)).config ??
    {}) as Json;
}
const entry = (cfg: Json, bot: string) =>
  (((cfg.agents as Json).entries as Json)[bot] ?? {}) as Json;

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

async function shots(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  for (const [width, height, theme] of [
    [1440, 900, "light"],
    [1440, 900, "dark"],
    [390, 844, "light"],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    // The new size and theme are laid out and drawn: the size is the window's, and two frames pass.
    await page.waitForFunction(
      (seen) => window.innerWidth === seen.width && ++seen.runs > 2,
      { width, runs: 0 },
      { polling: "raf" },
    );
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}-${width}.png`) });
  }
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
}

async function open(browser: Browser, readOnly: boolean): Promise<Host> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-machines-"));
  let started: ReturnType<typeof startHost> | null = null;
  let context: BrowserContext | null = null;
  try {
    started = startHost(INSTANCE, STATIC, data, { readOnly });
    started.gated.release();
    const url = await started.url;
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole("button", { name: "Use the development gateway" }).click();
    await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
      timeout: 20_000,
    });
    await approve();
    await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
    return { child: started.host, url, data, page };
  } catch (error) {
    // Not yet a Host that afterAll knows of: released here, each step on its own.
    await context?.close().catch(() => {});
    if (started) await stopChild(started.host).catch(() => {});
    rmSync(data, { recursive: true, force: true });
    throw error;
  }
}

/** Settings › Computer, and from there a machine's page by its name, or "devices". */
async function machines(page: Page, to?: string) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Computer", exact: true }).click();
  await expect(page.getByTestId("machine-rows")).toBeVisible({ timeout: 30_000 });
  if (to) await machinePage(page, to);
  return settings;
}

/** From Computer's first level, a machine's page by its name, or the paired devices. */
async function machinePage(page: Page, to: string) {
  const settings = page.getByRole("dialog", { name: "Settings" });
  await (
    to === "devices"
      ? settings.getByTestId("paired-devices")
      : settings.locator(`[data-machine="${to}"] button`)
  ).click();
  await expect(settings.locator("#b-section-title")).toHaveText(
    to === "devices" ? "Paired devices" : to,
  );
}

/** Otto's "Where Otto runs" page, in the Work pane's Settings tab. */
async function runsOn(page: Page) {
  const otto = page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${OTTO}\\b`) });
  await otto.click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  const back = page.getByRole("button", { name: "Back to settings" });
  if (await back.isVisible()) await back.click();
  await page
    .getByRole("button", { name: new RegExp(`^Where ${OTTO} runs: `) })
    .click({ timeout: 30_000 });
  await expect(page.getByTestId("runs-on-workspace")).toBeVisible({ timeout: 30_000 });
}

/**
 * The writer's device access, then admin, each asked for as the person asks and approved by the
 * gateway's owner: Request access in Computer's device bar, then Request admin access in the
 * admin bar of Otto's "Where Otto runs" page.
 */
async function deviceAndAdminAccess(page: Page): Promise<void> {
  const settings = await machines(page);
  await settings.getByTestId("device-bar").getByRole("button", { name: "Request access" }).click();
  await expect(settings.getByTestId("device-bar")).toContainText(
    "Waiting for the gateway's owner.",
    { timeout: 15_000 },
  );
  await approve();
  await expect(settings.getByTestId("device-bar")).toHaveCount(0, { timeout: 30_000 });
  await page.keyboard.press("Escape");
  await runsOn(page);
  const bar = page.getByTestId("admin-bar");
  await bar.getByRole("button", { name: "Request admin access" }).click();
  await expect(bar).toContainText("Waiting for the gateway's owner.", { timeout: 15_000 });
  await approve();
  await expect(page.getByTestId("runs-on-machine")).toBeEnabled({ timeout: 30_000 });
}

test.beforeAll(async ({ accountsInstance, browser }) => {
  // Started by the first of the accounts instance's specs this worker runs (accounts-instance.ts).
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(300_000);
  expect(INSTANCE, "this run's accounts instance").toMatch(/^e2e-[0-9a-f]{8}-acct$/);
  expect(listInstances().find((each) => each.name === INSTANCE)?.gatewayRunning).toBe(true);
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate machines check",
    [...ACCOUNT_CLIENTS.admin.scopes, "operator.pairing"],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  // The paired machine, as the gateway lists it to a read client.
  const nodes = await admin.request<{ nodes: Json[] }>("node.list", {});
  const media = nodes.nodes.find((node) => node.displayName === "media-box");
  expect(media, "the instance's paired machine").toBeTruthy();
  expect(media).toMatchObject({ connected: true, approvalState: "approved" });
  expect(media!.commands).toEqual(["system.execApprovals.get", "system.execApprovals.set"]);
  nodeId = media!.nodeId as string;
  const listed = await admin.request<{ agents: Json[] }>("agents.list", {});
  const row = listed.agents.find((agent) => agent.id === "otto") ?? {};
  OTTO = String((row.identity as Json | undefined)?.name ?? row.name ?? "otto");
  const cfg = await config();
  ottoTools = (entry(cfg, "otto").tools ?? {}) as Json;
  ottoWorkspace = entry(cfg, "otto").workspace as string;
  // Otto's first task, so its Work pane has a task to show beside it.
  await admin
    .request("sessions.create", { key: "agent:otto:main", agentId: "otto", label: "Main" })
    .catch(() => {});
  writer = await open(browser, false);
  reader = await open(browser, true);
});

test.afterAll(async () => {
  // The hosts go first: each restore can wait the full request timeout, and they need only `admin`.
  // Each resource is released on its own, so one failure leaves none of the others behind.
  const release = async (steps: Array<() => unknown>) => {
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        console.warn(`machines cleanup: ${String(error)}`);
      }
    }
  };
  await release(
    [writer, reader].flatMap((host) =>
      host
        ? [
            () => host.page.context().close(),
            () => stopChild(host.child),
            () => rmSync(host.data, { recursive: true, force: true }),
          ]
        : [],
    ),
  );
  // Put back Otto's settings: its command placement and deny list, and its workspace, each on its
  // own bounded budget so both restores and admin.close fit inside the 90-second hook limit.
  const budget = (ms: number) => {
    const deadline = Date.now() + ms;
    return () => {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`machines restore timed out after ${ms} ms`);
      return left;
    };
  };
  const restores: Array<() => Promise<void>> = [];
  if (admin && ottoTools)
    restores.push(async () => {
      const left = budget(20_000);
      const cfg = await admin.request<{ hash: string }>("config.get", {}, left());
      const exec = (ottoTools.exec ?? {}) as Json;
      const deny = ottoTools.deny as string[] | undefined;
      await admin.request(
        "config.patch",
        {
          raw: JSON.stringify({
            agents: {
              entries: {
                otto: {
                  tools: {
                    exec: { ...exec, host: exec.host ?? null, node: exec.node ?? null },
                    deny: deny ?? null,
                  },
                },
              },
            },
          }),
          baseHash: cfg.hash,
          // The list is replaced, or removed when Otto had none: either way its path is named.
          replacePaths: ["agents.entries.otto.tools.deny"],
        },
        left(),
      );
      const back = (entry(await config(left()), "otto").tools ?? {}) as Json;
      expect(back.exec ?? null, "Otto's command placement put back").toEqual(
        ottoTools.exec ?? null,
      );
      expect(back.deny ?? null, "Otto's deny list put back").toEqual(ottoTools.deny ?? null);
    });
  if (admin && ottoWorkspace)
    restores.push(async () => {
      const left = budget(20_000);
      await admin.request("agents.update", { agentId: "otto", workspace: ottoWorkspace }, left());
      const agents = await admin.request<{ agents: Json[] }>("agents.list", {}, left());
      expect(
        agents.agents.find((agent) => agent.id === "otto")?.workspace,
        "Otto's workspace put back",
      ).toBe(ottoWorkspace);
    });
  const restoreErrors: unknown[] = [];
  for (const restore of restores) {
    try {
      await restore();
    } catch (error) {
      restoreErrors.push(error);
    }
  }
  await release([() => admin?.close()]);
  if (restoreErrors.length === 1) throw restoreErrors[0];
  if (restoreErrors.length > 1) throw new AggregateError(restoreErrors, "machines restore failed");
});

test("F-157: machines and paired devices as last seen; with admin, a machine and a device are renamed and an offline device removed, each read back from the whole listing", async () => {
  test.setTimeout(240_000);
  await deviceAndAdminAccess(writer.page);
  // A device that pairs and goes away: offline, to be removed.
  const gone = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate old laptop",
    ["operator.read"],
    [],
  );
  await gone.close();
  const page = writer.page;
  const settings = await machines(page, "devices");
  const list = settings.getByTestId("device-list");
  await expect(list.locator("dt").first()).toHaveText("This device");
  await expect(list).toContainText("Clawtrate old laptop");
  await expect(list).toContainText(/Last seen/);
  // Rename the machine, on its page, read back, and back again.
  await settings.getByRole("button", { name: "Back to Computer" }).click();
  await machinePage(page, "media-box");
  await settings.getByRole("button", { name: "Rename" }).click();
  await settings.getByRole("textbox", { name: "New name for media-box" }).fill("media-shelf");
  await page.keyboard.press("Enter");
  try {
    await expect(settings.getByTestId("b-announcer")).toHaveText("Renamed", { timeout: 20_000 });
    expect(
      (await admin.request<{ nodes: Json[] }>("node.list", {})).nodes.find(
        (n) => n.nodeId === nodeId,
      )?.displayName,
    ).toBe("media-shelf");
  } finally {
    await admin.request("node.rename", { nodeId, displayName: "media-box" });
  }
  await settings.getByRole("button", { name: "Back to Computer" }).click();
  await machinePage(page, "devices");
  // Rename the offline device, then remove it after the confirmation.
  const row = list.locator("div", { hasText: "Clawtrate old laptop" }).last();
  await row.getByRole("button", { name: "Rename" }).click();
  await settings
    .getByRole("textbox", { name: /New name for Clawtrate old laptop/ })
    .fill("Old laptop");
  await page.keyboard.press("Enter");
  await expect(list).toContainText("Old laptop", { timeout: 20_000 });
  const devices = await admin.request<{ paired: Json[] }>("device.pair.list", {});
  expect(devices.paired.find((d) => d.deviceId === gone.deviceId)?.operatorLabel).toBe(
    "Old laptop",
  );
  await shots(page, "machines-devices");
  await list
    .locator("div", { hasText: "Old laptop" })
    .last()
    .getByRole("button", { name: "Remove" })
    .click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Asks the gateway to remove Old laptop's pairing.");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(settings.getByTestId("b-announcer")).toHaveText("Removed", { timeout: 20_000 });
  await expect(list).not.toContainText("Old laptop", { timeout: 20_000 });
  const after = await admin.request<{ paired: Json[] }>("device.pair.list", {});
  expect(after.paired.some((d) => d.deviceId === gone.deviceId)).toBe(false);
  await page.keyboard.press("Escape");
});
