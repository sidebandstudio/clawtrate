// "Ask ‹bot› to fix this" in Get help, through the app, on an engine with scripted agents
// (accounts-engine.ts): Ostrel's run fails and Codex is signed out, Get help offers Pip, and
// Pip finds the problem with `check_bot`, moves Ostrel to Claude Code after the person's yes, and
// looks again. Pip's script calls the engine's tools and says what each answered.

import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

for (const [name, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`#1649: a bot asked in Get help finds why another can't answer, moves it after a card and checks that it worked, ${name}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const engine = await startAccountsEngine({ claude: true, codex: true });
    const picture = async (what: string) =>
      testInfo.attach(`${what} ${name}`, {
        body: await page.screenshot(),
        contentType: "image/png",
      });
    try {
      const tool = (id: string, called: string, input: Record<string, unknown>) => ({
        ...{ type: "tool" as const, id, tool: called, input, tell: true },
      });
      engine.plays.push((text) => {
        if (text === "Water the plants.")
          return [
            { type: "end", outcome: "failed", failure: { kind: "other", message: "It ended." } },
          ];
        if (!text.startsWith('Get help found a problem with "Ostrel".')) return undefined;
        return [
          tool("look", "check_bot", { bot: "Ostrel" }),
          tool("list", "list_subscriptions", {}),
          tool("move", "set_bot_model", {
            ...{ bot: "Ostrel", subscription: "claude", model: "default" },
          }),
          tool("again", "check_bot", { bot: "Ostrel" }),
        ];
      });
      const url = await engine.openAsOwner(page);
      const ids: Record<string, string> = {};
      for (const [bot, provider] of [
        ["Ostrel", "codex"],
        ["Pip", "claude"],
      ] as const)
        ({ botId: ids[bot] } = await command<{ botId: string }>(url, ({ connection }) => ({
          ...{ type: "createBot", name: bot, avatar: null, account: null, provider },
          ...{ model: "default", effort: null, job: "Keeps the notes.", permissions: "full" },
          stamp: { gatewayId: connection.gatewayId, target: connection.target },
        })));
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Ostrel(,|$)/ })
        .click();
      await page.setViewportSize(viewport);
      engine.signed.codex = false;
      const field = page.getByTestId("composer-input");
      await field.fill("Water the plants.");
      await field.press("Enter");
      await page.getByRole("button", { name: "Get help" }).click();
      const panel = page.getByTestId("get-help-panel");
      await panel.getByTestId("help-check").click();
      await expect(panel.getByTestId("help-program")).toContainText("Codex is signed out on");
      // #6495: the engine recorded no reason, and the panel says what Ask sends.
      await expect(panel.getByTestId("help-attempt")).toContainText(
        "Get help couldn't determine why this run failed.",
      );
      await expect(panel.getByTestId("help-ask-opens")).toHaveText(
        "Asking opens a new chat with Pip, without attaching the error.",
      );
      const ask = panel.getByTestId("help-ask");
      await expect(ask).toHaveText("Ask Pip to fix this");
      await picture("panel");
      await ask.click();
      await expect(panel).toHaveCount(0);

      // Pip's new chat, with the one fixed message, and what Pip found.
      const transcript = page.getByTestId("transcript");
      await expect(transcript).toContainText(
        `Get help found a problem with "Ostrel". Find out what's wrong, fix what you can and check that it worked.`,
      );
      await expect(transcript).toContainText("Codex is signed out on the bot's computer.");
      // The move waits for the person, on a card that names the bot and where it goes.
      const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
      await expect(card).toContainText(
        'Move "Ostrel" to Claude Code, with the model Claude Code picks',
      );
      expect(engine.owner.bot(ids.Ostrel!)).toMatchObject({ agent: "codex" });
      await picture("card");
      await card.getByRole("button", { name: "Allow", exact: true }).click();
      await expect
        .poll(() => engine.owner.bot(ids.Ostrel!))
        .toMatchObject({ agent: "claude", subscription: "claude" });
      await expect(transcript).toContainText("The repair worked.");
      await picture("done");
    } finally {
      await engine.remove();
    }
  });
}
