// New bot and first-bot setup on the engine against approved baselines, dark, at 1440 and at
// phone width: each account in its own words, the one model as words, an account that can't
// answer saying why, and none of the gateway's lines or choices. The fixture's state is made the
// engine's as its client folds it (packages/engine-client/src/fold/accounts.ts); the accounts are
// made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const newBot = (page: Page) => page.getByTestId("new-bot");

/** The fixture as the engine's client has it: its accounts and their one model each. */
async function onEngine(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
      id,
      provider: id.split(":")[0]!,
      label: "Default",
      type: null,
      status: "ok",
      expiresAt: null,
      kind: "subscription",
      made: null,
      keptBy: null,
      logoutSupported: false,
      ...more,
    });
    const model = (provider: string, name: string) => ({
      provider,
      id: "default",
      name,
      available: true,
      levels: [],
      defaultLevel: null,
    });
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
      accounts: {
        ...state.accounts,
        status: "ready",
        modelsStatus: "ready",
        error: null,
        defaultModel: null,
        bindings: [],
        accounts: [
          account("codex:codex", {
            title: "Your ChatGPT plan",
            detail: "Through Codex on this Mac.",
          }),
          account("claude:claude", {
            title: "Your Claude Max plan",
            detail: "Through Claude Code on this Mac.",
            status: "not-found",
          }),
          account("codex:work", {
            label: "Work",
            title: "Work",
            detail: "Through Codex on this Mac.",
            status: "missing",
          }),
        ],
        models: [model("codex", "Codex's default"), model("claude", "Claude Code's default")],
      },
    }));
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`New bot on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("New bot's Account step: the accounts in their words, the model as words", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+n");
      await expect(newBot(page)).toBeVisible();
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      const choices = newBot(page).getByRole("radiogroup", { name: "Accounts" });
      await choices.getByRole("radio", { name: /^Your ChatGPT plan/ }).click();
      await expect(choices.getByRole("radio", { name: /^Your ChatGPT plan/ })).toBeChecked();
      // One that can't answer can't be chosen.
      for (const name of [/Not on this Mac$/, /Not signed in$/])
        await expect(choices.getByRole("radio", { name })).toBeDisabled();
      await expect(newBot(page).getByTestId("model-plain")).toHaveText("Codex's default");
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
      await expect(newBot(page).getByText(/gateway/i)).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-dark-${size.name}.png`);
    });

    test("first-bot setup lists every account, one that can't answer saying why", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none");
      await onEngine(page);
      const dialog = newBot(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      const choices = dialog.getByRole("radiogroup", { name: "Account" });
      await expect(choices.getByRole("radio", { name: /^Your ChatGPT plan/ })).toBeChecked();
      for (const name of [/Not on this Mac$/, /Not signed in$/])
        await expect(choices.getByRole("radio", { name })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await expect(dialog.getByText(/gateway|Connect/)).toHaveCount(0);
      await expect(page.getByTestId("bot-list")).not.toContainText("gateway");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-engine-dark-${size.name}.png`);
    });
  });
}
