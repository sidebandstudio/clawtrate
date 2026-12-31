// A task's actions in the rail on the engine, through the screens as they are, with a second window
// of the same host watching: each change is the engine's, so the other window shows it without a
// reload, and a reload keeps it. Each check makes a bot of its own, and tasks of its own.

import { expect, test, type Page } from "@playwright/test";
import { ACTIVE_RUN_MESSAGE, refusedActiveRun } from "../packages/core/src/index.ts";
import { schedule, seedBot, seedCommand, seedRoutine, seedTask } from "./seed.ts";
import { openViewer, stampOf } from "./viewer.ts";

const SHARED = process.env.CLAWTRATE_E2E_URL!;
const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
const taskRow = (page: Page, bot: string, title: string) =>
  tasksOf(page, bot).getByTestId("task").filter({ hasText: title });
const said = (page: Page, text: string) => transcript(page).getByText(text, { exact: true });

const HELLO = "Hello from the scripted bot.";

/** The bot's page, its tasks listed. */
async function openBot(page: Page, bot: string): Promise<void> {
  await page.goto(SHARED);
  await botRow(page, bot).click();
  await expect(transcript(page).getByRole("heading", { level: 1 })).toBeVisible();
}

/**
 * A bot with a task named `title`, open on both pages: this one and a second window. A task of
 * the bot's beside it keeps its list, and the list's Settled group, shown once `title` has gone.
 */
async function twoWindows(page: Page, bot: string, title: string) {
  const botId = await seedBot(SHARED, bot);
  await seedTask(SHARED, botId, "Stays listed");
  const key = await seedTask(SHARED, botId, title);
  const second = await page.context().newPage();
  for (const on of [page, second]) await openBot(on, bot);
  for (const on of [page, second]) await expect(taskRow(on, bot, title)).toHaveCount(1);
  return { botId, key, second };
}

