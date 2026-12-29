import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";

test("#7905: after a restart Welcome names the program the first bot form kept", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const url = await engine.openAsOwner(page);
    const welcome = page.getByTestId("first-run");
    const start = welcome.getByRole("button", { name: "Set up your first bot" });
    const form = page.getByTestId("new-bot");
    await expect(welcome).toContainText("Your first bot runs on Codex");
    await start.click();
    await form.getByRole("textbox", { name: "Name" }).fill("Wren");
    await form.getByRole("textbox", { name: "First request" }).fill("Count the trays.");
    const choice = form.getByRole("radio", { name: /^Claude Code/ });
    await choice.click();
    await page.goto(url);
    await expect(welcome).toContainText("Your first bot runs on Claude Code");
    await start.click();
    await expect(choice).toBeChecked();
    await expect(form.getByRole("textbox", { name: "First request" })).toHaveValue(
      "Count the trays.",
    );
    await form.getByTestId("create").click();
    await expect
      .poll(() => engine.turns.map(({ agent, text }) => ({ agent, text })))
      .toEqual([{ agent: "claude", text: "Count the trays." }]);
  } finally {
    await engine.remove();
  }
});
