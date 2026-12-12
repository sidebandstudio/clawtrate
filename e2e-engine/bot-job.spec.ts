// A bot made with a job (#1444, F-627), on the engine, where a bot's job is its own SOUL.md: New
// bot asks what the bot is for, keeps the job as that file, and the first conversation opens with
// the ask to set up sent and the scripted reply. The ask doesn't repeat the job, which the bot
// already has as its instructions. A job changed in Settings is that file, and sends nothing.

import { expect, test, type Page } from "@playwright/test";
import { botFile, botNamed } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const JOB = "Keeps my reading list and tells me what to read next.";
const HELLO = "Hello from the scripted bot.";
/** The ask to set up a bot made on the engine: its job is already its own instructions. */
const SET_UP = "Set yourself up for the job you were made for.";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });
const mine = (page: Page) => page.getByTestId("transcript").locator('.msg[data-role="user"]');
const replies = (page: Page) => page.getByTestId("transcript").getByText(HELLO, { exact: true });

/** The bot's job set in its settings, with Enter; the row then shows it. */
async function setJob(page: Page, name: string) {
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  const jobRow = page.getByTestId("bot-job");
  await jobRow.getByRole("button", { name: /^What it's for: .*Change$/ }).click();
  const field = page.getByRole("textbox", { name: `What ${name} is for` });
  await expect(field).toBeFocused();
  await field.fill(JOB);
  await field.press("Enter");
  await expect(jobRow).toContainText(JOB);
  return jobRow;
}

test("F-627: New bot with a job keeps it as the bot's SOUL.md, and its first conversation sets it up", async ({
  page,
}) => {
  // Not the first bot of the engine: New bot, not the first bot's own dialog.
  await seedBot(URL, "Yarrow");
  await page.goto(URL);
  await expect(page.getByTestId("plus")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot", level: 2 })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Maple");
  // Next without a job stays, and says what's missing.
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Say what it's for.");
  const job = dialog.getByRole("textbox", { name: "What is it for?" });
  await expect(job).toBeFocused();
  await job.fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog
    .getByRole("radiogroup", { name: "Accounts" })
    .getByRole("radio", { name: /^Your ChatGPT plan/ })
    .click();
  await dialog.getByRole("button", { name: "Create and set up" }).click();
  await expect(dialog).toHaveCount(0);

  await expect(botRow(page, "Maple")).toHaveAttribute("aria-current", "true");
  await expect(mine(page)).toHaveText([SET_UP]);
  await expect(replies(page)).toHaveCount(1);
  // The job, as the bot's own SOUL.md.
  const botId = botNamed("Maple");
  expect(botId).not.toBeNull();
  expect(botFile(botId!, "SOUL.md")).toBe(`${JOB}\n`);
});

test("F-627: a job changed in Settings is the bot's SOUL.md, and saving it sends nothing", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Nutmeg");
  await page.goto(URL);
  await botRow(page, "Nutmeg").click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await setJob(page, "Nutmeg");
  await expect.poll(() => botFile(botId, "SOUL.md")).toBe(`${JOB}\n`);
  await expect(mine(page)).toHaveCount(0);
  // A fresh page reads it back from the engine, and still nothing was sent.
  await page.reload();
  await botRow(page, "Nutmeg").click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByTestId("bot-job")).toContainText(JOB);
  await expect(mine(page)).toHaveCount(0);
});
