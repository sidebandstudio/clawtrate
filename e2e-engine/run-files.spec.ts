// Task details marks the files a run changed, and reads a file again when a later run changes it,
// from what the engine recorded of each change: the files of the run's file-change steps. The
// agent is the file's own engine's (script-engine.ts), which writes the plan as its message asks
// and holds its run open until the check releases it; the check writes the plan's words into the
// bot's folder as the agent would.

import { expect, test, type Page } from "@playwright/test";
import { seedBot, seedTask } from "./seed.ts";
import { PLAN, SAID, startScriptEngine, type ScriptEngine } from "./script-engine.ts";

let own: ScriptEngine;
test.beforeAll(async () => {
  own = await startScriptEngine();
});
test.afterAll(async () => {
  await own?.stop();
});

const field = (page: Page) => page.getByTestId("composer-input");
const pane = (page: Page) => page.getByTestId("work-panel");
const files = (page: Page) => pane(page).getByRole("tabpanel", { name: "Library" });
const plan = (page: Page) => files(page).getByRole("button", { name: /^plan\.md,/ });
const mark = (page: Page, which: "this-run" | "last-run") =>
  plan(page).locator(`[data-mark="${which}"]`);

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

test("F-321: on the engine, the file a run changed is marked Changed this run, then Changed last run, and an open file is read again when a later run changes it", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Pip");
  await seedTask(own.url, botId, "Garden plan");
  await page.goto(own.url);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Pip(,|$)/ });
  if ((await bot.getAttribute("aria-expanded")) !== "true") await bot.click();
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Garden plan" })
    .click();
  await expect(field(page)).toBeVisible();
  if (!(await pane(page).isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane(page).getByRole("tab", { name: "Library" }).click();

  own.write(botId, { [PLAN]: "Beans by the fence.\n" });
  await send(page, "Write the plan.");
  await expect(mark(page, "this-run")).toHaveText(/Changed this run$/);
  own.release();
  await expect(page.getByTestId("transcript").getByText(SAID.planned)).toBeVisible();
  await expect(mark(page, "last-run")).toHaveText(/Changed last run$/);

  // Open while the next run rewrites it: it says so, then shows the new words once the change is done.
  await plan(page).click();
  const reader = pane(page).getByTestId("file-reader");
  await expect(reader).toContainText("Beans by the fence.");
  await send(page, "Revise the plan.");
  await expect(reader).toContainText("Pip is writing this file.");
  own.write(botId, { [PLAN]: "Beans by the fence, peas by the gate.\n" });
  own.release();
  await expect(reader).toContainText("peas by the gate");
  await expect(reader).toContainText("Updated just now");
  // Each change the engine recorded is a row of its own, named by its request (#6746). The engine
  // keeps no patch, so what changed is said not to be recorded, and nothing went wrong.
  await reader.getByRole("tab", { name: "Changes" }).click();
  const changes = reader.getByTestId("changes");
  await expect(changes.locator(".change-summary")).toHaveText("2 changes in this task");
  // With Show commands off the chat draws no steps, so no change offers to go to one (#3888).
  await expect(changes.getByRole("button", { name: "Show in chat" })).toHaveCount(0);
  await expect(changes.locator(".change-note")).toHaveText([
    "Only the times of these changes were recorded.",
    "Run for “Revise the plan.”",
    "Run for “Write the plan.”",
  ]);
  // The way back to a request needs no steps in the chat.
  const requests = changes.getByRole("button", { name: "Show request" });
  await expect(requests).toHaveCount(2);
  for (const [index, text] of ["Revise the plan.", "Write the plan."].entries()) {
    await requests.nth(index).click();
    const request = page.getByTestId("transcript").locator(".msg", { hasText: text });
    await expect(request).toBeFocused();
    await expect(request).toBeInViewport();
  }
  await reader.getByRole("button", { name: "Back to this task's files" }).click();
  await expect(mark(page, "this-run")).toHaveText(/Changed this run$/);
  own.release();
  await expect(page.getByTestId("transcript").getByText(SAID.revised)).toBeVisible();
});

test("a run that called a Clawtrate tool folds its steps under its line, and Show in chat on a file it changed opens the fold to reach that step", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Knotwing");
  await seedTask(own.url, botId, "Tide log");
  // The run's line, its fold, shows only with Show commands on (#3888).
  await page.goto(`${own.url}&commands=show`);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Knotwing(,|$)/ });
  if ((await bot.getAttribute("aria-expanded")) !== "true") await bot.click();
  await page
    .getByTestId("bot-list")
    .getByRole("list", { name: "Knotwing's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Tide log" })
    .click();
  await expect(field(page)).toBeVisible();
  if (!(await pane(page).isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane(page).getByRole("tab", { name: "Library" }).click();

  own.write(botId, { [PLAN]: "High water at 21:40.\n" });
  await send(page, "Read this task, then write the plan.");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByText(SAID.readThenPlanned)).toBeVisible();
  // The run read its task with the engine's read_task: its two steps are under one folded line.
  const fold = transcript.locator("details.run-line[data-fold]");
  await expect(fold.locator(":scope > summary")).toHaveAccessibleName(/^2 actions( · \d+:\d\d)?$/);
  await expect(fold).not.toHaveAttribute("open", "");
  const step = transcript.locator('[data-call="noted"]');
  await expect(step).toBeHidden();
  // Show in chat on the change opens the fold and reaches the step, focused.
  await plan(page).click();
  const reader = pane(page).getByTestId("file-reader");
  await reader.getByRole("tab", { name: "Changes" }).click();
  const changes = reader.getByTestId("changes");
  await changes.getByRole("button", { name: "Show request" }).click();
  await expect(
    transcript.locator(".msg", { hasText: "Read this task, then write the plan." }),
  ).toBeFocused();
  await expect(step).toBeHidden();
  await changes.getByRole("button", { name: "Show in chat" }).click();
  await expect(fold).toHaveAttribute("open", "");
  await expect(step.locator(":scope > summary")).toBeFocused();
  await expect(step).toBeInViewport();
});

