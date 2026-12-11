// Export and import against two development gateways (docs/parity.md F-049, F-265): a bot of this
// spec's own on this run's instance, exported from its settings by a read-only page as the
// browser's download, the file read back; then that file imported on the accounts instance by a
// second page, which finds Import a bot… not offered read-only, gets admin from a bot's settings'
// access bar, reviews the file and adds the bot. Each setting is read back from the second gateway's side. Only bots this spec
// made are written, on either instance.
import { expect, type Browser, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobOf, withJob } from "../packages/core/src/bot-job.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, startHost, stopChild } from "./global-setup.ts";

const SOURCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const STAMP = Date.now().toString(36);
const NAME = `Wren ${STAMP}`;
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SOUL = "Patient and practical.\n";
const JOB = "Keeps the garden notes and says when to water.";

// The gateway's answers are read loosely here, as JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Side = {
  instance: string;
  session: OperatorSession | null;
  page: Page | null;
  host: Host | null;
};
type Host = { child: ChildProcess; url: string; data: string };
const sides: Record<"source" | "target", Side> = {
  source: { instance: SOURCE, session: null, page: null, host: null },
  target: { instance: ACCOUNTS, session: null, page: null, host: null },
};
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function request<T = Json>(side: Side, method: string, params: unknown): Promise<T> {
  side.session ??= await openOperator(
    openInstance(side.instance),
    "Clawtrate file check (admin)",
    ["operator.read", "operator.write", "operator.admin"],
    [],
  );
  return side.session.request<T>(method, params);
}
const bots = async (side: Side): Promise<Json[]> =>
  (await request<{ agents?: Json[] }>(side, "agents.list", {})).agents ?? [];
const fileOf = async (side: Side, botId: string, name: string): Promise<Json> =>
  (await request<Json>(side, "agents.files.get", { agentId: botId, name })).file ?? {};

async function pairedPage(browser: Browser, side: Side): Promise<Page> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-file-"));
  const started = startHost(side.instance, STATIC, data);
  side.host = { child: started.host, url: "", data };
  started.gated.release();
  side.host.url = await started.url;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  await page.goto(side.host.url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => devGateway(side.instance, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  side.page = page;
  return page;
}

/** Ask a page's host to read the gateway's bots again (the bridge's `retry`). */
async function rereadBots(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error("reading bots again: no reply within 10 seconds"));
        }, 10_000);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; id?: string };
          if (message.type === "hello")
            socket.send(
              JSON.stringify({ type: "command", id: "reread", command: { type: "retry" } }),
            );
          else if (message.type === "result" && message.id === "reread") {
            clearTimeout(timer);
            socket.close();
            resolve();
          }
        };
        socket.onerror = () => {
          clearTimeout(timer);
          reject(new Error("reading bots again: bridge socket error"));
        };
      }),
  );
}

test.describe.configure({ mode: "serial", timeout: 300_000 });

