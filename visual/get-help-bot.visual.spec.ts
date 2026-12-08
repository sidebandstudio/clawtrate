// Get help on a bot's failure (#1649, docs/parity.md F-654), in the fixture mode: the panel the
// failed message's Get help opens, for a provider refusing the account's sign-in (the owner's
// case) and for one refusing it for billing. Each check is
// one line with its reason behind its "i"; a repair opens the bot's own settings. Dark first, at
// 1440 and phone width. Every name here is made up.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

const STATES = [
  {
    name: "sign-in",
    scene: "not-run-sign-in",
    signIn: "This account needs you to sign in again.",
    attempt: "The provider refused the last attempt's sign-in.",
  },
  {
    name: "billing",
    scene: "not-run-billing",
    signIn: "The gateway confirmed the sign-in.",
    attempt: "The provider refused the last attempt for billing.",
  },
] as const;

/** The failed message's Get help, and its panel. */
async function openHelp(page: Page, scene: string, theme: (typeof THEMES)[number]) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&access=admin`, theme);
  await page.getByTestId("turn-error").getByRole("button", { name: "Get help" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByRole("heading", { name: "Get help" })).toBeVisible();
  await expect(panel.getByTestId("help-attempt")).toBeVisible();
  return panel;
}

for (const theme of [...THEMES].reverse()) {
  for (const size of SHOWN) {
    test.describe(`${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      for (const state of STATES) {
        test(`F-654: Get help on a message refused for ${state.name}`, async ({ page }) => {
          const panel = await openHelp(page, state.scene, theme);
          await expect(panel.getByTestId("help-sign-in")).toContainText(state.signIn);
          await expect(panel.getByTestId("help-attempt")).toContainText(state.attempt);
          await settle(page);
          await expect(page).toHaveScreenshot(
            `get-help-bot-${state.name}-${theme}-${size.name}.png`,
          );
        });
      }
    });
  }
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-654: Sign in again closes Help and opens the bot's Connect page, and nothing else is sent", async ({
    page,
  }) => {
    const panel = await openHelp(page, "not-run-sign-in", "dark");
    await panel.getByTestId("help-sign-in-fix").click();
    await expect(page.getByTestId("get-help-panel")).toHaveCount(0);
    await expect(page.getByTestId("work-panel")).toBeVisible();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((command) => command.type),
    );
    expect(sent.filter((type) => type.startsWith("help"))).toEqual(["helpCheck", "helpClose"]);
  });

  test("#1761: opened from a failed run while disconnected, bot settings rows stay hidden, the attempt row stays, and the lead matches", async ({
    page,
  }) => {
    await openFixture(page, `scene=not-run-sign-in&${OTTO_DISK}&panel=closed&access=admin`, "dark");
    await page.evaluate(() => {
      (
        window as unknown as {
          clawtrateFixture: {
            setState: (change: (s: ClawtrateState) => ClawtrateState) => void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "reconnecting",
          error: { code: "UNAVAILABLE", message: "connect ECONNREFUSED", hint: null },
        },
      }));
    });
    await page.getByTestId("turn-error").getByRole("button", { name: "Get help" }).click();
    const panel = page.getByTestId("get-help-panel");
    await expect(panel.getByTestId("help-attempt")).toBeVisible();
    await expect(panel.getByTestId("help-account")).toHaveCount(0);
    await expect(panel.getByTestId("help-sign-in")).toHaveCount(0);
    await expect(panel.getByTestId("help-model")).toHaveCount(0);
    await expect(panel.locator(".help-lead")).toContainText(
      "These checks look at this device, your gateway and the last attempt.",
    );
  });
});

// From a failed routine run (#1649): Routines is open, and the bot selected is another. Each
// repair leaves Routines, selects the run's bot and opens its part of that bot's Settings. Otto's
// account is gone from the gateway and its model isn't in the list read, and the run's recorded
// error is the gateway's sentence for a refused sign-in, so three repairs are offered; set to an
// account whose sign-in is expiring, it offers Sign in again.
const ROUTINE_REPAIRS = [
  {
    check: "account",
    label: "Change account",
    opened: async (page: Page) => {
      const heading = page
        .getByTestId("bot-settings")
        .getByRole("heading", { name: "Change account", level: 3 });
      await expect(heading).toBeVisible();
      await expect(heading).toBeInViewport();
    },
  },
  {
    check: "model",
    label: "Change model",
    opened: async (page: Page) => {
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(menu).toBeInViewport();
    },
  },
  {
    check: "routine",
    label: "Connect an account",
    opened: async (page: Page) => {
      const heading = page.getByTestId("bot-settings").locator("[data-bs-connect]");
      await expect(heading).toBeVisible();
      await expect(heading).toBeFocused();
    },
  },
  {
    // Otto set to the GitHub Copilot account, whose sign-in the gateway reports as expiring.
    check: "sign-in",
    label: "Sign in again",
    copilot: true,
    opened: async (page: Page) => {
      const heading = page.getByTestId("bot-settings").locator("[data-bs-connect]");
      await expect(heading).toBeVisible();
      await expect(heading).toBeFocused();
    },
  },
] as const;

const REFUSED_SIGN_IN =
  "Couldn't sign in to the AI service. Sign in again under Models in the Control UI or run `openclaw configure`.";

test.describe("from a failed routine run", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  for (const repair of ROUTINE_REPAIRS) {
    test(`F-654: ${repair.label} from a failed routine run leaves Routines and opens it in the run's bot's Settings`, async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&routines=on&access=admin&lock=none&catalog=latepicker&panel=closed`,
        "dark",
      );
      await page.evaluate(
        ({ said, copilot }) => {
          (
            window as unknown as {
              clawtrateFixture: {
                setState: (change: (s: ClawtrateState) => ClawtrateState) => void;
              };
            }
          ).clawtrateFixture.setState((state) => ({
            ...state,
            routines: {
              ...state.routines,
              routines: state.routines.routines.map((each) =>
                each.id === "routine-backup" ? { ...each, lastError: said } : each,
              ),
            },
            accounts: copilot
              ? {
                  ...state.accounts,
                  bindings: state.accounts.bindings.map((each) =>
                    each.botId === "otto"
                      ? {
                          ...each,
                          primary: "github-copilot/gpt-5.5@github-copilot:github",
                          provider: "github-copilot",
                          model: "gpt-5.5",
                          account: "github-copilot:github",
                          mode: "account" as const,
                          accountMissing: false,
                        }
                      : each,
                  ),
                }
              : state.accounts,
          }));
        },
        { said: REFUSED_SIGN_IN, copilot: "copilot" in repair },
      );
      // Another bot selected, then Routines, the routine and its failed run.
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Pip\b/ })
        .click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await view
        .getByRole("button", { name: /Nightly backup check/ })
        .first()
        .click();
      await view.getByTestId("run-row").first().click();
      await view.getByRole("button", { name: "Get help" }).click();
      const panel = page.getByTestId("get-help-panel");
      const fix = panel.getByTestId(`help-${repair.check}-fix`);
      await expect(fix).toHaveText(repair.label);
      await fix.click();
      await expect(page.getByTestId("get-help-panel")).toHaveCount(0);
      await expect(page.getByTestId("routines-view")).toHaveCount(0);
      await expect(page.getByTestId("work-panel")).toBeVisible();
      await repair.opened(page);
      // The run's bot is the one selected, so the Settings shown are Otto's.
      await expect(page.locator('.rail .bot[aria-current="true"]')).toContainText("Otto");
    });
  }
});
