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
  const before = await memoryFile("MEMORY.md");
  await item.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(item).toHaveCount(0);
  expect(await memoryFile("MEMORY.md")).not.toContain(added);
  await memory.getByRole("button", { name: "Undo" }).click();
  await expect(item).toBeVisible();
  expect(await memoryFile("MEMORY.md")).toBe(before);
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
  const editor = memory.getByLabel("Memory text");
  await expect(editor).toHaveValue(revised);
  await editor.fill("My unsaved draft.");
  await expect(editor).toHaveValue("My unsaved draft.");
  // Only now: the open page follows the file, and moves the form as it does. A fill halfway through
  // that move types into a field that is gone.
  const newer = "Another editor saved this revision.";
  await seedWriteMemory(own.url, botId, "MEMORY.md", newer);
  const changed = memory.getByRole("status").filter({ hasText: "changed while you were editing" });
  await expect(changed).toBeVisible();
  await expect(editor).toHaveValue("My unsaved draft.");
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(memory.getByRole("alert")).toContainText("changed since it was listed");
  await expect(changed).toBeVisible();
  await expect(editor).toHaveValue("My unsaved draft.");
  expect(await memoryFile("MEMORY.md")).toBe(newer);
});

test("#6382: Save keeps the link and a refused edit keeps the draft", async ({ page }) => {
  const plan = "See [the plan](https://example.com/plan).";
  const rest = "\n\nRuns on Fridays.\n\nSwims on Sundays.\n";
  await seedWriteMemory(own.url, botId, "MEMORY.md", plan + rest);
  const memory = await openMemory(page);
  const editor = memory.getByLabel("Memory text");
  const edit = (shown: string) =>
    memory
      .getByRole("listitem")
      .filter({ hasText: shown })
      .getByRole("button", { name: "Edit", exact: true })
      .click();
  const save = memory.getByRole("button", { name: "Save memory" });

  // Opened on what the file holds, and saved as it is: nothing changes.
  await edit("See the plan.");
  await expect(editor).toHaveValue(plan);
  await expect(editor).toBeFocused();
  await save.click();
  await expect(editor).toHaveCount(0);
  expect(await memoryFile("MEMORY.md")).toBe(plan + rest);

  // One word changed: the address and the notes around it stay.
  const read = plan.replace("See", "Read");
  await edit("See the plan.");
  await editor.fill(read);
  await save.click();
  await expect(memory.getByRole("listitem").filter({ hasText: "Read the plan." })).toBeVisible();
  expect(await memoryFile("MEMORY.md")).toBe(read + rest);

  // A text that would hide the next note is refused, and stays to be put right.
  await edit("Read the plan.");
  await editor.fill("<!-- pending");
  await save.click();
  await expect(memory.getByRole("alert")).toHaveText(
    "That would change another note too, so it wasn't saved.",
  );
  await expect(editor).toHaveValue("<!-- pending");
  await expect(editor).toBeFocused();
  expect(await memoryFile("MEMORY.md")).toBe(read + rest);

  // Only the address changed elsewhere: that change stands, and the draft is there after a reload.
  await editor.fill("Read my plan.");
  await expect(editor).toHaveValue("Read my plan.");
  const elsewhere = read.replace("/plan)", "/plan-2)") + rest;
  await seedWriteMemory(own.url, botId, "MEMORY.md", elsewhere);
  // The form has moved to the list's head, with the draft in it.
  await expect(
    memory.getByRole("status").filter({ hasText: "changed while you were editing" }),
  ).toBeVisible();
  await expect(editor).toHaveValue("Read my plan.");
  await save.click();
  await expect(memory.getByRole("alert")).toContainText("changed since it was listed");
  await openMemory(page);
  await expect(
    memory.getByText("Otto's memory changed while you were editing. Your text is kept here."),
  ).toBeVisible();
  await expect(editor).toHaveValue("Read my plan.");
  expect(await memoryFile("MEMORY.md")).toBe(elsewhere);
  await memory.getByRole("button", { name: "Cancel", exact: true }).click();
  await edit("Read the plan.");
  await expect(editor).toHaveValue(read.replace("/plan)", "/plan-2)"));
  await memory.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("#6451: Add keeps line breaks, spacing and links in both places, for that bot's new task alone", async ({
  page,
}) => {
  const before = "# Notes\n\n- See [the plan](https://example.com/plan).\n";
  await seedWriteMemory(own.url, botId, "MEMORY.md", before);
  const memory = await openMemory(page);
  const editor = memory.getByLabel("Memory text");
  const save = memory.getByRole("button", { name: "Save memory" });
  const note = "Gate [map](https://example.com/gate)\n  Bring  two `keys`.";
  await memory.getByRole("button", { name: "Add something Otto remembers" }).click();

  // Two notes at once are refused, and the text stays.
  await editor.fill("Tulips.\n\n- Bulbs");
  await save.click();
  await expect(memory.getByRole("alert")).toHaveText(
    "That would become more than one note, so it wasn't saved.",
  );
  await expect(editor).toHaveValue("Tulips.\n\n- Bulbs");
  await expect(editor).toBeFocused();
  expect(await memoryFile("MEMORY.md")).toBe(before);

  await editor.fill(note);
  await save.click();
  await expect(editor).toHaveCount(0);
  expect(await memoryFile("MEMORY.md")).toBe(`${before}\n- ${note}\n`);

  const about = "Weekly list.\n  https://example.com/weekly";
  const profile = profileFile();
  await memory.getByRole("button", { name: "Add something about you" }).click();
  await editor.fill(about);
  await save.click();
  await expect(editor).toHaveCount(0);
  expect(profileFile()).toBe(`${profile}\n- ${about}\n`);
  expect(await memoryFile("MEMORY.md")).toBe(`${before}\n- ${note}\n`);

  // Opened again after a reload, the note is as it was typed.
  await openMemory(page);
  await memory
    .getByRole("listitem")
    .filter({ hasText: "Gate map" })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await expect(editor).toHaveValue(note);
  await memory.getByRole("button", { name: "Cancel", exact: true }).click();

  // Start both tasks from Otto. Opening Planner first folds Otto's list and moves
  // Planner's New task button out from under the pointer.
  const ottoRow = page.getByTestId("bot-list").getByRole("button", { name: /^Otto(,|$)/ });
  const given = async (name: string) => {
    await expect(ottoRow).toHaveAttribute("aria-current", "true");
    await page.getByRole("button", { name: `New task with ${name}`, exact: true }).click();
    await expect(
      page
        .getByRole("list", { name: `${name}'s tasks` })
        .locator('[data-testid="task"][aria-current="true"]'),
    ).toHaveCount(1);
    const opened = own.instructions.length;
    const composer = page.getByTestId("composer-input");
    await composer.fill("What do you remember?");
    await composer.press("Enter");
    await expect.poll(() => own.instructions.length).toBe(opened + 1);
    return own.instructions.at(-1)!;
  };
  const otto = await given("Otto");
  expect(otto).toContain(note);
  expect(otto).toContain(about);
  const planner = await given("Planner");
  expect(planner).toContain(about);
  expect(planner).not.toContain("Gate [map]");

  // The same from Settings › General › About you.
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "General", exact: true })
    .click();
  await page.getByTestId("about-you-row").click();
  const you = page.getByTestId("about-you-page");
  await page.getByRole("button", { name: "Add fact", exact: true }).click();
  const fields = you.getByLabel("Memory text");
  const kept = profileFile();
  await fields.fill("Monthly list.\n- Seeds");
  await you.getByRole("button", { name: "Save memory" }).click();
  await expect(you.getByRole("alert")).toHaveText(
    "That would become more than one note, so it wasn't saved.",
  );
  await expect(fields).toHaveValue("Monthly list.\n- Seeds");
  const monthly = "Monthly list.\n  [Seeds](https://example.com/seeds)  `x`";
  await fields.fill(monthly);
  await you.getByRole("button", { name: "Save memory" }).click();
  await expect(fields).toHaveCount(0);
  expect(profileFile()).toBe(`${kept}\n- ${monthly}\n`);
});

