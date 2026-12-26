// A bot made with a job (#1444, F-627), on the engine, where a bot's job is its own SOUL.md: New
// bot asks what the bot is for, keeps the job as that file, and its Create opens the first
// conversation with nothing sent (#3734): the job is the bot's own instructions, not a message. A
// job changed in Settings is that file, and sends nothing. A cleared Personality is no job, and a
// job saved over a Personality changed since is refused.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { JOB_CHANGED, type InstructionRead } from "../packages/core/src/index.ts";
import { botFile, botNamed } from "./bot-folder.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { command, seedBot } from "./seed.ts";
import { openBotSettings, openInstructions } from "./bot-settings-page.ts";

/** Chooses `job` in New bot's list of jobs. */
async function pickJob(picker: Locator, job: string): Promise<void> {
  await picker.click();
  await picker.page().getByRole("menuitemradio", { name: job, exact: true }).click();
  await expect(picker).toHaveAccessibleName(`Choose a job: ${job}`);
}

const URL = process.env.CLAWTRATE_E2E_URL!;
const JOB = "Keeps my reading list and tells me what to read next.";
const HELLO = "Hello from the scripted bot.";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
const mine = (page: Page) => page.getByTestId("transcript").locator('.msg[data-role="user"]');
const replies = (page: Page) => page.getByTestId("transcript").getByText(HELLO, { exact: true });

/** The bot's Settings tab, in its Work pane. */
async function openSettings(page: Page) {
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
}

