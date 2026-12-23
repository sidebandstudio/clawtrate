// A weekly limit for one bot, on a real engine with a scripted agent that says what each run used
// (#4659): set in Settings › Usage and reached by a run, it refuses the next message in the
// engine's own words, and the box keeps the message and its file. The engine is one of this file's
// own (recording-engine.ts).
import { expect, test, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const BOT = "Iris";
const FIRST = "Water the beds";
const NEXT = "Now read this list";
const REACHED = `${BOT} has used its 5,000 tokens this week. New work can start on Monday.`;

/** Every run answers in one line and says it used 6,000 tokens. */
const answer = (text: string): ScriptStep[] => [
  { type: "say", pieces: [`Done: ${text.split("\n")[0]}`] },
  { type: "usage", of: "turn", count: { tokens: { read: 6000, reread: 0, written: 0 } } },
];

let own: RecordingEngine;

test.beforeAll(async () => {
  own = await startRecordingEngine({ answer });
});
test.afterAll(() => own?.stop());

const box = (page: Page) => page.getByTestId("composer-input");
const refusal = (page: Page) => page.getByRole("alert").filter({ hasText: REACHED });
const dialog = (page: Page) => page.getByTestId("week-limit");
const usageRow = (page: Page) => page.locator(".u-bot-row").filter({ hasText: BOT });

async function openBot(page: Page) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
    .click();
  await expect(box(page)).toBeVisible();
}
/** Words and a file sent from the box that is open: refused, said why, and both still there. */
async function refusedWithBoth(page: Page) {
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "list.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Tomatoes\nBeans\n"),
    });
  await expect(page.getByTestId("composer").getByText("list.txt")).toBeVisible();
  await box(page).fill(NEXT);
  await box(page).press("Enter");
  await expect(refusal(page)).toBeVisible();
  await expect(box(page)).toHaveValue(NEXT);
  await expect(page.getByTestId("composer").getByText("list.txt")).toBeVisible();
  await expect(page.getByTestId("transcript").getByText(NEXT)).toHaveCount(0);
  expect(own.turns).toHaveLength(1);
}

test("#4659: a limit set in Usage and reached refuses the next message in the engine's words, and the box keeps its words and file, in the chat and in a new one", async ({
  page,
}) => {
  await seedBot(own.url, BOT);
  await openBot(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Usage", exact: true }).click();
  await usageRow(page)
    .getByRole("button", { name: `Set limit for ${BOT}` })
    .click();
  await dialog(page).getByLabel("Tokens a week").fill("5,000");
  await dialog(page).getByRole("button", { name: "Set limit" }).click();
  await expect(
    usageRow(page).getByRole("button", { name: `Edit limit for ${BOT}`, exact: true }),
  ).toBeVisible();

  // Below the limit a message goes as ever, and its run takes the bot past it.
  await openBot(page);
  await box(page).fill(FIRST);
  await box(page).press("Enter");
  const chat = page.getByTestId("transcript");
  await expect(chat.getByText(`Done: ${FIRST}`)).toBeVisible();
  await expect(chat.getByText(REACHED)).toBeVisible();
  await refusedWithBoth(page);

  await page.getByRole("button", { name: `New task with ${BOT}` }).click();
  await expect(box(page)).toHaveValue("");
  await refusedWithBoth(page);
});