async function taskMenu(page: Page, bot: string, title: string): Promise<void> {
  await taskRow(page, bot, title).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

test("F-056: a rename in place is the engine's, seen by the second window and kept by a reload", async ({
  page,
}) => {
  const { second } = await twoWindows(page, "Hellebore", "Rename me");
  await taskRow(page, "Hellebore", "Rename me").dblclick();
  await page.getByRole("textbox", { name: "Rename Rename me" }).fill("Renamed on the engine");
  await page.keyboard.press("Enter");
  await expect(taskRow(page, "Hellebore", "Renamed on the engine")).toBeFocused();
  await expect(taskRow(second, "Hellebore", "Renamed on the engine")).toHaveCount(1);
  await page.reload();
  await botRow(page, "Hellebore").click();
  await expect(taskRow(page, "Hellebore", "Renamed on the engine")).toHaveCount(1);
  await expect(taskRow(page, "Hellebore", "Rename me")).toHaveCount(0);
});

for (const [leaves, leave] of [
  ["Enter", (page: Page) => page.keyboard.press("Enter")],
  ["a click away", (page: Page) => transcript(page).click()],
] as const)
  test(`#7285: a name field left untouched by ${leaves} keeps the name another window gave meanwhile`, async ({
    page,
  }) => {
    const bot = leaves === "Enter" ? "Milkwort" : "Spurrey";
    const { key, second } = await twoWindows(page, bot, "Old name");
    await taskRow(page, bot, "Old name").dblclick();
    await expect(page.getByRole("textbox", { name: "Rename Old name" })).toBeFocused();
    await seedCommand(SHARED, (stamp) => ({
      type: "renameTask",
      key,
      label: "Named elsewhere",
      stamp,
    }));
    // The field is still open as the new name arrives here, with the name it opened with in it.
    const open = page.getByRole("textbox", { name: "Rename Named elsewhere" });
    await expect(open).toHaveValue("Old name");
    await leave(page);
    await expect(open).toHaveCount(0);
    // Anything the field had sent is through once a later change is.
    await seedCommand(SHARED, (stamp) => ({ type: "pinTask", key, pinned: true, stamp }));
    for (const on of [page, second]) {
      await expect(taskRow(on, bot, "Named elsewhere")).toHaveAttribute("data-pinned", "true");
      await expect(taskRow(on, bot, "Old name")).toHaveCount(0);
    }
    await second.close();
  });

test("F-014: a task's pin is the engine's, seen by the second window and kept by a reload; Unpin takes it off", async ({
  page,
}) => {
  const botId = await seedBot(SHARED, "Iberis");
  await seedTask(SHARED, botId, "Older task");
  await seedTask(SHARED, botId, "Pin me");
  const second = await page.context().newPage();
  for (const on of [page, second]) await openBot(on, "Iberis");
  await taskMenu(page, "Iberis", "Pin me");
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  for (const on of [page, second]) {
    await expect(taskRow(on, "Iberis", "Pin me")).toHaveAccessibleName(/^Pin me, pinned/);
  }
  await page.reload();
  await botRow(page, "Iberis").click();
  await expect(taskRow(page, "Iberis", "Pin me")).toHaveAccessibleName(/^Pin me, pinned/);
  await taskMenu(page, "Iberis", "Pin me");
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  for (const on of [page, second]) {
    await expect(taskRow(on, "Iberis", "Pin me")).not.toHaveAccessibleName(/pinned/);
  }
});

test("F-022: Mark as unread is the engine's, seen by the second window and kept by a reload; opening reads it", async ({
  page,
}) => {
  const { second } = await twoWindows(page, "Jasmine", "Unread me");
  const dot = (on: Page) => taskRow(on, "Jasmine", "Unread me").locator(".unread-dot");
  await expect(dot(page)).toHaveCount(0);
  await taskMenu(page, "Jasmine", "Unread me");
  await page.getByRole("menuitem", { name: "Mark as unread" }).click();
  for (const on of [page, second]) await expect(dot(on)).toHaveCount(1);
  await page.reload();
  await botRow(page, "Jasmine").click();
  await expect(dot(page)).toHaveCount(1);
  // Opened here, it is read, and the second window sees that.
  await taskRow(page, "Jasmine", "Unread me").click();
  for (const on of [page, second]) await expect(dot(on)).toHaveCount(0);
});

test("F-022: a reply in a task neither window has open marks it unread in both; opening reads it", async ({
  page,
}) => {
  // The engine marks a task unread when a whole reply comes and nothing follows the task
  // (packages/engine/src/server.ts, markUnread): a routine's run, in a task of its own.
  const botId = await seedBot(SHARED, "Kalmia");
  const routine = await seedRoutine(SHARED, {
    botId,
    name: "Kalmia hello",
    text: "Say hello",
    schedule: schedule({ kind: "every", everyMs: 3_600_000 }),
  });
  const second = await page.context().newPage();
  for (const on of [page, second]) await openBot(on, "Kalmia");
  await seedCommand(SHARED, (stamp, state) => ({
    type: "runRoutineNow",
    id: routine.id,
    listedOn: state.connection.hello,
    stamp,
  }));
  const unread = (on: Page) =>
    tasksOf(on, "Kalmia").locator('[data-testid="routine-runs"][data-unread="true"]');
  for (const on of [page, second]) await expect(unread(on)).toHaveCount(1);
  await unread(page).click();
  await tasksOf(page, "Kalmia").locator("li[data-run]").getByTestId("task").click();
  await expect(said(page, HELLO)).toHaveCount(1);
  for (const on of [page, second]) await expect(unread(on)).toHaveCount(0);
});

test("F-277: Settle in a task's menu moves it into the bot's Settled group, leaving the second window's list; Reopen in its menu brings it back", async ({
  page,
}) => {
  const { second } = await twoWindows(page, "Lunaria", "Settle me");
  await taskMenu(page, "Lunaria", "Settle me");
  await page.getByRole("menuitem", { name: "Settle" }).click();
  for (const on of [page, second]) {
    await expect(taskRow(on, "Lunaria", "Settle me")).toHaveCount(0);
  }
  await page.reload();
  await botRow(page, "Lunaria").click();
  await expect(taskRow(page, "Lunaria", "Settle me")).toHaveCount(0);
  await tasksOf(page, "Lunaria").getByRole("button", { name: "Settled", exact: true }).click();
  const settled = page
    .getByRole("list", { name: "Lunaria's settled tasks" })
    .getByTestId("archived-task")
    .filter({ hasText: "Settle me" });
  await expect(settled).toBeVisible();
  await settled.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Reopen" }).click();
  for (const on of [page, second]) {
    await expect(taskRow(on, "Lunaria", "Settle me")).toHaveCount(1);
  }
});

test("F-278: Delete, confirmed, stops the task's running turn first, then removes the task from both windows", async ({
  page,
}) => {
  const { second } = await twoWindows(page, "Melilot", "Delete me");
  await taskRow(page, "Melilot", "Delete me").click();
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  await taskMenu(page, "Melilot", "Delete me");
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete “Delete me”?" });
  await expect(dialog).toContainText("Its run is stopped first.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  for (const on of [page, second]) {
    await expect(taskRow(on, "Melilot", "Delete me")).toHaveCount(0);
  }
  await expect(botRow(page, "Melilot")).not.toHaveAccessibleName(/working/);
  await page.reload();
  await botRow(page, "Melilot").click();
  await expect(taskRow(page, "Melilot", "Stays listed")).toHaveCount(1);
  await expect(taskRow(page, "Melilot", "Delete me")).toHaveCount(0);
});

test("F-770: settling a working task without Stop, the engine's task.archive refuses it by the refusal's own kind, and the task stays", async ({
  page,
}) => {
  const { key, second } = await twoWindows(page, "Spruce", "Busy settle");
  await taskRow(page, "Spruce", "Busy settle").click();
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  const viewer = await openViewer(SHARED);
  try {
    const settle = { type: "archiveTask", key, stamp: stampOf(viewer) };
    const refused = await viewer.call({ ...settle, stop: false }).catch((error: unknown) => error);
    expect(refusedActiveRun(refused)).toBe(true);
    expect((refused as Error).message).toBe(ACTIVE_RUN_MESSAGE);
    for (const on of [page, second])
      await expect(taskRow(on, "Spruce", "Busy settle")).toHaveCount(1);
    // With Stop it goes.
    await viewer.call({ ...settle, stop: true });
    for (const on of [page, second])
      await expect(taskRow(on, "Spruce", "Busy settle")).toHaveCount(0);
  } finally {
    viewer.close();
  }
});

test("F-277: Stop and settle stops a working task's turn and settles it; reopened, its history is as it was", async ({
  page,
}) => {
  await twoWindows(page, "Nigella", "Stop and settle me");
  await taskRow(page, "Nigella", "Stop and settle me").click();
  await send(page, "Say hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  await taskMenu(page, "Nigella", "Stop and settle me");
  await page.getByRole("menuitem", { name: "Stop and settle…" }).click();
  const dialog = page.getByRole("dialog", { name: /Stop and settle/ });
  await dialog.getByRole("button", { name: "Stop and settle" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(taskRow(page, "Nigella", "Stop and settle me")).toHaveCount(0);
  await expect(botRow(page, "Nigella")).not.toHaveAccessibleName(/working/);

  const toggle = tasksOf(page, "Nigella").getByRole("button", { name: "Settled", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await page
    .getByRole("list", { name: "Nigella's settled tasks" })
    .getByTestId("archived-task")
    .filter({ hasText: "Stop and settle me" })
    .click();
  await expect(taskRow(page, "Nigella", "Stop and settle me")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText([
    "Say hello",
    "Please wait",
  ]);
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(said(page, "Working on it.")).toHaveCount(1);
  await expect(transcript(page).getByText(/^Stopped after/)).toHaveCount(1);
});

test("F-021: a question from a turn puts its bot and task in waiting for you until it is answered", async ({
  page,
}) => {
  const { second } = await twoWindows(page, "Orache", "Ask me");
  await taskRow(page, "Orache", "Ask me").click();
  await send(page, "Ask me a question");
  for (const on of [page, second]) {
    await expect(botRow(on, "Orache")).toHaveAccessibleName(/^Orache, waiting for you/);
    await expect(taskRow(on, "Orache", "Ask me")).toHaveAccessibleName(/, needs you$/);
  }
  await page.getByTestId("question-card").getByRole("button", { name: "North bed" }).click();
  for (const on of [page, second]) {
    await expect(botRow(on, "Orache")).not.toHaveAccessibleName(/waiting for you/);
    await expect(taskRow(on, "Orache", "Ask me")).not.toHaveAccessibleName(/needs you/);
  }
});

test("F-055: two tasks of one bot never show each other's messages", async ({ page }) => {
  const botId = await seedBot(SHARED, "Purslane");
  await seedTask(SHARED, botId, "First of two");
  await seedTask(SHARED, botId, "Second of two");
  await openBot(page, "Purslane");
  await taskRow(page, "Purslane", "First of two").click();
  await send(page, "Only in the first");
  await expect(said(page, HELLO)).toHaveCount(1);
  await taskRow(page, "Purslane", "Second of two").click();
  await send(page, "Only in the second");
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(said(page, "Only in the first")).toHaveCount(0);
  await taskRow(page, "Purslane", "First of two").click();
  await expect(said(page, "Only in the first")).toHaveCount(1);
  await expect(said(page, "Only in the second")).toHaveCount(0);
});
