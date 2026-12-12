// A bot's name and label edited where they are shown, on the engine (bots.md section 25): a rename
// by double-click in the sidebar and one in the Work pane, where Escape sends nothing; a label
// added and taken away in place. Each is read back from the bot's own `bot.json`, where the engine
// keeps its settings. The page is the engine's owner, so the fields are offered at once.

import { expect, test, type Page } from "@playwright/test";
import { keptBot } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });
const hero = (page: Page) => page.locator(".work-hero");

/** A new bot's page, with its Work pane open. */
async function openBot(page: Page, name: string): Promise<string> {
  const botId = await seedBot(URL, name);
  await page.goto(URL);
  await botRow(page, name).click();
  await expect(botRow(page, name)).toHaveAttribute("aria-current", "true");
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await expect(page.getByTestId("work-panel")).toBeVisible();
  return botId;
}

test("F-026: a double-click on the name in the sidebar renames the bot on the engine", async ({
  page,
}) => {
  const botId = await openBot(page, "Alder");
  await botRow(page, "Alder").locator(".bot-name").dblclick();
  const field = page.getByRole("textbox", { name: "Rename Alder" });
  await expect(field).toBeFocused();
  await field.fill("Alder Two");
  await field.press("Enter");
  await expect(botRow(page, "Alder Two")).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: "Renamed to Alder Two" })).toHaveCount(1);
  await expect.poll(() => keptBot(botId)?.name).toBe("Alder Two");
  // A fresh page reads it back from the engine.
  await page.reload();
  await expect(botRow(page, "Alder Two")).toHaveCount(1);
});

test("F-038: the name is renamed in place in the Work pane, and Escape sends nothing", async ({
  page,
}) => {
  const botId = await openBot(page, "Birch");
  await hero(page).getByRole("button", { name: "Birch. Rename" }).click();
  const field = page.getByRole("textbox", { name: "Rename Birch" });
  await field.fill("Not this one");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(hero(page).getByRole("button", { name: "Birch. Rename" })).toBeVisible();
  // A write sent after the Escape, from the same page, and seen landing: a rename the Escape had
  // sent would have reached the engine before it, so the name read now is the engine's answer.
  await hero(page).getByRole("button", { name: "Add a label to Birch" }).click();
  const label = page.getByRole("textbox", { name: "Birch's label" });
  await label.fill("After Escape");
  await label.press("Enter");
  await expect.poll(() => keptBot(botId)?.label).toBe("After Escape");
  expect(keptBot(botId)?.name).toBe("Birch");

  await hero(page).getByRole("button", { name: "Birch. Rename" }).click();
  await field.fill("Birch Three");
  await field.press("Enter");
  await expect(hero(page).getByRole("button", { name: "Birch Three. Rename" })).toBeVisible();
  await expect.poll(() => keptBot(botId)?.name).toBe("Birch Three");
  await expect(botRow(page, "Birch Three")).toHaveCount(1);
});

test("F-039: a label is added and taken away in place, read back from the engine", async ({
  page,
}) => {
  const botId = await openBot(page, "Cedar");
  await hero(page).getByRole("button", { name: "Add a label to Cedar" }).click();
  const field = page.getByRole("textbox", { name: "Cedar's label" });
  await field.fill("Research help");
  await field.press("Enter");
  const labelled = hero(page).getByRole("button", { name: "Change Cedar's label, Research help" });
  await expect(labelled).toBeVisible();
  await expect(botRow(page, "Cedar")).toContainText("Research help");
  await expect.poll(() => keptBot(botId)?.label).toBe("Research help");

  await labelled.click();
  await field.fill("");
  await field.press("Enter");
  await expect(hero(page).getByRole("button", { name: "Add a label to Cedar" })).toBeVisible();
  await expect.poll(() => keptBot(botId) && "label" in keptBot(botId)!).toBe(false);
  await page.reload();
  await expect(botRow(page, "Cedar")).not.toContainText("Research help");
});
