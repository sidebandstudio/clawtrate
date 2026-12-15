// A bot's tasks on the engine, through the screens as they are: the web host runs the engine with a
// scripted agent, which plays the script its message picks (apps/desktop/src/engine/scripted-agents.ts).
// Each check makes a bot of its own through the engine before its page opens.

import { expect, test, type Page } from "@playwright/test";
import { stopChild } from "../e2e/global-setup.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { NO_SUCH_TASK } from "../packages/engine-client/src/fold/transcript.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const transcript = (page: Page) => page.getByTestId("transcript");
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });

async function openBot(page: Page, url: string, bot: string): Promise<void> {
  await page.goto(url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}\\b`) })
    .click();
}

/** A new bot's page, open on its main task, which the rail does not list. */
async function newBot(page: Page, bot: string, url = URL): Promise<void> {
  await seedBot(url, bot);
  await openBot(page, url, bot);
  // The empty task's own screen shows only once its transcript has loaded.
  await expect(
    transcript(page).getByRole("heading", {
      level: 2,
      name: /^(Send a message to start|Nothing here yet)$/,
    }),
  ).toBeVisible();
  await expect(tasksOf(page, bot).getByTestId("task")).toHaveCount(0);
  await expect(page.getByText(NO_SUCH_TASK)).toHaveCount(0);
}

/** A new bot's page, on a new task of its own from the rail's New menu. */
async function newTask(page: Page, bot: string, url = URL): Promise<void> {
  await newBot(page, bot, url);
  // New task is the open bot's, at the head of its tasks.
  await expect(page.getByTestId("new-task-row")).toHaveAttribute(
    "title",
    new RegExp(`^New task for ${bot} `),
  );
  await page.getByTestId("new-task-row").click();
  await expect(tasksOf(page, bot).locator('[data-testid="task"][aria-current="true"]')).toHaveCount(
    1,
  );
}

async function send(page: Page, text: string): Promise<void> {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

/** The scripted reply to a message that asks for nothing in particular. */
const HELLO = "Hello from the scripted bot.";

test("F-054 F-095: a new task takes a message, and its reply appears whole, once", async ({
  page,
}) => {
  await newTask(page, "Ada");
  await send(page, "Say hello");
  await expect(page.getByTestId("announcer")).toHaveText(`Ada: ${HELLO}`);
  await expect(transcript(page).getByText(HELLO, { exact: true })).toHaveCount(1);
  await expect(transcript(page).getByText(/Hello from/)).toHaveCount(1);
  await expect(
    tasksOf(page, "Ada").getByTestId("task").filter({ hasText: "Say hello" }),
  ).toHaveCount(1);
});

test("F-054: Regenerate name on a task's menu is answered by the engine", async ({ page }) => {
  await newTask(page, "Elm");
  await send(page, "Say hello");
  await expect(transcript(page).getByText(HELLO, { exact: true })).toHaveCount(1);
  await tasksOf(page, "Elm").getByTestId("task").filter({ hasText: "Say hello" }).focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Regenerate name" }).click();
  // The web host's scripted agent writes no names: the engine says so, in the menu's words.
  await expect(page.getByTestId("rail-notice")).toHaveText(
    "Couldn't regenerate the name. The bot's model didn't write a name.",
  );
});

test("F-112: a question card answered from the screen, and the turn goes on", async ({ page }) => {
  await newBot(page, "Basil");
  await send(page, "Ask me a question");
  const question = page.getByTestId("question-card");
  await expect(question).toHaveAttribute("data-state", "pending");
  await expect(question.locator(".request-title")).toHaveText("Which bed should I water?");
  await question.getByRole("radio", { name: "North bed" }).click();
  // The card leaves, its focus going to the composer; the answer is the person's own message,
  // under the question.
  await expect(question).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  const answer = transcript(page)
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ has: page.getByText("North bed", { exact: true }) });
  await expect(answer.getByTestId("question-quote")).toHaveText("Which bed should I water?");
  await expect(
    transcript(page).getByText("Watered the bed you chose.", { exact: true }),
  ).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  // The reply stayed in the main task, which the rail does not list.
  await expect(tasksOf(page, "Basil").getByTestId("task")).toHaveCount(0);
});

test("F-163: an approval resolved from the screen", async ({ page }) => {
  await newBot(page, "Clover");
  await send(page, "Ask for approval");
  const approval = page.getByTestId("approval-card");
  await expect(approval).toContainText("Turn on the hose?");
  await approval.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(approval.locator(".tag")).toHaveText("Allowed once");
  await expect(transcript(page).getByText("The hose is on.", { exact: true })).toHaveCount(1);
});

test("F-097: a running turn stopped from the screen", async ({ page }) => {
  await newTask(page, "Dahlia");
  await send(page, "Please wait");
  await expect(transcript(page).getByText("Working on it.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop Dahlia" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop Dahlia" })).toHaveCount(0);
  await expect(tasksOf(page, "Dahlia").getByTestId("task").first()).toHaveAttribute(
    "data-status",
    "stopped",
  );
});

test("F-054: after the engine restarts, the task and its messages are still there", async ({
  page,
}) => {
  // A host of its own, written to a run record of its own: the restart touches no other check's
  // engine, and after a killed run the next run stops the host and removes its engine's home.
  const record = engineRecord();
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  try {
    let host = await startEngineHost(record, staticDir);
    await newTask(page, "Fern", host.url);
    await send(page, "Say hello");
    await expect(transcript(page).getByText(HELLO, { exact: true })).toHaveCount(1);
    await stopChild(host.child);

    host = await startEngineHost(record, staticDir);
    await openBot(page, host.url, "Fern");
    await tasksOf(page, "Fern").getByTestId("task").filter({ hasText: "Say hello" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Say hello" })).toBeVisible();
    await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText(["Say hello"]);
    await expect(transcript(page).getByText(HELLO, { exact: true })).toHaveCount(1);
  } finally {
    cleanUpEngine(record);
  }
});
