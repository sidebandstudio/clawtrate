// A bot's instructions in its settings, on the engine (bots.md section 25): AGENTS.md ("How it
// works") written and read back as the bot's own file, and SOUL.md ("Personality") changed from
// another window while its field is open, shown and not overwritten until the person saves theirs
// over it. The engine keeps no guide section of Clawtrate's in the file: what is saved is the file.

import { expect, test, type Page } from "@playwright/test";
import { botFile } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

/** The bot's Instructions page, in its Work pane's Settings tab. */
async function openInstructions(page: Page, name: string) {
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await page.locator("[data-bs='instructions']").click();
  const instructions = page.getByTestId("instructions-page");
  await expect(instructions.getByTestId("instructions-SOUL.md")).toBeVisible();
  return instructions;
}

test("F-040: AGENTS.md is changed and read back as the bot's own file", async ({ page }) => {
  const botId = await seedBot(URL, "Damson");
  const instructions = await openInstructions(page, "Damson");
  const agents = instructions.getByRole("textbox", { name: "How it works" });
  await expect(agents).toHaveValue("");
  const text = "# How Damson works\n\nAnswer in two sentences at most.\n";
  await agents.fill(text);
  await instructions.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    instructions.getByTestId("instructions-AGENTS.md").getByRole("status"),
  ).toContainText("How it works: saved");
  expect(botFile(botId, "AGENTS.md")).toBe(text);
  // A fresh page reads the file back from the engine.
  const again = await openInstructions(page, "Damson");
  await expect(again.getByRole("textbox", { name: "How it works" })).toHaveValue(text);
});

test("F-040: SOUL.md changed elsewhere while its field is open is shown, not overwritten, until the person saves theirs over it", async ({
  page,
  browser,
}) => {
  const botId = await seedBot(URL, "Ebony");
  const instructions = await openInstructions(page, "Ebony");
  const soul = instructions.getByRole("textbox", { name: "Personality" });
  await expect(soul).toHaveValue("Looks after the garden.\n");
  await soul.fill("Brisk and exact.\n");

  // Another window saves its own Personality first.
  const other = await browser.newPage();
  try {
    const there = await openInstructions(other, "Ebony");
    await there.getByRole("textbox", { name: "Personality" }).fill("Changed elsewhere.\n");
    await there.getByRole("button", { name: "Save", exact: true }).click();
    await expect(there.getByTestId("instructions-SOUL.md").getByRole("status")).toContainText(
      "Personality: saved",
    );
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
  await expect(instructions.getByTestId("instructions-SOUL.md").getByRole("status")).toContainText(
    "Personality: saved",
  );
  expect(botFile(botId, "SOUL.md")).toBe("Brisk and exact.\n");
});

test("F-040: instructions over the save limit say so in plain words with no byte count, keep what was typed, and save once shortened", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Plantain");
  const instructions = await openInstructions(page, "Plantain");
  const agents = instructions.getByRole("textbox", { name: "How it works" });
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
  await expect(
    instructions.getByTestId("instructions-AGENTS.md").getByRole("status"),
  ).toContainText("How it works: saved");
  expect(botFile(botId, "AGENTS.md")).toBe("Keep replies concise.\n");
});
