// What a bot does to its own skills and to the person's computers when they ask it to in the chat
// (#3873), on the engine with scripted agents (accounts-engine.ts). A skill's card, its line and Undo
// move the skill's folder in the bot's own. The computers are a made-up list, carried by the desktop
// app's own host code in this process: no computer is reached, and nothing is signed in for real.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { carryOn, type ComputersHere } from "../apps/desktop/src/host/computer-requests.ts";
import type { BotHome } from "../packages/core/src/index.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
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

  test(`#3873: a bot takes a computer off the list alone when asked, only once removing it failed, after a card that says Clawtrate stays there, ${width} wide`, async ({
    page,
  }, testInfo) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const { card, call } = await withPip(page, engine, width);
      // Called something else than its own name, and the one the app shows now: the card says both.
      const office: BotHome = {
        ...{ id: "home-1", name: "Office", called: "Office", ownName: "mini-2" },
        ...{ kind: "ssh", current: true, connected: false, bots: [], tasksByBot: {} },
      };
      let homes = [office];
      let failed = false;
      const refused = async () => ({ refused: "not-allowed" as const });
      const here: ComputersHere = {
        shown: () => homes,
        found: async () => [],
        address: async () => null,
        wayBack: () => "retry",
        ...{ connectAgain: refused, rename: refused, add: refused },
        // It can't be reached, so nothing is taken off it.
        async remove({ name }) {
          failed = true;
          return { outcome: "not-removed", name, stop: "reach" };
        },
        offersOnlyHere: () => failed,
        async forget({ name }) {
          homes = [];
          return { removed: { name, kind: "ssh" } };
        },
        mayBeGone: () => false,
        stoppedAt: () => "reach",
      };
      carryOn(engine.ownerHost().client as EngineClient, "this-mac", here);

      const transcript = page.getByTestId("transcript");
      const said = transcript.getByText(/Office \(id c[0-9a-f]{12}\)/u);
      await call("list_computers", {});
      await expect(said).toBeVisible();
      const computer = /id (c[0-9a-f]{12})/u.exec((await said.textContent())!)![1]!;

      await call("remove_computer", { computer, only_here: true });
      // In the bot's reply; the action's card has the same words.
      await expect(
        transcript
          .getByRole("paragraph")
          .filter({ hasText: "only after removing Clawtrate from it has failed" }),
      ).toBeVisible();
      await expect(card).toHaveCount(0);

      await call("remove_computer", { computer });
      await expect(card).toContainText("Remove Clawtrate from Office");
      await card.getByRole("button", { name: "Allow", exact: true }).click();
      await expect(
        transcript.getByText(
          "Couldn't reach Office to remove Clawtrate. Try again in Settings › Computers.",
          { exact: true },
        ),
      ).toBeVisible();

      await call("remove_computer", { computer, only_here: true });
      await expect(card).toContainText("Only remove Office from studio");
      await expect(card).toContainText(
        "Clawtrate stays on Office. To remove it from there later, add Office again over SSH.",
      );
      await expect(card).toContainText("Its own name is mini-2.");
      await expect(card).toContainText("Clawtrate on studio is showing Office now, and leaves it.");
      await expect(card).toContainText("This can't be undone.");
      expect(homes).toHaveLength(1);
      await picture(page, testInfo, `only-remove card ${width}`);
      await card.getByRole("button", { name: "Allow", exact: true }).click();

      await expect(
        transcript.getByText("Pip took Office off your computers. Clawtrate stays on it.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(transcript.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
      expect(homes).toEqual([]);
    } finally {
      await engine.remove();
    }
  });
}
