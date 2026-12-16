// Delete bot… on the engine (docs/parity.md F-050, F-276): a bot deleted from its settings with its
// folder kept, which the engine moves under `bots/.removed`, one deleted with its folder, which
// goes for good (the web host's engine has no Trash), and one deleted while its task is running,
// whose turn is stopped first. Each is read back from the engine's bots root, and from a fresh page.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { botsRoot, keptBot, removedFolders } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";
import { openViewer } from "./viewer.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

/** What the dialog says deleting stops, on the engine. */
const STOPS =
  "Clawtrate will cancel this bot's queued work and ask it to stop any work in progress. Other bots can keep working.";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

async function openBot(page: Page, name: string): Promise<void> {
  await page.goto(URL);
  await botRow(page, name).click();
  await expect(botRow(page, name)).toHaveAttribute("aria-current", "true");
}

/** The bot's Delete bot… dialog, from its settings. */
async function openDelete(page: Page, name: string) {
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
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
  // The command types the page sends its host, tapped before it opens.
  const sent: string[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { command?: { type: string } };
      if (request.command) sent.push(request.command.type);
      server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  await openBot(page, "Fig");
  const dialog = await openDelete(page, "Fig");
  // Before the name is typed: what deleting stops is said, and read with the alert, and nothing
  // is sent. The bot is still in the engine's state and its folder.
  await expect(dialog.getByTestId("delete-stops")).toBeVisible();
  await expect(dialog.getByTestId("delete-stops")).toHaveText(STOPS);
  await expect(dialog).toHaveRole("alertdialog");
  await expect(dialog).toHaveAttribute("aria-describedby", /\bb-delete-stops\b/);
  await expect(dialog).toHaveAccessibleDescription(new RegExp(STOPS.replace(/[.?()]/g, "\\$&")));
  const viewer = await openViewer(URL);
  try {
    expect(viewer.state().bots.some((bot) => bot.id === botId)).toBe(true);
  } finally {
    viewer.close();
  }
  expect(keptBot(botId)?.name).toBe("Fig");
  expect(sent).not.toContain("deleteBot");
  expect(sent).not.toContain("finishBotDelete");
  const box = dialog.getByRole("checkbox", { name: "Also remove this bot's folder" });
  await expect(box).not.toBeChecked();
  const remove = dialog.getByRole("button", { name: "Delete Fig" });
  // Typed exactly, or nothing is offered.
  await dialog.getByTestId("delete-type").fill("fig");
  await expect(remove).toBeDisabled();
  await dialog.getByTestId("delete-type").fill("Fig");
  await remove.click();
  await expect(dialog.getByRole("heading", { name: "Fig was deleted" })).toBeVisible();
  expect(sent.filter((type) => type === "deleteBot")).toHaveLength(1);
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
  await dialog.getByRole("checkbox", { name: "Also remove this bot's folder" }).check();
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

test("F-050: deleting a bot whose task is running stops its turn, then deletes the bot", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Hazel");
  await openBot(page, "Hazel");
  const field = page.getByTestId("composer-input");
  await field.fill("Please wait");
  await field.press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("Working on it.", { exact: true }),
  ).toBeVisible();
  const viewer = await openViewer(URL);
  try {
    const key = viewer.state().tasksByBot[botId]!.find((task) => task.status === "running")!.key;
    const dialog = await openDelete(page, "Hazel");
    await dialog.getByTestId("delete-type").fill("Hazel");
    await dialog.getByRole("button", { name: "Delete Hazel" }).click();
    await expect(dialog.getByRole("heading", { name: "Hazel was deleted" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).last().click();
    expect(removedFolders(botId)).toHaveLength(1);
    await goneFromRail(page, "Hazel");
    // The task stays with the kept folder: the engine recorded its turn stopped.
    await viewer.call({ type: "openSession", key });
    await expect
      .poll(() => viewer.state().transcripts[key]?.runs.map((run) => run.state))
      .toEqual(["stopped"]);
  } finally {
    viewer.close();
  }
});