/** The bot's `SOUL.md` saved as Personality saves it, from another window. */
async function saveSoul(botId: string, content: string) {
  const read = await command<InstructionRead[]>(URL, ({ connection }) => ({
    type: "readBotInstructions",
    botId,
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  await command(URL, ({ connection }) => ({
    type: "writeBotInstruction",
    botId,
    name: "SOUL.md",
    content,
    expectedHash: read[1]!.hash,
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
}

/** The bot's job set in its settings, with Enter; the row then shows it. */
async function setJob(page: Page, name: string) {
  await openSettings(page);
  const jobRow = page.getByTestId("bot-job");
  await jobRow.getByRole("button", { name: /^What it's for: .*Change$/ }).click();
  const field = page.getByRole("textbox", { name: `What ${name} is for` });
  await expect(field).toBeFocused();
  await field.fill(JOB);
  await field.press("Enter");
  await expect(jobRow).toContainText(JOB);
  return jobRow;
}

test("F-627: New bot with a job keeps it as the bot's SOUL.md, and its first conversation opens with nothing sent", async ({
  page,
}) => {
  // Not the first bot of the engine: New bot, not the first bot's own dialog.
  await seedBot(URL, "Yarrow");
  await page.goto(URL);
  await expect(page.getByTestId("plus")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot", level: 2 })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Maple");
  // Next without a job stays, and says what's missing.
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Say what it's for.");
  const job = dialog.getByRole("textbox", { name: "What is it for?" });
  await expect(job).toBeFocused();
  await job.fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog
    .getByRole("radiogroup", { name: "Subscriptions" })
    .getByRole("radio", { name: /^Codex/ })
    .click();
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await expect(botRow(page, "Maple")).toHaveAttribute("aria-current", "true");
  await expect(
    page.getByTestId("transcript").getByRole("heading", { name: "Nothing here yet" }),
  ).toBeVisible();
  await expect(mine(page)).toHaveCount(0);
  await expect(replies(page)).toHaveCount(0);
  // The job, as the bot's own SOUL.md.
  const botId = botNamed("Maple");
  expect(botId).not.toBeNull();
  expect(botFile(botId!, "SOUL.md")).toBe(`${JOB}\n`);
});

test("F-627: a job changed in Settings is the bot's SOUL.md, and saving it sends nothing", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Nutmeg");
  await page.goto(URL);
  await botRow(page, "Nutmeg").click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await setJob(page, "Nutmeg");
  await expect.poll(() => botFile(botId, "SOUL.md")).toBe(`${JOB}\n`);
  await expect(mine(page)).toHaveCount(0);
  // A fresh page reads it back from the engine, and still nothing was sent.
  await page.reload();
  await botRow(page, "Nutmeg").click();
  await openSettings(page);
  await expect(page.getByTestId("bot-job")).toContainText(JOB);
  await expect(mine(page)).toHaveCount(0);
});

test("F-627: a bot whose Personality was cleared has no job, and its Settings row sets one", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Medlar");
  await page.goto(URL);
  await botRow(page, "Medlar").click();
  // Personality, in the bot's Settings, emptied and saved.
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  const instructions = await openInstructions(page, "Personality");
  const soul = instructions.getByRole("textbox", { name: "Edit SOUL.md" });
  await expect(soul).toHaveValue("Looks after the garden.\n");
  await soul.fill("");
  await instructions.getByRole("button", { name: "Save", exact: true }).click();
  await expect(instructions.getByTestId("instructions-SOUL.md").getByRole("status")).toHaveText(
    "Saved",
  );
  expect(botFile(botId, "SOUL.md")).toBe("");

  // Opened again, the bot has no job: its conversation says so, and its row offers to set one.
  await page.reload();
  await botRow(page, "Medlar").click();
  await expect(page.getByTestId("job-line")).toContainText("Medlar has no job yet.");
  await openSettings(page);
  const jobRow = page.getByTestId("bot-job");
  await jobRow.getByRole("button", { name: "What it's for: Not set yet. Change" }).click();
  const field = page.getByRole("textbox", { name: "What Medlar is for" });
  await expect(field).toHaveValue("");
  await field.fill(JOB);
  await field.press("Enter");
  await expect(jobRow).toContainText(JOB);
  await expect.poll(() => botFile(botId, "SOUL.md")).toBe(`${JOB}\n`);
  // A first job: the line above the composer offers to ask, the row doesn't, and saving sent
  // nothing.
  await expect(
    page.getByTestId("setup-line").getByRole("button", { name: "Ask Medlar to set up" }),
  ).toBeVisible();
  await expect(jobRow.getByRole("button", { name: "Ask Medlar to set up" })).toHaveCount(0);
  await expect(mine(page)).toHaveCount(0);
});

test("F-627: a job saved over a Personality changed since the field opened keeps the other edit", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Quillwort");
  await page.goto(URL);
  await botRow(page, "Quillwort").click();
  await openSettings(page);
  const jobRow = page.getByTestId("bot-job");
  await jobRow.getByRole("button", { name: /^What it's for: .*Change$/ }).click();
  const field = page.getByRole("textbox", { name: "What Quillwort is for" });
  await expect(field).toHaveValue("Looks after the garden.");

  await saveSoul(botId, "Brisk and exact.\n");
  await field.fill(JOB);
  await field.press("Enter");
  const changed = jobRow.getByRole("alert");
  await expect(changed).toHaveText(JOB_CHANGED);
  expect(botFile(botId, "SOUL.md")).toBe("Brisk and exact.\n");
  // Saved again from the same field, it is still held to the job the field opened on.
  await field.fill("Plans my week.");
  await expect(changed).toHaveCount(0);
  await field.press("Enter");
  await expect(changed).toHaveText(JOB_CHANGED);
  expect(botFile(botId, "SOUL.md")).toBe("Brisk and exact.\n");

  // Opened again, the field holds the other edit, and saves over it.
  await field.press("Escape");
  await jobRow.getByRole("button", { name: "What it's for: Brisk and exact. Change" }).click();
  await expect(field).toHaveValue("Brisk and exact.");
  await field.fill(JOB);
  await field.press("Enter");
  await expect(jobRow).toContainText(JOB);
  await expect.poll(() => botFile(botId, "SOUL.md")).toBe(`${JOB}\n`);
  await expect(mine(page)).toHaveCount(0);
});

test("F-627: a job field left open on one bot stays with that bot", async ({ page }) => {
  await seedBot(URL, "Skirret");
  const other = await seedBot(URL, "Rampion");
  await saveSoul(other, "Waters the herbs.\n");
  await page.goto(URL);
  await botRow(page, "Skirret").click();
  await openSettings(page);
  const jobRow = page.getByTestId("bot-job");
  await jobRow.getByRole("button", { name: /^What it's for: .*Change$/ }).click();
  // A refused save keeps the field open when the pointer leaves it.
  const field = page.getByRole("textbox", { name: "What Skirret is for" });
  await field.fill("");
  await field.press("Enter");
  await expect(jobRow.getByRole("alert")).toBeVisible();

  await botRow(page, "Rampion").click();
  await expect(jobRow.getByRole("textbox")).toHaveCount(0);
  await expect(
    jobRow.getByRole("button", { name: "What it's for: Waters the herbs. Change" }),
  ).toBeVisible();
});

test("#3631: a ready-made job can be edited and is saved only when I create the bot", async ({
  page,
}) => {
  await seedBot(URL, "Bay");
  await page.goto(URL);
  await expect(page.getByTestId("plus")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  const picker = dialog.getByRole("button", { name: /^Choose a job: / });
  const job = dialog.getByRole("textbox", { name: "What is it for?" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Tamarack");
  await job.fill("Organize notes");
  await pickJob(picker, "Inbox triage");
  await expect(job).toHaveValue(/Leave every message unchanged/);
  await job.fill("Draft replies to yesterday’s invitations in chat.");
  await pickJob(picker, "Meeting prep");
  await expect(job).toHaveValue(/agenda/);
  await pickJob(picker, "Write my own");
  await expect(job).toHaveValue("Organize notes");
  await pickJob(picker, "Inbox triage");
  await expect(job).toHaveValue("Draft replies to yesterday’s invitations in chat.");
  expect(botNamed("Tamarack")).toBeNull();
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("radio", { name: /^Codex/ }).click();
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(botRow(page, "Tamarack")).toHaveAttribute("aria-current", "true");
  await expect(
    page.getByTestId("transcript").getByRole("heading", { name: "Nothing here yet" }),
  ).toBeVisible();
  await expect(mine(page)).toHaveCount(0);
  expect(botFile(botNamed("Tamarack")!, "SOUL.md")).toBe(
    "Draft replies to yesterday’s invitations in chat.\n",
  );
});

test("#3631: a bot without a typed name takes the selected job’s name", async ({ page }) => {
  // The shared engine may already have a bot imported with this name.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await seedBot(host.url, "Oak");
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    const picker = dialog.getByRole("button", { name: /^Choose a job: / });
    const name = dialog.getByRole("textbox", { name: "Name" });
    await pickJob(picker, "Meeting prep");
    await expect(name).toHaveAttribute("placeholder", "Meeting prep");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByRole("radio", { name: /^Codex/ }).click();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(botRow(page, "Meeting prep")).toHaveAttribute("aria-current", "true");
    const id = botNamed("Meeting prep", record.run)!;
    expect(botFile(id, "SOUL.md", record.run)).toContain("agenda");

    // The same job stays available, but its name is now taken.
    await page.keyboard.press("ControlOrMeta+n");
    await pickJob(picker, "Meeting prep");
    await expect(name).toHaveAttribute("placeholder", "Name");
    await expect(name).toHaveValue("");
    await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(/agenda/);
  } finally {
    cleanUpEngine(record);
  }
});
