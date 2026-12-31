// A bot opens an agent's own sign-in page with the engine's sign_in_agent, through the app: the
// person allows its card, its row waits for them, the line says it once they signed in, Stop closes
// the page, and an app on another computer can't open one. The engine (accounts-engine.ts) runs scripted agents; the
// sign-in is a stand-in that opens nothing, and nothing is signed in for real.

import { expect, test, type Page } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

const model = (id: string, name: string, isDefault = false): AgentModel => ({
  id,
  name,
  isDefault,
  efforts: [],
  fast: false,
});
const MODELS = {
  claude: [model("opus", "Opus", true)],
  codex: [model("gpt-a", "GPT A", true), model("gpt-b", "GPT B")],
};
const ASK = "Please sign in to Codex";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
const transcript = (page: Page) => page.getByTestId("transcript");
const said = (page: Page, words: string) =>
  transcript(page).locator('.msg[data-role="assistant"]').getByText(words, { exact: true });
async function send(page: Page, text: string) {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

test("#4127: a bot opens Codex's sign-in from its chat, waits for the person, and Stop closes it; another computer's app can't", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine(
    { claude: true, codex: false },
    { models: MODELS, signInHere: true },
  );
  const second = await browser.newPage();
  try {
    let calls = 0;
    engine.plays.push((text) =>
      text === ASK
        ? [
            {
              type: "tool",
              id: `sign-in-${++calls}`,
              tool: "sign_in_agent",
              input: { agent: "codex" },
              tell: true,
            },
          ]
        : undefined,
    );
    const url = await engine.openAsOwner(page);
    await command(url, ({ connection }) => ({
      type: "createBot",
      name: "Ostrel",
      avatar: null,
      account: null,
      provider: "claude",
      model: "default",
      effort: null,
      job: "Keeps the notes.",
      stamp: { gatewayId: connection.gatewayId, target: connection.target },
    }));
    await botRow(page, "Ostrel").click();
    const line = page.getByTestId("engine-line");
    const waiting = page.getByText("Waiting for you to sign in to Codex", { exact: true }).first();
    // The bot asks before changes: nothing opens until the person allows its card.
    const allow = async () => {
      const opened = engine.here.length;
      const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
      await expect(card).toContainText("Open Codex's sign-in page on the bot's computer");
      expect(engine.here).toHaveLength(opened);
      await card.getByRole("button", { name: "Allow", exact: true }).click();
    };

    // Asked from an app on another computer, paired by a code: refused, and nothing opens.
    await engine.openPaired(second);
    await botRow(second, "Ostrel").click();
    await send(second, ASK);
    const refused =
      "A bot can open a sign-in page only when the owner asks from the bot's computer.";
    for (const screen of [second, page]) {
      const reply = transcript(screen)
        .locator('.msg[data-role="assistant"]')
        .filter({ hasText: refused });
      await expect(reply.getByRole("button", { name: "Open agent setup" })).toBeVisible();
    }
    await transcript(second).getByRole("button", { name: "Open agent setup" }).click();
    await expect(second.getByTestId("first-run").locator('[data-agent="codex"]')).toBeVisible();
    expect(engine.here).toEqual([]);

    // Asked here: the page opens once and the bot waits. Stop ends the sign-in itself.
    await send(page, ASK);
    await allow();
    await expect(waiting).toBeVisible();
    await expect.poll(() => engine.here.length).toBe(1);
    expect(engine.here[0]!.args).toEqual(["login"]);
    await page.getByRole("button", { name: "Stop Ostrel" }).click();
    await expect.poll(() => engine.here[0]!.stopped).toBe(true);
    await expect(waiting).toHaveCount(0);
    await expect(line).toHaveCount(0);

    // Asked again, and the person signs in: the bot is told, and the chat has its line.
    await send(page, ASK);
    await allow();
    await expect(waiting).toBeVisible();
    await expect.poll(() => engine.here.length).toBe(2);
    await expect(line).toHaveCount(0);
    engine.here[1]!.finish("codex");
    await expect(said(page, "Codex is signed in.")).toBeVisible();
    await expect(line.getByRole("status")).toHaveText("Codex is signed in. 2 models available.");
    // Its run line shows only with Show commands on (#3888): the engine's line above says it.
    await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
    expect(engine.here).toHaveLength(2);
  } finally {
    await second.close();
    await engine.remove();
  }
});