test("#6606: a task's Library opened while its computer is offline says it isn't available, lists its files once it's back, and keeps them when it goes again", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Whimbrel");
  await seedTask(own.url, botId, "Reed beds");
  await seedTask(own.url, botId, "Boat list");
  await page.goto(own.url);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Whimbrel(,|$)/ });
  if ((await bot.getAttribute("aria-expanded")) !== "true") await bot.click();
  const open = (title: string) =>
    page
      .getByRole("list", { name: "Whimbrel's tasks" })
      .getByTestId("task")
      .filter({ hasText: title })
      .click();
  await open("Reed beds");
  await expect(field(page)).toBeVisible();
  if (!(await pane(page).isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane(page).getByRole("tab", { name: "Library" }).click();
  own.write(botId, { [PLAN]: "Cut the reeds.\n" });
  await send(page, "Write the plan.");
  own.release();
  await expect(page.getByTestId("transcript").getByText(SAID.planned)).toBeVisible();
  await expect(plan(page)).toBeVisible();

  // The engine answered that this task has none.
  const none = files(page).getByRole("heading", { name: "No files yet" });
  await open("Boat list");
  await expect(none).toBeVisible();

  // The pane holds one task's list: the first task's is asked for again, with nobody to answer.
  const away = files(page).getByTestId("files-away");
  await own.drop();
  try {
    await expect(files(page).getByRole("button", { name: "Refresh the file list" })).toHaveCount(0);
    await expect(none).toBeVisible();
    await open("Reed beds");
    await expect(away).toContainText("Files aren't available right now");
    await expect(none).toHaveCount(0);
  } finally {
    await own.back();
  }
  await expect(plan(page)).toBeVisible();
  await expect(away).toHaveCount(0);

  await own.drop();
  try {
    await expect(files(page).getByTestId("files-fresh")).toContainText("Last checked");
    await expect(plan(page)).toBeVisible();
    await expect(away).toHaveCount(0);
  } finally {
    await own.back();
  }
});

test("#8858: a file open from the bot's workspace is read again once the bot changes it, with an edit or with a command", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Plover");
  await seedTask(own.url, botId, "Shore plan");
  own.write(botId, { [PLAN]: "Count the nests.\n" });
  await page.goto(own.url);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Plover(,|$)/ });
  if ((await bot.getAttribute("aria-expanded")) !== "true") await bot.click();
  await page
    .getByRole("list", { name: "Plover's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Shore plan" })
    .click();
  await expect(field(page)).toBeVisible();
  if (!(await pane(page).isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane(page).getByRole("tab", { name: "Library" }).click();
  await files(page)
    .getByRole("button", { name: /^Plover's workspace, all files/ })
    .click();
  await files(page)
    .getByRole("button", { name: /^notes,/ })
    .click();
  await plan(page).click();
  const reader = pane(page).getByTestId("file-reader");
  await expect(reader).toContainText("Count the nests.");

  await send(page, "Revise the plan.");
  own.write(botId, { [PLAN]: "Count the nests, then the chicks.\n" });
  own.release();
  await expect(reader).toContainText("then the chicks");
  await expect(reader).toContainText("Updated just now");
  own.release();
  await expect(page.getByTestId("transcript").getByText(SAID.revised)).toBeVisible();

  // A command names no file it wrote.
  await send(page, "One busy run.");
  own.write(botId, { [PLAN]: "Count the nests at low tide.\n" });
  own.release();
  await expect(page.getByTestId("transcript").getByText(SAID.done)).toBeVisible();
  await expect(reader).toContainText("at low tide");
});

test("#8859: a page open from the bot's workspace is drawn again when only its styles change", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Turnstone");
  await seedTask(own.url, botId, "Shore site");
  own.write(botId, {
    "index.html": '<link rel="stylesheet" href="site.css"><h1>Shore walks</h1>\n',
    "site.css": "h1 { color: rgb(10, 120, 60); }\n",
  });
  await page.goto(own.url);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Turnstone(,|$)/ });
  if ((await bot.getAttribute("aria-expanded")) !== "true") await bot.click();
  await page
    .getByRole("list", { name: "Turnstone's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Shore site" })
    .click();
  await expect(field(page)).toBeVisible();
  if (!(await pane(page).isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane(page).getByRole("tab", { name: "Library" }).click();
  await files(page)
    .getByRole("button", { name: /^Turnstone's workspace, all files/ })
    .click();
  await files(page)
    .getByRole("button", { name: /^index\.html,/ })
    .click();
  const title = files(page).frameLocator('[data-testid="page-frame"]').getByRole("heading");
  await expect(title).toHaveCSS("color", "rgb(10, 120, 60)");
  await send(page, "One busy run.");
  own.write(botId, { "site.css": "h1 { color: rgb(120, 10, 60); }\n" });
  own.release();
  await expect(title).toHaveCSS("color", "rgb(120, 10, 60)");
});
