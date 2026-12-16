// The models a bot or a task runs on, on the engine (docs/design/bots.md section 9), from the list
// an agent's program gives the engine's look: the Model menu lists it by name, Refresh looks again
// and says what changed (#565), a bot's effort is one of its model's levels, and a task's own
// model, effort and fast mode in its Details (F-044, F-045) are what its next turn is given. The
// engine is this file's own, in this process (model-engine.ts), whose scripted agents list models
// as a program does; nothing reaches a real agent.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { HELLO, startModelEngine, type ModelEngine } from "./model-engine.ts";
import { command, seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const GPT6: AgentModel = {
  id: "gpt-6",
  name: "GPT-6",
  isDefault: true,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  fast: true,
};
const MINI: AgentModel = {
  id: "gpt-6-mini",
  name: "GPT-6 mini",
  isDefault: false,
  efforts: ["low", "high"],
  fast: false,
};
/** A model the program lists only once this check says so. */
const LATER: AgentModel = {
  id: "gpt-6-nano",
  name: "GPT-6 nano",
  isDefault: false,
  efforts: [],
  fast: false,
};
const CODEX = "Your ChatGPT plan, Through Codex on this computer";

test.describe.configure({ mode: "serial" });

let engine: ModelEngine;

test.beforeAll(async () => {
  engine = await startModelEngine({
    codex: [GPT6, MINI],
    claude: [{ id: "opus", name: "Opus", isDefault: true, efforts: [], fast: false }],
  });
});

test.afterAll(async () => {
  await engine?.close();
});

/** A bot as the engine keeps it in its `bot.json`, found by its name. */
function keptBot(name: string): { id: string; model: string | null; effort: string | null } | null {
  const root = join(engine.home, "bots");
  if (!existsSync(root)) return null;
  for (const id of readdirSync(root)) {
    const path = join(root, id, "bot.json");
    if (id.startsWith(".") || !existsSync(path)) continue;
    const bot = JSON.parse(readFileSync(path, "utf8")) as {
      name: string;
      model: string | null;
      effort: string | null;
    };
    if (bot.name === name) return { id, model: bot.model, effort: bot.effort };
  }
  return null;
}

/** A Codex bot named `name` on `model`, made as New bot makes one; its id. */
async function seedCodexBot(name: string, model: string): Promise<string> {
  const { botId } = await command<{ botId: string }>(engine.url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model,
    effort: null,
    job: "Looks after the garden.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  return botId;
}

/** The bot's tasks as the engine's shell has them now, read by another viewer of the host. */
async function tasksNow(botId: string) {
  let found: ClawtrateState["tasksByBot"][string] = [];
  await command(engine.url, (state) => {
    found = state.tasksByBot[botId] ?? [];
    return { type: "listArchived", botId };
  });
  return found;
}

/** The task `key` as the engine's shell has it now. */
const taskNow = async (botId: string, key: string) =>
  (await tasksNow(botId)).find((each) => each.key === key);

/** The keys of the bot's tasks other than its main one. */
const tasksOf = async (botId: string) =>
  (await tasksNow(botId)).filter((each) => each.isMain !== true).map((each) => each.key);

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });

/**
 * Presses Refresh in the open Model menu, waiting out each answer, until one says `line`: the
 * engine answers a look of the last few seconds as it was (`LOOK_AGAIN_MS`).
 */
async function refreshUntil(menu: Locator, line: RegExp) {
  const refresh = menu.getByRole("menuitem", { name: /^Refresh/ });
  await expect(async () => {
    await refresh.click();
    // Refresh is disabled from the press until its answer is drawn.
    await expect(refresh).toBeEnabled();
    await expect(menu.getByText(line)).toBeVisible({ timeout: 100 });
  }).toPass({ timeout: 20_000 });
}

