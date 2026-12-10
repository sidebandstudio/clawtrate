// Bringing bots over on the engine, from a made-up OpenClaw home in a temporary folder: the first
// run says what it found, the sheet brings both bots over, and both are in the rail, the first one's
// main chat ending in the line where it was brought over. An engine of its own, which looks only in
// that home.

import { expect, test } from "@playwright/test";
import { makeHome } from "../packages/import/test/make-home.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

test("brings a home's two bots over, and the main chat ends in its line", async ({ page }) => {
  const made = makeHome();
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!, {
      CLAWTRATE_IMPORT_HOME: made.root,
      CLAWTRATE_IMPORT_STATE_DIR: made.dir,
    });
    await page.goto(host.url);
    const first = page.getByTestId("first-run");
    const found = first.getByTestId("bring-found");
    await expect(found).toContainText("Found 2 in OpenClaw");
    await found.getByRole("button", { name: "Bring them over" }).click();

    const sheet = page.getByTestId("bring-bots-over");
    await expect(sheet.getByTestId("bring-source")).toContainText("2 bots on this computer");
    await sheet.getByRole("button", { name: "Bring over" }).click();
    await expect(sheet.getByRole("heading", { name: "From OpenClaw" })).toBeVisible();
    await expect(sheet.getByTestId("bring-bot")).toHaveText([/^Pebble/, /^Scout/]);
    await sheet.getByRole("button", { name: "Bring 2 bots over" }).click();
    await expect(sheet.getByRole("heading", { name: "2 bots are here" })).toBeVisible();
    await expect(sheet.getByTestId("bring-here")).toHaveText([/^Pebble.*Open$/, /^Scout.*Open$/]);
    await sheet.getByTestId("bring-here").first().getByRole("button", { name: "Open" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(first).toHaveCount(0);

    const rail = page.getByTestId("bot-list");
    await expect(rail.getByRole("button", { name: /^Pebble\b/ })).toBeVisible();
    await expect(rail.getByRole("button", { name: /^Scout\b/ })).toBeVisible();
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("Standup at ten.")).toBeVisible();
    const line = transcript.getByTestId("fresh-start");
    await expect(line).toContainText("Brought over from OpenClaw on");
    await expect(line).toContainText("Pebble starts fresh from here, with its memory.");
  } finally {
    cleanUpEngine(record);
  }
});
