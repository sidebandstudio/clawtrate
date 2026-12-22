// A run that does one action that succeeds, then fails: the words around its card on the engine.

import { expect, test, type Page } from "@playwright/test";
import { seedBot, seedTask } from "./seed.ts";
import { FAILED, startScriptEngine, type ScriptEngine } from "./script-engine.ts";

let own: ScriptEngine;
test.beforeAll(async () => {
  own = await startScriptEngine();
});
test.afterAll(async () => {
  await own?.stop();
});

const field = (page: Page) => page.getByTestId("composer-input");

test("#3036: a failed run says Couldn't finish above, in and below its card, counts no failed action, and its Details unfold with a chevron", async ({
  page,
}) => {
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
  const card = transcript.getByRole("alert");
  await expect(card).toContainText(FAILED);

  await expect(transcript.getByTestId("incomplete")).toHaveText("Couldn't finish");
  await expect(card).toContainText("Pip couldn't finish this turn");
  const line = transcript.getByTestId("run-line").first();
  const summary = line.locator("summary").first();
  await expect(summary).toHaveAccessibleName("Couldn't finish · 1 action");
  await expect(transcript).not.toContainText("Failed");
  await expect(transcript).not.toContainText("Incomplete");

  const details = card.getByRole("button", { name: "Details" });
  await expect(details.locator(".unfold-chevron")).toHaveCount(1);
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByTestId("turn-error-raw")).toContainText(FAILED);

  // Opened, the list ends in the model it ran on and Copy run id; the id itself is not drawn.
  await summary.click();
  const record = line.locator(".run-record");
  const id = await record.getAttribute("data-run-id");
  expect(id).toBeTruthy();
  await expect(record).toHaveText(/^gpt-5\s·\s*Copy run id$/);
  await expect(transcript).not.toContainText(id!);
});
