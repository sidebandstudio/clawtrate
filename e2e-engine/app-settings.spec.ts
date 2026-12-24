// A bot changes the settings the app keeps on the person's own device when they ask it to in the
// chat (#3873): the app they write from makes the change its own control makes, the chat shows a
// line with Undo, and Undo has the same app put it back. The page here is the app's own, asked
// through the desktop's own host code, with a global in place of the desktop window's channel. The
// engine (accounts-engine.ts) runs scripted agents; nothing is signed in for real.

import { expect, test, type Page } from "@playwright/test";
import { carryOn, pageSettings } from "../apps/desktop/src/host/app-settings.ts";
import type { AppSettingAnswer, AppSettingAsk } from "../packages/core/src/index.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** The app on `page`, its settings carried for the engine as the desktop app does. */
function carriedBy(page: Page, client: Parameters<typeof carryOn>[0]) {
  const part = pageSettings((id, ask) => {
    void page
      .evaluate(
        (given) =>
          (
            globalThis as unknown as {
              clawtrateAppSetting(ask: AppSettingAsk): Promise<AppSettingAnswer>;
            }
          ).clawtrateAppSetting(given),
        ask as AppSettingAsk,
      )
      .then((answer) => part.answered(id, answer));
    return true;
  });
  return carryOn(client, [part], (work) => work());
}

for (const width of [1440, 390]) {
  test(`#3873: a bot changes the look of the app and what the chat shows when asked, each with its line, and Undo puts each back, ${width} wide`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      // "#call <tool> <json>": the bot calls that engine tool, then says what it answered.
      engine.plays.push((text) => {
        const called = /^#call (\S+) (.+)$/.exec(text);
        if (called === null) return undefined;
        const input = JSON.parse(called[2]!) as Record<string, unknown>;
        return [{ type: "tool", id: `call-${called[1]}`, tool: called[1]!, input, tell: true }];
      });
      const url = await engine.openAsOwner(page);
      const stop = carriedBy(page, engine.ownerHost().client as EngineClient);
      await command<{ botId: string }>(url, ({ connection }) => ({
        ...{ type: "createBot", name: "Pip", avatar: null, account: null, provider: "claude" },
        ...{ model: "default", effort: null, job: "Keeps the notes.", permissions: "ask" },
        stamp: { gatewayId: connection.gatewayId, target: connection.target },
      }));
      await botRow(page, "Pip").click();
      await page.setViewportSize({ width, height: 900 });
      const field = page.getByTestId("composer-input");
      const lines = page.getByTestId("engine-line");
      const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
      const send = async (text: string) => {
        await field.fill(text);
        await field.press("Enter");
      };

      // Dark until the person picks one. The page follows at once, and the line says so.
      await expect.poll(mode).toBe("dark");
      await send('#call change_app_setting {"setting":"appearance","value":"light"}');
      const look = lines.nth(0);
      const changed = "Pip set Appearance to Light on studio.";
      await expect(look.getByRole("status")).toHaveText(changed);
      await expect.poll(mode).toBe("light");
      await testInfo.attach("done line", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      await look.getByRole("button", { name: `Undo: ${changed}` }).click();
      await expect(look.getByRole("status")).toHaveText("Appearance is Dark again on studio.");
      await expect(look.getByRole("button")).toHaveCount(0);
      await expect.poll(mode).toBe("dark");
      await testInfo.attach("undone line", {
        ...{ body: await page.screenshot(), contentType: "image/png" },
      });

      // Show commands: the bot's own call shows in the chat, and goes again with Undo.
      await send('#call change_app_setting {"setting":"show_commands","value":"on"}');
      const commands = lines.nth(1);
      await expect(commands.getByRole("status")).toHaveText(
        "Pip turned on Show commands on studio.",
      );
      const kept = () => page.evaluate(() => localStorage.getItem("clawtrate.commands"));
      await expect.poll(kept).toBe("show");
      await commands.getByRole("button", { name: /^Undo/ }).click();
      await expect(commands.getByRole("status")).toHaveText(
        "Show commands is off again on studio.",
      );
      await expect.poll(kept).toBeNull();

      // With the app no longer there, Undo stays, says what to do and changes nothing.
      await send('#call change_app_setting {"setting":"your_messages","value":"neutral"}');
      const messages = lines.nth(2);
      const said = "Pip set Your messages to Neutral on studio.";
      await expect(messages.getByRole("status")).toHaveText(said);
      stop();
      await messages.getByRole("button", { name: `Undo: ${said}` }).click();
      await expect(messages.getByRole("status")).toContainText("Undo didn't go through:");
      await expect(messages.getByRole("button", { name: `Undo: ${said}` })).toBeVisible();
      await expect(lines).toHaveCount(3);
    } finally {
      await engine.remove();
    }
  });
}
