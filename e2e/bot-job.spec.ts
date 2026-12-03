// A bot made with a job (#1444, F-627), against this run's development gateway and its scripted
// model, through a preview host of this spec's own: New bot asks what the bot is for, the job is
// kept at the top of the bot's AGENTS.md, the first conversation opens with the setup message
// sent and the scripted answer, and a second chat of that bot is given the job in its prompt. A
// first job set in Settings is offered until asked, through leaving and a reload (#1743).
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupMessage } from "../packages/core/src/bot-job.ts";
import { instancePorts, openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import { SYSTEM_PROMPT_PATH } from "../tools/dev-gateway/src/fake-provider.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { NO_REPLY_WRITTEN } from "../tools/dev-gateway/src/scripts.ts";
import { devGateway, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const STAMP = Date.now().toString(36);
const NAME = `Wren ${STAMP}`;
const JOB = "Keeps my reading list and tells me what to read next.";

type Host = { child: ChildProcess; url: string; data: string };
let host: Host | null = null;
let page: Page;
/** A paired admin connection of this spec's own, for reading the gateway and removing the bot. */
let admin: OperatorSession;
const made = new Set<string>();

type Listed = { agents?: Array<{ id: string; name?: string }> };

async function approve() {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

async function pairedPage(browser: Browser): Promise<Page> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-job-"));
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
  await approve();
  await expect
    .poll(() => next.getByTestId("bot").count(), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(2);
  // Write access, as a person asks for it: New bot is offered only where the connection may write.
  const asking = next.getByRole("button", { name: /^Request (access|again)$/ }).first();
  await expect(asking).toBeVisible({ timeout: 30_000 });
  await asking.click();
  await approve();
  await expect(next.getByRole("button", { name: /^Request (access|again)$/ })).toHaveCount(0, {
    timeout: 60_000,
  });
  return next;
}

/** What the scripted model was given for the latest request in a session. */
async function modelSaw(key: string): Promise<{ system: string | null; user: string | null }> {
  const provider = `http://127.0.0.1:${instancePorts(openInstance(INSTANCE)).providerPort}`;
  return (await (
    await fetch(`${provider}${SYSTEM_PROMPT_PATH}?session=${encodeURIComponent(key)}`)
  ).json()) as { system: string | null; user: string | null };
}

test.describe.configure({ mode: "serial", timeout: 300_000 });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  expect(INSTANCE, "a named instance").toMatch(/^[a-z0-9-]+$/);
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate job check (admin)",
    ["operator.read", "operator.write", "operator.admin"],
    [],
  );
  page = await pairedPage(browser);
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  const all = await admin.request<Listed>("agents.list", {}).catch(() => ({ agents: [] }));
  for (const agent of (all as Listed).agents ?? []) if (agent.name === NAME) made.add(agent.id);
  for (const botId of made)
    await admin.request("agents.delete", { agentId: botId, deleteFiles: true }).catch(() => {});
  await admin?.close();
  await page?.context().close();
  if (host) {
    await stopChild(host.child).catch(() => host?.child.kill("SIGKILL"));
    rmSync(host.data, { recursive: true, force: true });
  }
});

test("F-627: New bot with a job: its first conversation sets it up, and a second chat reads the job", async () => {
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot", level: 2 })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill(NAME);
  // Next without a job stays, and says what's missing.
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Say what it's for.");
  await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toBeFocused();
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("heading", { name: "Account", level: 2 })).toBeVisible();
  const ask = dialog.getByRole("button", { name: "Request admin access" });
  if (await ask.isVisible()) {
    await ask.click();
    await approve();
  }
  await dialog.getByRole("radio", { name: /^Let the gateway choose/ }).click();
  await dialog.getByRole("button", { name: "Create and set up" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });

  await expect
    .poll(
      async () =>
        ((await admin.request<Listed>("agents.list", {})).agents ?? []).find((a) => a.name === NAME)
          ?.id,
      { timeout: 30_000 },
    )
    .toBeTruthy();
  const id = ((await admin.request<Listed>("agents.list", {})).agents ?? []).find(
    (a) => a.name === NAME,
  )!.id;
  made.add(id);

  // The job, at the top of the bot's AGENTS.md under the gateway's own heading for it.
  const agents = await admin.request<{ file: { content: string } }>("agents.files.get", {
    agentId: id,
    name: "AGENTS.md",
  });
  expect(agents.file.content).toContain(`# Agent purpose\n\n${JOB}\n`);

  // The first conversation: the message, as sent, and the scripted model's answer.
  const text = setupMessage(JOB);
  const mine = page.locator('.msg[data-role="user"]');
  await expect(mine).toHaveCount(1, { timeout: 60_000 });
  await expect(mine).toContainText(`What you're for: ${JOB}`);
  await expect(mine).toContainText("Please set yourself up for this.");
  await expect(page.getByText(NO_REPLY_WRITTEN).first()).toBeVisible({ timeout: 90_000 });
  const main = `agent:${id}:main`;
  await expect
    .poll(async () => (await modelSaw(main)).user ?? "", { timeout: 30_000 })
    .toContain(text.split("\n")[0]!);

  // A second chat of the bot: its prompt carries the job, from the bot's own files.
  const second = `agent:${id}:job-check-${STAMP}`;
  await admin.request("sessions.create", { key: second, agentId: id, label: "Job check" });
  const run = await admin.send(second, "What are you for?");
  expect((await admin.terminal(String(run.runId))).state).toBe("final");
  const saw = await modelSaw(second);
  expect(saw.system, "the scripted model saw the second chat's turn").not.toBeNull();
  expect(saw.system).toContain(JOB);
});

