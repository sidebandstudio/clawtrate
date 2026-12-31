// Make routine on a message the person sent (#5961), on the engine with the scripted agent: from the
// message's More menu to the open form, with the words and the file it carried, on the chat's bot.
// Cancel leaves the message box and the routines as they were; Create makes one, with that file.
import { expect, test, type Page } from "@playwright/test";
import type { BotRoutines, Routine } from "../packages/core/src/index.ts";
import { attachFiles, openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const url = ownEngine();
const ASK = "Count the rows of the sheet and tell me the total.";
const DRAFT = "And the shed too";
const HELLO = "Hello from the scripted bot.";

async function makeRoutine(page: Page) {
  const message = page.getByTestId("transcript").getByTestId("message").filter({ hasText: ASK });
  await message.hover();
  await message.getByTestId("message-actions").getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Make routine" }).click();
}

test("#5961: a message with a file opens the routine form with its words, its file and its bot, and only Create makes the routine", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Linden");
  await seedTask(url(), botId, "Beds");
  const kept = async () =>
    (await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }))).routines;
  await openTask(page, url(), "Linden", "Beds");
  await attachFiles(page, [
    { name: "beds.csv", mimeType: "text/csv", buffer: Buffer.from("north,12\nsouth,9\n") },
  ]);
  const field = page.getByTestId("composer-input");
  await field.fill(ASK);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await field.press("Enter");
  await expect(page.getByTestId("transcript").getByText(HELLO, { exact: true })).toBeVisible();
  await field.fill(DRAFT);

  await makeRoutine(page);
  const form = page.getByTestId("routine-editor");
  await expect(form.getByLabel("Instruction")).toHaveValue(ASK);
  await expect(form.getByLabel("Name")).toHaveValue("");
  await expect(form.getByLabel("Bot")).toHaveAccessibleName(/Linden/u);
  await expect(form.getByTestId("files")).toContainText("Uses beds.csv");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);
  await expect(field).toHaveValue(DRAFT);
  expect(await kept()).toEqual([]);

  await makeRoutine(page);
  await form.getByLabel("Name").fill("Bed count");
  await form.getByRole("button", { name: "Create routine" }).click();
  await expect(form).toHaveCount(0);
  const [made, ...more] = await kept();
  expect(more).toEqual([]);
  expect(
    await seedCommand<Routine | null>(url(), () => ({ type: "readRoutine", id: made!.id })),
  ).toMatchObject({
    ...{ botId, name: "Bed count", text: ASK, enabled: true, lastRunAt: null },
    files: [{ name: "beds.csv", size: 17 }],
  });
});
