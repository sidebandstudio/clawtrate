// A bot's name and label edited where they are shown, against a development gateway (bots.md
// section 25; docs/parity.md F-026, F-038, F-039): bots of this spec's own, through a preview
// host of its own. The page pairs read-only and sees the name and label as text with the reason;
// it asks for admin as the person does; then a rename by double-click in the sidebar and one in
// the Work pane, each read back from the gateway with Undo in the conversation; a rename made
// elsewhere while the field is open, which sends nothing; and a label added, changed elsewhere and
// taken away, read back from the gateway's config.
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { devGateway, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const STAMP = Date.now().toString(36);

type Host = { child: ChildProcess; url: string; data: string };
let host: Host | null = null;
let page: Page;
/** A paired admin connection of this spec's own, for making bots and reading the gateway. */
let session: OperatorSession | null = null;
const openAdmin = () =>
  openOperator(
    openInstance(INSTANCE),
    "Clawtrate edit check (admin)",
    ["operator.read", "operator.write", "operator.admin"],
    [],
  );
/** A gateway request on that connection, opened again once if the gateway dropped it. */
const admin = {
  async request<T>(method: string, params: unknown): Promise<T> {
    session ??= await openAdmin();
    try {
      return await session.request<T>(method, params);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "not connected") throw error;
      await session.close().catch(() => {});
      session = await openAdmin();
      return session.request<T>(method, params);
    }
  },
};
/** Bots this spec made, removed afterwards. */
const made = new Set<string>();
/** Bots asked for by name before the gateway answered: found and removed afterwards. */
const asked = new Set<string>();

type Listed = { agents?: Array<{ id: string; name?: string; identity?: { theme?: string } }> };
const listed = async (botId: string) =>
  (await admin.request<Listed>("agents.list", {})).agents?.find((agent) => agent.id === botId);
/** The bot's label as the gateway's config holds it. */
async function configLabel(botId: string): Promise<string | null> {
  const read = await admin.request<{
    config?: { agents?: { entries?: Record<string, { identity?: { theme?: string } }> } };
  }>("config.get", {});
  return read.config?.agents?.entries?.[botId]?.identity?.theme ?? null;
}
/** The bot's IDENTITY.md as the gateway reads it, and its hash. */
async function identityFile(botId: string): Promise<{ content: string; hash: string }> {
  const read = await admin.request<{ file: { content?: string; hash?: string } }>(
    "agents.files.get",
    { agentId: botId, name: "IDENTITY.md" },
  );
  return { content: read.file.content ?? "", hash: read.file.hash ?? "" };
}
/** The bot's two name fields in the gateway's settings, and its other identity fields. */
async function configNames(botId: string) {
  const read = await admin.request<{
    config?: {
      agents?: { entries?: Record<string, { name?: string; identity?: Record<string, unknown> }> };
    };
  }>("config.get", {});
  const { name: identityName, ...identity } = read.config?.agents?.entries?.[botId]?.identity ?? {};
  return { name: read.config?.agents?.entries?.[botId]?.name, identityName, identity };
}
async function setLabelElsewhere(botId: string, theme: string): Promise<void> {
  const read = await admin.request<{ hash: string }>("config.get", {});
  await admin.request("config.patch", {
    raw: JSON.stringify({ agents: { entries: { [botId]: { identity: { theme } } } } }),
    baseHash: read.hash,
  });
}

async function ownBot(name: string): Promise<string> {
  asked.add(name);
  const created = await admin.request<{ agentId: string }>("agents.create", {
    name,
    model: "scripted/dev-1",
  });
  made.add(created.agentId);
  await expect
    .poll(async () => (await listed(created.agentId))?.name, { timeout: 60_000 })
    .toBe(name);
  return created.agentId;
}

const botRow = (name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });
const hero = () => page.locator(".work-hero");

/** Open a bot and its Work pane. */
async function openBot(name: string): Promise<void> {
  await expect(botRow(name)).toHaveCount(1, { timeout: 60_000 });
  await botRow(name).click();
  await expect(botRow(name)).toHaveAttribute("aria-current", "true");
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await expect(page.getByTestId("work-panel")).toBeVisible();
}

