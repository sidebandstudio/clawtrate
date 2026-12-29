// First setup on one of OpenCode's free models, its Create cut off by the app's end (#6638), on an
// engine of its own with scripted agents. Whichever the person chose, to be asked first or not, the
// next start has the model they were shown, though OpenCode picks another since, and their first
// request; it makes one bot, sends nothing by itself, and takes no yes to free models for granted.
// Every name is made up.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeServerMessage } from "../packages/core/src/index.ts";
import { MODELS, REPLY, startAcpEngine } from "./opencode-engine.ts";
import { command } from "./seed.ts";

const ID = "opencode/demo-free";
const ASKED = "List the next two steps.";
const CHOICES = [
  ["Ask me first", "ask"],
  ["Let it work without asking", "full-access"],
] as const;

/** An engine whose OpenCode picks its free model until `turn`, and a paid one from then on. */
async function start() {
  const models = [
    { ...MODELS[0]!, id: ID, name: "Demo Free", isDefault: true, free: true as const },
    { ...MODELS[1]!, isDefault: false },
  ];
  const engine = await startAcpEngine("opencode", "ready", models);
  const turn = () => {
    models[0]!.isDefault = false;
    models[1]!.isDefault = true;
  };
  return { engine, turn };
}

/** The page's Creates, until `through`: none reaches the engine, or no answer comes back. */
async function line(page: Page, lose: "create" | "answer") {
  const at = { creates: 0, through: false };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const lost = new Set<string>();
    ws.onMessage((message) => {
      const { id, command: sent } = JSON.parse(String(message));
      if (sent?.type === "createBot" && !at.through) {
        at.creates += 1;
        lost.add(id);
        if (lose === "create") return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const said = JSON.parse(String(message)) as BridgeServerMessage;
      if (said.type !== "result" || !lost.has(said.id)) ws.send(message);
    });
  });
  return at;
}

const parts = (page: Page) => {
  const dialog = page.getByTestId("new-bot");
  return {
    dialog,
    start: page.getByTestId("first-run").getByRole("button", { name: "Set up your first bot" }),
    request: dialog.getByRole("textbox", { name: "First request" }),
    model: dialog.getByTestId("model-select"),
    create: dialog.getByRole("button", { name: "Create and ask" }),
    enable: dialog.getByRole("button", { name: "Enable free models" }),
  };
};
const own = (page: Page) => page.getByTestId("transcript").locator('.msg[data-role="user"]');
const kept = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }));

/** First setup, up to its press of Create and ask. */
async function fill(page: Page, choice: string) {
  const { dialog, start: open, request, model, enable, create } = parts(page);
  await open.click();
  await dialog.locator('[data-value="opencode:opencode"]').click();
  await dialog.getByRole("radio", { name: choice }).click();
  await request.fill(ASKED);
  // A free model is only the person's to choose.
  await model.click();
  await page.getByRole("menuitemradio", { name: "Demo Free" }).click();
  await expect(model).toHaveAccessibleName(/Demo Free/);
  await enable.click();
  await expect(create).toBeEnabled();
}

for (const [choice, permissionMode] of CHOICES) {
  test(`#6638: a Create on a free model that never reached the engine is back in first setup as pressed, also once edited and after another start (${choice})`, async ({
    page,
  }) => {
    const { engine, turn } = await start();
    try {
      const at = await line(page, "create");
      const url = await engine.open(page);
      await fill(page, choice);
      turn();
      const { dialog, start: open, request, model, create, enable } = parts(page);
      await create.click();
      await expect.poll(() => at.creates).toBe(1);
      at.through = true;
      await page.goto(url);
      await open.click();
      const pressed = async (words: string) => {
        await expect(request).toHaveValue(words);
        await expect(model).toHaveAccessibleName(/Demo Free/);
        await expect(dialog.getByRole("radio", { name: choice })).toBeChecked();
        await expect(dialog.locator('[data-value="opencode:opencode"]')).toBeChecked();
      };
      await pressed(ASKED);
      const edited = `${ASKED} Keep it short.`;
      await request.fill(edited);
      await page.goto(url);
      await open.click();
      await pressed(edited);
      // The owner takes the yes back meanwhile: nothing here stands for it.
      expect(await kept(page)).not.toContain("freeModelChoice");
      await command(url, ({ connection }) => ({
        type: "resetFreeModels",
        stamp: { gatewayId: connection.gatewayId, target: connection.target },
      }));
      await expect(create).toBeDisabled();
      expect(engine.opened).toEqual([]);
      await enable.click();
      await create.click();
      await expect(own(page)).toHaveText([edited]);
      await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
      expect(engine.opened).toEqual([{ agent: "opencode", model: ID, permissionMode }]);
      await expect(
        page.getByTestId("bot-list").getByRole("button", { name: /^Juniper(,|$)/ }),
      ).toHaveCount(1);
      expect(await kept(page)).not.toContain(ASKED);
    } finally {
      await engine.close();
    }
  });

  test(`#6638: a Create on a free model whose answer was lost is one bot, with its request unsent in its message field until a press (${choice})`, async ({
    page,
  }) => {
    const { engine, turn } = await start();
    try {
      const at = await line(page, "answer");
      const url = await engine.open(page);
      await fill(page, choice);
      const { create } = parts(page);
      await create.click();
      await expect.poll(() => at.creates).toBe(1);
      const row = page.getByTestId("bot-list").getByRole("button", { name: /^Juniper(,|$)/ });
      await expect(row).toHaveCount(1);
      turn();
      at.through = true;
      await page.goto(url);
      // The yes is taken back too: the bot is made already, and stays on its model.
      const field = page.getByTestId("composer-input");
      await expect(field).toHaveValue(ASKED);
      await command(url, ({ connection }) => ({
        type: "resetFreeModels",
        stamp: { gatewayId: connection.gatewayId, target: connection.target },
      }));
      await page.goto(url);
      await expect(field).toHaveValue(ASKED);
      await expect(row).toHaveCount(1);
      await expect(own(page)).toHaveCount(0);
      expect(engine.opened).toEqual([]);
      await field.press("Enter");
      await expect(own(page)).toHaveText([ASKED]);
      await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
      expect(engine.opened).toEqual([{ agent: "opencode", model: ID, permissionMode }]);
      expect(await kept(page)).not.toContain(ASKED);
    } finally {
      await engine.close();
    }
  });
}
