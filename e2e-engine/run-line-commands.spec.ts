// A reply's run line and "Show commands" (#3888), on an engine of this check's own. With Show
// commands off, as by default, a reply that ran actions has no run line under it and nothing says
// how many of its actions failed; the working line and a failed turn's card show all the same.
// Turned on in Settings' Advanced section, right after Updates, the run line shows, still without a failed count, live
// and after a reload. Every name and text is invented.

import { expect, test, type Page } from "@playwright/test";
import { openRunActions } from "./run-actions.ts";
import { seedBot, seedTask } from "./seed.ts";
import { FAILED, SAID, startScriptEngine, type ScriptEngine } from "./script-engine.ts";
import { settingsPage } from "./settings-page.ts";

let own: ScriptEngine;
test.beforeAll(async () => {
  own = await startScriptEngine();
});
test.afterAll(async () => {
  await own?.stop();
});

const transcript = (page: Page) => page.getByTestId("transcript");
const runLines = (page: Page) => transcript(page).getByTestId("run-line");
/** "1 failed", or any other count of failed actions. */
const FAILED_COUNT = /\b\d+ failed\b/;

async function openTask(page: Page, bot: string, title: string) {
  const row = page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: title })
    .click();
}

async function send(page: Page, text: string) {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

test("#3888: with Show commands off a reply that ran a failed action has no run line and no failed count; turned on under Advanced, its run line shows without one, after a reload too", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Kinglet");
  await seedTask(own.url, botId, "Old notes");
  await page.goto(own.url);
  await openTask(page, "Kinglet", "Old notes");
  await send(page, "Look for my old notes");
  await expect(transcript(page).getByText(SAID.notes, { exact: true })).toBeVisible();
  await expect(page.getByTestId("status-line")).toHaveCount(0);

  // Off, as by default: the reply alone, with no run line and no card of its actions.
  const quiet = async () => {
    await expect(transcript(page).getByText(SAID.notes, { exact: true })).toBeVisible();
    await expect(runLines(page)).toHaveCount(0);
    await expect(transcript(page).locator("details.card.action")).toHaveCount(0);
    await expect(transcript(page)).not.toContainText(FAILED_COUNT);
  };
  await quiet();
  // Drawn from the engine's record after a reload: the same.
  await page.reload();
  await openTask(page, "Kinglet", "Old notes");
  await quiet();

  // The two switches are a section of their own, Advanced, listed right after Updates, both off.
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  const list = page
    .getByRole("navigation", { name: "Settings" })
    .locator(".b-nav-item > span:first-of-type");
  const names = await list.allInnerTexts();
  expect(names.map((name) => name.trim()).slice(-2)).toEqual(["Updates", "Advanced"]);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await expect(settings.getByRole("switch", { name: /^Show (thinking|commands)$/ })).toHaveCount(0);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Advanced", level: 3 })).toBeVisible();
  const thinking = settings.getByRole("switch", { name: "Show thinking" });
  const commands = settings.getByRole("switch", { name: "Show commands" });
  const top = async (locator: typeof thinking) => (await locator.boundingBox())!.y;
  expect(await top(commands)).toBeGreaterThan(await top(thinking));
  await expect(thinking).toHaveAttribute("aria-checked", "false");
  await expect(commands).toHaveAttribute("aria-checked", "false");
  await expect(settings.getByTestId("credits-open")).toBeVisible();
  await commands.click();
  await expect(commands).toHaveAttribute("aria-checked", "true");
  // Each on its own: Show thinking stays off.
  await expect(thinking).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  // On: the run line counts the action and opens to the failed action's card (#4730), but nothing
  // counts it as failed, drawn or read.
  const shown = async () => {
    await expect(runLines(page)).toHaveCount(1);
    const summary = runLines(page).locator(":scope > summary");
    await expect(summary).toHaveAccessibleName(/^Worked( for \d+s)? · 1 action$/);
    await expect(summary).not.toContainText(FAILED_COUNT);
    const card = transcript(page).locator('details.card.action[data-status="failed"]');
    await expect(card).toHaveCount(1);
    await openRunActions(page);
    await expect(card.locator(":scope > summary")).toHaveAccessibleName(
      "Couldn't run cat, cat: missing/old-notes.md: No such file or directory, failed",
    );
  };
  await shown();
  // Kept on this device: the same after a reload.
  await page.reload();
  await openTask(page, "Kinglet", "Old notes");
  await shown();
});

test("#3888: with Show commands off the working line still shows while a bot works, and a failed turn still says Couldn't finish in its card", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Waxwing");
  await seedTask(own.url, botId, "Photos");
  await page.goto(own.url);
  await openTask(page, "Waxwing", "Photos");
  await send(page, "A busy run");
  const status = page.getByTestId("status-line");
  await expect(status.getByTestId("status-phrase")).toHaveText("Using the computer");
  own.release();
  await expect(status).toHaveCount(0);
  await expect(transcript(page).getByText(SAID.done, { exact: true })).toBeVisible();
  await expect(runLines(page)).toHaveCount(0);

  await send(page, "Read the notes and fail after a step.");
  const card = transcript(page).getByRole("alert");
  await expect(card).toContainText(FAILED);
  await expect(card).toContainText("Waxwing couldn't finish this turn");
  await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(runLines(page)).toHaveCount(0);
});
