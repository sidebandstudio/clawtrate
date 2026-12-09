// What only a gateway answers is not drawn on the engine: a task's Work pane has no Computer tab,
// the rail's connection menu says nothing of OpenClaw, and a bot is not copied, exported or
// imported.

import { expect, test, type Locator } from "@playwright/test";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

test("a task on the engine has no Computer tab and no gateway menu item", async ({ page }) => {
  await seedBot(URL, "Iris");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Iris\b/ })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();

  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await expect(pane).toBeVisible();
  const tabs = pane.getByRole("tablist", { name: "Work" });
  await expect(tabs.getByRole("tab")).toHaveText(["Details", "Files", "Settings"]);
  await expect(pane.getByRole("tab", { name: /Computer/ })).toHaveCount(0);

  // The computer the engine runs on, and that it runs: no address.
  const connection = page.locator(".rail-footer .gateway-pill");
  await expect(connection).toHaveAccessibleName(/^This (Mac|PC|computer), running\.$/);
  await connection.click();
  const menu = page.getByRole("menu", { name: "Computer and settings" });
  await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  for (const gone of [/gateway/, /^Disconnect$/, /^Get help/])
    await expect(menu.getByRole("menuitem", { name: gone })).toHaveCount(0);
  await expect(menu).not.toContainText(/OpenClaw|127\.0\.0\.1/);
});

test("a message on the engine takes a file: Attach files, and a pasted one goes with it", async ({
  page,
}) => {
  await seedBot(URL, "Wren");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Wren\b/ })
    .click();
  const field = page.getByTestId("composer-input");
  await expect(field).toBeVisible();
  await expect(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  // A file pasted into the field, as the browser hands it over.
  await field.evaluate((input) => {
    const data = new DataTransfer();
    data.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
  });
  await expect(page.locator(".composer .attachments")).toContainText("notes.txt");
  // Sent once the host holds it: a file still on its way keeps the message in the composer.
  await expect(page.locator(".composer .attachments [aria-busy]")).toHaveCount(0);
  await field.fill("Here are my notes");
  await field.press("Enter");
  const sent = page.getByTestId("transcript").getByTestId("sent-file");
  await expect(sent).toContainText("notes.txt");
  await expect(page.locator(".composer .attachments")).toHaveCount(0);
});

/** The kinds of a menu's entries, in order: "rule" for a separator, else "item". */
const kinds = (menu: Locator) =>
  menu
    .locator(":scope > li")
    .evaluateAll((all) =>
      all.map((each) => (each.getAttribute("role") === "separator" ? "rule" : "item")),
    );

/** No separator first, last or beside another: nothing empty left behind. */
async function noEmptyRule(menu: Locator) {
  const shown = (await kinds(menu)).join(" ");
  expect(shown).not.toMatch(/^rule|rule$|rule rule/);
}

test("a bot on the engine is not copied, exported or imported, and nothing empty is left", async ({
  page,
}) => {
  await seedBot(URL, "Juno");
  await page.goto(URL);
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^Juno\b/ });
  await row.click();
  await expect(page.getByTestId("transcript")).toBeVisible();
  const none = /^(Duplicate…|Export…|Import a bot…)$/;

  // The bot's menu in the rail.
  await row.click({ button: "right" });
  const botMenu = page.getByRole("menu", { name: "Juno" });
  await expect(botMenu.getByRole("menuitem").first()).toBeVisible();
  await expect(botMenu.getByRole("menuitem", { name: none })).toHaveCount(0);
  await noEmptyRule(botMenu);
  await page.keyboard.press("Escape");

  // The bot's Settings tab, under Manage: Delete bot… alone.
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Settings" }).click();
  const settings = pane.getByTestId("bot-settings");
  await expect(settings.getByRole("heading", { name: "Manage" })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Delete bot…" })).toBeVisible();
  await expect(settings.getByRole("button", { name: /^(Duplicate…|Export…)$/ })).toHaveCount(0);

  // The connection menu.
  await page.locator(".rail-footer .gateway-pill").click();
  const connection = page.getByRole("menu", { name: "Computer and settings" });
  await expect(connection.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  await expect(connection.getByRole("menuitem", { name: none })).toHaveCount(0);
  await noEmptyRule(connection);
  await page.keyboard.press("Escape");

  // The "+" menu: New task and New bot.
  await page.locator(".rail-top").getByRole("button", { name: "New", exact: true }).click();
  const plus = page.getByRole("menu", { name: "New" });
  await expect(plus.getByRole("menuitem", { name: "New bot" })).toBeVisible();
  await expect(plus.getByRole("menuitem", { name: none })).toHaveCount(0);
  await noEmptyRule(plus);
});