test("#8482: the open Memory page follows another device, with the words being typed and the scroll left", async ({
  page,
}) => {
  const notes = Array.from({ length: 8 }, (_, n) => `- Bed ${n + 1} is planted.\n`).join("");
  await seedWriteMemory(own.url, botId, "MEMORY.md", notes);
  await page.setViewportSize({ width: 1280, height: 420 });
  const memory = await openMemory(page);
  await memory.getByRole("button", { name: "Add something Otto remembers" }).click();
  const editor = memory.getByLabel("Memory text");
  await editor.pressSequentially("Water the");
  const top = () => editor.evaluate((node) => node.getBoundingClientRect().top);
  const before = await top();
  await seedWriteMemory(own.url, botId, "MEMORY.md", notes.replace("Bed 8", "Bed 9"));
  await expect(memory.getByText("Bed 9 is planted.")).toBeAttached();
  await expect(memory.getByText("Bed 8 is planted.")).toHaveCount(0);
  await expect(editor).toBeFocused();
  expect(await top()).toBe(before);
  await page.keyboard.type(" beans.");
  await expect(editor).toHaveValue("Water the beans.");
  await memory.getByRole("button", { name: "Cancel", exact: true }).click();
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

test("#8113: review files, cancel, save only checked notes with their sources and undo once", async ({
  page,
}) => {
  const id = await seedBot(own.url, "Scout");
  const before = "- Leave early.\n";
  await seedWriteMemory(own.url, id, "MEMORY.md", before);
  const otherNotes = (await itemsOf(id)).filter((item) => item.scope !== "bot");
  const memory = await openMemory(page, "Scout");
  const pick = async () => {
    const chooser = page.waitForEvent("filechooser");
    await memory.getByRole("button", { name: "Add from files" }).click();
    await (
      await chooser
    ).setFiles([
      {
        name: "Travel plans.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "# Trip\n- Leave early.\n- Pack boots.\n- Meet by the\n  station.\n\n" +
            "Take a short break. ".repeat(140),
        ),
      },
      {
        name: "weekend.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Pack boots.\nBring water."),
      },
    ]);
  };
  await pick();
  await expect(memory.getByText(/Already in memory/)).toBeVisible();
  await expect(memory.getByRole("checkbox", { name: /Take a short break/ })).toHaveCount(2);
  await expect(memory.getByRole("checkbox", { name: /Leave early/ })).toBeDisabled();
  await expect(memory.getByText(/Also in Travel plans.md/)).toBeVisible();
  const save = memory.getByRole("button", { name: "Save selected" });
  await expect(save).toBeDisabled();
  await memory.getByRole("checkbox", { name: /Meet by the station/ }).check();
  await memory.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await seedReadMemory(own.url, id, "MEMORY.md")).content).toBe(before);
  await pick();
  await expect(save).toBeDisabled();
  await memory.getByRole("checkbox", { name: /Meet by the station/ }).check();
  await memory.getByRole("checkbox", { name: /Bring water/ }).check();
  expect((await seedReadMemory(own.url, id, "MEMORY.md")).content).toBe(before);
  await save.click();
  await expect(memory.getByText("Saved 2 notes.")).toBeVisible();
  const saved = await itemsOf(id);
  expect(saved.filter((item) => item.scope !== "bot")).toEqual(otherNotes);
  const items = saved.filter((item) => item.scope === "bot");
  expect(items.map((item) => item.text)).toEqual([
    "Leave early.",
    "Meet by the station.",
    "Bring water.",
  ]);
  expect(items.slice(1).map((item) => item.source)).toEqual(
    ["Travel plans.md", "weekend.txt"].map((name) => ({
      by: "person",
      importedFile: name,
    })),
  );
  await expect(memory.getByText(/· weekend.txt/)).toBeVisible();
  const undo = memory.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeInViewport();
  await undo.click();
  await expect(memory.getByText("Import undone.")).toBeVisible();
  await expect(memory.getByText("Bring water.")).toHaveCount(0);
  expect((await seedReadMemory(own.url, id, "MEMORY.md")).content).toBe(before);
});

