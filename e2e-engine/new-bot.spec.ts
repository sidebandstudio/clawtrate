// A person's first bot on the engine, made through New bot as it is: the engine's own accounts,
// one of them chosen, then a message and the scripted reply.

import { expect, test } from "@playwright/test";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";

test("New bot makes a bot on an account the engine lists, and the bot answers", async ({
  page,
}) => {
  // An engine of its own, so no other check's bots are there and New bot is the first one's.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await page.goto(host.url);
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
    await dialog.getByRole("combobox", { name: "Account" }).selectOption("codex:codex");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Ada");
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);

    const field = page.getByTestId("composer-input");
    await field.fill("Say hello");
    await field.press("Enter");
    await expect(
      page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
    ).toHaveCount(1);
  } finally {
    cleanUpEngine(record);
  }
});
