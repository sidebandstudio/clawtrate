// A bot's name is one no other bot has: the engine's refusal of a taken name, in its own words, is
// said under the field the name was typed in, which keeps the name and focus; editing the name
// takes the sentence away. The rail's rename, New bot and Duplicate each.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const TAKEN = "Another bot is already called Larch.";
const CODEX = "Your ChatGPT plan, Through Codex on this computer.";

/** The refusal under `field`, tied to it; then an edit of the name clears it. */
async function refusedUnder(page: Page, field: Locator, typed: string) {
  await expect(page.getByRole("alert").filter({ hasText: TAKEN })).toHaveText(TAKEN);
  await expect(field).toHaveAccessibleDescription(TAKEN);
  await expect(field).toHaveValue(typed);
  await expect(field).toBeFocused();
  await page.screenshot({ path: `/Users/aldo/review-scratch/app-name-refusal-effort/${[...typed].map((c) => c.charCodeAt(0)).join("")}-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `/Users/aldo/review-scratch/app-name-refusal-effort/${[...typed].map((c) => c.charCodeAt(0)).join("")}-phone.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await field.focus();
  await field.press("End");
  await field.press("Backspace");
  await expect(page.getByText(TAKEN)).toHaveCount(0);
  await expect(field).toHaveAccessibleDescription("");
}

test("a taken name, in another case, is refused under the rail's rename, New bot's name and Duplicate's", async ({
  page,
}) => {
  await seedBot(URL, "Larch");
  await seedBot(URL, "Fennel");
  await page.goto(URL);
  const row = page.getByTestId("bot-list").getByRole("button", { name: /^Fennel\b/ });

  // The rail's rename.
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await row.locator(".bot-name").dblclick();
  const rename = page.getByRole("textbox", { name: "Rename Fennel" });
  await rename.fill("LARCH");
  await rename.press("Enter");
  await refusedUnder(page, rename, "LARCH");
  await rename.press("Escape");
  await expect(row).toBeVisible();

  // New bot: Create, on the Account step, comes back to the name.
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  const name = dialog.getByRole("textbox", { name: "Name" });
  await name.fill("larch");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Helps.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog
    .getByRole("radiogroup", { name: "Accounts" })
    .getByRole("radio", { name: CODEX })
    .click();
  await dialog.getByTestId("create").click();
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  await refusedUnder(page, name, "larch");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Duplicate.
  await row.click({ button: "right" });
  await page
    .getByRole("menu", { name: "Fennel" })
    .getByRole("menuitem", { name: "Duplicate…" })
    .click();
  const copy = page.getByTestId("duplicate-bot");
  const copyName = copy.getByTestId("copy-name");
  await copyName.fill("Larch");
  await copy.getByTestId("copy-send").click();
  await refusedUnder(page, copyName, "Larch");
  await expect(copy.getByTestId("copy-note")).toHaveCount(0);
});
