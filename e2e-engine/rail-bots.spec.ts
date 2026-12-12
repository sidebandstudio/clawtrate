// The rail's own arrangement of bots on the engine: a pin and a hidden bot are this device's,
// kept under the engine's own identity; and a hidden bot keeps working, its run shown in the
// Hidden bots section and then its reply, while it stays hidden. The run is started from another
// window, whose rail is its own, as a run started anywhere but this page.

import { expect, test, type Page } from "@playwright/test";
import { seedBot, seedConnection, seedTask } from "./seed.ts";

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
  const botId = await seedBot(URL, "Willow");
  const { gatewayId } = await seedConnection(URL, botId);
  await page.goto(URL);
  await botRow(page, "Willow").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin" }).click();
  const pin = page.locator(`.pin-grid .pin[data-bot="${botId}"]`);
  await expect(pin).toBeVisible();
  const keys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("clawtrate.roster")),
  );
  expect(keys).toEqual([`clawtrate.roster:gateway:${gatewayId}`]);
  const kept = await page.evaluate((key) => localStorage.getItem(key), keys[0]!);
  expect(JSON.parse(kept!).pinned).toEqual([botId]);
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
    .poll(async () =>
      JSON.parse((await page.evaluate((key) => localStorage.getItem(key), keys[0]!))!),
    )
    .toMatchObject({ pinned: [], hidden: [botId] });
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
  const task = hidden.locator(`[data-key="${key}"]`);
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
    await expect(other.getByRole("heading", { level: 1, name: "While hidden" })).toBeVisible();
    await send(other, "Please wait");
    await expect(task).toHaveAttribute("data-status", "running");
    await other.getByRole("button", { name: "Stop Tansy" }).click();
    await expect(other.getByRole("button", { name: "Stop Tansy" })).toHaveCount(0);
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
  await expect(page.locator(`.bot-list > .bot-group > .bot[data-bot="${botId}"]`)).toHaveCount(0);
  await expect(hidden.getByRole("button", { name: /^Tansy\b/ })).toHaveCount(1);
});
