// The Computer tab's live view on the gateway's own browser route (#28, F-140, F-143): an
// instance of this file's own with the gateway's browser on (`--with-browser`) and no computer
// plugin, its pages confined to the instance's scripted pages on loopback. A device that already
// holds admin watches the task's own tab, watching only; one without admin reads one sentence and
// asks the gateway nothing. No picture is saved or compared: the page is the scripted sign-in page.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { newRunId, ownIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import {
  devGateway,
  FORBIDDEN_PORTS,
  listInstances,
  resetInstance,
  startHost,
  stopChild,
} from "./global-setup.ts";
import { cleanUp, recordPath, saveRecord, type RunRecord } from "./run-record.ts";

/** This file's own run record, beside global setup's: its instance is written here before it starts. */
const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");
const record: RunRecord = {
  run: randomBytes(4).toString("hex"),
  runner: { pid: process.pid, identity: "" },
  instances: [],
  host: null,
  dirs: [],
};
const NATIVE = `e2e-${record.run}-native`;
const TASK = "Native browse";

async function openclaw(args: string[]): Promise<string> {
  const result = await openInstance(NATIVE).runner.run(args);
  if (result.status !== 0)
    throw new Error(`openclaw ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout;
}
const gatewayCall = async <T>(method: string, params: unknown): Promise<T> =>
  parseJsonOutput<T>(
    await openclaw(["gateway", "call", method, "--params", JSON.stringify(params), "--json"]),
  );
/** A run in Pip's task, as the gateway's owner starts one; resolves when it ends. */
const runInTask = (key: string, message: string) =>
  openclaw(["agent", "--agent", "pip", "--session-key", key, "--message", message, "--json"]);
/** How many `browser.request` calls the gateway has logged: none may come from a device without admin. */
const browserRequests = () =>
  (
    readFileSync(join(openInstance(NATIVE).runDir, "gateway.log"), "utf8").match(
      /browser\.request/g,
    ) ?? []
  ).length;

const hosts: Array<() => Promise<void>> = [];
async function pairedPage(browser: Browser): Promise<Page> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-e2e-native-"));
  const started = startHost(NATIVE, process.env.CLAWTRATE_E2E_STATIC!, data);
  started.gated.release();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  hosts.push(async () => {
    await context.close();
    await stopChild(started.host);
    rmSync(data, { recursive: true, force: true });
  });
  const url = await started.url;
  expect(FORBIDDEN_PORTS).not.toContain(Number(new URL(url).port));
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => devGateway(NATIVE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
  return page;
}

/** Admin, as a person asks for it: Delete bot…'s Request admin access, approved on the gateway. */
async function askForAdmin(page: Page) {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Marlow\b/ })
    .first()
    .click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Delete bot…" }).click();
  const dialog = page.getByTestId("delete-bot");
  await dialog.getByRole("button", { name: "Request admin access" }).click();
  await expect
    .poll(() => devGateway(NATIVE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(dialog.getByRole("button", { name: "Delete Marlow" })).toBeVisible({
    timeout: 30_000,
  });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
}

async function openTask(page: Page) {
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^Pip\b/ });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const list = page.getByRole("list", { name: "Pip's tasks" });
  const all = list.getByRole("button", { name: /^Show all/ });
  if (await all.isVisible()) await all.click();
  await list.getByTestId("task").filter({ hasText: TASK }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^Pip, ${TASK}\\.`) })).toBeVisible();
}

const panel = (page: Page) => page.locator("#work-tabpanel-computer");
async function showComputer(page: Page) {
  if ((await page.locator(".shell").getAttribute("data-panel")) !== "open")
    await page.getByRole("button", { name: "Show work panel" }).click();
  await page.getByRole("tab", { name: /^Computer/ }).click();
}
const frameOf = (page: Page) =>
  panel(page)
    .locator(".screen[data-state=live] canvas")
    .evaluate((canvas: HTMLCanvasElement) => Number(canvas.dataset.frame) || 0)
    .catch(() => 0);

