// A bot's instructions in its settings, against a development gateway (bots.md section 24;
// docs/parity.md F-040): a bot of this spec's own, through a preview host of its own. The page pairs
// read-only and shows the files as text with the reason; it asks for admin as the person does; then
// AGENTS.md is read with Clawtrate's guide section kept out of the field, changed and read back
// with that section in front; SOUL.md changed elsewhere while its field is open is shown and not
// overwritten, until the person saves theirs over it.
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { findSection } from "../packages/core/src/guides.ts";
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
    "Clawtrate instructions check (admin)",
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
  const data = mkdtempSync(join(tmpdir(), "clawtrate-instructions-"));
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
const fernName = `Wren ${STAMP}`;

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
    if (agent.id.startsWith("wren-") && agent.id.endsWith(STAMP)) made.add(agent.id);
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

type File = { content?: string; hash?: string; missing?: boolean };
async function file(botId: string, name: string): Promise<File> {
  return (await admin.request<{ file: File }>("agents.files.get", { agentId: botId, name })).file;
}
const page$ = () => page.getByTestId("instructions-page");
const field = (label: string) => page$().getByRole("textbox", { name: label });

async function openInstructions(): Promise<void> {
  await openBot(fernName);
  await page.getByRole("tab", { name: "Settings" }).click();
  const back = page.getByRole("button", { name: "Back to settings" });
  if (await back.isVisible()) await back.click();
  await page.locator("[data-bs='instructions']").click();
  await expect(page$()).toBeVisible();
  await expect(page$().getByTestId("instructions-SOUL.md")).toBeVisible({ timeout: 30_000 });
}

test("F-040: a connection without the admin tier reads the files as text, with the reason, then asks for admin", async () => {
  await admin.request("agents.files.set", {
    agentId: fern,
    name: "SOUL.md",
    content: "Calm and plain.\n",
    expectedHash: (await file(fern, "SOUL.md")).hash,
  });
  await openInstructions();
  await expect(page$().getByTestId("instructions-SOUL.md")).toContainText("Calm and plain.");
  await expect(field("Personality · SOUL.md")).toHaveCount(0);
  await page$()
    .getByRole("button", { name: `About ${fernName}'s instructions` })
    .click();
  await expect(page.getByRole("note")).toContainText(
    `Changing ${fernName}'s instructions needs admin access.`,
  );
  await page$().getByRole("button", { name: "Request admin access" }).click();
  await expect(page$().getByTestId("admin-bar")).toContainText("Waiting for the gateway's owner.");
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect(field("Personality · SOUL.md")).toBeVisible({ timeout: 60_000 });
});

test("F-040: AGENTS.md is read without Clawtrate's section, changed, and read back with the section in front", async () => {
  // With admin, Clawtrate keeps its guide section at the top of the file: wait until it is there.
  await expect
    .poll(
      async () => {
        const content = (await file(fern, "AGENTS.md")).content ?? "";
        const found = findSection(content);
        return found.kind === "ours" && found.current;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  await openInstructions();
  const agents = field("Instructions · AGENTS.md");
  await expect(agents).toBeVisible();
  await expect(agents).not.toHaveValue(/clawtrate:guides/);
  const text = `# How Wren works\n\nAnswer in two sentences at most. ${STAMP}\n`;
  await agents.fill(text);
  await page$().getByRole("button", { name: "Save", exact: true }).click();
  await expect(page$().getByTestId("instructions-AGENTS.md").getByRole("status")).toContainText(
    "AGENTS.md: Written, read back at",
    { timeout: 30_000 },
  );
  const content = (await file(fern, "AGENTS.md")).content ?? "";
  expect(content.endsWith(text)).toBe(true);
  const found = findSection(content);
  expect(found.kind).toBe("ours");
});

test("F-040: SOUL.md changed elsewhere while its field is open is shown, not overwritten, until the person saves theirs over it", async () => {
  await openInstructions();
  const soul = field("Personality · SOUL.md");
  await soul.fill(`Brisk and exact. ${STAMP}\n`);
  const before = await file(fern, "SOUL.md");
  await admin.request("agents.files.set", {
    agentId: fern,
    name: "SOUL.md",
    content: "Changed elsewhere.\n",
    expectedHash: before.hash,
  });
  await page$().getByRole("button", { name: "Save", exact: true }).click();
  const note = page$().getByTestId("instructions-changed-SOUL.md");
  await expect(note).toContainText("SOUL.md changed on the gateway while you were editing.", {
    timeout: 30_000,
  });
  await expect(note).toContainText("Changed elsewhere.");
  expect((await file(fern, "SOUL.md")).content).toBe("Changed elsewhere.\n");
  await expect(soul).toHaveValue(`Brisk and exact. ${STAMP}\n`);
  await note.getByRole("button", { name: "Save mine over it" }).click();
  await expect(page$().getByTestId("instructions-SOUL.md").getByRole("status")).toContainText(
    "SOUL.md: Written",
    { timeout: 30_000 },
  );
  expect((await file(fern, "SOUL.md")).content).toBe(`Brisk and exact. ${STAMP}\n`);
});
