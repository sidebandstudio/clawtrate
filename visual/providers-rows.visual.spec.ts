// On the engine, Settings › Subscriptions, dark, at 1440 and at phone width: each subscription's row
// says its own state. A named one says its own sign-in, as a look of its own folder found it:
// signed out, or not checked yet, never its agent's. A used-up one says so until its reset, or for
// now when its agent gave no time, and the mark ends on its own clock with nothing written. The
// subscriptions are made up, as the engine's client folds them (packages/engine-client/src/fold).
import { test, type Page } from "@playwright/test";
import type { BotBinding, ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const HOUR = 60 * 60_000;

/** An account's changes: a field given as `undefined` is taken away, as an engine that doesn't say. */
type RowChange = { [K in keyof GatewayAccount]?: GatewayAccount[K] | undefined };

/**
 * Otto on Claude Code's own (Max), Marlow on an added Claude Code "Work" (Team), Pip on Codex's
 * own (Plus), every other bot on Claude Code's own; an added Codex "Side project" with no bot. `rows` changes each account by id.
 */
async function providers(page: Page, rows: Record<string, RowChange>) {
  await page.evaluate((rows) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => {
      const made: Record<string, unknown> = {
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
        ...rows[id],
      };
      for (const key of Object.keys(made)) if (made[key] === undefined) delete made[key];
      return made as GatewayAccount;
    };
    const accounts = [
      account("claude:claude", { plan: "max", startsHere: true }),
      account("codex:codex", { plan: "plus" }),
      account("claude:work", { label: "Work", plan: "team", ownSignIn: "ready" }),
      account("codex:side", { label: "Side project", ownSignIn: "ready" }),
    ];
    clawtrateFixture.setState((state) => {
      const bound = (botId: string, account: string): BotBinding => ({
        ...state.accounts.bindings.find((each) => each.botId === botId)!,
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
      return {
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          accounts,
          bindings: [
            bound("otto", "claude:claude"),
            bound("marlow", "claude:work"),
            bound("pip", "codex:codex"),
            // Every bot the engine has runs on one.
            ...state.bots
              .filter((bot) => !["otto", "marlow", "pip"].includes(bot.id))
              .map((bot) => bound(bot.id, "claude:claude")),
          ],
        },
      };
    });
  }, rows);
}

/** Settings › Subscriptions, with the rows as `rows` changes them; `before` runs as Settings opens. */
async function openProviders(
  page: Page,
  rows: Record<string, RowChange>,
  before?: () => Promise<void>,
) {
  await openFixture(page, ADMIN);
  await providers(page, rows);
  await before?.();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Providers/ })
    .first()
    .click();
  await expect(settings.locator("#b-section-title")).toHaveText("Providers");
  return settings;
}

/** Every bridge command from here on, sent or invoked, kept on the page and answered as done. */
async function keepCommands(page: Page) {
  await page.evaluate(() => {
    type Send = (command: { type: string }) => Promise<unknown>;
    const fixture = (window as unknown as { clawtrateFixture: { invoke: Send; send: Send } })
      .clawtrateFixture;
    const kept = window as unknown as { commands: { type: string }[] };
    kept.commands = [];
    fixture.invoke = fixture.send = (command) => {
      kept.commands.push(command);
      return Promise.resolve();
    };
  });
}
/** The commands kept, but reads of the bots' jobs. */
const commands = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { commands: { type: string }[] }).commands.filter(
      (each) => each.type !== "readBotJob",
    ),
  );

/** How many times the added subscriptions' own looks were asked for. */
const namedLooks = async (page: Page) =>
  (await commands(page)).filter(
    (each) => each.type === "refreshAccounts" && (each as { named?: boolean }).named === true,
  ).length;

/** The connection away (reconnecting), back on a new welcome, or back on the same one. */
async function connection(page: Page, to: "away" | "welcomed" | "back") {
  await page.evaluate((to) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        status: to === "away" ? "reconnecting" : "connected",
        hello: state.connection.hello + (to === "welcomed" ? 1 : 0),
      },
    }));
  }, to);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

