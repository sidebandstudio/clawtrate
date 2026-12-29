// The only bot deleted on another device while its chat is open here (#7507): what the person hadn't
// sent comes first, and the first run is back by itself once nothing of it is left. In the fixture
// mode, with and without agents the first run's own page can list.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";

type Host = {
  clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
};
const deleted = (page: Page) => page.getByTestId("deleted-chat");
const firstBot = (page: Page) => page.getByRole("heading", { name: "Set up your first bot" });
const LINE = "Pip was deleted on another device, and this chat with it.";

/** Pip as the only bot of an engine, its chat open. */
async function onlyPip(page: Page, agents: boolean) {
  await openFixture(
    page,
    "scene=main&bot=pip&task=agent:pip:week&access=admin&panel=closed",
    "dark",
  );
  await page.evaluate((agents) => {
    const { clawtrateFixture } = window as unknown as Host;
    clawtrateFixture.setState((state) => {
      const { gatewayId, target, connectedAt } = state.connection;
      const read = { gatewayId, target, connectedAt };
      return {
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          scopes: ["read", "operate", "manage", "owner"],
        },
        discovery: { ...state.discovery, tasksRead: read, botsRead: read },
        bots: state.bots.filter((bot) => bot.id === "pip"),
        tasksByBot: { pip: state.tasksByBot.pip ?? [] },
        engineAgents: agents
          ? [
              {
                agent: "codex",
                state: "ready",
                canInstall: true,
                canSignIn: true,
                installCommand: "",
                installing: false,
                installUnfinished: false,
                signingIn: false,
                lastSignIn: null,
              },
            ]
          : [],
      };
    });
  }, agents);
  await expect(page.getByTestId("composer-input")).toBeVisible();
}
const goes = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as Host;
    clawtrateFixture.setState((state) => ({ ...state, bots: [], tasksByBot: {} }));
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`the only bot deleted elsewhere at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#7507: with nothing unsent the first bot can be set up again at once, and a line says what happened", async ({
      page,
    }) => {
      await onlyPip(page, false);
      await goes(page);
      await expect(firstBot(page)).toBeVisible();
      await expect(page.getByRole("region", { name: "Conversation" })).toContainText(LINE);
      await expect(page.getByRole("button", { name: "Get started" })).toBeVisible();
      await expect(deleted(page)).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toHaveCount(0);
    });

    test("#7507: under Settings nothing is said of the bot that went, and the line is said once the chat is back on screen", async ({
      page,
    }) => {
      const said = page.getByTestId("chat-link-announcer");
      const settings = page.getByRole("navigation", { name: "Settings" });
      await onlyPip(page, false);
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settings).toBeVisible();
      await goes(page);
      await expect(page.locator(".conversation")).toContainText(LINE);
      await settle(page);
      await expect(said).toHaveText("");
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(firstBot(page)).toBeVisible();
      await expect(said).toHaveText(LINE);
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settings).toBeVisible();
      await expect(said).toHaveText("");
    });

    test("#7507: unsent words stay until Discard, which brings the first bot's page back with the keyboard on it", async ({
      page,
    }) => {
      await onlyPip(page, false);
      await page.getByTestId("composer-input").fill("Water the beans");
      await goes(page);
      await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
      await expect(firstBot(page)).toHaveCount(0);
      await deleted(page).getByRole("button", { name: "Discard" }).click();
      await expect(firstBot(page)).toBeVisible();
      await expect(firstBot(page)).toBeFocused();
      await expect(deleted(page)).toHaveCount(0);
    });

    test("#7507: the first run's page never opens over unsent words, and opens once they are gone", async ({
      page,
    }) => {
      await onlyPip(page, true);
      await page.getByTestId("composer-input").fill("Water the beans");
      await goes(page);
      await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
      await expect(page.getByTestId("first-run")).toHaveCount(0);
      await deleted(page).getByRole("button", { name: "Discard" }).click();
      await expect(page.getByTestId("first-run")).toBeVisible();
    });
  });
}
