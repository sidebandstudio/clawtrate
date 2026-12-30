import { expect, test } from "@playwright/test";
import type { BridgeClientMessage } from "../packages/core/src/index.ts";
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

test("#7905: Welcome follows a change of program in another window before setup opens", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  const other = await page.context().newPage();
  try {
    const url = await engine.openAsOwner(page);
    const welcome = page.getByTestId("first-run");
    const start = welcome.getByRole("button", { name: "Set up your first bot" });
    const form = page.getByTestId("new-bot");
    await start.click();
    await form.getByRole("textbox", { name: "Name" }).fill("Wren");
    await form.getByRole("radio", { name: /^Claude Code/ }).click();
    await page.goto(url);
    await expect(welcome).toContainText("Your first bot runs on Claude Code");
    await other.goto(url);
    await other
      .getByTestId("first-run")
      .getByRole("button", { name: "Set up your first bot" })
      .click();
    const second = other.getByTestId("new-bot");
    await expect(second.getByRole("radio", { name: /^Claude Code/ })).toBeChecked();
    await second.getByRole("radio", { name: /^Codex/ }).click();
    await expect(welcome).toContainText("Your first bot runs on Codex");
    await start.click();
    await expect(form.getByRole("radio", { name: /^Codex/ })).toBeChecked();
    await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("Wren");
  } finally {
    await other.close();
    await engine.remove();
  }
});

test("#7905: Welcome follows the form returned when the engine refuses an interrupted Create", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  let dropped = false;
  let resume: (() => void) | undefined;
  try {
    // Create never reaches the engine. Hold the check for that Create until Welcome is visible.
    await page.routeWebSocket(/\/bridge(\?|$)/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const { command } = JSON.parse(String(message)) as BridgeClientMessage;
        if (command.type !== "createBot") return server.send(message);
        if (command.name === "Wren") dropped = true;
        else resume = () => server.send(message);
      });
    });
    const url = await engine.openAsOwner(page);
    const welcome = page.getByTestId("first-run");
    const start = welcome.getByRole("button", { name: "Set up your first bot" });
    const form = page.getByTestId("new-bot");
    await start.click();
    await form.getByRole("textbox", { name: "Name" }).fill("Wren");
    await form.getByRole("radio", { name: /^Claude Code/ }).click();
    await form.getByTestId("create").click();
    await expect.poll(() => dropped).toBe(true);
    await page.goto(url);
    await expect.poll(() => !!resume).toBe(true);
    await expect(welcome).toContainText("Your first bot runs on Codex");
    resume!();
    await expect(welcome).toContainText("Your first bot runs on Claude Code");
    await start.click();
    await expect(form.getByRole("radio", { name: /^Claude Code/ })).toBeChecked();
    await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("Wren");
  } finally {
    await engine.remove();
  }
});
