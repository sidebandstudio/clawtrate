// A bot's skills and commands in the composer on the engine. The "/" menu lists what the bot's agent
// last reported (packages/engine/src/bots/agent-commands.ts), so each task here first has a turn:
// this file's own engine's scripted agents report two skills and a command at every turn
// (recording-engine.ts) and keep the text each turn was given. A message that starts with a listed name
// reaches the agent as it was written.
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

let own: RecordingEngine;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine({
    commands: [
      { name: "weather", kind: "skill", description: "Get the weather" },
      { name: "status", kind: "command", description: "Show the session's status" },
      { name: "tide-table", kind: "skill", description: "Read the harbour's tide table" },
    ],
  });
  await seedBot(own.url, "Otto");
  await seedBot(own.url, "Marlow");
});

test.afterAll(async () => own?.stop());

const composer = (page: Page) => page.getByTestId("composer-input");
const transcript = (page: Page) => page.getByTestId("transcript");
const slashRows = (page: Page) =>
  page.getByRole("listbox", { name: "Skills and commands" }).getByRole("option");

/** A new task of Otto's, after one turn of its agent, which reported its list. */
async function ownTask(page: Page, first: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await page.getByRole("button", { name: "New task with Otto", exact: true }).click();
  // The main chat's composer has focus too: only the new task's row says it has opened.
  await expect(
    page
      .getByRole("list", { name: "Otto's tasks" })
      .locator('[data-testid="task"][aria-current="true"]'),
  ).toHaveCount(1);
  await expect(composer(page)).toBeFocused();
  await composer(page).fill(first);
  await composer(page).press("Enter");
}

/** The skill `typed` picks, chosen from the "/" menu: its chip is in the composer. */
async function chooseSkill(page: Page, typed: string, name: string) {
  await composer(page).click();
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type(`/${typed}`);
  await expect(slashRows(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("token-chip")).toContainText(`/${name}`);
}

test("F-071 F-070: / lists the bot's skills by name and its agent's commands, a chosen skill goes to the agent with the words, and @ lists the other bots", async ({
  page,
}) => {
  await ownTask(page, "Say hello");
  await expect(
    transcript(page).getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);
  await composer(page).click();
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type("/");
  const rows = slashRows(page);
  await expect(rows).toHaveCount(4);
  // The app's own /theme first, on an engine that can ask a question; then the skills, by name
  // and in the agent's order, then its commands.
  await expect(rows).toHaveText([/^\/theme/, /^\/weather/, /^\/tide-table/, /^\/status/]);
  const kinds = await rows.evaluateAll((all) =>
    all.map((each) => [each.getAttribute("data-kind"), each.getAttribute("data-name")]),
  );
  expect(kinds).toEqual([
    ["command", "theme"],
    ["skill", "weather"],
    ["skill", "tide-table"],
    ["command", "status"],
  ]);
  await page.keyboard.type("weath");
  await expect(rows).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("token-chip")).toContainText("/weather");
  await page.keyboard.type("in Lisbon");
  await page.keyboard.press("Enter");
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText([
    "Say hello",
    "/weather in Lisbon",
  ]);
  // The agent was given the message as written, the skill's name first.
  await expect.poll(() => own.turns.at(-1)).toBe("/weather in Lisbon");
  await expect(
    transcript(page).getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(2);

  await composer(page).click();
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type("Ask @");
  const mentions = page
    .getByRole("listbox", { name: "Mention a bot, routine or task" })
    .getByRole("option");
  await expect(mentions.filter({ hasText: "@Marlow" })).toContainText("Bot");
  // Otto's own task: a message there reaches Otto already, so he isn't listed.
  await expect(mentions.filter({ hasText: /Bot$/ })).toHaveText([/^@Marlow/]);
  await page.keyboard.press("Escape");
  await composer(page).fill("");
});

test("F-097 F-071: Stop now typed behind a chosen skill is that skill's message, and the run goes on", async ({
  page,
}) => {
  await ownTask(page, "Please wait");
  await expect(transcript(page).getByText("Working on it.", { exact: true })).toBeVisible();
  const stop = page.getByRole("button", { name: "Stop Otto" });
  await expect(stop).toBeVisible();
  const before = own.turns.length;
  await chooseSkill(page, "weath", "weather");
  await page.keyboard.type("Stop now");
  await page.keyboard.press("Enter");
  // Not a Stop: the words wait behind the run as the skill's message, and the run goes on.
  await expect(page.getByTestId("token-chip")).toHaveCount(0);
  await expect(page.getByText("/weather Stop now", { exact: true })).toBeVisible();
  await expect(stop).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toHaveCount(0);
  expect(own.turns).toHaveLength(before);

  // The run ends as it would have, and then the skill's message is the agent's next turn.
  own.release();
  await expect.poll(() => own.turns.slice(before)).toEqual(["/weather Stop now"]);
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText([
    "Please wait",
    "/weather Stop now",
  ]);
  await expect(stop).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toHaveCount(0);
  await expect(
    page
      .getByRole("list", { name: "Otto's tasks" })
      .getByTestId("task")
      .filter({ hasText: "Please wait" }),
  ).not.toHaveAttribute("data-status", "stopped");
  // The engine never asked the agent to stop a turn.
  expect(own.interrupts()).toBe(0);
});

test("#5062: a skill chosen for a message not sent yet is there again after another bot's chat and a restart, and goes to the agent with the words", async ({
  page,
}) => {
  await ownTask(page, "Say hello again");
  await expect(
    transcript(page).getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);
  const chip = page.getByTestId("token-chip");
  await chooseSkill(page, "tide", "tide-table");
  await page.keyboard.type("for Friday");

  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Marlow(,|$)/ })
    .click();
  await expect(composer(page)).toHaveValue("");
  await expect(chip).toHaveCount(0);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await expect(composer(page)).toHaveValue("for Friday");
  await expect(chip).toContainText("/tide-table");

  const received: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framereceived", (frame) => received.push(String(frame.payload))),
  );
  await page.reload();
  // The bot's list has answered, and still has it.
  await expect
    .poll(() => received.some((each) => each.includes('"insert":"/tide-table"')))
    .toBe(true);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect(composer(page)).toHaveValue("for Friday");
  await expect(chip).toContainText("/tide-table");
  await composer(page).press("Enter");
  await expect(chip).toHaveCount(0);
  await expect.poll(() => own.turns.at(-1)).toBe("/tide-table for Friday");
});
