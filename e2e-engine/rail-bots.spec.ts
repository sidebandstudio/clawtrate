// The rail's own arrangement of bots on the engine: a pin and a hidden bot are this device's,
// kept under the engine's own identity; and a hidden bot keeps working, its run shown in the
// Hidden bots section and then its reply, while it stays hidden. The run is started from another
// window, whose rail is its own, as a run started anywhere but this page.

import { expect, test, type Page } from "@playwright/test";
import { stopChild } from "../e2e/global-setup.ts";
import { engineIdInRecord } from "./bot-folder.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { seedBot, seedTask } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });

async function send(page: Page, text: string): Promise<void> {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

test("F-013 F-027 F-266: this device keeps its pins and hidden bots under the engine's own identity", async ({
  page,
}) => {
  // An engine of its own, whose record is read once its host has stopped: the id the arrangement
  // is kept under is checked against the engine's own, not the one the screens were given.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    const botId = await seedBot(host.url, "Willow");
    await page.goto(host.url);
    await botRow(page, "Willow").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin" }).click();
    const pin = page.locator(`.pin-grid .pin[data-bot="${botId}"]`);
    await expect(pin).toBeVisible();
    const keys = await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.startsWith("clawtrate.roster")),
    );
    expect(keys).toHaveLength(1);
    const kept = () => page.evaluate((key) => localStorage.getItem(key), keys[0]!);
    expect(JSON.parse((await kept())!).pinned).toEqual([botId]);
    // Kept through a reload, then taken away.
    await page.reload();
    await expect(pin).toBeVisible();
    await pin.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unpin" }).click();
    await expect(page.locator(".pin-grid")).toHaveCount(0);
    // A hidden bot is kept in the same place.
    await botRow(page, "Willow").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide from sidebar" }).click();
    await expect(page.getByRole("button", { name: /^Hidden bots/ })).toBeVisible();
    await expect
      .poll(async () => JSON.parse((await kept())!))
      .toMatchObject({ pinned: [], hidden: [botId] });

    await stopChild(host.child);
    expect(keys).toEqual([`clawtrate.roster:gateway:${engineIdInRecord(record.run)}`]);
  } finally {
    cleanUpEngine(record);
  }
});

test("F-027: a hidden bot keeps working: a run shows in the Hidden bots section, then its reply", async ({
  page,
  browser,
}) => {
  const botId = await seedBot(URL, "Tansy");
  const key = await seedTask(URL, botId, "While hidden");
  await page.goto(URL);
  await botRow(page, "Tansy").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide from sidebar" }).click();
  await page.getByRole("button", { name: /^Hidden bots/ }).click();
  const hidden = page.getByRole("list", { name: "Hidden bots" });
  await hidden.getByRole("button", { name: /^Tansy\b/ }).click();
  // Its tasks show under the bot list, as any open bot's.
  const task = page.getByRole("list", { name: "Tansy's tasks" }).locator(`[data-key="${key}"]`);
  await expect(task).toHaveAttribute("data-status", "idle");

  // Another window runs the task: its rail shows Tansy, which this device hid.
  const other = await browser.newPage();
  try {
    await other.goto(URL);
    await botRow(other, "Tansy").click();
    await other
      .getByRole("list", { name: "Tansy's tasks" })
      .getByTestId("task")
      .filter({ hasText: "While hidden" })
      .click();
    // Open once its row is the current one and the header's button names the bot and the task. A
    // loaded empty task draws its empty state, not its title as a heading, so no heading is waited on.
    await expect(
      other
        .getByRole("list", { name: "Tansy's tasks" })
        .locator('[data-testid="task"][aria-current="true"]'),
    ).toHaveText(/While hidden/);
    await expect(
      other.getByRole("button", { name: "Tansy, While hidden. Show details." }),
    ).toBeVisible();
    await send(other, "Please wait");
    await expect(task).toHaveAttribute("data-status", "running");
    await other.getByRole("button", { name: "Stop Tansy" }).click();
    // Stop goes as soon as it is pressed; the turn has ended once it no longer says Stopping and
    // the engine's task reads stopped.
    await expect(other.getByRole("button", { name: "Stop Tansy" })).toHaveCount(0);
    await expect(other.getByText("Stopping…", { exact: true })).toHaveCount(0);
    await expect(task).toHaveAttribute("data-status", "stopped");
    await send(other, "Say hello");
    await expect(task).toHaveAttribute("data-status", "done");
  } finally {
    await other.close();
  }
  await task.click();
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);
  // It stayed hidden throughout.
  await expect(page.locator(`.rail-roster > .bot-group > .bot[data-bot="${botId}"]`)).toHaveCount(
    0,
  );
  await expect(hidden.getByRole("button", { name: /^Tansy\b/ })).toHaveCount(1);
});
