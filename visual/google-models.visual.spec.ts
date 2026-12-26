// Only bots on some models can use a Google account: where a bot held to them chooses its model or
// what it runs on, a choice it can't have is greyed out and says why; its access page says it once,
// over switches that can't be turned on. A bot it isn't about has the same lists with nothing
// said. Dark, at desktop and phone width. Every name and model is invented.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const SETTINGS = `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin`;
const WHY =
  "Turn off Otto's Google access first. This model's maker may use chats to improve its AI.";
const KIRO = "Turn off Otto's Google access first. Kiro may use chats to improve its AI.";
const CANT =
  "Otto can't use your Google account on this model. Its maker may use chats to improve its AI.";

/** Every bot on OpenCode, one of whose models Otto can't have when `held`, nor any of Kiro's. */
async function onOpenCode(page: Page, held: boolean) {
  await onEngine(page);
  await page.evaluate(
    (google) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: ClawtrateBridge & {
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      const shown = new WeakMap<object, ClawtrateState>();
      const model = (provider: string, id: string, name: string, more: object = {}) => ({
        ...{ provider, id, name, available: true, levels: [], defaultLevel: null },
        ...more,
      });
      const fold = (state: ClawtrateState): ClawtrateState => {
        const known = shown.get(state);
        if (known) return known;
        const { accounts } = state;
        const own = (agent: string, title: string, more: object = {}) => ({
          ...{ ...accounts.accounts[0]!, id: `${agent}:${agent}`, provider: agent },
          ...{ title, subscription: agent, ...more },
        });
        const next = {
          ...state,
          bots: state.bots.map((bot) =>
            bot.name === "Otto" && google !== null ? { ...bot, google } : bot,
          ),
          accounts: {
            ...accounts,
            accounts: [
              ...accounts.accounts,
              own("opencode", "OpenCode"),
              own("kiro", "Kiro", { noGoogle: true }),
            ],
            models: [
              ...accounts.models,
              model("opencode", "opencode/fern", "Fern"),
              model("opencode", "opencode/moss", "Moss", { noGoogle: true }),
              model("kiro", "reed", "Reed", { noGoogle: true }),
            ],
            bindings: accounts.bindings.map((each) => ({
              ...{ ...each, provider: "opencode", account: "opencode:opencode" },
              ...{ model: "opencode/fern", primary: "opencode/opencode/fern@opencode:opencode" },
            })),
          },
        } as ClawtrateState;
        shown.set(state, next);
        return next;
      };
      const getState = fixture.getState.bind(fixture);
      fixture.getState = () => fold(getState());
      fixture.setState((state) => ({ ...state }));
    },
    held ? { choice: WHY, agents: { kiro: KIRO } } : null,
  );
}

for (const size of [SIZES[0]!, SIZES.at(-1)!]) {
  test.describe(`models and Google ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#5570: a bot held to some models has the others greyed out, each with why, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, SETTINGS);
      await onOpenCode(page, true);
      await page.getByTestId("model-select").click();
      const moss = page.getByRole("menuitemradio", { name: /Moss/ });
      await expect(moss).toBeDisabled();
      await expect(page.getByRole("menuitemradio", { name: /Fern/ })).toBeEnabled();
      await expect(page.getByText(WHY)).toHaveCount(1);
      await picture(page, `google-models-menu-dark-${size.name}.png`);
      await page.keyboard.press("Escape");

      await page.getByTestId("bot-settings").locator('[data-bs="subscription"]').click();
      const sheet = page.getByRole("dialog", { name: "Otto runs on" });
      const kiro = sheet.getByRole("radio", { name: /Kiro/ });
      await expect(kiro).toBeDisabled();
      await expect(kiro).toContainText(KIRO);
      const codex = sheet.getByRole("radio", { name: /Codex/ });
      await expect(codex).toBeEnabled();
      // Greyed as in the menu: its words are fainter, and it doesn't light up under the pointer.
      const colour = (row: Locator) => row.evaluate((each) => getComputedStyle(each).color);
      expect(await colour(kiro)).not.toBe(await colour(codex));
      await picture(page, `google-models-runs-on-dark-${size.name}.png`);
      // Pressed all the same, it moves nothing.
      await kiro.click({ force: true });
      await expect(sheet).toBeVisible();
      await expect(kiro).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    });

    test(`#5570: a bot it isn't about has every choice, with nothing said, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, SETTINGS);
      await onOpenCode(page, false);
      await page.getByTestId("model-select").click();
      await expect(page.getByRole("menuitemradio", { name: /Moss/ })).toBeEnabled();
      await page.keyboard.press("Escape");
      await page.getByTestId("bot-settings").locator('[data-bs="subscription"]').click();
      const sheet = page.getByRole("dialog", { name: "Otto runs on" });
      await expect(sheet.getByRole("radio", { name: /Kiro/ })).toBeEnabled();
      await expect(page.getByText(/Google access|improve its AI/)).toHaveCount(0);
    });

    test(`#5570: the access page of a bot on such a model says why once, and no switch goes on, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=mixed`);
      await page.evaluate((access) => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) =>
            bot.name === "Otto" ? { ...bot, google: { access } } : bot,
          ),
        }));
      }, CANT);
      await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
      await page
        .getByRole("radiogroup", { name: "Show connections" })
        .getByRole("radio", { name: "By bot" })
        .click();
      await page.getByTestId("connections-by-bot").getByRole("button", { name: /^Otto/ }).click();
      const shown = page.getByTestId("connections-bot");
      await expect(shown.getByText(CANT)).toHaveCount(1);
      const off = shown.getByRole("switch", { checked: false });
      for (const each of await off.all()) {
        await expect(each).toBeDisabled();
        await expect(each).toHaveAccessibleDescription(new RegExp(CANT.slice(0, 40)));
      }
      await picture(page, `google-models-access-dark-${size.name}.png`);
    });
  });
}
