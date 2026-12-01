// Duplicate <Bot> against a development gateway (docs/parity.md F-048): a bot of this spec's
// own, given a picture, a label, an effort, tool permissions, skills and both instruction files,
// copied from its settings through a preview host of its own. The page pairs read-only, sees
// Duplicate… shown and not offered, and gets admin from the settings' own access bar. Then a copy
// with every box ticked and one with some unticked, each setting read back from the gateway's
// side, and a taken name refused in the gateway's words. The source has no job, so each copy is
// given one in "What is it for?" and its job is read back. Only bots this spec made are written.
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobOf, withJob } from "../packages/core/src/bot-job.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { devGateway, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const STAMP = Date.now().toString(36);
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const AGENTS = "# Wren\n\nKeep the garden notes short.\n";
const SOUL = "Patient and practical.\n";
/** What each copy is for: the source has none, so Duplicate asks, and waits for it. */
const JOB = "Keeps the garden notes short.";

type Host = { child: ChildProcess; url: string; data: string };
// The gateway's answers are read loosely here, as JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
let host: Host | null = null;
let page: Page;
let session: OperatorSession | null = null;
const openAdmin = () =>
  openOperator(
    openInstance(INSTANCE),
    "Clawtrate copy check (admin)",
    ["operator.read", "operator.write", "operator.admin"],
    [],
  );
const admin = {
  async request<T = Json>(method: string, params: unknown): Promise<T> {
    session ??= await openAdmin();
    try {
      return await session.request<T>(method, params);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        Object.getPrototypeOf(error) !== Error.prototype ||
        error.message !== "not connected"
      )
        throw error;
      await session.close().catch(() => {});
      session = await openAdmin();
      return session.request<T>(method, params);
    }
  },
};
/** Bots this spec made or asked the page to make, by name: removed afterwards. */
const names = new Set<string>();
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function bots(): Promise<Json[]> {
  return (await admin.request<{ agents?: Json[] }>("agents.list", {})).agents ?? [];
}
const entryOf = async (botId: string): Promise<Json> =>
  (await admin.request<Json>("config.get", {})).config?.agents?.entries?.[botId] ?? {};
const fileOf = async (botId: string, name: string): Promise<Json> =>
  (await admin.request<Json>("agents.files.get", { agentId: botId, name })).file ?? {};

/** The source bot: made by this spec, with every setting Duplicate can copy. */
async function sourceBot(name: string): Promise<string> {
  names.add(name);
  const { agentId } = await admin.request<{ agentId: string }>("agents.create", {
    name,
    model: "scripted/dev-1",
    avatar: PNG,
  });
  const config = await admin.request<Json>("config.get", {});
  await admin.request("config.patch", {
    raw: JSON.stringify({
      agents: {
        entries: {
          [agentId]: {
            identity: { theme: "Garden" },
            thinkingDefault: "high",
            tools: { deny: ["browser"], fs: { workspaceOnly: true } },
            // Made up: a sandbox set-up a copy must never carry.
            sandbox: {
              mode: "off",
              workspaceAccess: "ro",
              scope: "agent",
              docker: { env: { TOKEN: "made-up-e2e-secret" }, setupCommand: "echo made-up-e2e" },
            },
            subagents: { allowAgents: [] },
            skills: [],
          },
        },
      },
    }),
    baseHash: config.hash,
  });
  for (const [file, content] of [
    ["AGENTS.md", AGENTS],
    ["SOUL.md", SOUL],
  ] as const) {
    const now = await fileOf(agentId, file);
    await admin.request("agents.files.set", {
      agentId,
      name: file,
      content,
      ...(now.missing ? { expectedMissing: true } : { expectedHash: now.hash }),
    });
  }
  return agentId;
}

/** Ask the page's host to read the gateway's bots again (the bridge's `retry`). */
async function rereadBots(): Promise<void> {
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

const botRow = (name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });

async function openSettings(name: string) {
  await expect
    .poll(
      async () => {
        await rereadBots();
        return botRow(name).count();
      },
      { timeout: 60_000, intervals: [1_000, 2_000, 5_000], message: `the page lists ${name}` },
    )
    .toBeGreaterThan(0);
  await botRow(name).first().click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
}

