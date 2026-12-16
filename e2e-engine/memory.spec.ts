// A bot's memory on the engine, through its Settings tab's Memory page: the items of its USER.md
// and MEMORY.md, read, edited, added and deleted, each write checked in the engine's own copy of the
// file and in what a new task's agent is given. The engine is one of this file's own, whose
// scripted agents keep what each session was opened with (recording-engine.ts). The web host's viewer is
// the engine's owner, so the page edits without asking for access: the engine has none to ask for.
import { expect, test, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedReadMemory, seedWriteMemory } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const original = "Keep a weekly release log.";
const revised = "Update the release log on Friday.";
const added = "Review the release checklist on Monday.";
const known = "Prefers plain summaries on Friday.";
/** How the engine opens the notes of MEMORY.md it gives a new session. */
const NOTES = "Your notes from MEMORY.md";

let own: RecordingEngine;
let botId: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine();
  botId = await seedBot(own.url, "Otto");
  await seedWriteMemory(own.url, botId, "MEMORY.md", original);
});

test.afterAll(async () => own?.stop());

async function openMemory(page: Page) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto\b/ })
    .click();
  const pane = page.getByTestId("work-panel");
  // The conversation's own button says whether the panel is open, once the bot's page is drawn.
  const toggle = page.getByRole("button", { name: /^(Show|Hide) work panel$/ });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Show work panel") await toggle.click();
  await expect(pane).toBeVisible();
  await openBotSettings(page);
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const memory = page.getByTestId("memory-page");
  await expect(memory.getByRole("heading", { name: "What Otto remembers" })).toBeVisible();
  return memory;
}

const memoryFile = async (path: string) => (await seedReadMemory(own.url, botId, path)).content;

test("F-211: reads a bot's stored memory as plain items, with no file names and no ask for access", async ({
  page,
}) => {
  const memory = await openMemory(page);
  const item = memory.getByRole("listitem").filter({ hasText: original });
  await expect(item.locator("p")).toHaveText(original);
  await expect(memory.getByText(/\.md\b/)).toHaveCount(0);
  await expect(memory.getByRole("button", { name: "Request admin access" })).toHaveCount(0);
  // The engine's owner edits from the start: its item's controls are there without asking.
  await expect(item.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
});

test("F-212: edits a root item, and the engine's file holds the new text", async ({ page }) => {
  const memory = await openMemory(page);
  const item = memory.getByRole("listitem").filter({ hasText: original });
  await item.getByRole("button", { name: "Edit", exact: true }).click();
  await memory.getByLabel("Memory text").fill(revised);
  await memory.getByRole("button", { name: "Save memory" }).click();
  // The editor closes once the engine has answered the save, and the page reads the file again.
  await expect(memory.getByLabel("Memory text")).toHaveCount(0);
  await expect(memory.getByRole("listitem").filter({ hasText: revised }).locator("p")).toHaveText(
    revised,
  );
  await expect(memory.getByRole("listitem").filter({ hasText: original })).toHaveCount(0);
  expect((await memoryFile("MEMORY.md")).trim()).toBe(revised);
});

test("F-377: adds to what the bot remembers", async ({ page }) => {
  const memory = await openMemory(page);
  await memory.getByRole("button", { name: "Add something Otto remembers" }).click();
  await memory.getByLabel("Memory text").fill(added);
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(memory.getByRole("listitem").filter({ hasText: added })).toBeVisible();
  await expect(memory.getByRole("listitem").filter({ hasText: revised })).toBeVisible();
  const file = await memoryFile("MEMORY.md");
  expect(file).toContain(revised);
  expect(file).toContain(added);
});

test("F-377: what the bot knows about you can be added to when it holds nothing", async ({
  page,
}) => {
  expect((await memoryFile("USER.md")).trim()).toBe("");
  const memory = await openMemory(page);
  const knows = memory
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "What Otto knows about you" }) });
  await expect(knows.getByText("Nothing saved yet.")).toBeVisible();
  await memory.getByRole("button", { name: "Add something Otto knows about you" }).click();
  await memory.getByLabel("Memory text").fill(known);
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(knows.getByRole("listitem").filter({ hasText: known })).toBeVisible();
  await expect(knows.getByText("Nothing saved yet.")).toHaveCount(0);
  expect(await memoryFile("USER.md")).toContain(known);
});

test("F-375: confirms deletion and removes an item from the engine's file", async ({ page }) => {
  const memory = await openMemory(page);
  const item = memory.getByRole("listitem").filter({ hasText: added });
  await item.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete this memory?" });
  await expect(confirm).toContainText(added);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: "Delete", exact: true }).click();
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(item).toHaveCount(0);
  await expect(memory.getByRole("listitem").filter({ hasText: revised })).toBeVisible();
  const file = await memoryFile("MEMORY.md");
  expect(file).not.toContain(added);
  expect(file).toContain(revised);
});

test("F-216 F-375: a new task's agent is given the memory the bot holds, without the deleted item", async ({
  page,
}) => {
  await openMemory(page);
  await page.getByRole("button", { name: "Hide work panel" }).click();
  // New task is the open bot's, at the head of its tasks.
  await expect(page.getByTestId("new-task-row")).toHaveAttribute("title", /^New task for Otto /);
  await page.getByTestId("new-task-row").click();
  // The main chat's composer has focus too: only the new task's row says it has opened.
  await expect(
    page
      .getByRole("list", { name: "Otto's tasks" })
      .locator('[data-testid="task"][aria-current="true"]'),
  ).toHaveCount(1);
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeFocused();
  const opened = own.instructions.length;
  await composer.fill("What do you remember about me?");
  await composer.press("Enter");
  await expect(page.getByTestId("memory-page")).toBeHidden();
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);
  // The new task's own session, opened with the bot's memory as it is now.
  expect(own.instructions).toHaveLength(opened + 1);
  const given = own.instructions.at(-1)!;
  expect(given).toContain(NOTES);
  expect(given).toContain(revised);
  expect(given).not.toContain(added);
  expect(given).not.toContain(original);
});

test("F-212: a write by another editor keeps the engine's revision and leaves the draft available", async ({
  page,
}) => {
  const memory = await openMemory(page);
  const item = memory.getByRole("listitem").filter({ hasText: revised });
  await item.getByRole("button", { name: "Edit", exact: true }).click();
  const newer = "Another editor saved this revision.";
  await seedWriteMemory(own.url, botId, "MEMORY.md", newer);
  const editor = memory.getByLabel("Memory text");
  await editor.fill("My unsaved draft.");
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(memory.getByRole("alert")).toBeVisible();
  await expect(editor).toHaveValue("My unsaved draft.");
  await expect(memory.getByRole("status")).toContainText(
    "Otto's memory changed while you were editing. Your text is kept here.",
  );
  expect(await memoryFile("MEMORY.md")).toBe(newer);
});

test("F-211: a root file that fails its first load stands alone beside the other", async ({
  page,
}) => {
  // The bot's agent may write its own files: one past what the engine reads fails that file alone.
  writeFileSync(join(own.home, "bots", botId, "MEMORY.md"), "x".repeat(1024 * 1024 + 1));
  const memory = await openMemory(page);
  await expect(memory.getByRole("alert")).toContainText("too large");
  // The other root file stayed usable.
  await expect(memory.getByRole("listitem").filter({ hasText: known })).toBeVisible();
  await expect(
    memory.getByRole("button", { name: "Add something Otto knows about you" }),
  ).toBeVisible();
});