test("F-627: a bot made without a job: its conversation says so, Settings sets one, and Ask sends the first message", async () => {
  const name = `Heron ${STAMP}`;
  const created = await admin.request<{ agentId: string }>("agents.create", {
    name,
    model: "scripted/dev-1",
  });
  made.add(created.agentId);
  const id = created.agentId;
  const row = page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });
  await expect(row).toHaveCount(1, { timeout: 60_000 });
  await row.click();

  // The main conversation says so, quietly: the composer stays.
  const line = page.getByTestId("job-line");
  await expect(line).toContainText(`${name} has no job yet.`, { timeout: 30_000 });
  await expect(page.getByTestId("composer-input")).toBeVisible();
  // One press and the person can type: the job's field open, with the cursor in it (#1647).
  await line.getByRole("button", { name: "Set what it's for" }).click();
  const jobRow = page.getByTestId("bot-job");
  const field = page.getByRole("textbox", { name: `What ${name} is for` });
  await expect(field).toBeFocused({ timeout: 30_000 });
  await expect(field).toBeInViewport();

  // Admin, asked for as a person asks, when this page doesn't have it yet.
  await field.fill(JOB);
  await field.press("Enter");
  const askAdmin = page.getByRole("button", { name: "Request admin access" }).first();
  if (await askAdmin.isVisible().catch(() => false)) {
    await askAdmin.click();
    await approve();
  }
  await expect(jobRow).toContainText(JOB, { timeout: 30_000 });
  await expect
    .poll(
      async () =>
        (
          await admin.request<{ file: { content: string } }>("agents.files.get", {
            agentId: id,
            name: "AGENTS.md",
          })
        ).file.content,
      { timeout: 30_000 },
    )
    .toContain(`# Agent purpose\n\n${JOB}\n`);
  await expect(line).toHaveCount(0);

  // Saving sent nothing; Ask sends the first message once.
  const main = `agent:${id}:main`;
  expect((await modelSaw(main)).user).toBeNull();
  await jobRow.getByRole("button", { name: `Ask ${name} to set up` }).click();
  const mine = page.locator('.msg[data-role="user"]');
  await expect(mine).toHaveCount(1, { timeout: 60_000 });
  await expect(mine).toContainText(`What you're for: ${JOB}`);
  await expect
    .poll(async () => (await modelSaw(main)).user ?? "", { timeout: 60_000 })
    .toContain(`What you're for: ${JOB}`);
  await expect(page.getByText(NO_REPLY_WRITTEN).first()).toBeVisible({ timeout: 90_000 });
});