test("F-588: New bot's Model menu lists the program's models by name; Refresh says nothing is new, then names a model the program gained and one it dropped", async ({
  page,
}) => {
  // A bot first, so ⌘N opens New bot rather than the first bot's screen.
  await seedBot(engine.url, "Juniper");
  await page.goto(engine.url);
  await expect(page.getByTestId("plus")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Marten");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog
    .getByRole("radiogroup", { name: "Subscriptions" })
    .getByRole("radio", { name: CODEX, exact: true })
    .click();
  await dialog.getByTestId("model-select").click();
  const menu = page.getByRole("menu", { name: "Model" });
  const rows = menu.getByRole("menuitemradio");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAccessibleName(/^Codex's default\b/);
  await expect(rows.nth(1)).toHaveAccessibleName(/^GPT-6\b/);
  await expect(rows.nth(2)).toHaveAccessibleName(/^GPT-6 mini\b/);

  await menu.getByRole("menuitem", { name: /^Refresh/ }).click();
  await expect(menu.getByText(/^Nothing new\./)).toBeVisible();
  await expect(rows).toHaveCount(3);

  // The program lists one more: only a press reads it.
  engine.setModels("codex", [GPT6, MINI, LATER]);
  await expect(menu.getByRole("menuitemradio", { name: /^GPT-6 nano\b/ })).toHaveCount(0);
  await refreshUntil(menu, /^New: GPT-6 nano\./);
  await expect(menu.getByRole("menuitemradio", { name: /^GPT-6 nano\b/ })).toBeVisible();

  // And drops it again.
  engine.setModels("codex", [GPT6, MINI]);
  await refreshUntil(menu, /^No longer listed: GPT-6 nano\./);
  await expect(menu.getByRole("menuitemradio", { name: /^GPT-6 nano\b/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
});

test("F-042 F-043: a bot's effort is one of its model's levels, chosen in its settings, kept by the engine and read back", async ({
  page,
}) => {
  const settingsOf = async () => {
    await page.goto(engine.url);
    await botRow(page, "Juniper").click();
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const settings = page.getByTestId("bot-settings");
    await expect(settings).toBeVisible();
    return settings;
  };
  let settings = await settingsOf();
  await settings.getByTestId("model-select").click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitemradio", { name: /^GPT-6\b/ })
    .first()
    .click();
  await expect(settings.getByTestId("model-select")).toHaveAccessibleName("Model: GPT-6");
  await expect.poll(() => keptBot("Juniper")?.model).toBe("gpt-6");

  const effort = settings.getByTestId("effort-select");
  await effort.click();
  const levels = page.getByRole("menu", { name: "Effort" }).getByRole("menuitemradio");
  await expect(levels).toHaveText([/^Low/, /^Medium/, /^High/]);
  await levels.filter({ hasText: /^High/ }).click();
  await expect(effort).toHaveAccessibleName("Effort: High");
  await expect.poll(() => keptBot("Juniper")?.effort).toBe("high");

  settings = await settingsOf();
  await expect(settings.getByTestId("model-select")).toHaveAccessibleName("Model: GPT-6");
  await expect(settings.getByTestId("effort-select")).toHaveAccessibleName("Effort: High");
});

/** Bracken's id, and the keys of the tasks the checks below make, each check's own. */
let bracken = "";
let firstTask = "";
let secondTask = "";

const replies = (page: Page) => page.getByTestId("transcript").getByText(HELLO, { exact: true });
const changeLines = (page: Page) => page.getByTestId("transcript").getByTestId("model-change");

/** Sends `text`, a turn that says hello, and waits until its reply is drawn and it has ended. */
async function turn(page: Page, text: string) {
  const before = await replies(page).count();
  const composer = page.getByTestId("composer-input");
  await composer.fill(text);
  await composer.press("Enter");
  await expect(replies(page)).toHaveCount(before + 1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
}

/** A new task of Bracken's from the rail's New menu, open with its Details; its key. */
async function newTask(page: Page): Promise<string> {
  await botRow(page, "Bracken").click();
  // New task is the open bot's, at the head of its tasks.
  await expect(page.getByTestId("new-task-row")).toHaveAttribute("title", /^New task for Bracken /);
  await page.getByTestId("new-task-row").click();
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await turn(page, "Say hello");
  const current = page
    .getByRole("list", { name: "Bracken's tasks" })
    .locator('[data-testid="task"][aria-current="true"]');
  await expect(current).toHaveCount(1);
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Details" }).click();
  // Its key: the one task of Bracken's the engine has that the checks before did not make.
  let key = "";
  await expect
    .poll(async () => {
      const found = (await tasksOf(bracken)).filter(
        (each) => each !== firstTask && each !== secondTask,
      );
      key = found[0] ?? "";
      return found.length;
    })
    .toBe(1);
  return key;
}

test("F-045 F-044: a task's model and effort change from its next turn, a change during a turn lands at once and leaves that turn as it started, and each turn is given what was chosen", async ({
  page,
}) => {
  bracken = await seedCodexBot("Bracken", "gpt-6");
  await page.goto(engine.url);
  const from = engine.turns.length;
  firstTask = await newTask(page);
  // The first turn, on the bot's model with no effort of the task's own.
  expect(engine.turns[from]?.choice).toEqual({ model: "gpt-6", fast: false });
  const model = page.getByTestId("task-model-select");
  const effort = page.getByTestId("task-effort-select");
  await expect(model).toHaveAccessibleName("Model: GPT-6");
  await expect(effort).toHaveAccessibleName("Effort: Bracken's own");

  // Between turns: the effort goes to the engine at once, with its line.
  await expect(effort).toBeEnabled();
  await effort.click();
  await page
    .getByRole("menu", { name: "Effort" })
    .getByRole("menuitemradio", { name: /^High/ })
    .click();
  await expect(changeLines(page)).toHaveText(["Effort changed to High · from the next turn"]);
  await expect.poll(async () => (await taskNow(bracken, firstTask))?.effort).toBe("high");

  // During a turn: the engine takes the change at once, by design, and the turn under way keeps
  // what it started on (`task.model.set`: "a turn running keeps its own"). On a gateway the change
  // waited for the turn to end; here nothing says it is held.
  const composer = page.getByTestId("composer-input");
  await composer.fill("Please wait for me");
  await composer.press("Enter");
  await expect.poll(() => engine.waiting()).toBe(1);
  await model.click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitemradio", { name: /^GPT-6 mini\b/ })
    .click();
  await expect(changeLines(page)).toHaveText([
    "Effort changed to High · from the next turn",
    "Model changed to GPT-6 mini · from the next turn",
  ]);
  await expect(model).toHaveAccessibleName("Model: GPT-6 mini");
  await expect
    .poll(async () => (await taskNow(bracken, firstTask))?.modelOverride)
    .toBe("codex/gpt-6-mini");
  expect(engine.waiting()).toBe(1);
  expect(engine.turns[from + 1]?.choice).toEqual({ model: "gpt-6", effort: "high", fast: false });
  engine.release();
  await expect(page.getByTestId("status-line")).toHaveCount(0);

  // The next turn runs on it.
  await turn(page, "Say hello again");
  expect(engine.turns[from + 2]?.choice).toEqual({
    model: "gpt-6-mini",
    effort: "high",
    fast: false,
  });
});

test("F-045: a task's fast mode, pressed for that task alone, is what its next turns are given", async ({
  page,
}) => {
  await page.goto(engine.url);
  secondTask = await newTask(page);
  const toggle = page.getByTestId("task-fast-mode-switch");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(engine.turns.at(-1)?.choice).toEqual({ model: "gpt-6", fast: false });

  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(changeLines(page).last()).toHaveText("Fast mode on · from the next turn");
  await turn(page, "Say hello quickly");
  expect(engine.turns.at(-1)?.choice).toEqual({ model: "gpt-6", fast: true });

  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(changeLines(page).last()).toHaveText("Fast mode off · from the next turn");
  await turn(page, "Say hello slowly");
  expect(engine.turns.at(-1)?.choice).toEqual({ model: "gpt-6", fast: false });

  // The engine's record keeps each task's own choice, and nothing on the other.
  await page.goto("about:blank");
  await engine.stop();
  const db = new DatabaseSync(join(engine.home, "record.sqlite"), { readOnly: true });
  try {
    const row = (id: string) =>
      ({ ...db.prepare("SELECT model, effort, fast FROM tasks WHERE id = ?").get(id) }) as object;
    expect(row(firstTask)).toEqual({ model: "gpt-6-mini", effort: "high", fast: null });
    expect(row(secondTask)).toEqual({ model: null, effort: null, fast: 0 });
  } finally {
    db.close();
  }
});
