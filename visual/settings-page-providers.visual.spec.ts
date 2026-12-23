// Settings › Providers on the engine, dark and light at 1440 and dark at phone width: each
// subscription with its agent's logo, its plan, Default where its agent's new bots start and the
// faces of its bots, then each bot with its job and what it runs on. A bot's row opens the sheet its
// own settings open, and one press there moves it; Add account opens the page that adds a
// subscription; View all usage opens Usage. Each bot's job is read once as the list opens. The
// subscriptions and bots are made up.
import { test, type Page } from "@playwright/test";
import type { BotBinding, ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
} from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

/**
 * Otto on Claude Code's own (Max, where new bots start), Marlow on an added Claude Code "Work"
 * (Team), Pip on Codex's own (Plus), signed out when `signedOut`; an added Codex "Side project"
 * with no bot; Juniper and Quartermaster on Claude Code's own too. Both agents can be signed in.
 */
async function providers(page: Page, signedOut = false) {
  await page.evaluate((signedOut) => {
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
      subscription: id.split(":")[1]!,
      ...more,
    });
    clawtrateFixture.setState((state) => {
      const bound = (botId: string, account: string): BotBinding => ({
        ...(state.accounts.bindings.find((each) => each.botId === botId) ??
          state.accounts.bindings[0]!),
        botId,
        primary: `${account.split(":")[0]}/default@${account}`,
        provider: account.split(":")[0]!,
        model: "default",
        account,
        mode: "account",
        fallbacks: null,
        suffixLost: false,
        accountMissing: false,
        effort: null,
        order: null,
        evidence: {
          status: "none",
          error: null,
          checkedAt: null,
          lastMatchAt: null,
          lostAt: null,
        } as BotBinding["evidence"],
        fallbacksUnwritten: false,
      });
      const juniper = state.bots.find((bot) => bot.name === "Juniper")!.id;
      return {
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        // A gateway's own bot has no place on the engine.
        bots: state.bots.filter((bot) => bot.id !== "main"),
        engineAgents: (["claude", "codex"] as const).map((agent) => ({
          agent,
          state: agent === "codex" && signedOut ? ("not-signed-in" as const) : ("ready" as const),
          canInstall: true,
          canSignIn: true,
          installCommand: null,
          installing: false,
          installUnfinished: false,
          signingIn: false,
          lastSignIn: null,
        })),
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          accounts: [
            account("claude:claude", { plan: "max", startsHere: true }),
            account("codex:codex", { plan: "plus", status: signedOut ? "missing" : "ok" }),
            account("claude:work", { label: "Work", plan: "team", ownSignIn: "ready" }),
            account("codex:side", { label: "Side project", ownSignIn: "ready" }),
          ],
          models: ["claude", "codex"].map((provider) => ({
            provider,
            id: "default",
            name: provider === "claude" ? "Claude Code picks" : "Codex picks",
            available: true,
            levels: [],
            defaultLevel: null,
            supportsFast: false,
          })),
          bindings: [
            bound("otto", "claude:claude"),
            bound(juniper, "claude:claude"),
            bound("marlow", "claude:work"),
            bound("pip", "codex:codex"),
            bound("quartermaster", "claude:claude"),
          ],
        },
      };
    });
  }, signedOut);
}

async function openProviders(page: Page, theme: Theme = "dark", signedOut = false) {
  await openFixture(page, ADMIN, theme);
  await providers(page, signedOut);
  await countJobReads(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Providers/ })
    .first()
    .click();
  await expect(settings.locator("#b-section-title")).toHaveText("Providers");
  return settings;
}

/** Each bot's job reads from here on, counted on the page by bot id, and answered as always. */
async function countJobReads(page: Page) {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string; botId?: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const counted = window as unknown as { jobReads: Record<string, number> };
    counted.jobReads = {};
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) => {
      if (command.type === "readBotJob")
        counted.jobReads[command.botId!] = (counted.jobReads[command.botId!] ?? 0) + 1;
      return invoke(command);
    };
  });
}
const jobReads = (page: Page) =>
  page.evaluate(() => (window as unknown as { jobReads: Record<string, number> }).jobReads);

/** Every bridge command from here on, kept on the page and answered as done; job reads answered as always. */
async function keepCommands(page: Page) {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const kept = window as unknown as { commands: { type: string }[] };
    kept.commands = [];
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) => {
      if (command.type === "readBotJob") return invoke(command);
      kept.commands.push(command);
      return Promise.resolve();
    };
  });
}
const commands = (page: Page) =>
  page.evaluate(() => (window as unknown as { commands: Record<string, unknown>[] }).commands);

// As tall as the page needs, so the whole of it shows.
const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1300 };
const PHONE = SIZES.find((size) => size.name === "phone")!;