test.describe.configure({ mode: "serial", timeout: 360_000 });

let key = "";
test.beforeAll(async () => {
  test.setTimeout(240_000);
  record.runner.identity = ownIdentity();
  const runId = newRunId();
  record.instances.push({ name: NATIVE, runId });
  saveRecord(RECORDS, record);
  // The gateway's own browser, with no plugin: seeded, so the bots have their names.
  process.stdout.write(devGateway(NATIVE, "start", "--run-id", runId, "--with-browser"));
  const mine = listInstances().find((row) => row.name === NATIVE);
  if (!mine?.gatewayRunning) throw new Error(`instance ${NATIVE} is not running`);
  for (const port of [mine.gatewayPort, mine.providerPort])
    if (port === null || FORBIDDEN_PORTS.includes(port))
      throw new Error(`instance ${NATIVE} is on port ${port}, which e2e never uses`);
  key = "agent:pip:native-browse";
  await gatewayCall("sessions.create", { key, agentId: "pip", label: TASK });
  // Pip opens the scripted sign-in page in its task, in the gateway's own browser.
  await runInTask(key, "#browse");
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  for (const stop of hosts.splice(0)) await stop();
  expect(cleanUp(RECORDS, record, resetInstance), "this file's run record").toEqual([]);
  expect(existsSync(recordPath(RECORDS, record.run))).toBe(false);
  expect(listInstances().some((row) => row.name === NATIVE)).toBe(false);
});

test("#28 F-141: without admin, the tile says so in one sentence, and nothing is asked of the gateway's browser", async ({
  browser,
}) => {
  const page = await pairedPage(browser);
  // The interactive tier, as a person grants it: write, never admin.
  await openTask(page);
  const bar = page.getByRole("region", { name: "Access" });
  await bar.getByRole("button", { name: /^Request (access|again)$/ }).click();
  await expect
    .poll(() => devGateway(NATIVE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 30_000 });
  const before = browserRequests();
  await showComputer(page);
  await expect(panel(page).getByTestId("computer-needs-admin")).toHaveText(
    "Watching Pip's browser needs full control on this gateway, which this device doesn't have.",
  );
  // Nothing to press: the gateway's own computer's row says the same, and presses nothing.
  const row = panel(page).getByTestId("desktop-row");
  await expect(row.getByTestId("desktop-word")).toHaveText("Needs full control");
  await expect(panel(page).getByRole("button").and(page.locator(":enabled"))).toHaveCount(0);
  await page.waitForTimeout(2000);
  expect(browserRequests()).toBe(before);
});

test("#28 F-140 F-143: with admin already held, the Computer tab watches the task's own tab by itself, watching only; the picture follows the browser; leaving the tab ends the view", async ({
  browser,
}) => {
  const page = await pairedPage(browser);
  await askForAdmin(page);
  await openTask(page);
  await showComputer(page);
  await expect.poll(() => frameOf(page), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(panel(page).getByTestId("computer-caption")).toContainText(
    "The gateway's browser, shared by its bots: watching only",
  );
  await expect(panel(page).getByTestId("computer-caption")).toContainText("Scripted sign-in");
  await expect(page.getByRole("button", { name: "Take control" })).toHaveCount(0);
  // Pip's browser moves to another page: the view follows it, title and picture.
  const first = await frameOf(page);
  const moving = runInTask(key, "#browse-slow");
  await expect
    .poll(async () => (await panel(page).getByTestId("computer-caption").textContent()) ?? "", {
      timeout: 60_000,
    })
    .not.toContain("Scripted sign-in");
  await expect.poll(() => frameOf(page), { timeout: 30_000 }).toBeGreaterThan(first);
  await moving;
  // Leaving the tab ends the view: its picture goes, and coming back starts a new one.
  await page.getByRole("tab", { name: /^Files/ }).click();
  await expect(panel(page)).toBeHidden();
  await page.getByRole("tab", { name: /^Computer/ }).click();
  await expect.poll(() => frameOf(page), { timeout: 30_000 }).toBeGreaterThan(0);
});