async function openCopy(name: string) {
  await openSettings(name);
  await page.getByRole("button", { name: "Duplicate…" }).click();
  const dialog = page.getByTestId("duplicate-bot");
  await expect(dialog.getByRole("heading", { name: `Duplicate ${name}` })).toBeVisible();
  await expect(dialog.getByTestId("copy-checks")).toBeVisible({ timeout: 30_000 });
  // The source has no job: the field is empty, says so, and Duplicate waits for it.
  await expect(dialog.getByTestId("copy-job")).toHaveValue("");
  await expect(dialog.getByText("Say what it's for.", { exact: true })).toBeVisible();
  await expect(dialog.getByTestId("copy-send")).toBeDisabled();
  await dialog.getByTestId("copy-job").fill(JOB);
  await expect(dialog.getByTestId("copy-send")).toBeEnabled();
  return dialog;
}

async function pairedPage(browser: Browser): Promise<Page> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-copy-"));
  const started = startHost(INSTANCE, STATIC, data);
  host = { child: started.host, url: "", data };
  started.gated.release();
  host.url = await started.url;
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
  await expect
    .poll(() => next.getByTestId("bot").count(), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(4);
  return next;
}

test.describe.configure({ mode: "serial", timeout: 300_000 });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  expect(INSTANCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  session = await openAdmin();
  page = await pairedPage(browser);
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  // Only bots this spec made, found by the names it gave them.
  for (const agent of await bots().catch(() => []))
    if (typeof agent.name === "string" && names.has(agent.name))
      await admin
        .request("agents.delete", { agentId: agent.id, deleteFiles: true })
        .catch(() => {});
  await session?.close();
  await page?.context().close();
  if (host) {
    await stopChild(host.child).catch(() => host?.child.kill("SIGKILL"));
    rmSync(host.data, { recursive: true, force: true });
  }
});

const SOURCE = `Wren ${STAMP}`;
let sourceId = "";

test("F-048: without admin Duplicate… is shown and not offered; the settings' access bar gets it", async () => {
  sourceId = await sourceBot(SOURCE);
  await openSettings(SOURCE);
  const button = page.getByRole("button", { name: "Duplicate…" });
  await expect(button).toBeDisabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Request admin access" }).first().click();
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(button).toBeEnabled({ timeout: 30_000 });
});

test("F-048: with every box ticked, the copy has each setting, read back from the gateway", async () => {
  const dialog = await openCopy(SOURCE);
  const copy = `${SOURCE} copy`;
  names.add(copy);
  await expect(dialog.getByTestId("copy-name")).toHaveValue(copy);
  // Clawtrate's own guide writer adds its section to the newly listed source; the press reads
  // the source again, so it waits for that section to land rather than race it.
  await expect
    .poll(async () => (await fileOf(sourceId, "AGENTS.md")).hash, { timeout: 60_000 })
    .not.toBe(sha(AGENTS));
  await dialog.getByTestId("copy-send").click();
  await expect(
    dialog.getByRole("heading", { name: "New bot with the selected settings" }),
  ).toBeVisible({ timeout: 90_000 });
  const rows = dialog.getByTestId("copy-rows");
  for (const label of [
    "Label",
    "Effort",
    "Tool permissions",
    "AGENTS.md",
    "SOUL.md",
    "What it's for",
  ])
    await expect(rows.getByText(label, { exact: true })).toBeVisible();
  // The gateway's side.
  const made = (await bots()).find((agent) => agent.name === copy);
  expect(made, "the gateway lists the copy").toBeTruthy();
  expect(made!.identity?.avatarUrl).toBe(PNG);
  const entry = await entryOf(made!.id);
  expect(entry.identity?.theme).toBe("Garden");
  expect(entry.thinkingDefault).toBe("high");
  expect(entry.model).toEqual({ primary: "scripted/dev-1", fallbacks: [] });
  // Every limit of the source's entry reads back equal, key by key.
  const sourceEntry = await entryOf(sourceId);
  for (const key of ["tools", "subagents", "skills"])
    expect(entry[key], key).toEqual(sourceEntry[key]);
  // The sandbox's plain choices, and nothing of its set-up.
  expect(entry.sandbox).toEqual({ mode: "off", workspaceAccess: "ro", scope: "agent" });
  expect(JSON.stringify(entry).includes("made-up-e2e")).toBe(false);
  expect(entry.tools).toEqual({ deny: ["browser"], fs: { workspaceOnly: true } });
  // AGENTS.md as the source has it, Clawtrate's own guide section included, with the copy's job
  // added and nothing else changed; SOUL.md as written.
  const source = await fileOf(sourceId, "AGENTS.md");
  expect(source.content).toContain(AGENTS.trim());
  const copied = String((await fileOf(made!.id, "AGENTS.md")).content ?? "");
  expect(copied).toBe(withJob(String(source.content), JOB));
  expect(jobOf(copied)).toBe(JOB);
  expect((await fileOf(made!.id, "SOUL.md")).hash).toBe(sha(SOUL));
  await dialog.getByRole("button", { name: `Open ${copy}` }).click();
  await expect(dialog).toHaveCount(0);
});

