// A bot's memory on the engine, through its Settings tab's Memory page: About you, what the bot
// remembers and each conversation's notes, each item with who saved it; read, edited, added and
// forgotten, each write checked in the engine's own copy of the file and in what a new task's agent
// is given. The engine is one of this file's own, whose scripted agents keep what each session was
// opened with (recording-engine.ts). The web host's viewer is the engine's owner, so the page edits
// without asking for access: the engine has none to ask for.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryEntry } from "../packages/core/src/index.ts";
import { REMEMBERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedCommand, seedReadMemory, seedWriteMemory } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const original = "Keep a weekly release log.";
const revised = "Update the release log on Friday.";
const added = "Review the release checklist on Monday.";
const known = "Prefers plain summaries on Friday.";
const fact = "I accepted an internship.";
/** How the engine opens the memory it gives a new session, MEMORY.md's part. */
const NOTES = "From MEMORY.md (this bot):";

let own: RecordingEngine;
let botId: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine();
  botId = await seedBot(own.url, "Otto");
  await seedWriteMemory(own.url, botId, "MEMORY.md", original);
});

test.afterAll(async () => own?.stop());

async function openBot(page: Page, name: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
}

async function openMemory(page: Page, name = "Otto") {
  await openBot(page, name);
  const pane = page.getByTestId("work-panel");
  // The conversation's own button says whether the panel is open, once the bot's page is drawn.
  const toggle = page.getByRole("button", { name: /^(Show|Hide) work panel$/ });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-label")) === "Show work panel") await toggle.click();
  await expect(pane).toBeVisible();
  await openBotSettings(page);
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const memory = page.getByTestId("memory-page");
  await expect(memory).toBeVisible();
  return memory;
}

const group = (page: Page, name: string) =>
  page
    .getByTestId("memory-page")
    .locator("section")
    .filter({ has: page.getByRole("heading", { name, exact: true }) });

const memoryFile = async (path: string) => (await seedReadMemory(own.url, botId, path)).content;
const profileFile = () => readFileSync(join(own.home, "profile", "USER.md"), "utf8");
const itemsOf = (id: string) =>
  seedCommand<{ items: MemoryEntry[] }>(own.url, () => ({
    type: "listMemoryItems",
    botId: id,
  })).then(({ items }) => items);

test("#3546: a bot remembers something about you, another bot's page shows it under About you with who saved it, and Forget takes it away", async ({
  page,
}) => {
  await seedBot(own.url, "Planner");
  const tutor = await seedBot(own.url, "Tutor");
  await openBot(page, "Planner");
  const composer = page.getByTestId("composer-input");
  await composer.fill(`remember about me: ${fact}`);
  await composer.press("Enter");
  await expect(page.getByTestId("transcript").getByText(REMEMBERED, { exact: true })).toBeVisible();

  const memory = await openMemory(page, "Tutor");
  const about = group(page, "About you");
  await expect(about.getByText("Shared with every bot that uses your profile.")).toBeVisible();
  const item = about.getByRole("listitem").filter({ hasText: fact });
  // Saved by Planner in its main conversation, today.
  await expect(item.locator("small")).toHaveText(/^Planner in .+ · \d{1,2}:\d{2}\s[AP]M$/);

  await item.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(item).toHaveCount(0);
  await expect(memory.getByRole("status").filter({ hasText: `Forgot “${fact}”` })).toBeVisible();
  expect((await itemsOf(tutor)).some((each) => each.text === fact)).toBe(false);
  expect(profileFile()).not.toContain(fact);
});

