// New bot's "Create and set up" on the engine: the new bot's main conversation opens with the ask
// to set itself up, one sentence that doesn't repeat the job (the bot has it as its instructions),
// and the scripted agent answers it.

import { expect, test } from "@playwright/test";
import { MADE_SETUP_ASK, notAskedWords } from "../packages/ui/src/bots/setup-ask.ts";
import { stopChild } from "../e2e/global-setup.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { seedBot } from "./seed.ts";

const CODEX = "Your ChatGPT plan, Through Codex on this computer";
const JOB = "Keeps my reading list.";

test("Create and set up asks the new bot, in its main conversation, and the bot answers", async ({
  page,
}) => {
  // An engine of its own with one bot, so New bot is the regular one, with its job and Account.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await seedBot(host.url, "Ada");
    await page.goto(host.url);
    // ⌘N is the shell's once it can write; the rail listing the bot says it has read the engine.
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Ada(,|$)/ }),
    ).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Bea");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog
      .getByRole("radiogroup", { name: "Subscriptions" })
      .getByRole("radio", { name: CODEX })
      .click();
    await dialog.getByRole("button", { name: "Create and set up" }).click();
    await expect(dialog).toHaveCount(0);

    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText(MADE_SETUP_ASK, { exact: true })).toHaveCount(1);
    await expect(transcript.getByText(JOB)).toHaveCount(0);
    await expect(transcript.getByText("Hello from the scripted bot.", { exact: true })).toHaveCount(
      1,
    );
    await expect(page.getByText(notAskedWords("Bea"))).toHaveCount(0);
    await stopChild(host.child);
  } finally {
    cleanUpEngine(record);
  }
});
