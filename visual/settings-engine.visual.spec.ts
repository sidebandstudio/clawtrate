// Settings and a bot's Settings tab on the engine against approved baselines, dark, at 1440 and
// at phone width: what only a gateway answers is gone, a row the engine doesn't answer yet is one
// grey line, and nothing empty is left. The fixture's state is made the engine's by its one flag;
// the accounts are made up, as the engine's client folds them (packages/engine-client/src/fold).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

/** The fixture as the engine's client has it: its flag, its accounts, and no binding. */
async function onEngine(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const account: GatewayAccount = {
      id: "codex:codex",
      provider: "codex",
      label: "Default",
      type: null,
      status: "ok",
      expiresAt: null,
      kind: "subscription",
      made: null,
      keptBy: null,
      logoutSupported: false,
      title: "Your ChatGPT plan",
      detail: "Through Codex on this Mac.",
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
      accounts: {
        ...state.accounts,
        status: "ready",
        error: null,
        bindings: [],
        accounts: [account],
      },
    }));
  });
}

async function openSettings(page: Page, ...path: string[]) {
  await openFixture(page, ADMIN);
  await onEngine(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  for (const each of path)
    await settings
      .getByRole("button", { name: new RegExp(`^${each}`) })
      .first()
      .click();
  await expect(settings.locator("#b-section-title")).toHaveText(path.at(-1)!);
  return settings;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Settings on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("General: no gateway rows; turn limit and check-ins not available yet", async ({
      page,
    }) => {
      const settings = await openSettings(page, "General");
      await expect(settings.getByText("Turn time limit isn't available yet.")).toBeVisible();
      await expect(settings.getByText("Check-ins isn't available yet.")).toBeVisible();
      for (const gone of ["Other chats", "Bot voice", "Skills"])
        await expect(settings.getByRole("button", { name: new RegExp(`^${gone}`) })).toHaveCount(0);
      await picture(page, `settings-engine-general-dark-${size.name}.png`);
    });

    test("Gateway: the connection alone", async ({ page }) => {
      const settings = await openSettings(page, "Gateway");
      await expect(settings.getByText(/OpenClaw|T3 Code/)).toHaveCount(0);
      await picture(page, `settings-engine-gateway-dark-${size.name}.png`);
    });

    test("Gateway › Details: no OpenClaw version or pairing note", async ({ page }) => {
      const settings = await openSettings(page, "Gateway", "Details");
      await expect(settings.getByText(/OpenClaw|pairing|Re-pair/)).toHaveCount(0);
      await picture(page, `settings-engine-details-dark-${size.name}.png`);
    });

    test("Accounts: connecting and the default model not available yet", async ({ page }) => {
      const settings = await openSettings(page, "Accounts");
      await expect(settings.getByText("Connecting an account isn't available yet.")).toBeVisible();
      await expect(settings.getByText("Default model isn't available yet.")).toBeVisible();
      await expect(settings.getByTestId("existing-sign-in")).toHaveCount(0);
      await picture(page, `settings-engine-accounts-dark-${size.name}.png`);
    });

    test("Usage: the limits alone", async ({ page }) => {
      const settings = await openSettings(page, "Usage");
      await expect(settings.getByText(/Budgets|By bot/)).toHaveCount(0);
      await picture(page, `settings-engine-usage-dark-${size.name}.png`);
    });

    test("Updates: the app's own alone", async ({ page }) => {
      const settings = await openSettings(page, "Updates");
      await expect(settings.getByTestId("openclaw-updates")).toHaveCount(0);
      await picture(page, `settings-engine-updates-dark-${size.name}.png`);
    });

    test("a bot's Settings tab: no binding waited for, no Runs on or Usage", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`);
      await onEngine(page);
      const tab = page.getByTestId("bot-settings");
      await expect(tab).toBeVisible();
      await expect(tab.getByTestId("settings-loading")).toHaveCount(0);
      await expect(tab.getByTestId("usage-row")).toHaveCount(0);
      await expect(tab.locator('[data-bs="runs-on"]')).toHaveCount(0);
      await picture(page, `bot-settings-engine-dark-${size.name}.png`);
    });
  });
}