test("F-211: reads a bot's stored memory as plain items, with who saved each and no file names", async ({
  page,
}) => {
  const memory = await openMemory(page);
  const item = group(page, "Otto remembers").getByRole("listitem").filter({ hasText: original });
  await expect(item.locator("p")).toHaveText(original);
  await expect(item.locator("small")).toHaveText(/^You · /);
  await expect(memory.getByText(/\.md\b/)).toHaveCount(0);
  await expect(memory.getByRole("button", { name: "Request admin access" })).toHaveCount(0);
  await expect(item.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
});

test("F-212: edits an item in place, and the engine's file holds the new text", async ({
  page,
}) => {
  const memory = await openMemory(page);
  const item = memory.getByRole("listitem").filter({ hasText: original });
  await item.getByRole("button", { name: "Edit", exact: true }).click();
  await memory.getByLabel("Memory text").fill(revised);
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(memory.getByLabel("Memory text")).toHaveCount(0);
  await expect(memory.getByRole("listitem").filter({ hasText: revised }).locator("p")).toHaveText(
    revised,
  );
  await expect(memory.getByRole("listitem").filter({ hasText: original })).toHaveCount(0);
  expect(await memoryFile("MEMORY.md")).toContain(revised);
  expect(await memoryFile("MEMORY.md")).not.toContain(original);
});

test("F-377: adds to what the bot remembers", async ({ page }) => {
  const memory = await openMemory(page);
  await memory.getByRole("button", { name: "Add something Otto remembers" }).click();
  await memory.getByLabel("Memory text").fill(added);
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(
    group(page, "Otto remembers").getByRole("listitem").filter({ hasText: added }),
  ).toBeVisible();
  const file = await memoryFile("MEMORY.md");
  expect(file).toContain(revised);
  expect(file).toContain(added);
});

test("F-454: adds to About you, kept in the profile every bot that uses it shares", async ({
  page,
}) => {
  const memory = await openMemory(page);
  await memory.getByRole("button", { name: "Add something about you" }).click();
  await memory.getByLabel("Memory text").fill(known);
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(
    group(page, "About you").getByRole("listitem").filter({ hasText: known }).locator("small"),
  ).toHaveText(/^You · /);
  expect(profileFile()).toContain(known);
});

test("F-375: Forget removes an item from the engine's file at once, and Undo puts it back", async ({
  page,
}) => {
  const memory = await openMemory(page);
  const item = memory.getByRole("listitem").filter({ hasText: added });
  await item.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(item).toHaveCount(0);
  expect(await memoryFile("MEMORY.md")).not.toContain(added);
  await memory.getByRole("button", { name: "Undo" }).click();
  await expect(item).toBeVisible();
  expect(await memoryFile("MEMORY.md")).toContain(added);
  await item.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(item).toHaveCount(0);
  const file = await memoryFile("MEMORY.md");
  expect(file).not.toContain(added);
  expect(file).toContain(revised);
});

test("F-216 F-375: a new task's agent is given the memory the bot holds, without the forgotten item", async ({
  page,
}) => {
  await openMemory(page);
  await page.getByRole("button", { name: "Hide work panel" }).click();
  await page.getByRole("button", { name: "New task with Otto", exact: true }).click();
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
  expect(given).toContain(known);
  expect(given).not.toContain(added);
  expect(given).not.toContain(original);
});

test("F-212: an item another editor changed meanwhile is refused, and the draft stays", async ({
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
  await expect(memory.getByRole("alert")).toContainText("changed since it was listed");
  await expect(
    memory.getByRole("status").filter({ hasText: "changed while you were editing" }),
  ).toBeVisible();
  await expect(editor).toHaveValue("My unsaved draft.");
  expect(await memoryFile("MEMORY.md")).toBe(newer);
});

test("F-211: a memory file too large to read says so in its own group, and the others stay usable", async ({
  page,
}) => {
  // The bot's agent may write its own files: one past what the engine reads fails that file alone.
  writeFileSync(join(own.home, "bots", botId, "MEMORY.md"), "x".repeat(1024 * 1024 + 1));
  const memory = await openMemory(page);
  const remembers = group(page, "Otto remembers");
  await expect(remembers.getByRole("alert")).toHaveText(
    "Couldn't read this. The file is too large. Try again",
  );
  await expect(remembers.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(memory.getByRole("alert")).toHaveCount(1);
  // About you was read: its item and its controls are there.
  const about = group(page, "About you").getByRole("listitem").filter({ hasText: known });
  await expect(about.getByRole("button", { name: "Edit", exact: true })).toBeEnabled();
  await expect(memory.getByRole("button", { name: "Add something about you" })).toBeVisible();
});
