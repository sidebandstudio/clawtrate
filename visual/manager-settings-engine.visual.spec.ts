// What a Manager sees in Settings on an engine several people share (#3617), against approved
// records in dark at 1440 and at phone width: Computers and the engine's computer, Providers and one
// subscription, the Settings of a bot that works on another computer, and what bots do without
// asking; the engine's computer on a device nobody marked; and where the keyboard goes as what was
// open closes for an Owner who becomes a Manager. And where a Member reads who connects an account
// (#6561): Connections and a bot's Settings. The engine's own words say what this person can't
// change, as its client folds them (packages/engine-client/src/fold/shell.ts); every name is made up.
import { test, type Page } from "@playwright/test";
import type {
  Bot,
  BotBinding,
  ClawtrateState,
  GatewayAccount,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const DAY = 24 * 60 * 60 * 1000;
const ON = `scene=main&${OTTO_DISK}&access=admin&other=connected`;

/** The devices of the engine's owner and another Manager, and this one's own, as listed for a Manager. */
const PAIRED = {
  kind: "listed",
  stamp: { gatewayId: "engine-studio", target: 0, hello: 1, list: 1 },
  self: "own",
  devices: [
    { id: "own", name: "MacBook Pro", createdAt: AT - 9 * DAY, lastSeenAt: AT, connected: true },
    { id: "ana", name: "Ana's Mac", createdAt: AT - 40 * DAY, lastSeenAt: AT, connected: true },
    { id: "kit", name: "iPhone", createdAt: AT - 6 * DAY, lastSeenAt: AT - DAY, connected: false },
  ].map((device) => ({ ...device, cantChange: true })),
};

const MAC: Partial<Bot> = { canUseMac: true };
const COMMAND: Partial<Bot> = {
  allowed: [{ kind: "command", command: "git status" }],
  allowedAt: [AT - 8 * DAY],
};

/** What the engine says to each: a Manager, a Member, an Owner beside the first, a device nobody marked. */
const TOLD = {
  manager: { cantRunComputer: true, ownersAlone: true, canManage: true },
  member: {
    ...{ cantRunComputer: true, ownersAlone: true, canManage: false },
    ...{ scopes: ["read", "operate"], macComputer: false },
  },
  owner: { ownersAlone: true, canManage: true },
  nobody: { onlyReads: true, ownersAlone: true, canManage: false },
} satisfies Record<string, Partial<ClawtrateState["connection"]>>;

/** The person at this app has become a Manager. */
const becomesManager = (page: Page) =>
  page.evaluate((told) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...told },
    }));
  }, TOLD.manager);

/**
 * The app of `who` on studio's engine. Otto works on a MacBook Air, on its own Codex; Marlow runs on
 * the added subscription, every other bot on Codex's own. The bots do without asking what `allows`
 * says.
 */
async function appOf(
  page: Page,
  who: keyof typeof TOLD,
  panel = "panel=closed",
  allows: Record<string, Partial<Bot>> = {},
) {
  await openFixture(page, `${ON}&${panel}`, "dark");
  await page.evaluate(
    ({ paired, allows, at, told, makesNone }) => {
      type Command = { type: string };
      const fixture = (
        window as unknown as {
          clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
        }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      const made = {
        ...{
          kind: "made",
          code: "PICTURESONLYABCDEFGH",
          engineId: "12345678-1234-4567-8901-123456789abc",
          key: "A".repeat(43),
          host: "studio.example.net",
        },
        expiresAt: at + 5 * 60_000,
      };
      fixture.invoke = async (command) =>
        command.type === "pairedDevices"
          ? paired
          : command.type === "machinesFound"
            ? []
            : command.type === "workCode"
              ? made
              : invoke(command);
      const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
        ...{ id, provider: "codex", label: "Default", type: null, status: "ok", expiresAt: null },
        ...{ kind: "subscription", made: null, keptBy: null, logoutSupported: false },
        ...{ subscription: id.split(":")[1]!, plan: "plus" },
        ...more,
      });
      const bound = (botId: string, account: string): BotBinding => ({
        ...{ botId, account, primary: `codex/default@${account}`, provider: "codex" },
        ...{ model: "default", mode: "account", fallbacks: null, suffixLost: false },
        ...{ accountMissing: false, effort: null, order: null, fallbacksUnwritten: false },
        evidence: {
          ...{ status: "none", error: null, checkedAt: null, lastMatchAt: null, lostAt: null },
        } as BotBinding["evidence"],
      });
      fixture.setState((state: ClawtrateState) => ({
        ...state,
        ...(makesNone && { cantMakeBots: true as const }),
        connection: {
          ...state.connection,
          ...{ engine: true, computer: "studio", gatewayName: "studio" },
          ...{ scopes: ["read", "operate", "manage"], macComputer: true },
          ...told,
          otherComputer: {
            name: "studio",
            host: "studio.example.net",
            current: true,
            here: "this Mac",
          },
        },
        workMachines: [
          {
            ...{ id: "m-air", name: "MacBook Air", connected: true, lastSeenAt: at },
            agents: [{ agent: "codex", state: "ready" }],
          },
        ],
        engineAgents: (["claude", "codex"] as const).map((agent) => ({
          ...{ agent, state: "ready" as const, canInstall: true, canSignIn: true },
          ...{ installCommand: null, installing: false, installUnfinished: false },
          ...{ signingIn: false, lastSignIn: null },
        })),
        bots: state.bots.map((bot) => {
          const { allowed: _, allowedAt: __, canUseMac: ___, ...rest } = bot;
          const works = bot.id === "otto" ? { worksOn: "m-air" } : {};
          return { ...rest, permissions: "ask" as const, ...works, ...allows[bot.id] };
        }),
        accounts: {
          ...state.accounts,
          ...{ status: "ready", modelsStatus: "ready", error: null },
          accounts: [
            account("codex:codex", { startsHere: true }),
            account("codex:work", { label: "Work", plan: "team", nameMax: 40 }),
          ],
          models: [
            {
              ...{ provider: "codex", id: "default", name: "Codex picks", available: true },
              ...{ levels: [], defaultLevel: null, supportsFast: false },
            },
          ],
          bindings: state.bots.map((bot) =>
            bound(bot.id, bot.id === "marlow" ? "codex:work" : "codex:codex"),
          ),
        },
      }));
    },
    { paired: PAIRED, allows, at: AT, told: TOLD[who], makesNone: who === "member" },
  );
}

