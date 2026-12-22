// A bot changes Clawtrate's own settings with the engine's tools, through the app: it lists the
// subscriptions, moves itself to another agent's subscription and a model, with its line and Undo,
// and reads that subscription's models again. Each tool's words are what the scripted bot says
// after its call, as an agent tells the person what the tool found. The engine
// (accounts-engine.ts) runs scripted agents, and nothing is signed in for real.

import { expect, test, type Page } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

const model = (id: string, name: string, isDefault = false): AgentModel => ({
  id,
  name,
  isDefault,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  fast: false,
});
const MODELS = {
  claude: [model("opus", "Opus", true), model("sonnet", "Sonnet")],
  codex: [model("gpt-a", "GPT A", true)],
};

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

test("#4093: a bot lists the subscriptions, moves itself to one with Undo, and reads its models again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine({ claude: true, codex: true }, { models: MODELS });
  try {
    // "#call <tool> <json>": the bot calls that engine tool, then says what it answered.
    engine.plays.push((text) => {
      const called = /^#call (\S+) (.+)$/.exec(text);
      if (called === null) return undefined;
      const input = JSON.parse(called[2]!) as Record<string, unknown>;
      return [{ type: "tool", id: `call-${called[1]}`, tool: called[1]!, input, tell: true }];
    });
    const url = await engine.openAsOwner(page);
    const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
      type: "createBot",
      name: "Ostrel",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      job: "Keeps the notes.",
      permissions: "full",
      stamp: { gatewayId: connection.gatewayId, target: connection.target },
    }));
    await botRow(page, "Ostrel").click();
    const field = page.getByTestId("composer-input");
    const transcript = page.getByTestId("transcript");
    const line = page.getByTestId("engine-line");
    const said = (words: string | RegExp) =>
      transcript.locator('.msg[data-role="assistant"]').getByText(words);
    const send = async (text: string) => {
      await field.fill(text);
      await field.press("Enter");
    };

    // The list the bot reads first: Claude Code is signed in, with its models. A read: no line.
    await send("#call list_subscriptions {}");
    await expect(
      said(
        /Your Claude plan, agent Claude Code, id claude: signed in\. Models: default \(Claude Code picks\), opus \(Opus\), sonnet \(Sonnet\)\./,
      ),
    ).toBeVisible();
    await expect(line).toHaveCount(0);

    // It moves itself there, with one write the engine records and a line with Undo.
    await send('#call set_bot_model {"subscription":"claude","model":"sonnet"}');
    const moved = line.first();
    await expect(moved.getByRole("status")).toHaveText(
      "Ostrel moved itself to Sonnet on your Claude plan.",
    );
    await expect(
      said(/^Ostrel now runs on your Claude plan, sonnet \(Sonnet\), effort medium\./),
    ).toBeVisible();
    await expect
      .poll(() => engine.owner.bot(botId))
      .toMatchObject({ agent: "claude", subscription: "claude", model: "sonnet" });

    // Undo puts back what it ran on, and the line says so.
    await moved.getByRole("button", { name: "Undo: back to your ChatGPT plan" }).click();
    await expect(moved.getByRole("status")).toHaveText("Ostrel moved back to your ChatGPT plan.");
    await expect
      .poll(() => engine.owner.bot(botId))
      .toMatchObject({ agent: "codex", subscription: "codex", model: null });
    await expect(moved.getByRole("button", { name: /^Undo/ })).toHaveCount(0);

    // It reads the models again: nothing new or gone, and a line that says so.
    await send('#call refresh_models {"subscription":"claude"}');
    await expect(line.last().getByRole("status")).toHaveText(
      "Ostrel read the models for your Claude plan again: 2 models listed.",
    );
    await expect(said(/New: none\. Gone: none\.$/)).toBeVisible();

    // A model the list doesn't have is refused with the tool's own words, and nothing changes.
    await send('#call set_bot_model {"subscription":"claude","model":"made-up"}');
    await expect(
      said(
        "That model isn't on that subscription's list. Call list_subscriptions for its models, or refresh_models to read them again.",
      ),
    ).toBeVisible();
    expect(engine.owner.bot(botId)).toMatchObject({ agent: "codex", model: null });
    await expect(line).toHaveCount(2);
  } finally {
    await engine.remove();
  }
});
