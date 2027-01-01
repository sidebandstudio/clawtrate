// A bot changes how hard it thinks and turns its own fast mode off from its chat (#3873), through
// the engine's tools: each change is the write its settings make, with Clawtrate's line and Undo,
// and the bot says what its tool read back. Undo puts each back. The engine (accounts-engine.ts)
// runs scripted agents whose Claude Code lists a model with three levels and a fast mode; nothing
// is signed in for real.

import { expect, test, type Page } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

const OPUS: AgentModel = {
  id: "opus",
  name: "Opus",
  isDefault: true,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  fast: true,
};

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

const NEXT_RUN = "It holds from your next run; this one keeps what it started with.";

for (const width of [1440, 390]) {
  test(`#3873: a bot changes how hard it thinks and turns off fast mode from the chat, each with its line, and Undo puts each back, ${width} wide`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const engine = await startAccountsEngine(
      { claude: true, codex: true },
      { models: { claude: [OPUS] } },
    );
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
        name: "Pip",
        avatar: null,
        account: null,
        provider: "claude",
        model: "opus",
        effort: "medium",
        job: "Keeps the notes.",
        permissions: "full",
        stamp: { gatewayId: connection.gatewayId, target: connection.target },
      }));
      // The person turned fast mode on, with its switch.
      await engine.owner.command("bot.update", { botId, fast: true });
      await botRow(page, "Pip").click();
      // Opened from the sidebar, then at the width under test.
      await page.setViewportSize({ width, height: 900 });
      const field = page.getByTestId("composer-input");
      const transcript = page.getByTestId("transcript");
      const lines = page.getByTestId("engine-line");
      const said = (words: string) =>
        transcript.locator('.msg[data-role="assistant"]').getByText(words, { exact: true });
      const send = async (text: string) => {
        await field.fill(text);
        await field.press("Enter");
      };

      // The engine looks at the programs first, so the model's levels are known. A read: no line.
      await send("#call list_subscriptions {}");
      await expect(transcript.locator('.msg[data-role="assistant"]')).toHaveCount(1);
      await expect(lines).toHaveCount(0);

      // Harder: one write, the line with Undo, and what the tool read back.
      await send('#call set_effort {"effort":"high"}');
      const effort = lines.nth(0);
      const changed = "Pip changed how hard it thinks from Medium to High.";
      await expect(effort.getByRole("status")).toHaveText(changed);
      await expect(said(`Your effort is now high. ${NEXT_RUN}`)).toBeVisible();
      await expect.poll(() => engine.owner.bot(botId)?.effort).toBe("high");
      await effort.getByRole("button", { name: `Undo: ${changed}` }).click();
      await expect(effort.getByRole("status")).toHaveText("Pip thinks at Medium again.");
      await expect(effort.getByRole("button")).toHaveCount(0);
      await expect.poll(() => engine.owner.bot(botId)?.effort).toBe("medium");

      // Fast mode off: the same, and Undo turns it back on.
      await send('#call set_fast_mode {"on":false}');
      const fast = lines.nth(1);
      await expect(fast.getByRole("status")).toHaveText("Pip turned off fast mode.");
      await expect(said(`Fast mode is off. ${NEXT_RUN}`)).toBeVisible();
      await expect.poll(() => engine.owner.bot(botId)?.fast).toBe(false);
      await fast.getByRole("button", { name: "Undo: Pip turned off fast mode." }).click();
      await expect(fast.getByRole("status")).toHaveText("Fast mode is on again.");
      await expect(fast.getByRole("button")).toHaveCount(0);
      await expect.poll(() => engine.owner.bot(botId)?.fast).toBe(true);

      // Asked to turn it on while it is on, it says so, and nothing changes.
      await send('#call set_fast_mode {"on":true}');
      await expect(said("Fast mode is already on. Nothing was changed.")).toBeVisible();
      await expect(lines).toHaveCount(2);

      // #9107: off, and asked for by name: a card says what it costs, as it isn't the plan that pays.
      // Allow turns it on, and Undo turns it off.
      await engine.owner.command("bot.update", { botId, fast: false });
      await send('#call set_fast_mode {"on":true}');
      const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
      await expect(card.getByRole("heading")).toHaveText("Turn on fast mode for Pip?");
      expect(engine.owner.bot(botId)?.fast).toBe(false);
      await card.getByRole("button", { name: "Allow", exact: true }).click();
      const on =
        "Pip turned on fast mode. Quicker and costs more: it uses your limit faster, or you pay extra.";
      await expect(lines.nth(2).getByRole("status")).toHaveText(on);
      await expect.poll(() => engine.owner.bot(botId)?.fast).toBe(true);
      await lines
        .nth(2)
        .getByRole("button", { name: `Undo: ${on}` })
        .click();
      await expect(lines.nth(2).getByRole("status")).toHaveText("Fast mode is off again.");
      await expect.poll(() => engine.owner.bot(botId)?.fast).toBe(false);
    } finally {
      await engine.remove();
    }
  });
}
