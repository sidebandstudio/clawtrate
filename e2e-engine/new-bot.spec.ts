// A person's first bot on the engine, made through New bot as it is: the engine's own accounts,
// each in its own words, one of them chosen, then a message and the scripted reply; then a second
// bot through New bot's Runs on step, whose one model reads as words. Each bot is checked in the
// engine's own record, since both agents share the scripted adapter and their replies are alike:
// the engine holds its record alone while it runs, so it is read once the host has stopped.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { stopChild } from "../e2e/global-setup.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

const ROOT = join(import.meta.dirname, "..");
// The web host doesn't tell its engine which computer it runs on.
const CODEX = "Your ChatGPT plan, Through Codex on this computer";
const CLAUDE = "Your Claude plan, Through Claude Code on this computer";
const OPENCODE = "OpenCode, Through OpenCode on this computer";
const KIRO = "Kiro, Through Kiro on this computer";

/** The ready bots the run's engine kept; null while the engine still holds its record. */
function botsInRecord(run: string) {
  const path = join(devRunDir(ROOT, `e2e-${run}-engine`), "engine", "record.sqlite");
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db
      .prepare("SELECT name, agent, subscription FROM bots WHERE status = 'ready' ORDER BY name")
      .all()
      .map((row) => ({ ...row }));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

test("New bot makes a bot on an account the engine lists, in its words, and the bot answers", async ({
  page,
}) => {
  // An engine of its own, so no other check's bots are there and New bot is the first one's.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await page.goto(host.url);
    // ⌘N is the shell's once it can write, as the rail's New button is: pressed before, it's lost.
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
    const accounts = dialog.getByRole("radiogroup", { name: "Subscription" });
    for (const name of [CODEX, CLAUDE, OPENCODE, KIRO])
      await expect(accounts.getByRole("radio", { name, exact: true })).toBeVisible();
    await expect(accounts.getByRole("radio")).toHaveCount(4);
    await expect(dialog.getByText("Let the gateway choose")).toHaveCount(0);
    await accounts.getByRole("radio", { name: CLAUDE }).click();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Ada");
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);

    const field = page.getByTestId("composer-input");
    await field.fill("Say hello");
    await field.press("Enter");
    await expect(
      page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
    ).toHaveCount(1);

    // A second bot, through New bot's own Runs on step.
    await page.keyboard.press("ControlOrMeta+n");
    await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Bea");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Helps.");
    await dialog.getByRole("button", { name: "Next" }).click();
    const choices = dialog.getByRole("radiogroup", { name: "Subscriptions" });
    for (const name of [CODEX, CLAUDE, OPENCODE, KIRO])
      await expect(choices.getByRole("radio", { name, exact: true })).toBeVisible();
    await expect(choices.getByRole("radio")).toHaveCount(4);
    await choices.getByRole("radio", { name: CODEX }).click();
    await expect(dialog.getByTestId("model-plain")).toHaveText("Codex's default");
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);

    await stopChild(host.child);
    await expect
      .poll(() => botsInRecord(record.run))
      .toEqual([
        { name: "Ada", agent: "claude", subscription: "claude" },
        { name: "Bea", agent: "codex", subscription: "codex" },
      ]);
  } finally {
    cleanUpEngine(record);
  }
});
