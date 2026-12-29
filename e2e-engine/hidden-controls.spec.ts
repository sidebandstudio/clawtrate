// What only a gateway answers is not drawn on the engine: a task's Work pane has no Computer tab,
// and the rail's connection menu says nothing of OpenClaw. A bot is copied, exported and imported
// from the same four places as on a gateway.

import { expect, test, type Locator } from "@playwright/test";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

test("a task on the engine has no Computer tab and no gateway menu item", async ({ page }) => {
  await seedBot(URL, "Iris");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Iris(,|$)/ })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();

  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await expect(pane).toBeVisible();
  const tabs = pane.getByRole("tablist", { name: "Work" });
  await expect(tabs.getByRole("tab")).toHaveText(["Library", "Details"]);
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
    .getByRole("button", { name: /^Wren(,|$)/ })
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

test("#7026: cells copied with a picture of them paste as text, and a copied file is added without its name", async ({
  page,
}) => {
  await seedBot(URL, "Spikenard");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Spikenard(,|$)/ })
    .click();
  const field = page.getByTestId("composer-input");
  await field.fill("Totals: ");
  // A made clipboard has no paste of the browser's own: its text goes in where the box leaves it to.
  const paste = (text: string, name: string, type: string) =>
    field.evaluate(
      (input, { text, name, type }) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        clipboardData.items.add(new File(["held"], name, { type }));
        const event = new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        });
        if (input.dispatchEvent(event)) document.execCommand("insertText", false, text);
      },
      { text, name, type },
    );
  const attached = page.locator(".composer .attachments .chip");
  // A spreadsheet's cells: their text, and the picture the browser calls "image.png".
  await paste("Beds\t12\nPots\t30", "image.png", "image/png");
  await expect(field).toHaveValue("Totals: Beds\t12\nPots\t30");
  // A file copied in Finder, its name beside it. Its chip is the only one: the picture never came.
  await paste("harvest.csv", "harvest.csv", "text/csv");
  await expect(attached).toHaveText([/harvest\.csv/]);
  await expect(field).toHaveValue("Totals: Beds\t12\nPots\t30");
});

test("a message on the engine takes the engine's file limits: a 7 MB picture, and no 11th file", async ({
  page,
}) => {
  await seedBot(URL, "Moss");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Moss(,|$)/ })
    .click();
  const field = page.getByTestId("composer-input");
  await expect(field).toBeVisible();
  const attached = page.locator(".composer .attachments");
  // A 7 MB picture, past the gateway's 6 MB, is taken and held.
  await field.evaluate((input) => {
    const bytes = new Uint8Array(7 * 1024 * 1024);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const data = new DataTransfer();
    data.items.add(new File([bytes], "garden.png", { type: "image/png" }));
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
  });
  await expect(attached.locator(".chip")).toHaveCount(1);
  await expect(attached.locator("[aria-busy]")).toHaveCount(0);
  await expect(attached.locator('[data-tone="danger"]')).toHaveCount(0);
  await expect(page.locator(".attachments-note")).toHaveCount(0);
  // Ten files in all are a message's most: the eleventh is refused as it is added.
  const add = (count: number) =>
    field.evaluate((input, count) => {
      const data = new DataTransfer();
      for (let n = 1; n <= count; n += 1)
        data.items.add(new File(["n"], `note-${n}.txt`, { type: "text/plain" }));
      input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }, count);
  await add(9);
  await expect(attached.locator(".chip")).toHaveCount(10);
  await expect(page.locator(".attachments-note")).toHaveCount(0);
  await add(1);
  await expect(attached.locator(".chip")).toHaveCount(10);
  await expect(page.locator(".attachments-note[role=alert]")).toHaveText(
    "No files added. This message is full.",
  );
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

test("a bot on the engine is copied, exported and imported from its four places", async ({
  page,
}) => {
  await seedBot(URL, "Juno");
  await page.goto(URL);
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^Juno(,|$)/ });
  await row.click();
  await expect(page.getByTestId("transcript")).toBeVisible();
  const item = (menu: Locator, name: string) => menu.getByRole("menuitem", { name, exact: true });

  // The bot's menu in the rail.
  await row.click({ button: "right" });
  const botMenu = page.getByRole("menu", { name: "Juno" });
  for (const name of ["Duplicate…", "Export…"]) await expect(item(botMenu, name)).toBeVisible();
  await noEmptyRule(botMenu);
  await page.keyboard.press("Escape");

  // The bot's Settings tab, under Manage.
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  const settings = pane.getByTestId("bot-settings");
  await expect(settings.getByRole("heading", { name: "Manage" })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Delete bot…" })).toBeVisible();
  for (const name of ["Duplicate…", "Export…"])
    await expect(settings.getByRole("button", { name, exact: true })).toBeVisible();

  // The connection menu.
  await page.locator(".rail-footer .gateway-pill").click();
  const connection = page.getByRole("menu", { name: "Computer and settings" });
  await expect(item(connection, "Import a bot file…")).toBeVisible();
  await noEmptyRule(connection);
  await page.keyboard.press("Escape");

  // The bots' "+" adds a bot at once: it opens no menu.
  await expect(page.getByTestId("plus")).toHaveAccessibleName("Add a bot");
  await expect(page.getByTestId("plus")).toHaveAttribute("aria-haspopup", "dialog");

  // Duplicate… asks only for the name, and the copy opens.
  await row.click({ button: "right" });
  await item(botMenu, "Duplicate…").click();
  const dialog = page.getByTestId("duplicate-bot");
  await expect(dialog.getByTestId("copy-name")).toHaveValue("Juno copy");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await expect(dialog.getByTestId("copy-job")).toHaveCount(0);
  await dialog.getByTestId("copy-send").click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByTestId("bot-list").getByRole("button", { name: /^Juno copy(,|$)/ }),
  ).toHaveAttribute("aria-current", "true");
});
