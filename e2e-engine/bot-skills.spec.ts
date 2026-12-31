// A bot's skills in its Settings, on the engine with the scripted agent (#3651): a skill added there
// is the bot's own `skills/<name>/SKILL.md`, listed at once, and in the "/" menu once its agent
// reports it, as a real agent does after the engine links it where its program looks. It is edited
// and saved there, and Remove archives it in the bot's folder, with Undo, which puts it back. The
// agent's own skill is listed and never opens. This file's engine is its own (recording-engine.ts).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { AgentCommand } from "../packages/agents/src/index.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedCommand } from "./seed.ts";

const HELLO = "Hello from the scripted bot.";
// What the agent reports at each turn: one skill of its own, and later the bot's new one.
const reported: AgentCommand[] = [
  { name: "weather", kind: "skill", description: "Get the weather" },
];

let own: RecordingEngine;
let botId: string;

test.beforeAll(async () => {
  own = await startRecordingEngine({ commands: reported });
  botId = await seedBot(own.url, "Otto");
});

test.afterAll(async () => own?.stop());

const composer = (page: Page) => page.getByTestId("composer-input");
const skills = (page: Page) => page.getByTestId("bot-skills");

async function say(page: Page, text: string, replies: number) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText(HELLO, { exact: true })).toHaveCount(
    replies,
  );
}

test("#3651: a skill added in Settings is the bot's own file, listed beside its agent's, in the / menu, edited, removed to the archive and put back by Undo", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId);
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await say(page, "Say hello", 1);
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);

  // The agent's own skill: listed, saying whose, and not opened.
  const agents = skills(page).locator("[data-skill-source='agent']");
  await expect(agents).toHaveText([/^weather.*Codex's own$/]);
  await expect(skills(page).getByRole("button", { name: /^weather/ })).toHaveCount(0);

  await skills(page).getByRole("button", { name: "Add skill" }).click();
  const add = page.getByTestId("skill-add");
  await add.getByRole("textbox", { name: "Name" }).fill("tide-table");
  await add.getByRole("textbox", { name: "Description" }).fill("Read the harbour's tide table");
  await add.getByRole("textbox", { name: "Instructions" }).fill("Say when the next high tide is.");
  await add.getByRole("button", { name: "Add skill" }).click();
  const skill = page.getByTestId("skill-page");
  await expect(skill.getByRole("heading", { name: "tide-table" })).toBeVisible();
  const file = join(folder, "skills", "tide-table", "SKILL.md");
  expect(readFileSync(file, "utf8")).toBe(
    '---\nname: tide-table\ndescription: "Read the harbour\'s tide table"\n---\n\nSay when the next high tide is.\n',
  );
  expect(existsSync(join(folder, ".claude", "skills", "tide-table", "SKILL.md"))).toBe(true);

  // A name the bot has is refused in plain words.
  await skill.getByRole("button", { name: "Back to settings" }).click();
  await expect(skills(page).getByRole("button", { name: /^tide-table/ })).toContainText(
    "Otto's own",
  );
  await skills(page).getByRole("button", { name: "Add skill" }).click();
  await add.getByRole("textbox", { name: "Name" }).fill("Tide-Table");
  await add.getByRole("textbox", { name: "Description" }).fill("Again");
  await add.getByRole("button", { name: "Add skill" }).click();
  await expect(add.getByRole("alert")).toHaveText(
    "This bot already has a skill named Tide-Table. Choose another name.",
  );
  await add.getByRole("button", { name: "Back to settings" }).click();

  // Its agent loads it from where the engine linked it, and reports it at its next turn.
  reported.push({
    name: "tide-table",
    kind: "skill",
    description: "Read the harbour's tide table",
  });
  await say(page, "Say hello", 2);
  await composer(page).click();
  await page.keyboard.type("/tide");
  const rows = page.getByRole("listbox", { name: "Skills and commands" }).getByRole("option");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-name", "tide-table");
  await expect(rows.first()).toContainText("Otto's own");
  await page.keyboard.press("Escape");
  await composer(page).fill("");

  // A front matter line the page doesn't show, written by hand: a save keeps it.
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace("\n---\n\n", "\nallowed-tools: Read\n---\n\n"),
  );
  await skills(page)
    .getByRole("button", { name: /^tide-table/ })
    .click();
  const description = skill.getByRole("textbox", { name: "Description" });
  const text = skill.getByRole("textbox", { name: "Instructions" });
  await expect(description).toHaveValue("Read the harbour's tide table");
  await expect(text).toHaveValue("Say when the next high tide is.\n");
  await description.fill("Read the river's tides");
  await text.fill("Say when the next low tide is.");
  await skill.getByRole("button", { name: "Save" }).click();
  await expect(skill.getByRole("button", { name: "Save" })).toBeDisabled();
  const edited =
    '---\nname: tide-table\ndescription: "Read the river\'s tides"\nallowed-tools: Read\n---\n\nSay when the next low tide is.\n';
  await expect.poll(() => readFileSync(file, "utf8")).toBe(edited);

  await skill.getByRole("button", { name: "Remove" }).click();
  // The list may still be loading behind it, under a status of its own.
  const removed = skills(page).getByRole("status").filter({ hasText: "Removed tide-table" });
  await expect(removed).toContainText("Removed tide-table. It's in Otto's archive.");
  await expect(skills(page).getByRole("button", { name: /^tide-table/ })).toHaveCount(0);
  for (const place of ["skills", ".claude/skills", ".agents/skills"]) {
    expect(existsSync(join(folder, place, "tide-table")), place).toBe(false);
  }
  const archived = readdirSync(join(folder, "archive", "skills"));
  expect(archived).toEqual([expect.stringMatching(/^tide-table-\d+$/)]);
  expect(readFileSync(join(folder, "archive", "skills", archived[0]!, "SKILL.md"), "utf8")).toBe(
    edited,
  );

  await removed.getByRole("button", { name: "Undo" }).click();
  await expect(skills(page).getByRole("button", { name: /^tide-table/ })).toBeVisible();
  expect(readFileSync(file, "utf8")).toBe(edited);
  expect(existsSync(join(folder, ".claude", "skills", "tide-table", "SKILL.md"))).toBe(true);
  expect(readdirSync(join(folder, "archive", "skills"))).toEqual([]);
});

test("#8482: Settings, open, shows a skill another device adds and what it says the bot is for", async ({
  page,
}) => {
  const id = await seedBot(own.url, "Wren");
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Wren(,|$)/ })
    .click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await expect(skills(page).getByRole("button", { name: "Add skill" })).toBeVisible();
  const skill = { name: "seed-list", description: "Lists the seeds", text: "Read seeds.txt." };
  await seedCommand(own.url, (stamp) => ({ type: "addBotSkill", botId: id, ...skill, stamp }));
  await expect(skills(page).getByRole("button", { name: /^seed-list/ })).toBeVisible();
  const job = "Keeps the seed list.";
  await seedCommand(own.url, (stamp) => ({ type: "setBotJob", botId: id, job, stamp }));
  await expect(page.getByTestId("bot-job")).toContainText(job);
});