test("#8113: Preview context and reconnect keep both checked notes and the import's Undo", async ({
  page,
}) => {
  const id = await seedBot(own.url, "Walker");
  const memory = await openMemory(page, "Walker");
  const preview = async () => {
    await memory.getByRole("button", { name: "Preview context" }).click();
    await page.getByRole("button", { name: "Back to memory" }).click();
  };
  const chooser = page.waitForEvent("filechooser");
  await memory.getByRole("button", { name: "Add from files" }).click();
  await (
    await chooser
  ).setFiles({
    name: "packing.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Pack boots.\nBring water."),
  });
  const boots = memory.getByRole("checkbox", { name: /Pack boots/ });
  const save = memory.getByRole("button", { name: "Save selected" });
  await boots.check();
  await preview();
  await expect(boots).toBeChecked();
  own.drop();
  await expect(save).toBeDisabled();
  await expect(boots).toBeChecked();
  own.redial();
  await expect(save).toBeEnabled();
  await save.click();
  const undo = memory.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  await expect(
    memory.getByRole("listitem").filter({ hasText: "Pack boots." }).locator("small"),
  ).toContainText("packing.txt");
  await preview();
  await expect(undo).toBeEnabled();
  own.drop();
  await expect(undo).toBeDisabled();
  own.redial();
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(memory.getByText("Import undone.")).toBeVisible();
  expect((await itemsOf(id)).filter((item) => item.scope === "bot")).toEqual([]);
});