async function pairedPage(browser: Browser): Promise<Page> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-edit-"));
  const started = startHost(INSTANCE, STATIC, data);
  // Kept before its address is awaited, so the host is stopped afterwards even if it never says.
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
    .toBeGreaterThanOrEqual(2);
  return next;
}

test.describe.configure({ mode: "serial", timeout: 300_000 });

let fern = "";
let fernName = `Fern ${STAMP}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  expect(INSTANCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  session = await openAdmin();
  fern = await ownBot(fernName);
  page = await pairedPage(browser);
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  const all = await admin.request<Listed>("agents.list", {}).catch(() => ({ agents: [] }));
  for (const agent of all.agents ?? [])
    if (agent.id.startsWith("fern-") && agent.id.endsWith(STAMP)) made.add(agent.id);
  for (const name of asked)
    for (const agent of all.agents ?? []) if (agent.name === name) made.add(agent.id);
  for (const botId of made)
    await admin.request("agents.delete", { agentId: botId, deleteFiles: true }).catch(() => {});
  await session?.close();
  await page?.context().close();
  if (host) {
    await stopChild(host.child).catch(() => host?.child.kill("SIGKILL"));
    rmSync(host.data, { recursive: true, force: true });
  }
});

test("F-038: a connection without the admin tier shows the name and label as text, with the reason, then asks for admin", async () => {
  await openBot(fernName);
  await expect(hero().getByRole("heading", { name: new RegExp(`^${fernName}`) })).toBeVisible();
  await expect(hero().getByRole("button", { name: `${fernName}. Rename` })).toHaveCount(0);
  await expect(hero().getByRole("button", { name: `Add a label to ${fernName}` })).toHaveCount(0);
  await hero()
    .getByRole("button", { name: `About changing ${fernName}'s name` })
    .click();
  await expect(hero().getByRole("note")).toHaveText(
    `Changing ${fernName}'s name and label needs admin access.`,
  );
  // F-026 too: a double-click in the sidebar opens no field.
  await botRow(fernName).locator(".bot-name").dblclick();
  await expect(page.getByRole("textbox", { name: `Rename ${fernName}` })).toHaveCount(0);
  // Admin, asked for in the bot's settings as the person does.
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Request admin access" }).first().click();
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(hero().getByRole("button", { name: `${fernName}. Rename` })).toBeVisible({
    timeout: 60_000,
  });
});

test("F-026: a double-click on the name in the sidebar renames the bot on the gateway, with Undo; its own IDENTITY.md changes only in its Name value", async () => {
  const next = `Fern Two ${STAMP}`;
  // A file the bot wrote itself: Windows line ends, a bold Name, its own Theme, Emoji and a
  // picture, none of them in its settings.
  const picture =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const own = (name: string) =>
    `# IDENTITY.md\r\n\r\n- **Name:** ${name}\r\n- Theme: tidy\r\n- Emoji: 🦀\r\n- Avatar: ${picture}\r\n\r\nMy own notes.\r\n`;
  await admin.request("agents.files.set", {
    agentId: fern,
    name: "IDENTITY.md",
    content: own(fernName),
    expectedHash: (await identityFile(fern)).hash,
  });
  const before = await configNames(fern);
  await openBot(fernName);
  await botRow(fernName).locator(".bot-name").dblclick();
  const field = page.getByRole("textbox", { name: `Rename ${fernName}` });
  await expect(field).toBeFocused();
  await field.fill(next);
  await field.press("Enter");
  await expect.poll(async () => (await listed(fern))?.name, { timeout: 30_000 }).toBe(next);
  await expect(botRow(next)).toHaveCount(1);
  const line = page.getByTestId("name-line");
  await expect(line.getByRole("status")).toHaveText(`Renamed to ${next}`);
  expect((await identityFile(fern)).content).toBe(own(next));
  expect(await configNames(fern)).toEqual({ ...before, name: next, identityName: next });
  // Undo puts the name back in the same line, every other byte as it was.
  await line.getByRole("button", { name: `Undo: back to ${fernName}` }).click();
  await expect(line.getByRole("status")).toHaveText(`Back to ${fernName}.`, { timeout: 30_000 });
  expect((await identityFile(fern)).content).toBe(own(fernName));
  expect(await configNames(fern)).toEqual(before);
  await expect.poll(async () => (await listed(fern))?.name, { timeout: 30_000 }).toBe(fernName);
});

