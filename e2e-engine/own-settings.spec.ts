// A bot changes its own settings from its chat (#4094), through the engine's tools: its job and its
// instructions are written as Settings writes them, each with its own line and Undo, and the bot
// says what it read back. Every open view of them, in another window too, reads them again at once.
// The bot turns Ask before changes on, and is refused when it tries to turn it off: that is the
// person's alone. The engine is one of this file's own (recording-engine.ts), whose scripted agents
// play the web host's scripts.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { openBotSettings, openInstructions } from "./bot-settings-page.ts";
import { seedBot, seedCommand } from "./seed.ts";
import { openViewer, type Viewer } from "./viewer.ts";

let own: RecordingEngine;
let viewer: Viewer;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine();
  viewer = await openViewer(own.url);
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

async function openBot(page: Page, name: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();
}

/** Sends `text` and waits for the bot's `reply` to it: one more of them than before. */
async function send(page: Page, text: string, reply: string) {
  const replies = page.getByTestId("transcript").getByText(reply, { exact: true });
  const before = await replies.count();
  const composer = page.getByTestId("composer-input");
  await composer.fill(text);
  await composer.press("Enter");
  await expect(replies).toHaveCount(before + 1);
}

/** The open bot's Work pane, shown. */
async function showWork(page: Page) {
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
}

const file = (botId: string, name: string) =>
  readFileSync(join(own.home, "bots", botId, name), "utf8");
const permissions = (botId: string) =>
  viewer.state().bots.find((bot) => bot.id === botId)?.permissions;
const line = (page: Page, words: string) =>
  page.getByTestId("engine-line").filter({ hasText: words });
// A bot's settings lines in the order they were made, found by place, since Undo changes the words.
const settingsLine = (page: Page, bot: string, nth: number) =>
  page.getByRole("region", { name: `${bot}'s settings` }).nth(nth);

test("#4094: a bot changes its own job and instructions from the chat, each with a line, Undo and what it read back", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Pip");
  const job = file(botId, "SOUL.md");
  const instructions = file(botId, "AGENTS.md");
  await openBot(page, "Pip");

  await send(
    page,
    "set your job: Plans the garden and keeps its notes.",
    "Your job is now: Plans the garden and keeps its notes.",
  );
  const jobLine = settingsLine(page, "Pip", 0);
  await expect(jobLine.getByRole("status")).toHaveText("Pip changed its job.");
  await expect(jobLine.locator(".made-line-job")).toHaveText(
    "“Plans the garden and keeps its notes.”",
  );
  expect(file(botId, "SOUL.md")).toBe("Plans the garden and keeps its notes.\n");
  // Settings reads the same job.
  const read = await seedCommand<{ job: string }>(own.url, () => ({ type: "readBotJob", botId }));
  expect(read.job).toBe("Plans the garden and keeps its notes.");
  await jobLine.getByRole("button", { name: "Undo: Pip changed its job." }).click();
  await expect(jobLine.getByRole("status")).toHaveText("Pip's earlier job is back.");
  await expect(jobLine.getByRole("button")).toHaveCount(0);
  expect(file(botId, "SOUL.md")).toBe(job);

  // Another window has the instructions open in Settings: it reads them again with each change.
  const other = await page.context().newPage();
  await openBot(other, "Pip");
  await showWork(other);
  const editor = (await openInstructions(other)).getByRole("textbox", { name: "Edit AGENTS.md" });
  await expect(editor).toHaveValue(instructions);

  await send(
    page,
    "set your instructions: Water the beds on Mondays.",
    "Your instructions are saved: 1 line, as you gave them.",
  );
  const instructionsLine = settingsLine(page, "Pip", 1);
  await expect(instructionsLine.getByRole("status")).toHaveText("Pip changed its instructions.");
  expect(file(botId, "AGENTS.md")).toBe("Water the beds on Mondays.");
  await expect(editor).toHaveValue("Water the beds on Mondays.");
  await instructionsLine
    .getByRole("button", { name: "Undo: Pip changed its instructions." })
    .click();
  await expect(instructionsLine.getByRole("status")).toHaveText(
    "Pip's earlier instructions are back.",
  );
  expect(file(botId, "AGENTS.md")).toBe(instructions);
  await expect(editor).toHaveValue(instructions);
  await other.close();
});

