// Drop only the answer. The engine has made the bot, but first setup never heard back.
import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";

for (const after of ["first", "starter", "close"] as const)
  test(`#7907: after a quit during Create, ${after === "first" ? "one press adds both missing starters" : after === "starter" ? "a starter already made is left out of the offer" : "closing the starter offer ends it"}`, async ({
    page,
  }) => {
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
      const add = offer.getByRole("button", {
        name: after === "close" ? "Close" : after === "starter" ? "Add Sol" : "Add them",
      });
      await add.click({ clickCount: 2 });
      await expect(offer).toHaveCount(0);
      await page.goto(url);
      await expect(page.getByTestId("composer-input")).toBeVisible();
      await expect(offer).toHaveCount(0);
      const expected = after === "close" ? ["Wren"] : ["Wren", "Scout", "Sol"];
      expect(names).toEqual(expected);
      await engine.close();
      expect(engine.record("SELECT name, agent, permissions FROM bots ORDER BY name")).toEqual(
        expected.toSorted().map((name) => ({ name, agent: "claude", permissions: "ask" })),
      );
      expect(engine.record("SELECT text FROM messages WHERE role='person'")).toEqual([]);
      expect(engine.turns).toEqual([]);
    } finally {
      await engine.remove();
    }
  });
