// A bot's name and label edited where they are shown, on the engine (bots.md section 25): a rename
// by double-click in the sidebar and one in the Work pane, where Escape sends nothing; a label
// added and taken away in place. A name or label changed in another window while the field is open
// is said, and only a second Enter replaces it. Each is read back from the bot's own `bot.json`, where the engine
// keeps its settings. The page is the engine's owner, so the fields are offered at once.

import { expect, test, type Page } from "@playwright/test";
import { keptBot } from "./bot-folder.ts";
import { labelChangedElsewhere, renamedElsewhere } from "../packages/core/src/index.ts";
import { seedBot, seedCommand } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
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

/** Another window's edit of the bot, sent while this page's field is open. */
const elsewhere = (command: Record<string, unknown>) =>
  seedCommand(URL, (stamp) => ({ ...command, stamp }));

test("F-026: a rename typed over a name changed elsewhere is held until a second Enter", async ({
  page,
}) => {
  const botId = await openBot(page, "Dogwood");
  await botRow(page, "Dogwood").locator(".bot-name").dblclick();
  const field = page.getByRole("textbox", { name: /^Rename Dogwood/ });
  await expect(field).toBeFocused();
  await elsewhere({ type: "renameBot", botId, name: "Dogwood Two", seen: "Dogwood" });
  // The page has the other window's name before the person presses Enter.
  await expect(page.getByRole("textbox", { name: "Rename Dogwood Two" })).toBeFocused();
  await field.fill("Mine");
  await field.press("Enter");
  await expect(page.getByTestId("bot-rename").getByRole("alert")).toHaveText(
    renamedElsewhere("Dogwood", "Dogwood Two"),
  );
  await expect(field).toHaveValue("Mine");
  expect(keptBot(botId)?.name).toBe("Dogwood Two");
  // The second Enter replaces the name just shown.
  await field.press("Enter");
  await expect.poll(() => keptBot(botId)?.name).toBe("Mine");
  await expect(botRow(page, "Mine")).toHaveCount(1);
});

test("F-038: a rename in the Work pane over a name changed elsewhere is said, and Escape keeps it", async ({
  page,
}) => {
  const botId = await openBot(page, "Elm");
  await hero(page).getByRole("button", { name: "Elm. Rename" }).click();
  const field = page.getByRole("textbox", { name: /^Rename Elm/ });
  await elsewhere({ type: "renameBot", botId, name: "Elm Two", seen: "Elm" });
  await expect(page.getByRole("textbox", { name: "Rename Elm Two" })).toBeFocused();
  await field.fill("Mine");
  await field.press("Enter");
  await expect(hero(page).getByRole("alert")).toHaveText(renamedElsewhere("Elm", "Elm Two"));
  await expect(field).toHaveValue("Mine");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(hero(page).getByRole("button", { name: "Elm Two. Rename" })).toBeVisible();
  expect(keptBot(botId)?.name).toBe("Elm Two");
});

test("F-039: a label typed over one taken away elsewhere is held until a second Enter", async ({
  page,
}) => {
  const botId = await openBot(page, "Fir");
  await elsewhere({ type: "setBotLabel", botId, label: "Weekly", seen: null });
  const labelled = hero(page).getByRole("button", { name: "Change Fir's label, Weekly" });
  await labelled.click();
  // A rename elsewhere is another field's: it doesn't stop this one.
  await elsewhere({ type: "renameBot", botId, name: "Fir Two", seen: "Fir" });
  await elsewhere({ type: "setBotLabel", botId, label: "", seen: "Weekly" });
  const label = page.getByRole("textbox", { name: "Fir Two's label" });
  await expect(label).toBeFocused();
  await expect(botRow(page, "Fir Two")).not.toContainText("Weekly");
  await label.fill("Daily");
  await label.press("Enter");
  await expect(hero(page).getByRole("alert")).toHaveText(labelChangedElsewhere(null));
  await expect(label).toHaveValue("Daily");
  expect(keptBot(botId) && "label" in keptBot(botId)!).toBe(false);
  await label.press("Enter");
  await expect.poll(() => keptBot(botId)?.label).toBe("Daily");
  expect(keptBot(botId)?.name).toBe("Fir Two");
});