test("#4094: a bot with no job sets its job in its main conversation, and the line that says it has none goes at once; Undo brings it back", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Fern");
  writeFileSync(join(own.home, "bots", botId, "SOUL.md"), "");
  await openBot(page, "Fern");
  const noJob = page.getByTestId("job-line");
  await expect(noJob).toContainText("Fern has no job yet.");
  // Another window has Fern's Settings open on its job.
  const other = await page.context().newPage();
  await openBot(other, "Fern");
  await showWork(other);
  await openBotSettings(other);
  const jobRow = other.getByTestId("bot-job");
  await expect(jobRow).toContainText("Not set yet");

  await send(page, "set your job: Plans the garden.", "Your job is now: Plans the garden.");
  await expect(noJob).toHaveCount(0);
  await expect(jobRow).toContainText("Plans the garden.");

  await settingsLine(page, "Fern", 0)
    .getByRole("button", { name: "Undo: Fern changed its job." })
    .click();
  await expect(settingsLine(page, "Fern", 0).getByRole("status")).toHaveText(
    "Fern's earlier job is back.",
  );
  await expect(noJob).toContainText("Fern has no job yet.");
  await expect(jobRow).toContainText("Not set yet");
  expect(file(botId, "SOUL.md")).toBe("");
  await other.close();
});

test("#4094 #3888: a bot turns Ask before changes on from its chat, and is refused when it tries to turn it off, which it says", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Wren");
  await seedCommand(own.url, (stamp) => ({
    type: "setBotPermissions",
    botId,
    permissions: "full",
    stamp,
  }));
  await expect.poll(() => permissions(botId)).toBe("full");
  await openBot(page, "Wren");

  await send(
    page,
    "ask before changes on",
    "Ask before changes is on. Clawtrate's own changes ask from your next call. Your program's " +
      "own changes and commands ask from your next run; until then, ask the person with " +
      "ask_question before you make one.",
  );
  await expect(line(page, "Wren turned on Ask before changes.")).toHaveCount(1);
  // Read on another socket than the page's: polled, as it hears the change on its own.
  await expect.poll(() => permissions(botId)).toBe("ask");

  // Off is the person's alone: the call is refused, the bot says so, and nothing changes. With Show
  // commands off the bot's words are all there is of it: the call's row isn't drawn (#3888).
  const refusal =
    /^Only the person can turn Ask before changes off, with its switch in your settings\. Nothing was changed\./;
  const composer = page.getByTestId("composer-input");
  await composer.fill("ask before changes off");
  await composer.press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(
    transcript.locator('.msg[data-role="assistant"]').filter({ hasText: refusal }),
  ).toHaveCount(1);
  await expect(transcript.getByTestId("tool-call")).toHaveCount(0);
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Wren's settings" })).toHaveCount(1);
  expect(permissions(botId)).toBe("ask");
  // With Show commands on, the refused call's row says it too.
  const shown = new URL(own.url);
  shown.searchParams.set("commands", "show");
  await page.goto(shown.toString());
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Wren(,|$)/ })
    .click();
  const refused = transcript.getByTestId("tool-call").last();
  await expect(refused).toHaveAttribute("data-status", "failed");
  await expect(refused.locator(":scope > summary")).toHaveAccessibleDescription(refusal);

  // Undo is the person's, and turns it off.
  const on = settingsLine(page, "Wren", 0);
  await on.getByRole("button", { name: "Undo: Wren turned on Ask before changes." }).click();
  await expect(on.getByRole("status")).toHaveText("Ask before changes is off again.");
  await expect.poll(() => permissions(botId)).toBe("full");
});
