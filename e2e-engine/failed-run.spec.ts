// A run that does one action that succeeds, then fails: the words around its card on the engine.

import { expect, test, type Page } from "@playwright/test";
import { seedBot, seedTask } from "./seed.ts";
import {
  FAILED,
  startScriptEngine,
  type ScriptEngine,
  type ScriptEngineOptions,
} from "./script-engine.ts";

let own: ScriptEngine | undefined;
test.afterEach(async () => {
  await own?.stop();
  own = undefined;
});

const field = (page: Page) => page.getByTestId("composer-input");

/** The conversation of a bot asked to run on gpt-5, once its run failed on an engine of its own. */
async function failedRun(page: Page, options?: ScriptEngineOptions) {
  own = await startScriptEngine(options);
  const botId = await seedBot(own.url, "Pip");
  await seedTask(own.url, botId, "Notes");
  // The run line shows only with Show commands on (#3888).
  await page.goto(`${own.url}&commands=show`);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Pip(,|$)/ });
  if ((await bot.getAttribute("aria-expanded")) !== "true") await bot.click();
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Notes" })
    .click();
  await field(page).fill("Read the notes and fail after a step.");
  await field(page).press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByRole("alert")).toContainText(FAILED);
  return transcript;
}

test("#3036: a failed run says Couldn't finish above, in and below its card, counts no failed action, and says its short reason once", async ({
  page,
}) => {
  const transcript = await failedRun(page, { ran: { model: "gpt-5" } });
  const card = transcript.getByRole("alert");

  await expect(transcript.getByTestId("incomplete")).toHaveText("Couldn't finish");
  await expect(card).toContainText("Pip couldn't finish this turn");
  const line = transcript.getByTestId("run-line").first();
  const summary = line.locator("summary").first();
  await expect(summary).toHaveAccessibleName("Couldn't finish · 1 action");
  await expect(transcript).not.toContainText("Failed");
  await expect(transcript).not.toContainText("Incomplete");

  await expect(card.getByText(FAILED, { exact: true })).toHaveCount(1);
  await expect(card.getByRole("button", { name: "Details" })).toHaveCount(0);

  // Opened, the list ends in the model it ran on and Copy run id; the id itself is not drawn.
  await summary.click();
  const record = line.locator(".run-record");
  const id = await record.getAttribute("data-run-id");
  expect(id).toBeTruthy();
  await expect(record).toHaveText(/^gpt-5\s·\s*Copy run id$/);
  await expect(transcript).not.toContainText(id!);
});

for (const { name, options, record } of [
  {
    name: "names the model its agent reported, and the other one asked for as only that",
    options: { ran: { model: "gpt-5.4-2026-03-05" } },
    record: /^gpt-5\.4-2026-03-05 · Asked for: gpt-5\s·\s*Copy run id$/,
  },
  {
    name: "names only the model asked for, as that, when its agent reported none",
    options: {},
    record: /^Asked for: gpt-5 · The model used wasn't recorded\s·\s*Copy run id$/,
  },
])
  test(`#6491: a failed run's opened line ${name}`, async ({ page }) => {
    const line = (await failedRun(page, options)).getByTestId("run-line").first();
    await line.locator("summary").first().click();
    await expect(line.locator(".run-record")).toHaveText(record);
  });
