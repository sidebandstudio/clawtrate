// A named subscription is signed in on its own folder, through the app: from its page in Settings ›
// Subscriptions, and by a bot with the engine's sign_in_agent. The engine (accounts-engine.ts) runs
// scripted agents; a named folder is found signed out until the check signs it in, the sign-in is
// a stand-in that opens nothing, and nothing is signed in for real.

import { join } from "node:path";
import { realpathSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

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
const ASK = "Please sign in to Work";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
const transcript = (page: Page) => page.getByTestId("transcript");

/** An engine with a named Codex subscription, Work, found signed out, and a bot on screen. */
async function withWork(page: Page) {
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { models: MODELS, signInHere: true, namedSignedIn: false },
  );
  await engine.owner.command("subscription.add", { agent: "codex", name: "Work", home: null });
  const work = () => engine.owner.subscriptions()?.find((each) => each.name === "Work");
  await expect.poll(() => work()?.id).toBeDefined();
  const id = work()!.id;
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
  // The bot on screen first, as a person sees it: a chat the app opens by itself closes Settings.
  await expect(botRow(page, "Ostrel")).toBeVisible();
  const folder = join(realpathSync(engine.home), "subscriptions", id);
  return { engine, id, folder };
}

test("#4119: Settings signs in a named subscription from its page, on its own folder, and its row shows Signed in", async ({
  page,
}) => {
  const { engine, id, folder } = await withWork(page);
  try {
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Subscriptions/ })
      .first()
      .click();
    // Never signed in, with its Sign in on the list: it opens its page.
    const row = settings.locator(`li:has([data-account="codex:${id}"])`);
    await expect(row).toContainText("Not signed in yet.");
    await row.locator('[data-bs="sign-in"]').click();
    await expect(settings.locator("#b-section-title")).toHaveText(/^Your ChatGPT plan\s·\sWork$/);
    const card = settings.getByTestId("subscription-sign-in");
    await expect(card).toContainText("Sign in with the account for Work.");
    await card.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect(card).toContainText("Codex is signing you in");
    await expect(card).toContainText("Finish there. This page shows Signed in when you're done.");
    await expect(card.getByRole("status")).toHaveText("Waiting for Codex");
    await expect.poll(() => engine.here.length).toBe(1);
    expect(engine.asked.at(-1)).toEqual({ agent: "codex", home: folder, away: false });

    engine.here[0]!.finish("codex");
    await expect(card).toHaveCount(0);
    // Back on the list, its row has the dot.
    await settings.getByRole("button", { name: "Back to Subscriptions" }).click();
    await expect(row).toContainText("Signed in");
    await expect(row.locator('[data-bs="sign-in"]')).toHaveCount(0);
    expect(engine.here).toHaveLength(1);
  } finally {
    await engine.remove();
  }
});

test("#4119: a bot signs in a named subscription from its chat, and the row and the line name it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { engine, id, folder } = await withWork(page);
  try {
    engine.plays.push((text) =>
      text === ASK
        ? [
            {
              type: "tool",
              id: "sign-in-work",
              tool: "sign_in_agent",
              input: { agent: "codex", subscription: id },
              tell: true,
            },
          ]
        : undefined,
    );
    await botRow(page, "Ostrel").click();
    const field = page.getByTestId("composer-input");
    await field.fill(ASK);
    await field.press("Enter");

    // The bot asks before changes: its card names the subscription, and nothing opens before the yes.
    const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
    await expect(card).toContainText(
      "Open Codex's sign-in page for your ChatGPT plan · Work on the bot's computer",
    );
    expect(engine.here).toEqual([]);
    await card.getByRole("button", { name: "Allow", exact: true }).click();

    const waiting = page.getByText("Waiting for you to sign in to your ChatGPT plan · Work", {
      exact: true,
    });
    await expect(waiting.first()).toBeVisible();
    await expect.poll(() => engine.here.length).toBe(1);
    expect(engine.asked.at(-1)).toEqual({ agent: "codex", home: folder, away: false });

    engine.here[0]!.finish("codex");
    await expect(
      transcript(page)
        .locator('.msg[data-role="assistant"]')
        .getByText("Your ChatGPT plan · Work is signed in.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("engine-line").getByRole("status")).toHaveText(
      "Your ChatGPT plan · Work is signed in. 2 models available.",
    );
  } finally {
    await engine.remove();
  }
});
