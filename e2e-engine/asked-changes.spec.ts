// What a bot does to its own skills when the person asks it to in the chat (#3873), on the engine with
// scripted agents (accounts-engine.ts): its card, its line and Undo move the skill's folder in the
// bot's own. Nothing is signed in for real.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

type Engine = Awaited<ReturnType<typeof startAccountsEngine>>;

/** The owner's app on `page`, `width` wide, in a chat with the bot Pip, who asks before changes. */
async function withPip(page: Page, engine: Engine, width: number) {
  // "#call <tool> <json>": the bot calls that engine tool, then says what it answered.
  engine.plays.push((text) => {
    const called = /^#call (\S+) (.+)$/.exec(text);
    if (called === null) return undefined;
    const input = JSON.parse(called[2]!) as Record<string, unknown>;
    return [{ type: "tool", id: `call-${called[1]}`, tool: called[1]!, input, tell: true }];
  });
  const url = await engine.openAsOwner(page);
  const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
    ...{ type: "createBot", name: "Pip", avatar: null, account: null, provider: "claude" },
    ...{ model: "default", effort: null, job: "Keeps the notes.", permissions: "ask" },
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .click();
  await page.setViewportSize({ width, height: 900 });
  const field = page.getByTestId("composer-input");
  return {
    botId,
    lines: page.getByTestId("engine-line"),
    card: page.locator('[data-testid="approval-card"][data-state="pending"]'),
    async call(tool: string, input: object) {
      await field.fill(`#call ${tool} ${JSON.stringify(input)}`);
      await field.press("Enter");
    },
  };
}

const picture = async (page: Page, testInfo: TestInfo, name: string) =>
  testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });

for (const width of [1440, 390]) {
  test(`#3873: a bot removes its own skill when asked, after its card, and Undo puts the skill back, ${width} wide`, async ({
    page,
  }, testInfo) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const { botId, lines, card, call } = await withPip(page, engine, width);
      await engine.owner.call("bot.skill.add", {
        ...{ botId, name: "tide-table", description: "Read the tide table", text: "Steps." },
      });
      const has = () =>
        existsSync(join(engine.home, "bots", botId, "skills", "tide-table", "SKILL.md"));
      expect(has()).toBe(true);

      await call("remove_skill", { skill: "tide-table" });
      await expect(card).toContainText("Remove Pip's skill tide-table?");
      await expect(card).toContainText("It's kept in Pip's archive.");
      expect(has()).toBe(true);
      await picture(page, testInfo, `skill card ${width}`);
      await card.getByRole("button", { name: "Allow", exact: true }).click();

      const removed = "Pip removed its skill tide-table.";
      const line = lines.nth(0);
      await expect(line.getByRole("status")).toHaveText(removed);
      expect(has()).toBe(false);
      await picture(page, testInfo, `skill line with Undo ${width}`);
      await line.getByRole("button", { name: `Undo: ${removed}` }).click();
      await expect(line.getByRole("status")).toHaveText("Pip has its skill tide-table again.");
      await expect(line.getByRole("button")).toHaveCount(0);
      expect(has()).toBe(true);
    } finally {
      await engine.remove();
    }
  });
}