test("F-038: the name is renamed in place in the Work pane, and Escape sends nothing", async () => {
  const next = `Fern Three ${STAMP}`;
  await openBot(fernName);
  await hero()
    .getByRole("button", { name: `${fernName}. Rename` })
    .click();
  const field = page.getByRole("textbox", { name: `Rename ${fernName}` });
  await field.fill("Not this one");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  expect((await listed(fern))?.name).toBe(fernName);
  await hero()
    .getByRole("button", { name: `${fernName}. Rename` })
    .click();
  await page.getByRole("textbox", { name: `Rename ${fernName}` }).fill(next);
  await page.getByRole("textbox", { name: `Rename ${fernName}` }).press("Enter");
  await expect.poll(async () => (await listed(fern))?.name, { timeout: 30_000 }).toBe(next);
  await expect(hero().getByRole("button", { name: `${next}. Rename` })).toBeVisible();
  fernName = next;
});

test("F-038: a bot renamed elsewhere while the field is open: nothing is sent, and the field says so", async () => {
  const elsewhere = `Fern Elsewhere ${STAMP}`;
  await openBot(fernName);
  await hero()
    .getByRole("button", { name: `${fernName}. Rename` })
    .click();
  const field = page.getByTestId("work-name-field").getByRole("textbox");
  await field.fill(`Fern Mine ${STAMP}`);
  await admin.request("agents.update", { agentId: fern, name: elsewhere });
  await field.press("Enter");
  await expect(hero().getByRole("alert")).toHaveText(
    `${fernName} was renamed to ${elsewhere} elsewhere. Press Enter to use yours.`,
    { timeout: 30_000 },
  );
  expect((await listed(fern))?.name).toBe(elsewhere);
  await expect(field).toHaveValue(`Fern Mine ${STAMP}`);
  await field.press("Escape");
  fernName = elsewhere;
});

test("F-039: a label is added and taken away in place, read back from the gateway's config", async () => {
  await openBot(fernName);
  await hero()
    .getByRole("button", { name: `Add a label to ${fernName}` })
    .click();
  const field = page.getByRole("textbox", { name: `${fernName}'s label` });
  await field.fill("Research help");
  await field.press("Enter");
  await expect.poll(() => configLabel(fern), { timeout: 30_000 }).toBe("Research help");
  const labelled = hero().getByRole("button", {
    name: `Change ${fernName}'s label, Research help`,
  });
  await expect(labelled).toBeVisible();
  await expect(botRow(fernName)).toContainText("Research help");
  await labelled.click();
  await page.getByRole("textbox", { name: `${fernName}'s label` }).fill("");
  await page.getByRole("textbox", { name: `${fernName}'s label` }).press("Enter");
  await expect.poll(() => configLabel(fern), { timeout: 30_000 }).toBeNull();
  await expect(hero().getByRole("button", { name: `Add a label to ${fernName}` })).toBeVisible();
});

test("F-039: a label changed elsewhere while the field is open is said and not overwritten", async () => {
  await openBot(fernName);
  await hero()
    .getByRole("button", { name: `Add a label to ${fernName}` })
    .click();
  const field = page.getByRole("textbox", { name: `${fernName}'s label` });
  await field.fill("Planning");
  await setLabelElsewhere(fern, "Writing");
  await field.press("Enter");
  await expect(hero().getByRole("alert")).toHaveText(
    "The label was changed elsewhere to Writing. Press Enter to use yours.",
    { timeout: 30_000 },
  );
  expect(await configLabel(fern)).toBe("Writing");
  // The person's own choice, made knowing: Enter again sends theirs over the new one.
  await field.press("Enter");
  await expect.poll(() => configLabel(fern), { timeout: 30_000 }).toBe("Planning");
});