const row = (page: Page, id: string) => page.locator(`[data-account="${id}"]`);
const line = (page: Page, id: string) => row(page, id).locator(".b-choice-sub");

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`Subscriptions rows ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test.beforeEach(async ({ page }) => {
      await page.clock.install({ time: NOW });
    });

    test("a named one says its own sign-in: signed out, or not checked yet, with no Sign in", async ({
      page,
    }) => {
      const settings = await openProviders(page, {
        "claude:work": { ownSignIn: "not-signed-in" },
        "codex:side": { ownSignIn: "unchecked" },
      });
      await expect(line(page, "claude:work")).toHaveText("Signed out · 1 bot");
      await expect(line(page, "claude:work").locator("[data-tone=warn]")).toHaveCount(1);
      await expect(row(page, "claude:work")).toHaveAttribute("data-sign-in", "not-signed-in");
      await expect(line(page, "codex:side")).toHaveText("Not checked yet");
      await expect(line(page, "codex:side").locator("[data-tone]")).toHaveCount(0);
      await expect(row(page, "codex:side")).toHaveAttribute("data-sign-in", "unchecked");
      // Their agents' own rows are as their agents say.
      await expect(line(page, "claude:claude")).toHaveText("Claude Max");
      await expect(line(page, "codex:codex")).toHaveText("ChatGPT Plus");
      // Signing a named one in is not offered here.
      await expect(settings.locator("[data-bs=sign-in]")).toHaveCount(0);
      await picture(page, `providers-rows-sign-in-dark-${size.name}.png`);
    });

    test("a named one's sign-in it can't reach, or can't tell, says so; its own missing program too", async ({
      page,
    }) => {
      await openProviders(page, {
        "claude:work": { ownSignIn: "not-signed-in", ownSignedOutBecause: "unreachable" },
        "codex:side": { ownSignIn: "unknown" },
      });
      await expect(line(page, "claude:work")).toHaveText("Clawtrate can’t reach this sign-in.");
      await expect(row(page, "claude:work")).toHaveAttribute("data-sign-in", "unreachable");
      await expect(row(page, "claude:work")).toHaveAttribute(
        "aria-label",
        /^Claude Code\s·\sWork, Clawtrate can’t reach this sign-in\. Open\.$/,
      );
      await expect(line(page, "codex:side")).toHaveText("Sign-in status unknown");
      await expect(row(page, "codex:side")).toHaveAttribute("data-sign-in", "unknown");
      await picture(page, `providers-rows-unreachable-dark-${size.name}.png`);

      await providers(page, { "claude:work": { ownSignIn: "not-found" } });
      await expect(line(page, "claude:work")).toHaveText("Not on this Mac");
      await expect(row(page, "claude:work")).toHaveAttribute("data-sign-in", "not-found");
    });

    test("#5714: Codex that isn't on this Mac is last, with the plan it takes, and Set up opens its setup", async ({
      page,
    }) => {
      const settings = await openProviders(page, {
        "codex:codex": { status: "not-found" },
        "codex:side": { ownSignIn: "not-found" },
      });
      const last = settings.getByTestId("providers").locator("li").last();
      await expect(last).toContainText(
        "Works with any ChatGPT plan, even the free one. Not on this Mac.",
      );
      await expect(settings.getByRole("button", { name: /^Set up / })).toHaveCount(1);
      await picture(page, `providers-rows-codex-missing-dark-${size.name}.png`);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          engineAgents: (["claude", "codex"] as const).map((agent) => ({
            agent,
            state: agent === "codex" ? ("not-found" as const) : ("ready" as const),
            canInstall: true,
            canSignIn: true,
            installCommand: null,
            installing: false,
            installUnfinished: false,
            signingIn: false,
            lastSignIn: null,
          })),
        }));
      });
      await last.getByRole("button", { name: "Set up Codex" }).click();
      // At Codex, with its own Set up: nothing is installed before a press there.
      const firstRun = page.getByTestId("first-run");
      const codex = firstRun.locator('[data-agent="codex"].fr-agent');
      await expect(codex.getByRole("button", { name: "Set up" })).toBeInViewport();
      await expect(firstRun.locator(".fr-steps")).toHaveCount(0);
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
    });

    test("from an engine that doesn't say, an added row makes no sign-in claim: no hook, no warning, no action", async ({
      page,
    }) => {
      // Its agent's own is signed out; the engine sends nothing of the added ones' own.
      const settings = await openProviders(page, {
        "claude:claude": { status: "missing" },
        "claude:work": { ownSignIn: undefined, status: "missing" },
      });
      const work = settings.locator("li", { has: row(page, "claude:work") });
      await expect(line(page, "claude:work")).toHaveText("Claude Team");
      await expect(row(page, "claude:work")).not.toHaveAttribute("data-sign-in", /.*/);
      await expect(work.locator("[data-tone]")).toHaveCount(0);
      await expect(work.getByRole("button")).toHaveCount(1);
      // Its agent's own row says what its agent's says.
      await expect(line(page, "claude:claude")).toHaveText("Signed out. Its bots wait.");
      await expect(row(page, "claude:claude")).toHaveAttribute("data-sign-in", "missing");

      // Its program positively missing from this Mac is said, still with no sign-in hook or action.
      await providers(page, {
        "claude:claude": { status: "not-found" },
        "claude:work": { ownSignIn: undefined, status: "not-found" },
      });
      await expect(line(page, "claude:work")).toHaveText("Not on this Mac");
      await expect(row(page, "claude:work")).not.toHaveAttribute("data-sign-in", /.*/);
      await expect(work.getByRole("button")).toHaveCount(1);
    });

    test("opened while reconnecting, it asks for the added ones' looks once the connection is back, not before", async ({
      page,
    }) => {
      const settings = await openProviders(page, {}, async () => {
        await keepCommands(page);
        await connection(page, "away");
      });
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      expect(await namedLooks(page)).toBe(0);
      await connection(page, "welcomed");
      await expect.poll(() => namedLooks(page)).toBe(1);
    });

    test("closed before the connection is back, it asks nothing, then or after", async ({
      page,
    }) => {
      await openProviders(page, {}, async () => {
        await keepCommands(page);
        await connection(page, "away");
      });
      await escapeSettings(page);
      await connection(page, "welcomed");
      expect(await namedLooks(page)).toBe(0);
    });

    test("once it has asked, a reconnect while it stays shown asks nothing more", async ({
      page,
    }) => {
      await openProviders(page, {}, () => keepCommands(page));
      await expect.poll(() => namedLooks(page)).toBe(1);
      // Away and back on the same welcome, then on a new one: still the one.
      await connection(page, "away");
      await connection(page, "back");
      await connection(page, "away");
      await connection(page, "welcomed");
      expect(await namedLooks(page)).toBe(1);
    });

    test("only Subscriptions asks for the added subscriptions' own looks, once as it opens", async ({
      page,
    }) => {
      const settings = await openProviders(page, {}, () => keepCommands(page));
      const refreshes = async () =>
        (await commands(page)).filter((each) => each.type === "refreshAccounts");
      await expect
        .poll(async () => (await refreshes()).filter((each) => "named" in each))
        .toEqual([{ type: "refreshAccounts", named: true }]);
      // Subscriptions' own look is the one: Settings asks for no other as it opens on the engine.
      expect((await refreshes()).filter((each) => !("named" in each))).toEqual([]);
      // Another section and back, where the sections sit side by side: once more.
      if (size.phone) return;
      await settings
        .getByRole("button", { name: /^Usage/ })
        .first()
        .click();
      await settings
        .getByRole("button", { name: /^Providers/ })
        .first()
        .click();
      await expect
        .poll(async () => (await refreshes()).filter((each) => "named" in each).length)
        .toBe(2);
    });

    test("a used-up one says so, until its reset or for now; another of its agent's is untouched", async ({
      page,
    }) => {
      await openProviders(page, {
        "claude:claude": { out: { until: NOW.getTime() + 2 * HOUR } },
        "codex:side": { out: { until: null } },
      });
      await expect(line(page, "claude:claude")).toHaveText("Used up until 7:40 PM");
      await expect(line(page, "claude:claude").locator("[data-tone=warn]")).toHaveCount(1);
      await expect(row(page, "claude:claude")).toHaveAttribute("data-used-up", "until");
      await expect(line(page, "codex:side")).toHaveText("Used up for now");
      await expect(row(page, "codex:side")).toHaveAttribute("data-used-up", "for-now");
      await expect(line(page, "claude:work")).toHaveText("Claude Team");
      await expect(row(page, "claude:work")).not.toHaveAttribute("data-used-up", /.*/);
      await expect(line(page, "codex:codex")).toHaveText("ChatGPT Plus");
      await picture(page, `providers-rows-used-up-dark-${size.name}.png`);
    });

    test("a used-up mark ends at its reset on its own clock, writing nothing", async ({ page }) => {
      await openProviders(page, {});
      // The page's time, no longer fixed, runs only as this test moves it; then the mark comes.
      await page.clock.setSystemTime(NOW);
      await page.clock.pauseAt(new Date(NOW.getTime() + 500));
      await providers(page, { "claude:claude": { out: { until: NOW.getTime() + HOUR } } });
      await keepCommands(page);
      await expect(line(page, "claude:claude")).toHaveText("Used up until 6:40 PM");
      // Just before its reset: still used up.
      await page.clock.runFor(HOUR - 10_500);
      await expect(line(page, "claude:claude")).toHaveText("Used up until 6:40 PM");
      // At it: the row says what it said before.
      await page.clock.runFor(10_000);
      await expect(line(page, "claude:claude")).toHaveText("Claude Max");
      await expect(row(page, "claude:claude")).not.toHaveAttribute("data-used-up", /.*/);
      expect(await commands(page)).toEqual([]);
    });

    test("a reset on another day says its date", async ({ page }) => {
      await openProviders(page, { "claude:claude": { out: { until: NOW.getTime() + 24 * HOUR } } });
      await expect(line(page, "claude:claude")).toHaveText("Used up until Nov 17, 5:40 PM");
    });
  });
}