async function inSettings(
  page: Page,
  section: string,
  allows?: Record<string, Partial<Bot>>,
  who: keyof typeof TOLD = "manager",
) {
  await appOf(page, who, undefined, allows);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: new RegExp(`^${section}`) })
    .first()
    .click();
  await expect(settings.locator("#b-section-title")).toHaveText(section);
  return settings;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`a Manager's Settings at ${size.name}, dark`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });
    const name = (page: string) => `manager-settings-${page}-dark-${size.name}.png`;

    test("#3617: Computers lists where the bots live and what is paired, with no way to let another in", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Computers");
      await expect(settings.getByTestId("machines")).toContainText("studio");
      await picture(page, name("computers"));
    });

    test("#3617: the engine's computer says its state and its devices, with nothing there to change", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Computers");
      await settings.locator("[data-machine] .mh-open").first().click();
      const shown = settings.getByTestId("machine-page");
      await expect(shown).toContainText("Ana's Mac");
      await expect(shown.getByTestId("device-rename")).toHaveCount(0);
      await expect(shown.getByText("Remove any you don't know.")).toHaveCount(0);
      await picture(page, name("computer"));
    });

    test("#3617: Providers says what the bots run on, and a subscription's page its plan and bots", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Providers");
      await expect(settings.getByRole("button", { name: "Add account" })).toHaveCount(0);
      await picture(page, name("providers"));
      await settings
        .getByRole("button", { name: /^Codex · Work/ })
        .first()
        .click();
      await expect(settings.locator("#b-section-title")).toHaveText("Codex · Work");
      await picture(page, name("subscription"));
    });

    test("#3617: a bot on another computer says where it works and what it runs on there, in rows that open nothing", async ({
      page,
    }) => {
      await appOf(page, "manager", "panel=open&tab=settings");
      const where = page
        .getByTestId("bot-settings")
        .getByRole("region", { name: "Where it works" });
      await expect(where.getByTestId("works-on")).toHaveText("Works onMacBook Air");
      const runsOn = where.locator(".b-runs-on");
      await expect(runsOn.locator("dd")).toHaveText(["Codex", "Signed in on MacBook Air"]);
      await expect(where.getByRole("button")).toHaveCount(0);
      await expect(page.getByTestId("bot-settings").getByTestId("models-unknown")).toHaveText(
        "MacBook Air's models aren't known here yet. These are studio's.",
      );
      await runsOn.scrollIntoViewIfNeeded();
      await picture(page, name("bot"));
    });

    test("#3617: Allowed without asking says what Remove does only where a row has one", async ({
      page,
    }) => {
      const REMOVE = "Remove one and that bot asks again.";
      await inSettings(page, "Allowed without asking", { pip: MAC });
      const section = page.getByTestId("allowed-section");
      await expect(section.getByRole("listitem")).toHaveText(["Use studio"]);
      await expect(section).not.toContainText(REMOVE);
      await picture(page, name("allowed-mac"));
      await page.evaluate((command) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) => (bot.id === "marlow" ? { ...bot, ...command } : bot)),
        }));
      }, COMMAND);
      await expect(section.getByRole("button", { name: /^Remove from/ })).toHaveCount(1);
      await expect(section).toContainText(REMOVE);
      await picture(page, name("allowed"));
    });

    test("#3617: a device nobody marked is told how it comes to see what is paired", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Computers", undefined, "nobody");
      await settings.locator("[data-machine] .mh-open").first().click();
      await expect(settings.getByTestId("paired-devices")).toContainText(
        "This device isn't marked as yours, so it can't show these. Mark it in Settings › Computers on studio.",
      );
      await picture(page, name("unmarked"));
    });

    test("#6561: a Member reads in Connections and in a bot's Settings who connects an account, with nothing to press", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Connections", undefined, "member");
      const shown = settings.getByTestId("connections");
      await expect(shown).toContainText(
        "Ask the owner to connect an account, such as Gmail, and choose what each bot can do with it.",
      );
      await expect(shown.getByRole("button")).toHaveCount(0);
      await picture(page, `member-settings-connections-dark-${size.name}.png`);

      await appOf(page, "member", "panel=open&tab=settings");
      const row = page.getByTestId("bot-settings").getByTestId("bot-owner-connects");
      await expect(row).toContainText(
        "Ask the owner to connect an account, such as Gmail, and choose what Otto can do with it.",
      );
      await expect(row.getByRole("button")).toHaveCount(0);
      await expect(page.getByTestId("bot-settings").getByTestId("models-unknown")).toHaveText(
        "MacBook Air's models aren't known here yet. These are studio's.",
      );
      await row.scrollIntoViewIfNeeded();
      await picture(page, `member-settings-bot-dark-${size.name}.png`);
    });

    test("#3617: a subscription's name and its Remove close for an Owner who becomes a Manager, and the keyboard goes to the page's heading", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Providers", undefined, "owner");
      const title = settings.locator("#b-section-title");
      const work = settings.getByRole("button", { name: /^Codex · Work/ }).first();
      await work.click();
      await settings.getByRole("button", { name: /^Name/ }).click();
      await expect(settings.getByRole("textbox", { name: "Name" })).toBeFocused();
      await becomesManager(page);
      await expect(settings.getByRole("textbox", { name: "Name" })).toHaveCount(0);
      await expect(title).toBeFocused();

      await inSettings(page, "Providers", undefined, "owner");
      await work.click();
      await settings.getByRole("button", { name: /^Remove/ }).click();
      const asked = page.getByTestId("confirm");
      await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
      await becomesManager(page);
      await expect(asked).toHaveCount(0);
      await expect(title).toBeFocused();
    });

    test("#3617: Add computer's code and a computer's Remove close for an Owner who becomes a Manager, and the keyboard stays on the page", async ({
      page,
    }) => {
      const settings = await inSettings(page, "Computers", undefined, "owner");
      const add = page.getByRole("button", { name: "Add computer" });
      await add.click();
      await settings.getByRole("button", { name: "Make a code" }).click();
      await expect(
        settings.getByTestId("work-code").getByRole("button", { name: "Copy code" }),
      ).toBeVisible();
      await becomesManager(page);
      await expect(settings.getByTestId("work-code")).toHaveCount(0);
      await expect(add).toBeFocused();

      await inSettings(page, "Computers", undefined, "owner");
      await settings.getByRole("button", { name: /^MacBook Air/ }).click();
      await settings.getByRole("button", { name: /^Remove MacBook Air/ }).click();
      const asked = page.getByTestId("work-machine-remove");
      await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
      await becomesManager(page);
      await expect(asked).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toBeFocused();
    });

    test("#3617: the sheet that moves a bot closes for an Owner who becomes a Manager, and the keyboard stays in the bot's settings", async ({
      page,
    }) => {
      await appOf(page, "owner", "panel=open&tab=settings");
      const tab = page.getByTestId("bot-settings");
      await tab.getByRole("button", { name: /^Runs on/ }).click();
      const sheet = page.getByTestId("move-bot");
      await expect(sheet).toBeVisible();
      await becomesManager(page);
      await expect(sheet).toHaveCount(0);
      await expect(tab.locator(":focus")).toHaveCount(1);
    });

    if (size.phone)
      test("#3617: Back from Computer use puts the keyboard on the list's first page once the list no longer has it", async ({
        page,
      }) => {
        const settings = await inSettings(page, "Computer use", { pip: MAC }, "owner");
        await becomesManager(page);
        await settings.getByRole("button", { name: "Back to settings" }).click();
        await expect(page.getByRole("button", { name: "Computer use" })).toHaveCount(0);
        await expect(page.locator(".b-nav-item").first()).toBeFocused();
      });
  });
}
