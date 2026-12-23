// A weekly limit for one bot, on a real engine with a scripted agent that says what each run used
// (#4659): set in Settings › Usage and reached by a run, it refuses the next message in the
// engine's own words, and the box keeps the message and its file, also after the app is closed and
// opened again. Send once anyway sends that one; the next is refused until the limit is raised
// where it was refused. The engine is one of this file's own (recording-engine.ts).
import { expect, test, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const FIRST = "Water the beds";
const NEXT = "Now read this list";
const LAST = "And weed the paths";
const REACHED = "has used its 5,000 tokens this week. New work can start on Monday.";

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
const usageRow = (page: Page, bot: string) => page.locator(".u-bot-row").filter({ hasText: bot });

async function openBot(page: Page, bot: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  await expect(box(page)).toBeVisible();
}
async function openUsage(page: Page, bot: string) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Usage", exact: true }).click();
  await expect(usageRow(page, bot)).toBeVisible();
}
/** A bot with a limit of 5,000 tokens a week, set in Usage, and one message that took it past. */
async function pastItsLimit(page: Page, bot: string) {
  await seedBot(own.url, bot);
  await openBot(page, bot);
  await openUsage(page, bot);
  await usageRow(page, bot)
    .getByRole("button", { name: `Set limit for ${bot}` })
    .click();
  await dialog(page).getByLabel("Tokens a week").fill("5,000");
  await dialog(page).getByRole("button", { name: "Set limit" }).click();
  await expect(
    usageRow(page, bot).getByRole("button", { name: `Edit limit for ${bot}`, exact: true }),
  ).toBeVisible();

  // Below the limit a message goes as ever, and its run takes the bot past it.
  await openBot(page, bot);
  await box(page).fill(FIRST);
  await box(page).press("Enter");
  const chat = page.getByTestId("transcript");
  await expect(chat.getByText(`Done: ${FIRST}`)).toBeVisible();
  await expect(chat.getByText(`${bot} ${REACHED}`)).toBeVisible();
}
async function attach(page: Page, name: string) {
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Tomatoes\nBeans\n") });
  await expect(page.getByTestId("composer").getByText(name)).toBeVisible();
}
/** Words and a file sent from the box that is open: refused, said why, and both still there. */
async function refusedWithBoth(page: Page) {
  const { length } = own.turns;
  await attach(page, "list.txt");
  await box(page).fill(NEXT);
  await box(page).press("Enter");
  await expect(refusal(page)).toBeVisible();
  await expect(box(page)).toHaveValue(NEXT);
  await expect(page.getByTestId("composer").getByText("list.txt")).toBeVisible();
  await expect(page.getByTestId("transcript").getByText(NEXT)).toHaveCount(0);
  expect(own.turns).toHaveLength(length);
}

test("#4659: a limit set in Usage and reached refuses the next message in the engine's words, and the box keeps its words and file, in the chat and in a new one", async ({
  page,
}) => {
  const bot = "Iris";
  await pastItsLimit(page, bot);
  await refusedWithBoth(page);

  await page.getByRole("button", { name: `New task with ${bot}` }).click();
  await expect(box(page)).toHaveValue("");
  await refusedWithBoth(page);
});

test("#4659: a refused message goes once anyway, and only once; the next is kept over closing the app, and goes once the limit is raised", async ({
  page,
}) => {
  const bot = "Moss";
  await pastItsLimit(page, bot);
  const chat = page.getByTestId("transcript");
  const { length } = own.turns;
  await refusedWithBoth(page);

  // Usage says it is paused, and the box still holds the words and the file after it.
  await openUsage(page, bot);
  await expect(
    usageRow(page, bot).getByRole("button", { name: `Edit limit for ${bot}, new work paused` }),
  ).toHaveText("Paused");
  await page.getByRole("button", { name: "Back to chats" }).click();
  await expect(box(page)).toHaveValue(NEXT);
  await expect(page.getByTestId("composer").getByText("list.txt")).toBeVisible();
  await box(page).press("Enter");
  await expect(refusal(page)).toContainText(REACHED);
  await refusal(page).getByRole("button", { name: "Send once anyway" }).dblclick();
  await expect(chat.getByText(`Done: ${NEXT}`)).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(refusal(page)).toHaveCount(0);
  await expect(chat.getByText("list.txt")).toBeVisible();
  expect(own.turns).toHaveLength(length + 1);

  // It was that one message only.
  await attach(page, "paths.txt");
  await box(page).fill(LAST);
  await box(page).press("Enter");
  await expect(refusal(page)).toContainText(REACHED);
  // The app closed and opened: the words and the file are in the box, and sent again they are
  // refused again.
  await openBot(page, bot);
  await expect(box(page)).toHaveValue(LAST);
  await expect(page.getByTestId("composer").getByText("paths.txt")).toBeVisible();
  await box(page).press("Enter");
  await expect(refusal(page)).toContainText(REACHED);
  await refusal(page).getByRole("button", { name: "Change limit" }).click();
  await dialog(page).getByLabel("Tokens a week").fill("1000000");
  await dialog(page).getByRole("button", { name: "Save changes" }).click();
  await expect(refusal(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue(LAST);
  await expect(box(page)).toBeFocused();
  await box(page).press("Enter");
  await expect(chat.getByText(`Done: ${LAST}`)).toBeVisible();
  await expect(chat.getByText("paths.txt")).toHaveCount(1);
  expect(own.turns).toHaveLength(length + 2);
});
