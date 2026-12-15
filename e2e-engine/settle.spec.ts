// Settle on the engine, through the rail as it is: a task settles with one press of the circle at
// its row's left and leaves the list; the notice says so with Undo, which puts it back; settled
// again, it waits in the bot's closed Settled group, and a press there reopens it. Underneath it is
// the engine's archive and restore, so a reload shows the task where the engine keeps it.

import { expect, test, type Page } from "@playwright/test";
import { seedBot, seedTask } from "./seed.ts";

const SHARED = process.env.CLAWTRATE_E2E_URL!;
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}\\b`) });
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
const taskRow = (page: Page, bot: string, title: string) =>
  tasksOf(page, bot).getByTestId("task").filter({ hasText: title });
const settledToggle = (page: Page, bot: string) =>
  tasksOf(page, bot).getByRole("button", { name: "Settled", exact: true });
const settledRow = (page: Page, bot: string, title: string) =>
  page.getByRole("list", { name: `${bot}'s settled tasks` }).getByRole("button", {
    name: `Reopen ${title}`,
  });
const notice = (page: Page) => page.getByTestId("rail-notice");

async function openBot(page: Page, bot: string): Promise<void> {
  await page.goto(SHARED);
  await botRow(page, bot).click();
  await expect(tasksOf(page, bot)).toBeVisible();
}

test("Settle: one press settles a task with Undo, Settled keeps it closed, and Reopen brings it back, as the engine keeps it across a reload", async ({
  page,
}) => {
  const botId = await seedBot(SHARED, "Primula");
  await seedTask(SHARED, botId, "Stays listed");
  await seedTask(SHARED, botId, "Water the ferns");
  await openBot(page, "Primula");
  const ferns = taskRow(page, "Primula", "Water the ferns");
  await expect(ferns).toHaveCount(1);

  // One press of the circle: the row leaves, and the notice says so, with Undo.
  const circle = tasksOf(page, "Primula").getByRole("button", { name: "Settle Water the ferns" });
  await circle.click();
  await expect(ferns).toHaveCount(0);
  await expect(notice(page)).toHaveRole("status");
  await expect(notice(page)).toContainText("Settled “Water the ferns”");
  await expect(settledToggle(page, "Primula")).toHaveAttribute("aria-expanded", "false");

  // Undo puts it back where it was, and the notice goes.
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(ferns).toHaveCount(1);
  await expect(notice(page)).toHaveCount(0);
  await expect(ferns).toBeFocused();

  // Settled again, from the keyboard this time: the circle is reached from its row with Tab.
  await ferns.focus();
  await page.keyboard.press("Tab");
  await expect(circle).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(ferns).toHaveCount(0);

  // A reload shows it where the engine keeps it: in Settled, closed, counted.
  await page.reload();
  await botRow(page, "Primula").click();
  await expect(taskRow(page, "Primula", "Stays listed")).toHaveCount(1);
  await expect(ferns).toHaveCount(0);
  await expect(settledToggle(page, "Primula")).toHaveAttribute("aria-expanded", "false");
  await expect(settledToggle(page, "Primula")).toHaveText("Settled1");

  // Opened, a press on its row reopens it and opens its conversation.
  await settledToggle(page, "Primula").click();
  await settledRow(page, "Primula", "Water the ferns").click();
  await expect(ferns).toHaveAttribute("aria-current", "true");
  await expect(ferns).toBeFocused();
  await expect(page.locator(".title-pill-task")).toHaveText("Water the ferns");

  await page.reload();
  await botRow(page, "Primula").click();
  await expect(ferns).toHaveCount(1);
});
