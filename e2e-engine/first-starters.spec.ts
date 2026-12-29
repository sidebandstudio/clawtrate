// Drop only the answer. The engine has made the bot, but first setup never heard back.
import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";

for (const [after, outcome] of [
  ["first", "one press adds both missing starters"],
  ["starter", "a starter already made is left out of the offer"],
  ["close", "closing the starter offer ends it"],
  ["elsewhere", "closing the offer in another window also ends it here"],
  ["removed", "removing the first bot ends the offer even with another bot left"],
] as const)
  test(`#7907: after a quit during Create, ${outcome}`, async ({ page }) => {
    if (after === "starter") await page.setViewportSize({ width: 390, height: 844 });
    const engine = await startAccountsEngine({ claude: true, codex: true });
    const names: string[] = [];
    let lost = false;
    let making = false;
    try {
      await page.routeWebSocket(/\/bridge(\?|$)/, (socket) => {
        const server = socket.connectToServer();
        let drop: string | undefined;
        let waiting: string | undefined;
        socket.onMessage((message) => {
          const { command, id } = JSON.parse(String(message));
          if (command?.type === "createBot" && command.name.trim()) {
            names.push(command.name);
            if (!lost && command.name === (after === "starter" ? "Scout" : "Wren")) drop = id;
          }
          if (
            lost &&
            !making &&
            after === "starter" &&
            command?.type === "readBotMade" &&
            command.commandId.endsWith("-scout")
          )
            waiting = id;
          server.send(message);
        });
        server.onMessage((message) => {
          const result = JSON.parse(String(message));
          if (result.type === "result" && result.id === drop && result.ok) {
            lost = true;
            return;
          }
          if (result.type === "result" && result.id === waiting && result.ok) {
            making = true;
            socket.send(JSON.stringify({ ...result, value: { kind: "making" } }));
            return;
          }
          socket.send(message);
        });
      });
      const url = await engine.openAsOwner(page);
      await page
        .getByTestId("first-run")
        .getByRole("button", { name: "Set up your first bot" })
        .click();
      const dialog = page.getByTestId("new-bot");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Wren");
      await dialog.getByRole("radio", { name: /^Claude Code/ }).click();
      await dialog.getByRole("radio", { name: "Ask me first" }).click();
      await dialog.getByRole("textbox", { name: "First request" }).fill("Count the trays.");
      for (const name of [/^Scout\b/, /^Sol\b/])
        await dialog.getByRole("checkbox", { name }).check();
      await dialog.getByTestId("create").click();
      await expect.poll(() => lost).toBe(true);
      await page.goto(url);
      const offer = page.getByRole("alertdialog", { name: "Starter bots" });
      await expect(offer).toContainText(
        after === "starter" ? "Sol wasn't added." : "Scout and Sol weren't added.",
      );
      if (after === "starter") expect(making).toBe(true);
      if (after === "elsewhere") {
        const other = await page.context().newPage();
        try {
          await other.goto(url);
          const second = other.getByRole("alertdialog", { name: "Starter bots" });
          await second.getByRole("button", { name: "Close" }).click();
          await expect(second).toHaveCount(0);
        } finally {
          await other.close();
        }
      }
      if (after === "removed") {
        const { owner } = engine;
        const wren = () => owner.state.bots.find((bot) => bot.name === "Wren");
        await expect.poll(wren).toBeDefined();
        const botId = wren()!.id;
        await owner.command("bot.create", {
          name: "Lark",
          agent: "claude",
          model: "default",
          job: "Check the beds",
          permissions: "ask",
        });
        await expect.poll(() => owner.state.bots.map((bot) => bot.name)).toContain("Lark");
        await owner.command("bot.remove", { botId, stopWork: true });
        await expect.poll(() => owner.bot(botId)?.status).toBe("removed");
      }
      const add = offer.getByRole("button", {
        name: after === "close" ? "Close" : after === "starter" ? "Add Sol" : "Add them",
      });
      await add.click({ clickCount: 2 });
      await expect(offer).toHaveCount(0);
      if (after === "first" || after === "elsewhere" || after === "close")
        await expect(page.getByTestId("composer-input")).toHaveValue("Count the trays.");
      await page.goto(url);
      await expect(page.getByTestId("composer-input")).toBeVisible();
      await expect(offer).toHaveCount(0);
      const sent = after === "first" || after === "starter" ? ["Wren", "Scout", "Sol"] : ["Wren"];
      expect(names).toEqual(sent);
      const expected = after === "removed" ? ["Lark"] : sent;
      await engine.close();
      expect(
        engine.record(
          "SELECT name, agent, permissions FROM bots WHERE status != 'removed' ORDER BY name",
        ),
      ).toEqual(expected.toSorted().map((name) => ({ name, agent: "claude", permissions: "ask" })));
      expect(engine.record("SELECT text FROM messages WHERE role='person'")).toEqual([]);
      expect(engine.turns).toEqual([]);
    } finally {
      await engine.remove();
    }
  });