for (const size of [WIDE, PHONE]) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`Settings › Providers ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#4656: each subscription with its plan, its Default and its bots' faces, then each bot with its job and what it runs on", async ({
        page,
      }) => {
        const settings = await openProviders(page, theme);
        const subscriptions = settings.getByTestId("providers");
        await expect(subscriptions.locator(".b-choice")).toHaveText([
          "Claude CodeDefaultClaude MaxSigned in",
          "Claude Code · WorkClaude TeamSigned in",
          "CodexChatGPT PlusSigned in",
          "Codex · Side projectSigned inNo bots",
        ]);
        // Every name whole, at a phone's width too.
        const cut = await subscriptions
          .locator(".b-choice-name")
          .evaluateAll((names) => names.filter((each) => each.scrollWidth > each.clientWidth));
        expect(cut).toHaveLength(0);
        // The one with the Default tag on one line still.
        const own = subscriptions.locator('[data-account="claude:claude"] .b-choice-name');
        expect((await own.boundingBox())!.height).toBeLessThan(30);
        // Each row's agent by its own logo, Codex's in its colours.
        await expect(
          subscriptions.locator('[data-account="codex:codex"] [data-logo="codex"] img'),
        ).toBeVisible();
        await expect(
          subscriptions.locator('[data-account="claude:claude"] [data-logo="claude-code"] svg'),
        ).toBeVisible();
        // Otto, Juniper and Quartermaster on Claude Code's own: three faces.
        await expect(
          subscriptions.locator('[data-account="claude:claude"] .providers-face'),
        ).toHaveCount(3);
        await expect(
          settings.getByText("The default applies to new bots.", { exact: false }),
        ).toBeVisible();
        const bots = settings.getByTestId("providers-bots");
        await expect(bots.getByTestId("providers-bot-otto")).toContainText(
          "Looks after the home server",
        );
        // Named as its subscription's row names it.
        await expect(bots.getByTestId("providers-bot-otto").locator(".sp-value")).toHaveText(
          "Claude Code",
        );
        await expect(bots.getByTestId("providers-bot-marlow").locator(".sp-value")).toHaveText(
          "Claude Code · Work",
        );
        // Each bot's job, read once as the list opened.
        const listed = await bots
          .locator('[data-testid^="providers-bot-"]')
          .evaluateAll((rows) =>
            rows.map((row) => row.getAttribute("data-testid")!.slice("providers-bot-".length)),
          );
        expect(listed.length).toBeGreaterThan(0);
        expect(await jobReads(page)).toEqual(Object.fromEntries(listed.map((id) => [id, 1])));
        await expect(settings.locator('[data-page="add-subscription"]')).toHaveText("Add account");
        await expect(settings.getByRole("button", { name: "View all usage" })).toBeVisible();
        await picture(page, `settings-page-providers-${theme}-${size.name}.png`);
      });

      if (theme !== "dark") return;

      test("#4656: an account in trouble says it in its second line, in words", async ({
        page,
      }) => {
        const settings = await openProviders(page, theme, true);
        const row = settings.locator('[data-account="codex:codex"]');
        await expect(row.locator(".b-choice-sub")).toHaveText("Signed out. Its bot waits.");
        await expect(row.locator(".b-choice-sub [data-tone=warn]")).toHaveCount(1);
        await picture(page, `settings-page-providers-signed-out-${theme}-${size.name}.png`);
      });

      test("#4656: a bot's row opens the sheet its own settings open, and one press there moves it", async ({
        page,
      }) => {
        const settings = await openProviders(page, theme);
        await keepCommands(page);
        await settings.getByTestId("providers-bot-otto").click();
        const sheet = page.getByTestId("runs-on");
        await expect(sheet.getByRole("heading", { level: 2 })).toHaveText("Otto runs on");
        await expect(sheet.getByRole("radio", { checked: true })).toHaveAttribute(
          "data-account",
          "claude:claude",
        );
        await sheet.locator('[data-account="claude:work"]').click();
        expect(await commands(page)).toEqual([
          expect.objectContaining({
            type: "changeBotAccount",
            botId: "otto",
            account: "claude:work",
            provider: "claude",
            model: "default",
          }),
        ]);
        await expect(sheet).toHaveCount(0);
      });

      test("#4656: Add account opens the page that adds a subscription; View all usage opens Usage", async ({
        page,
      }) => {
        const settings = await openProviders(page, theme);
        await settings.locator('[data-page="add-subscription"]').click();
        await expect(settings.locator("#b-section-title")).toHaveText("Add a subscription");
        await settings.getByRole("button", { name: "Back to Providers" }).click();
        await expect(settings.locator('[data-page="add-subscription"]')).toBeFocused();
        await settings.getByRole("button", { name: "View all usage" }).click();
        await expect(settings.locator("#b-section-title")).toHaveText("Usage");
      });
    });
  }
}