test.beforeAll(async ({ accountsInstance, browser }) => {
  test.setTimeout(300_000);
  expect(accountsInstance).toBe(ACCOUNTS);
  expect(SOURCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  await pairedPage(browser, sides.source);
  await pairedPage(browser, sides.target);
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  for (const side of Object.values(sides)) {
    for (const agent of await bots(side).catch(() => []))
      if (agent.name === NAME)
        await request(side, "agents.delete", { agentId: agent.id, deleteFiles: true }).catch(
          () => {},
        );
    await side.session?.close();
    await side.page?.context().close();
    if (side.host) {
      const child = side.host.child;
      await stopChild(child).catch(() => child.kill("SIGKILL"));
      rmSync(side.host.data, { recursive: true, force: true });
    }
  }
});

let exported: Json | null = null;

test("F-049: a read-only page exports a bot to a file holding exactly what it showed, the account left out", async () => {
  const side = sides.source;
  const page = side.page!;
  const { agentId } = await request<{ agentId: string }>(side, "agents.create", {
    name: NAME,
    model: "scripted/dev-1",
    avatar: PNG,
  });
  const config = await request<Json>(side, "config.get", {});
  await request(side, "config.patch", {
    raw: JSON.stringify({
      agents: {
        entries: { [agentId]: { identity: { theme: "Garden" }, thinkingDefault: "high" } },
      },
    }),
    baseHash: config.hash,
  });
  const soul = await fileOf(side, agentId, "SOUL.md");
  await request(side, "agents.files.set", {
    agentId,
    name: "SOUL.md",
    content: SOUL,
    ...(soul.missing ? { expectedMissing: true } : { expectedHash: soul.hash }),
  });
  // What it's for, where New bot keeps it: the top of its AGENTS.md.
  const start = await fileOf(side, agentId, "AGENTS.md");
  await request(side, "agents.files.set", {
    agentId,
    name: "AGENTS.md",
    content: withJob(String(start.content ?? ""), JOB),
    expectedHash: start.hash,
  });
  const row = page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${NAME}\\b`) });
  await expect
    .poll(
      async () => {
        await rereadBots(page);
        return row.count();
      },
      { timeout: 60_000, intervals: [1_000, 2_000, 5_000], message: `the page lists ${NAME}` },
    )
    .toBeGreaterThan(0);
  await row.first().click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Export…" }).click();
  const dialog = page.getByTestId("export-bot");
  await expect(dialog.getByTestId("export-facts")).toContainText("scripted/dev-1", {
    timeout: 30_000,
  });
  await dialog.getByRole("checkbox", { name: /How it works/ }).check();
  await dialog.getByRole("checkbox", { name: /Personality/ }).check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByTestId("export-save").click(),
  ]);
  await expect(dialog.getByRole("heading", { name: "Download requested" })).toBeVisible();
  expect(download.suggestedFilename()).toBe(`wren-${STAMP}.clawtrate-bot.json`);
  exported = JSON.parse(readFileSync(await download.path(), "utf8")) as Json;
  expect(exported.format).toBe("clawtrate.bot");
  expect(exported.bot).toMatchObject({
    name: NAME,
    label: "Garden",
    picture: PNG,
    model: "scripted/dev-1",
    effort: "high",
  });
  // The instruction files as the gateway has them, Clawtrate's guide section included.
  const agents = await fileOf(side, agentId, "AGENTS.md");
  expect(sha(exported.bot.instructions["AGENTS.md"])).toBe(agents.hash);
  expect(exported.bot.instructions["SOUL.md"]).toBe(SOUL);
  // The job as the file's own field.
  expect(exported.bot.job).toBe(JOB);
  expect(Object.keys(exported.bot).sort()).toEqual([
    "effort",
    "instructions",
    "job",
    "label",
    "model",
    "name",
    "picture",
  ]);
});

test("F-265: the file is imported on a second gateway after the review, each setting read back there", async () => {
  expect(exported, "the exported file").toBeTruthy();
  const side = sides.target;
  const page = side.page!;
  const gatewayMenu = () =>
    page
      .getByRole("button", { name: /Open the gateway menu\.$/ })
      .last()
      .click();
  // Read-only: Import a bot… is shown and not offered; a bot's settings' access bar gets admin.
  await gatewayMenu();
  const item = page.getByRole("menuitem", { name: "Import a bot file…" });
  await expect(item).toBeDisabled();
  await expect(item).toHaveAccessibleDescription("Importing a bot needs admin access.");
  await page.keyboard.press("Escape");
  await page.getByTestId("bot").first().click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  const ask = page.getByRole("button", { name: "Request admin access" });
  await ask.first().click();
  await expect
    .poll(() => devGateway(side.instance, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(ask).toHaveCount(0, { timeout: 30_000 });
  await gatewayMenu();
  await expect(item).toBeEnabled();
  await item.click();
  const dialog = page.getByTestId("import-bot");
  await dialog.getByTestId("import-input").setInputFiles({
    name: `wren-${STAMP}.clawtrate-bot.json`,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(exported)),
  });
  await expect(dialog.getByRole("heading", { name: `Add ${NAME}?` })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(JOB);
  await expect(dialog.getByTestId("import-rows")).toContainText("Settings · 3 to write", {
    timeout: 30_000,
  });
  // Nothing was made by reading it.
  expect((await bots(side)).some((agent) => agent.name === NAME)).toBe(false);
  await expect(dialog.getByTestId("import-add")).toBeEnabled({ timeout: 30_000 });
  await dialog.getByTestId("import-add").click();
  await expect(
    dialog.getByRole("heading", { name: "New bot with the selected settings" }),
  ).toBeVisible({ timeout: 90_000 });
  const made = (await bots(side)).find((agent) => agent.name === NAME);
  expect(made, "the second gateway lists the bot").toBeTruthy();
  expect(made!.identity?.avatarUrl).toBe(PNG);
  const entry = (await request<Json>(side, "config.get", {})).config?.agents?.entries?.[made!.id];
  expect(entry.identity?.theme).toBe("Garden");
  expect(entry.model).toEqual({ primary: "scripted/dev-1", fallbacks: [] });
  expect(entry.thinkingDefault).toBe("high");
  expect((await fileOf(side, made!.id, "AGENTS.md")).hash).toBe(
    sha(exported!.bot.instructions["AGENTS.md"]),
  );
  expect((await fileOf(side, made!.id, "SOUL.md")).hash).toBe(sha(SOUL));
  // Its job, read back from the second gateway.
  expect(jobOf(String((await fileOf(side, made!.id, "AGENTS.md")).content ?? ""))).toBe(JOB);
});
