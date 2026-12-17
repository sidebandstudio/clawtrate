// A bot's instructions in the Work pane's Instructions tab, on the engine (bots.md section 25):
// SOUL.md (Personality) changed from another window while its field is open, shown and not
// overwritten until the person saves theirs over it, and AGENTS.md over the save limit, kept and
// saved once shortened. The engine keeps no guide section of Clawtrate's in the file: what is
// saved is the file. AGENTS.md written and read back is in library-instructions.spec.ts.

import { expect, test, type Page } from "@playwright/test";
import { botFile } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

/** The bot's Instructions tab, in its Work pane. */
async function openInstructions(page: Page, name: string) {
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: /^Instructions/ }).click();
  const instructions = pane.getByRole("tabpanel", { name: /^Instructions/ });
  await expect(instructions.getByTestId("instructions-AGENTS.md")).toBeVisible();
  return instructions;
}

/** The tab's Personality: SOUL.md in its own sheet. */
async function openPersonality(page: Page, name: string) {
  const instructions = await openInstructions(page, name);
  await instructions.getByRole("button", { name: /^Personality/ }).click();
  await expect(instructions.getByTestId("instructions-SOUL.md")).toBeVisible();
  return instructions;
}

test("F-040: SOUL.md changed elsewhere while its field is open is shown, not overwritten, until the person saves theirs over it", async ({
  page,
  browser,
}) => {
  const botId = await seedBot(URL, "Ebony");
  const instructions = await openPersonality(page, "Ebony");
  const soul = instructions.getByRole("textbox", { name: "Edit SOUL.md" });
  const status = instructions.getByTestId("instructions-SOUL.md").getByRole("status");
  await expect(soul).toHaveValue("Looks after the garden.\n");
  await soul.fill("Brisk and exact.\n");

  // Another window saves its own Personality first.
  const other = await browser.newPage();
  try {
    const there = await openPersonality(other, "Ebony");
    await there.getByRole("textbox", { name: "Edit SOUL.md" }).fill("Changed elsewhere.\n");
    await there.getByRole("button", { name: "Save", exact: true }).click();
    await expect(there.getByTestId("instructions-SOUL.md").getByRole("status")).toHaveText("Saved");
  } finally {
    await other.close();
  }
  expect(botFile(botId, "SOUL.md")).toBe("Changed elsewhere.\n");

  await instructions.getByRole("button", { name: "Save", exact: true }).click();
  const note = instructions.getByTestId("instructions-changed-SOUL.md");
  await expect(note).toContainText("Changed elsewhere.");
  expect(botFile(botId, "SOUL.md")).toBe("Changed elsewhere.\n");
  await expect(soul).toHaveValue("Brisk and exact.\n");
  await note.getByRole("button", { name: "Save mine over it" }).click();
  await expect(status).toHaveText("Saved");
  expect(botFile(botId, "SOUL.md")).toBe("Brisk and exact.\n");
});

test("F-040: instructions over the save limit say so in plain words with no byte count, keep what was typed, and save once shortened", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Plantain");
  const instructions = await openInstructions(page, "Plantain");
  const agents = instructions.getByRole("textbox", { name: "Edit AGENTS.md" });
  const save = instructions.getByRole("button", { name: "Save", exact: true });
  const oversized = "a".repeat(80_000);
  await agents.fill(oversized);
  const alert = instructions.getByTestId("instructions-AGENTS.md").getByRole("alert");
  await expect(alert).toHaveText(
    "These instructions are too long to save. Shorten them by about a fifth.",
  );
  await expect(alert).not.toContainText(/\d|bytes|Shorten the message/i);
  await expect(save).toBeDisabled();
  await expect(agents).toHaveValue(oversized);

  await agents.fill("Keep replies concise.\n");
  await expect(alert).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(instructions.getByTestId("instructions-AGENTS.md").getByRole("status")).toHaveText(
    "Saved",
  );
  expect(botFile(botId, "AGENTS.md")).toBe("Keep replies concise.\n");
});