test("F-048: with boxes unticked, the copy keeps its starting files and the gateway's tool defaults", async () => {
  const dialog = await openCopy(SOURCE);
  const copy = `${SOURCE} lean`;
  names.add(copy);
  await dialog.getByTestId("copy-name").fill(copy);
  await dialog.getByRole("checkbox", { name: "Instructions and personality" }).uncheck();
  await dialog.getByRole("checkbox", { name: "Tool permissions and skills" }).uncheck();
  await dialog.getByTestId("copy-send").click();
  await expect(
    dialog.getByRole("heading", { name: "New bot with the selected settings" }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByTestId("copy-rows").getByText("AGENTS.md", { exact: true })).toHaveCount(
    0,
  );
  const made = (await bots()).find((agent) => agent.name === copy);
  expect(made, "the gateway lists the copy").toBeTruthy();
  const entry = await entryOf(made!.id);
  expect(entry.identity?.theme).toBe("Garden");
  expect(entry.tools).toBeUndefined();
  expect(entry.skills).toBeUndefined();
  expect((await fileOf(made!.id, "AGENTS.md")).content).not.toContain(AGENTS.trim());
  // Its job, read back, in its own starting file.
  expect(jobOf(String((await fileOf(made!.id, "AGENTS.md")).content ?? ""))).toBe(JOB);
  expect((await fileOf(made!.id, "SOUL.md")).hash).not.toBe(sha(SOUL));
  await dialog.locator(".b-foot").getByRole("button", { name: "Close" }).click();
});

test("F-048: a taken name is refused in the gateway's words, and nothing is made", async () => {
  const dialog = await openCopy(SOURCE);
  const before = (await bots()).length;
  // The first copy's name: its id is taken.
  await dialog.getByTestId("copy-name").fill(`${SOURCE} copy`);
  await dialog.getByTestId("copy-send").click();
  await expect(dialog.getByTestId("copy-note")).toContainText("The gateway didn't make the copy:", {
    timeout: 60_000,
  });
  await expect(dialog.getByTestId("copy-note")).toContainText("already exists");
  expect((await bots()).length).toBe(before);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("F-048: limits too large to carry are said first, said as too large, and not offered for Try again", async () => {
  const name = `Finch ${STAMP}`;
  names.add(name);
  const { agentId } = await admin.request<{ agentId: string }>("agents.create", {
    name,
    model: "scripted/dev-1",
  });
  const config = await admin.request<Json>("config.get", {});
  await admin.request("config.patch", {
    raw: JSON.stringify({
      agents: {
        entries: {
          [agentId]: { tools: { deny: Array.from({ length: 6000 }, (_, n) => `tool-${n}`) } },
        },
      },
    }),
    baseHash: config.hash,
  });
  const dialog = await openCopy(name);
  const copy = `${name} copy`;
  names.add(copy);
  await dialog.getByTestId("copy-send").click();
  await expect(
    dialog.getByRole("heading", { name: "Some settings still need attention" }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByTestId("copy-limits")).toHaveText(
    `${copy} has the gateway's default permissions, not ${name}'s, until that row is written.`,
  );
  await expect(dialog.getByTestId("copy-rows")).toContainText("Too large to copy");
  // It can never be written, so it is never offered again.
  await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
  const made = (await bots()).find((agent) => agent.name === copy);
  expect(made, "the copy").toBeTruthy();
  expect((await entryOf(made!.id)).tools).toBeUndefined();
  await dialog.locator(".b-foot").getByRole("button", { name: "Close" }).click();
});
