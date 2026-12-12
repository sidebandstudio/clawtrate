// Delete bot… on the engine (docs/parity.md F-050, F-276): a bot deleted from its settings with its
// folder kept, which the engine moves under `bots/.removed`, and one deleted with its folder, which
// goes for good (the web host's engine has no Trash). Each is read back from the engine's bots
// root, and from a fresh page.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { botsRoot, removedFolders } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });

async function openBot(page: Page, name: string): Promise<void> {
  await page.goto(URL);
  await botRow(page, name).click();
  await expect(botRow(page, name)).toHaveAttribute("aria-current", "true");
}

/** The bot's Delete bot… dialog, from its settings. */
async function openDelete(page: Page, name: string) {
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Delete bot…" }).click();
  const dialog = page.getByTestId("delete-bot");
  await expect(dialog.getByRole("heading", { name: `Delete ${name}?` })).toBeVisible();
  await expect(dialog.getByTestId("delete-goes")).toContainText(
    `${name}, with its settings and its place in your sidebar`,
  );
  return dialog;
}

/** Gone from the rail, and from a fresh page's. */
async function goneFromRail(page: Page, name: string) {
  await expect(botRow(page, name)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("bot-list")).toBeVisible();
  await expect(botRow(page, name)).toHaveCount(0);
}

test("F-050 F-276: deleting with the folder kept takes the bot off the engine and keeps its folder", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Fig");
  await openBot(page, "Fig");
  const dialog = await openDelete(page, "Fig");
  const box = dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" });
  await expect(box).not.toBeChecked();
  const remove = dialog.getByRole("button", { name: "Delete Fig" });
  // Typed exactly, or nothing is offered.
  await dialog.getByTestId("delete-type").fill("fig");
  await expect(remove).toBeDisabled();
  await dialog.getByTestId("delete-type").fill("Fig");
  await remove.click();
  await expect(dialog.getByRole("heading", { name: "Fig was deleted" })).toBeVisible();
  await expect(dialog.getByTestId("delete-result")).toContainText("Fig is no longer on");
  await expect(dialog.getByTestId("delete-result")).toContainText("to keep its folders.");
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).toHaveCount(0);
  expect(existsSync(join(botsRoot(), botId))).toBe(false);
  expect(removedFolders(botId)).toHaveLength(1);
  await goneFromRail(page, "Fig");
});

test("F-276: deleting with the folder ticked removes the bot's folder too", async ({ page }) => {
  const botId = await seedBot(URL, "Gorse");
  await openBot(page, "Gorse");
  const dialog = await openDelete(page, "Gorse");
  await dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" }).check();
  await dialog.getByTestId("delete-type").fill("Gorse");
  await dialog.getByRole("button", { name: "Delete Gorse" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Gorse is deleted, with its folder" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).last().click();
  expect(existsSync(join(botsRoot(), botId))).toBe(false);
  expect(removedFolders(botId)).toEqual([]);
  await goneFromRail(page, "Gorse");
});