test("F-627: a first job on a bot with a conversation: the offer stays after leaving and a reload, and Ask sends once", async () => {
  const name = `Ibis ${STAMP}`;
  const created = await admin.request<{ agentId: string }>("agents.create", {
    name,
    model: "scripted/dev-1",
  });
  made.add(created.agentId);
  const id = created.agentId;
  const main = `agent:${id}:main`;
  // A conversation that already has history.
  const hello = await admin.send(main, "Hello");
  expect((await admin.terminal(String(hello.runId), 60_000)).state).toBe("final");
  const setupSends = async () => {
    const history = await admin.request<{ messages: Array<{ role: string; content: unknown }> }>(
      "chat.history",
      { sessionKey: main, limit: 50 },
    );
    return history.messages.filter(
      (each) =>
        each.role === "user" && JSON.stringify(each.content).includes(`What you're for: ${JOB}`),
    ).length;
  };

  const botRow = (bot: string) =>
    page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}\\b`) });
  await expect(botRow(name)).toHaveCount(1, { timeout: 60_000 });
  await botRow(name).click();
  await expect(page.locator('.msg[data-role="user"]').first()).toContainText("Hello", {
    timeout: 30_000,
  });
  await page.getByTestId("job-line").getByRole("button", { name: "Set what it's for" }).click();
  const field = page.getByRole("textbox", { name: `What ${name} is for` });
  await expect(field).toBeFocused({ timeout: 30_000 });
  await field.fill(JOB);
  await field.press("Enter");
  const jobRow = page.getByTestId("bot-job");
  await expect(jobRow).toContainText(JOB, { timeout: 30_000 });
  const ask = `Ask ${name} to set up`;
  await expect(jobRow.getByRole("button", { name: ask })).toBeVisible();

  // Leave: another bot, then the page loaded again, as after a restart. The offer is still there.
  await botRow("Juniper").click();
  await botRow(name).click();
  await page.reload();
  await expect(botRow(name)).toHaveCount(1, { timeout: 60_000 });
  await botRow(name).click();
  const line = page.getByTestId("setup-line");
  await expect(line).toContainText(`${name} hasn't been asked to set itself up yet.`, {
    timeout: 30_000,
  });
  expect(await setupSends()).toBe(0);

  // Ask from the conversation's line: sent once, shown there, and the offer is gone.
  await line.getByRole("button", { name: ask }).click();
  await expect(page.locator('.msg[data-role="user"]').last()).toContainText(
    `What you're for: ${JOB}`,
    { timeout: 60_000 },
  );
  await expect.poll(setupSends, { timeout: 60_000 }).toBe(1);
  await expect(line).toHaveCount(0);
  await expect(page.getByText(NO_REPLY_WRITTEN).last()).toBeVisible({ timeout: 90_000 });
  await page.reload();
  await expect(botRow(name)).toHaveCount(1, { timeout: 60_000 });
  await botRow(name).click();
  await expect(page.locator('.msg[data-role="user"]').last()).toContainText(
    `What you're for: ${JOB}`,
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("setup-line")).toHaveCount(0);
  expect(await setupSends()).toBe(1);
});

test("F-628: a bot makes a bot with the person in its own main conversation: two question cards, Made, Open, and Undo", async () => {
  const main = page.getByTestId("bot-list").getByRole("button", { name: /^Juniper\b/ });
  await expect(main).toHaveCount(1, { timeout: 60_000 });
  await main.click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await composer.fill("#make-bot");
  await composer.press("Enter");

  // The bot asks with the gateway's own question cards: the name, then what it's for.
  // A choice of a one-question card is its answer, sent at once.
  for (const [question, answer] of [
    ["What should the new bot be called?", "Wren"],
    ["What is it for?", JOB],
  ] as const) {
    const card = page.getByRole("region", { name: `Juniper asks: ${question}` });
    await expect(card).toBeVisible({ timeout: 60_000 });
    await card.getByRole("radio", { name: answer, exact: true }).click();
    await expect(card).toHaveCount(0, { timeout: 30_000 });
  }

  // Made, with Open and Undo; the bot is on the gateway with its job in its instructions.
  const line = page.getByTestId("new-bot-line");
  await expect(line).toContainText("Made Wren", { timeout: 90_000 });
  const listed = async () =>
    ((await admin.request<Listed>("agents.list", {})).agents ?? []).find((a) => a.name === "Wren")
      ?.id;
  await expect.poll(listed, { timeout: 30_000 }).toBeTruthy();
  const wren = (await listed())!;
  made.add(wren);
  const agents = await admin.request<{ file: { content: string } }>("agents.files.get", {
    agentId: wren,
    name: "AGENTS.md",
  });
  expect(agents.file.content).toContain(`# Agent purpose\n\n${JOB}\n`);

  // Open: Wren's conversation hasn't been asked, and nothing was sent to it on its own.
  await line.getByRole("button", { name: "Open" }).click();
  await expect(
    page.getByRole("heading", { name: "Wren hasn't been asked to set itself up yet." }),
  ).toBeVisible({ timeout: 30_000 });
  expect((await modelSaw(`agent:${wren}:main`)).user).toBeNull();

  // Undo, back in the Main Bot's conversation: Wren goes, and Undo is gone.
  await main.click();
  await line.getByRole("button", { name: "Undo" }).click();
  // Undo never asks for the bot's files to go: they stay, and the line says so.
  await expect(line.getByRole("status")).toHaveText(
    "Wren was removed. Its files were left where they were.",
    { timeout: 60_000 },
  );
  await expect.poll(listed, { timeout: 30_000 }).toBeUndefined();
  await expect(line.getByRole("button", { name: "Undo" })).toHaveCount(0);
});
