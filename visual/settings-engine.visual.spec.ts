// Settings and a bot's Settings tab on the engine against approved baselines, at 1440 and
// at phone width: what only a gateway answers is gone, a row the engine doesn't answer yet is one
// grey line, and nothing empty is left. The fixture's state is made the engine's by its one flag;
// the accounts are made up, as the engine's client folds them (packages/engine-client/src/fold).
import { pairedMac } from "./paired-mac.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { test, type Page } from "@playwright/test";
import {
  NO_FAST_MODE,
  type Bot,
  type BotBinding,
  type ClawtrateState,
  type GatewayAccount,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
  THEMES,
} from "./fixture.ts";
import { runsUsedLine } from "./link-chips-helpers.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;

/**
 * The fixture as the engine's client has it: its flag and its accounts, each in its own words.
 * `bound`: Otto has the binding the client fills, its kind's account and its one default model;
 * otherwise no bot has one. `listed`: Codex lists its models after its default.
 */
async function onEngine(page: Page, bound = false, listed = false) {
  const shown = { bound, listed };
  await page.evaluate(({ bound, listed }) => {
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
    const accounts = [
      account("codex:codex", { title: "Your ChatGPT plan", detail: "Through Codex on this Mac." }),
      ...(bound
        ? [
            account("codex:work", {
              label: "Work",
              title: "Work",
              detail: "Through Codex on this Mac.",
            }),
            account("claude:claude", {
              title: "Your Claude plan",
              detail: "Through Claude Code.",
              status: "not-found",
            }),
          ]
        : []),
    ];
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
      accounts: {
        ...state.accounts,
        status: "ready",
        modelsStatus: "ready",
        error: null,
        accounts,
        models: [
          ["codex", "default", "Codex picks", listed],
          ["claude", "default", "Claude Code picks", false],
          ...(listed
            ? [
                ["codex", "gpt-5.5", "GPT-5.5", true],
                ["codex", "gpt-5.5-mini", "GPT-5.5 mini", false],
              ]
            : []),
        ].map(([provider, id, name, efforts]) => ({
          provider: provider as string,
          id: id as string,
          name: name as string,
          available: true,
          levels: efforts ? ["low", "medium", "high"] : [],
          defaultLevel: efforts ? "medium" : null,
          supportsFast: Boolean(efforts),
          // The agent marks GPT-5.5 as its default.
          ...(listed && provider === "codex" && id === "default" ? { today: "GPT-5.5" } : {}),
        })),
        bindings: bound
          ? state.accounts.bindings
              .filter((each) => each.botId === "otto")
              .map((each) => ({
                ...each,
                primary: "codex/default@codex:codex",
                provider: "codex",
                model: "default",
                account: "codex:codex",
                mode: "account" as const,
                fallbacks: null,
                suffixLost: false,
                accountMissing: false,
                effort: null,
                order: null,
                evidence: { ...each.evidence, status: "none" as const, lostAt: null },
                fallbacksUnwritten: false,
              }))
          : [],
      },
    }));
  }, shown);
}

/** Every bot runs on Codex's own, as each bot the engine has runs on one. */
async function allOnCodex(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        bindings: state.bots.map((bot) => ({
          botId: bot.id,
          primary: "codex/default@codex:codex",
          provider: "codex",
          model: "default",
          account: "codex:codex",
          mode: "account" as const,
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
        })),
      },
    }));
  });
}

/** Otto's record says `permissions`; a write the fixture takes is the record's from then on. */
async function asksFirst(page: Page, permissions: "full" | "ask") {
  await page.evaluate((permissions) => {
    type Command = { type: string; botId?: string; permissions?: "full" | "ask" };
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          invoke(command: Command): Promise<unknown>;
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      }
    ).clawtrateFixture;
    const record = (permissions: "full" | "ask") =>
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((each) => (each.id === "otto" ? { ...each, permissions } : each)),
      }));
    record(permissions);
    const shown = window as unknown as { asked: Command[]; refuse: string | null };
    shown.asked = [];
    shown.refuse = null;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type !== "setBotPermissions") return invoke(command);
      shown.asked.push(command);
      if (shown.refuse !== null) throw new Error(shown.refuse);
      record(command.permissions!);
    };
  }, permissions);
}

/**
 * Otto's record says which bots may not message it; a `setBotClosedTo` the fixture takes is the
 * record's from then on. The ids of the other bots the sidebar lists, in its order.
 */
async function botMessagesOtto(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    type Command = { type: string; closedTo?: unknown };
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          invoke(command: Command): Promise<unknown>;
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      }
    ).clawtrateFixture;
    const shown = window as unknown as { asked: Command[] };
    shown.asked = [];
    let others: string[] = [];
    fixture.setState((state) => {
      // The gateway's own bot stays out of view while others exist (F-562), as in the sidebar.
      others = state.bots
        .filter((each) => each.id !== "otto" && !each.isDefault)
        .map((each) => each.id);
      return state;
    });
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type !== "setBotClosedTo") return invoke(command);
      shown.asked.push(command);
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((each) => {
          if (each.id !== "otto") return each;
          const { closedTo: _was, ...open } = each;
          return command.closedTo === null
            ? open
            : { ...open, closedTo: command.closedTo as NonNullable<Bot["closedTo"]> };
        }),
      }));
    };
    return others;
  });
}

/**
 * Otto's record says `runsADay` and the engine counts `used` runs today, whose next day starts at
 * this device's midnight, or `later` hours after it. A limit the fixture takes is the record's from
 * then on.
 */
async function runLimit(page: Page, runsADay: number | null, used: number, later = 0) {
  await page.evaluate(
    ({ runsADay, used, later }) => {
      type Command = { type: string; runsADay?: number | null };
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            invoke(command: Command): Promise<unknown>;
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
        }
      ).clawtrateFixture;
      const shown = window as unknown as { asked: Command[] };
      shown.asked = [];
      let limit = runsADay;
      const record = () =>
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.map((each) =>
            each.id === "otto" ? { ...each, runsADay: limit } : each,
          ),
        }));
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "readBotRuns")
          return { runsADay: limit, used, resetsAt: new Date().setHours(24 + later, 0, 0, 0) };
        if (command.type !== "setBotRunLimit") return invoke(command);
        shown.asked.push(command);
        limit = command.runsADay!;
        record();
      };
      record();
    },
    { runsADay, used, later },
  );
}

const openSettings = (page: Page, ...path: string[]) => inSettings(page, "dark", path);

async function inSettings(page: Page, theme: Theme, path: string[], more = "") {
  await openFixture(page, `${ADMIN}${more}`, theme);
  await onEngine(page);
  if (path.includes("Providers")) await allOnCodex(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  for (const each of path)
    await settings
      .getByRole("button", { name: new RegExp(`^${each}`) })
      .first()
      .click();
  await expect(settings.locator("#b-section-title")).toHaveText(path.at(-1)!);
  return settings;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    test.describe(`General on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("General: no gateway rows; the turn limit set here; no check-ins row", async ({
        page,
      }) => {
        const settings = await inSettings(page, theme, ["General"]);
        await expect(settings.getByTestId("turn-limit")).toBeVisible();
        await expect(settings.getByText(/check-ins/i)).toHaveCount(0);
        for (const gone of ["Other chats", "Bot voice", "Skills"])
          await expect(settings.getByRole("button", { name: new RegExp(`^${gone}`) })).toHaveCount(
            0,
          );
        await picture(page, `settings-engine-general-${theme}-${size.name}.png`);
      });
    });
  }

  test.describe(`Settings on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-228: Appearance holds light or dark and Your messages, and the machine menu neither", async ({
      page,
    }) => {
      const settings = await openSettings(page, "Appearance");
      const light = page.getByRole("radiogroup", { name: "Appearance" }).getByRole("radio", {
        name: "Light",
      });
      await expect(light).toBeVisible();
      await light.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await escapeSettings(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "This Mac, running." }).click();
      await expect(
        page.getByRole("menu").getByRole("menuitem", { name: "Settings" }),
      ).toBeVisible();
      await expect(page.getByRole("menuitemradio")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+,");
      await settings.getByRole("button", { name: "Appearance", exact: true }).click();
      await expect(
        page.getByRole("radiogroup", { name: "Appearance" }).getByRole("radio", { name: "Light" }),
      ).toBeChecked();
    });

    test("#7046: This Mac says that a bot asks except in the task allowed on its own", async ({
      page,
    }) => {
      const settings = await inSettings(page, "dark", ["Computers"], "&platform=darwin");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, macComputer: true, macTaskAccess: true },
          bots: state.bots.map((bot) => ({ ...bot, canUseMac: false })),
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task, index) =>
              index === 0 ? { ...task, mayUseMac: true as const } : task,
            ),
          },
        }));
      });
      await settings.locator('[data-machine="here"] .mh-open').click();
      await expect(
        settings.getByTestId("machine-page").getByRole("button", { name: /^Computer use/ }),
      ).toContainText("Asks, except in 1 task");
    });

    test("#5505: This Mac shows computer use and checks the app for its bundled engine", async ({
      page,
    }) => {
      const settings = await inSettings(
        page,
        "dark",
        ["Computers"],
        "&platform=darwin&updates=not-checked",
      );
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, macComputer: true, bundledEngine: true },
          bots: state.bots.map((bot) => ({ ...bot, canUseMac: bot.id === "otto" })),
        }));
      });
      await settings.locator('[data-machine="here"] .mh-open').click();
      const computer = settings.getByTestId("machine-page");
      const use = computer.getByRole("button", { name: /^Computer use/ });
      await expect(use).toContainText("1 bot can start a session without asking.");
      await use.scrollIntoViewIfNeeded();
      await picture(page, `settings-engine-mac-use-dark-${size.name}.png`);
      const check = computer.getByRole("button", { name: "Check for updates" });
      await expect(computer.getByText("Engine 0.1.0", { exact: true })).toBeVisible();
      await check.scrollIntoViewIfNeeded();
      await picture(page, `settings-engine-version-dark-${size.name}.png`);
      await check.click();
      await expect(settings.getByTestId("update-line")).toContainText("0.2.0 is available");
      await settings.getByTestId("updates-computer").click();
      await use.click();
      await expect(settings.getByTestId("computer-use")).toBeVisible();
    });

    test("#5505: a separate engine answers its own update check", async ({ page }) => {
      const settings = await inSettings(page, "dark", ["Computers"], "&engineupdate=check-no-feed");
      await settings.locator('[data-machine="here"] .mh-open').click();
      const computer = settings.getByTestId("machine-page");
      await expect(computer.getByText("Engine 0.0.9", { exact: true })).toBeVisible();
      await computer.getByRole("button", { name: "Check for updates" }).click();
      await expect(computer.getByText("Update available", { exact: true })).toBeVisible();
    });

    test("#6416: after a check, another Mac's own engine says that the Clawtrate app there updates it", async ({
      page,
    }) => {
      const settings = await inSettings(page, "dark", ["Computers"], "&engineupdate=ready");
      const answered = (withApp: boolean) =>
        page.evaluate((withApp) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => {
            const { withApp: _, ...connection } = state.connection;
            return {
              ...state,
              connection: {
                ...{ ...connection, computer: "Studio", serverVersion: "0.1.0" },
                ...(withApp && { withApp }),
                machine: {
                  ...{ kept: null, run: null },
                  list: [
                    {
                      ...{ id: "studio-1", target: "studio", name: "Studio" },
                      ...{ current: true, revoked: false, removal: null },
                    },
                  ],
                },
                otherComputer: { name: "Studio", host: "studio", current: true, here: "this Mac" },
              },
              engineUpdate: { phase: "failed", reason: "not-packaged" },
            };
          });
        }, withApp);
      await answered(true);
      await settings.locator('[data-machine="ssh"] .mh-open').click();
      const computer = settings.getByTestId("machine-page");
      const said = "The Clawtrate app on Studio updates it. Update the app there.";
      await expect(computer.getByText(said, { exact: true })).toBeVisible();
      await expect(computer).not.toContainText("Couldn't check for updates.");
      await computer.getByText(said, { exact: true }).scrollIntoViewIfNeeded();
      await picture(page, `settings-engine-app-updates-dark-${size.name}.png`);
      // One that runs in the background there, or is too old to say, keeps its words.
      await answered(false);
      await expect(
        computer.getByText("Couldn't check for updates.", { exact: true }),
      ).toBeVisible();
      await answered(true);
      await computer.getByRole("button", { name: "View updates" }).click();
      const card = settings.locator(".engine-update");
      await expect(card.getByRole("status")).toHaveText(
        "The Clawtrate app on Studio updates it.Update the app there.",
      );
      await expect(card.getByRole("button")).toHaveCount(0);
      await card.scrollIntoViewIfNeeded();
      await picture(page, `settings-engine-app-updates-card-dark-${size.name}.png`);
      await answered(false);
      await expect(card.getByRole("status")).toContainText("wasn't installed from a release");
    });

    test("#5505: View updates opens the release offered by an engine on the app's version", async ({
      page,
    }) => {
      const settings = await inSettings(
        page,
        "dark",
        ["Computers"],
        "&updates=nothing-newer&engineupdate=ready",
      );
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["owner", "manage"], serverVersion: "0.1.0" },
          engineUpdate: { phase: "available", current: "0.1.0", newest: "0.2.0" },
        }));
      });
      await settings.locator('[data-machine="here"] .mh-open').click();
      await settings
        .getByTestId("machine-page")
        .getByRole("button", { name: "View updates" })
        .click();
      const card = settings.locator(".engine-update");
      await expect(card).toContainText("Engine 0.2.0 is available");
      await expect(card.getByRole("button")).toHaveText(["Update engine"]);
    });

    test("#5505: when a computer cannot check, View updates leads to its SSH option", async ({
      page,
    }) => {
      const settings = await inSettings(
        page,
        "dark",
        ["Computers"],
        "&updates=nothing-newer&engineupdate=older-ssh",
      );
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, computer: "Devbox" },
          engineUpdate: { phase: "failed", reason: "not-available" },
        }));
      });
      await settings.locator('[data-machine="ssh"] .mh-open').click();
      const computer = settings.getByTestId("machine-page");
      await expect(computer).toContainText("Couldn't check for updates.");
      await computer.getByRole("button", { name: "View updates" }).click();
      await expect(settings.locator(".engine-update").getByRole("button")).toHaveText([
        "Update Clawtrate on Devbox",
      ]);
    });

    test("Machines › This Mac › Details: its version alone", async ({ page }) => {
      const settings = await openSettings(page, "Computers");
      await settings.locator('[data-machine="here"] .mh-open').click();
      await expect(settings.getByTestId("machine-page")).toBeVisible();
      await settings
        .getByRole("button", { name: /^Details/ })
        .first()
        .click();
      await expect(settings.getByTestId("gateway-facts").locator("dt")).toHaveText(["Version"]);
      await expect(settings.getByText(/OpenClaw|T3 Code|gateway/)).toHaveCount(0);
      await picture(page, `settings-engine-details-dark-${size.name}.png`);
    });

    test("Subscriptions: an agent that couldn't be checked, with Check again", async ({ page }) => {
      const settings = await openSettings(page, "Providers");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) => ({ ...each, status: "unchecked" })),
          },
        }));
      });
      await expect(settings.getByText("Couldn't check Codex.")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Check again" })).toBeVisible();

      // 12px from its pill to the divider under it: its row ends there.
      const under = await settings
        .getByRole("button", { name: "Check again" })
        .evaluate(
          (pill) =>
            pill.closest("li")!.getBoundingClientRect().bottom -
            pill.getBoundingClientRect().bottom,
        );
      expect(under).toBe(12);
      await picture(page, `settings-engine-unchecked-dark-${size.name}.png`);
    });

    test("Subscriptions: Check again keeps focus while it looks, then gives it to the row", async ({
      page,
    }) => {
      const settings = await openSettings(page, "Providers");
      // Codex couldn't be checked, and the look Check again asks for waits until the test ends it.
      await page.evaluate(() => {
        const fixture = (window as unknown as { clawtrateFixture: Record<string, unknown> })
          .clawtrateFixture as {
          invoke(command: { type: string }): Promise<unknown>;
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
        const invoke = fixture.invoke.bind(fixture);
        const shown = window as unknown as { looks: number; endLook: () => void };
        shown.looks = 0;
        fixture.invoke = (command) => {
          if (command.type !== "refreshAccounts") return invoke(command);
          shown.looks += 1;
          return new Promise((resolve) => (shown.endLook = () => resolve(undefined)));
        };
        fixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) => ({ ...each, status: "unchecked" })),
          },
        }));
      });
      const look = settings.getByRole("button", { name: "Check again for Codex" });
      await look.focus();
      await page.keyboard.press("Enter");
      await expect(look).toHaveAttribute("aria-busy", "true");
      await expect(look).toHaveAttribute("aria-disabled", "true");
      await expect(look).toBeFocused();
      // Pressed again while it looks: nothing more is asked.
      await page.keyboard.press("Enter");
      expect(await page.evaluate(() => (window as unknown as { looks: number }).looks)).toBe(1);
      // The look finds Codex: the button goes, and its focus goes to Codex's row.
      await page.evaluate(() => {
        const shown = window as unknown as {
          clawtrateFixture: {
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
          endLook: () => void;
        };
        shown.clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) => ({ ...each, status: "ok" })),
          },
        }));
        shown.endLook();
      });
      await expect(look).toHaveCount(0);
      await expect(settings.locator('[data-account="codex:codex"]')).toBeFocused();
    });

    test("#3706: Usage: the limits alone, each plan's card beside its agent's logo", async ({
      page,
    }) => {
      const settings = await openSettings(page, "Usage");
      // The engine's subscriptions, as its client folds their limits.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        const resetAt = Date.parse("2026-11-20T12:00:00Z");
        clawtrateFixture.setState((state) => ({
          ...state,
          usage: {
            ...state.usage!,
            limits: {
              ...state.usage!.limits,
              providers: [
                {
                  provider: "claude",
                  account: "claude:claude",
                  displayName: "Claude Code",
                  windows: [{ label: "5-hour", usedPercent: 32, resetAt }],
                  error: null,
                },
                {
                  provider: "codex",
                  account: "codex:codex",
                  displayName: "Codex",
                  windows: [{ label: "Weekly", usedPercent: 64, resetAt }],
                  error: null,
                },
              ],
            },
          },
        }));
      });
      await expect(settings.getByRole("heading", { name: "Plan limits" })).toBeVisible();
      await expect(settings.getByText("Budgets")).toHaveCount(0);
      // One card, for the one plan the engine lists; Claude Code's limits belong to no plan here.
      const card = settings.getByTestId("limit");
      await expect(card).toHaveCount(1);
      await expect(card).toHaveAttribute("data-account", "codex:codex");
      await expect(card.locator('.sp-icon[data-logo="codex"] img')).toBeVisible();
      await expect(card.locator(".u-plan-name b")).toHaveText("Codex");
      // #4655: what is left of it, 36% of 64% used.
      await expect(card.locator(".u-quota b")).toHaveText("36%");
      await picture(page, `settings-engine-usage-dark-${size.name}.png`);
    });

    test("Updates: the app's own alone", async ({ page }) => {
      const settings = await openSettings(page, "Updates");
      await expect(settings.getByTestId("openclaw-updates")).toHaveCount(0);
      await picture(page, `settings-engine-updates-dark-${size.name}.png`);
    });

    // Where the keyboard goes as Settings moves between its sections (#2720): each move puts it on
    // the place it always has, and it never stops on Back to chats on the way. Every element that takes
    // focus is recorded.
    test("moving between sections from the keyboard, Back, and Escape: the keyboard goes where it always has, never by Close (#2720)", async ({
      page,
    }) => {
      await openFixture(page, ADMIN);
      await onEngine(page);
      // What opened Settings, given the keyboard back once it closes.
      const opener = size.phone
        ? page.getByRole("button", { name: "Back to bots" })
        : page.locator(".rail-top").getByRole("button", { name: "Search", exact: true });
      await opener.focus();
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      // It opens on General: wide, with the keyboard on its heading; at phone width, where the
      // list stands alone, on General in the list.
      await expect(
        size.phone
          ? settings.locator(".b-nav-item[aria-current]").first()
          : settings.locator("#b-section-title"),
      ).toBeFocused();
      const moves = () =>
        page.evaluate(() => {
          const w = window as unknown as { moves: string[] };
          return w.moves.splice(0);
        });
      await page.evaluate(() => {
        const moves: string[] = [];
        (window as unknown as { moves: string[] }).moves = moves;
        document.addEventListener("focusin", (event) => {
          const at = event.target as HTMLElement;
          moves.push(
            at.classList.contains("settings-close")
              ? "Close"
              : `${at.tagName} ${(at.getAttribute("aria-label") ?? at.textContent ?? "").trim()}`,
          );
        });
      });
      // Your iPhone is a way into Computers, not a section: its own check is #3737's.
      const sections = await settings
        .locator(".b-nav-item:not([data-testid='settings-your-phone'])")
        .allTextContents();
      expect(sections.length).toBeGreaterThan(3);
      for (const name of sections) {
        const item = settings.locator(".b-nav-item").filter({ hasText: name }).first();
        if (size.phone && !(await item.isVisible())) {
          // Back to the sections: the one left takes the keyboard.
          await settings.getByRole("button", { name: "Back to settings" }).focus();
          await moves();
          await page.keyboard.press("Enter");
          await expect(settings.locator(".b-nav-item[aria-current]").first()).toBeFocused();
          expect(await moves()).toEqual([
            `BUTTON ${(await settings.locator(".b-nav-item[aria-current]").first().textContent())!.trim()}`,
          ]);
        }
        await item.focus();
        await moves();
        await page.keyboard.press("Enter");
        const heading = settings.locator("#b-section-title");
        await expect(heading).toBeFocused();
        const title = (await heading.textContent())!.trim();
        expect(await moves()).toEqual([`H3 ${title}`]);
      }
      if (size.phone) {
        // At phone width Escape does what Back does: to the list first, with the keyboard on the
        // section it came from (#2849).
        await page.keyboard.press("Escape");
        await expect(settings.locator(".b-nav-item[aria-current]").first()).toBeFocused();
      }
      await page.keyboard.press("Escape");
      await expect(settings).toHaveCount(0);
      await expect(opener).toBeFocused();
      expect(await moves()).not.toContain("Close");
    });

    // Escape and Back are one: a page goes back to its section, at every width (#2921); at phone
    // width a section to the list, and the list to the chats; wide, the section to the chats (#2849).
    test("Escape from a page one level down goes back one level at a time, at every width (#2849, #2921)", async ({
      page,
    }) => {
      await openFixture(page, ADMIN);
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      const heading = settings.locator("#b-section-title");
      await settings.getByRole("button", { name: "Advanced", exact: true }).click();
      await settings.getByRole("button", { name: /^Credits and licenses/ }).click();
      await expect(heading).toHaveText("Credits and licenses");
      await page.keyboard.press("Escape");
      await expect(heading).toHaveText("Advanced");
      // As Back does: the keyboard on the row that opened the page.
      await expect(settings.getByRole("button", { name: /^Credits and licenses/ })).toBeFocused();
      await page.keyboard.press("Escape");
      if (size.phone) {
        await expect(heading).toBeHidden();
        const advanced = settings.locator(".b-nav-item[aria-current]").first();
        await expect(advanced).toHaveText("Advanced");
        await expect(advanced).toBeFocused();
        await page.keyboard.press("Escape");
      }
      await expect(settings).toHaveCount(0);
    });

    test("a bot's Settings tab: no binding waited for, no Runs on or Usage", async ({ page }) => {
      await openFixture(page, PANE);
      await onEngine(page);
      const tab = page.getByTestId("bot-settings");
      await expect(tab).toBeVisible();
      await expect(tab.getByTestId("settings-loading")).toHaveCount(0);
      await expect(tab.getByTestId("usage-row")).toHaveCount(0);
      await expect(tab.locator('[data-bs="runs-on"]')).toHaveCount(0);
      for (const shown of ["delete-bot", "duplicate-bot", "export-bot"])
        await expect(tab.locator(`[data-bs="${shown}"]`)).toBeVisible();
      await picture(page, `bot-settings-engine-dark-${size.name}.png`);
    });

    test("a bound bot: what it runs on, no fast mode or gateway line", async ({ page }) => {
      await openFixture(page, PANE);
      await onEngine(page, true);
      const tab = page.getByTestId("bot-settings");
      const row = tab.locator('[data-bs="subscription"]');
      const name = row.locator(".b-open-value > span:not(.agent-tile)");
      // The agent's own: its program's name alone.
      await expect(name).toHaveText("Codex");
      // Beside it, its agent's logo; the row's name is its own.
      await expect(row.locator('.b-open-value > .agent-tile[data-logo="codex"] svg')).toBeVisible();
      await expect(row).toHaveAccessibleName("Runs on, Codex. Open.");
      await expect(row).not.toContainText("Through Codex on this Mac.");
      await expect(tab.getByTestId("account-word")).toHaveCount(0);
      await expect(tab.getByRole("switch", { name: /Fast mode/ })).toHaveCount(0);
      await expect(tab.getByText(/gateway/)).toHaveCount(0);
      // Its model reports no effort levels: no Effort control, and Model takes the row.
      await expect(tab.getByTestId("effort-select")).toHaveCount(0);
      await picture(page, `bot-settings-bound-engine-dark-${size.name}.png`);
      // A subscription's longest name (60 characters) is never cut: it wraps, inside the row.
      const long = "Work subscription for the client projects of the design team";
      await page.evaluate((long) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "codex:work" ? { ...each, label: long, title: long } : each,
            ),
            bindings: state.accounts.bindings.map((each) =>
              each.botId === "otto" ? { ...each, account: "codex:work" } : each,
            ),
          },
        }));
      }, long);
      await expect(name).toHaveText(`Codex · ${long}`);
      expect(
        await name.evaluate((each) => {
          const box = each.getBoundingClientRect();
          const button = each.closest("button")!.getBoundingClientRect();
          return each.scrollWidth <= each.clientWidth && box.right <= button.right;
        }),
      ).toBe(true);
      // Its model menu: the one default and Refresh; nothing more to read.
      await tab.getByTestId("model-select").click();
      const menu = page.getByRole("menu", { name: "Model" });
      // An agent that marks no default: no detail under it.
      await expect(menu.getByRole("menuitemradio", { name: "Codex picks" })).toHaveText(
        "Codex picks",
      );
      await expect(menu.getByRole("menuitem", { name: /^Refresh/ })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: "View more" })).toHaveCount(0);
    });

    test("a bound bot whose agent lists its models: model, effort and fast mode", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page, true, true);
      const tab = page.getByTestId("bot-settings");
      await expect(tab.getByTestId("effort-select")).toHaveAccessibleName(
        "How hard it thinks: Medium",
      );
      await expect(tab.getByRole("switch", { name: "Fast mode" })).not.toBeChecked();
      await expect(tab.getByText(/gateway/)).toHaveCount(0);
      await picture(page, `bot-settings-models-engine-dark-${size.name}.png`);
      // Closed, the agent's default alone; open, the model it runs today under it.
      await expect(tab.getByTestId("model-select")).toHaveAccessibleName("Model: Codex picks");
      await expect(tab.getByTestId("model-select")).not.toContainText("today");
      await tab.getByTestId("model-select").click();
      const menu = page.getByRole("menu", { name: "Model" });
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        "Codex picksGPT-5.5 today",
        "GPT-5.5",
        "GPT-5.5 mini",
      ]);
      await expect(menu.getByRole("menuitem", { name: "View more" })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // A press the engine's client refuses because the model can't run fast: one line, in the
      // switch's place.
      await page.evaluate((refused) => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
          }
        ).clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = (command) =>
          command.type === "setBotFastMode" ? Promise.reject(new Error(refused)) : invoke(command);
      }, NO_FAST_MODE);
      await tab.getByRole("switch", { name: "Fast mode" }).click();
      await expect(tab.getByTestId("bot-fast-mode-refused")).toHaveText(
        "Codex picks: no fast mode. To use fast mode, choose a model that offers it.",
      );
      await expect(tab.getByRole("switch", { name: "Fast mode" })).toHaveCount(0);
      await expect(tab).not.toContainText("Couldn't change fast mode");
    });
  });

  test.describe(`Settings on the engine, light, at ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("Subscriptions: each through its program, beside that program's logo", async ({
      page,
    }) => {
      const settings = await inSettings(page, "light", ["Providers"]);
      await expect(settings.locator('.b-choice [data-logo="codex"] img')).toBeVisible();
      await expect(settings.locator('.b-logo[data-logo="none"]')).toHaveCount(0);
      await picture(page, `settings-engine-accounts-light-${size.name}.png`);
    });

    test("a bound bot's Settings tab: what it runs on beside its agent's logo", async ({
      page,
    }) => {
      await openFixture(page, PANE, "light");
      await onEngine(page, true);
      const row = page.getByTestId("bot-settings").locator('[data-bs="subscription"]');
      await expect(row.locator('.b-open-value > .agent-tile[data-logo="codex"] svg')).toBeVisible();
      await expect(row.locator(".b-open-value > span:not(.agent-tile)")).toHaveText("Codex");
      await picture(page, `bot-settings-bound-engine-light-${size.name}.png`);
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    if (theme === "dark")
      test.describe(`Mac access at ${size.name}`, () => {
        test.use(contextFor(size, theme));
        test.beforeEach(async ({ page }) => {
          await openFixture(page, PANE, theme);
          await onEngine(page, true);
          const tab = page.getByTestId("bot-settings");
          const toggle = tab.getByRole("switch", { name: "Can use this Mac" });
          await expect(toggle).toHaveCount(0);
          await page.evaluate(() => {
            const { clawtrateFixture: fixture } = window as unknown as {
              clawtrateFixture: { setState(change: (s: ClawtrateState) => ClawtrateState): void };
            };
            fixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, scopes: ["read", "operate", "manage", "owner"] },
              bots: state.bots.map((bot) =>
                bot.id === "otto" ? { ...bot, canUseMac: true } : bot,
              ),
            }));
          });
        });
        const changes = (page: Page) =>
          page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: { sent: { type: string }[] };
            };
            return clawtrateFixture.sent.filter((command) => command.type === "setBotComputer");
          });
        const off = expect.objectContaining({ type: "setBotComputer", botId: "otto", on: false });
        test("F-721 only a Mac with computer use offers a switch on the bot page", async ({
          page,
        }) => {
          const toggle = page.getByRole("switch", { name: "Can use this Mac" });
          await expect(toggle).toBeChecked();
          await toggle.scrollIntoViewIfNeeded();
          await picture(page, `mac-switch-dark-${size.name}.png`);
          await toggle.press("Space");
          await expect.poll(() => changes(page)).toEqual([off]);
        });
        test("#3348: a paired manager can turn a bot’s access off on the named Mac", async ({
          page,
        }) => {
          const tab = page.getByTestId("bot-settings");
          await pairedMac(page, "older");
          await expect(tab.getByTestId("bot-computer")).toHaveCount(0);
          await pairedMac(page);
          const remote = tab.getByRole("switch", { name: "Can use Studio Mac" });
          await expect(remote).toBeChecked();
          await remote.scrollIntoViewIfNeeded();
          await picture(page, `mac-paired-switch-dark-${size.name}.png`);
          await remote.press("Space");
          await expect.poll(() => changes(page)).toEqual([off]);
        });
      });

    test.describe(`Messages from other bots on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3550: every bot, every bot except those switched off, or no bot, each written to the bot's record", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        const others = await botMessagesOtto(page);
        const tab = page.getByTestId("bot-settings");
        const choice = tab.getByRole("button", { name: /^Messages from other bots: / });
        const shows = (words: string) =>
          expect(choice).toHaveAccessibleName(`Messages from other bots: ${words}`);
        const menu = page.getByRole("menu", { name: "Messages from other bots" });
        const choose = async (words: string) => {
          await choice.click();
          await menu.getByRole("menuitemradio", { name: words, exact: true }).click();
          await expect(menu).toHaveCount(0);
        };
        const line = tab.getByTestId("bot-messages-line");
        const switches = tab.getByTestId("bot-messages-bot").getByRole("switch");
        const asked = () =>
          page.evaluate(() =>
            (window as unknown as { asked: { closedTo: unknown }[] }).asked.map(
              (command) => command.closedTo,
            ),
          );
        await shows("Every bot");
        await expect(line).toHaveText("Any of your other bots can message Otto.");
        await expect(choice).toHaveAccessibleDescription(
          "Any of your other bots can message Otto.",
        );
        await expect(switches).toHaveCount(0);
        await tab.getByTestId("bot-messages").scrollIntoViewIfNeeded();
        await picture(page, `bot-messages-every-engine-${theme}-${size.name}.png`);

        // Every bot except…, by the keyboard: each bot on; switching one off leaves it out.
        await choice.press("ArrowDown");
        await expect(
          menu.getByRole("menuitemradio", { name: "Every bot", exact: true }),
        ).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(choice).toBeFocused();
        await choice.press("Enter");
        await expect(menu.getByRole("menuitemradio")).toHaveText([
          "Every bot",
          "Every bot except…",
          "No bot",
        ]);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await expect(choice).toBeFocused();
        await shows("Every bot except…");
        await expect(line).toHaveText("Bots switched off can't message Otto.");
        await expect(switches).toHaveCount(others.length);
        await expect(tab.getByRole("switch", { name: "main", exact: true })).toHaveCount(0);
        await expect(switches.first()).toBeChecked();
        await switches.first().click();
        await expect(switches.first()).not.toBeChecked();
        await expect(switches.nth(1)).toBeChecked();
        await tab.getByTestId("bot-messages").scrollIntoViewIfNeeded();
        await picture(page, `bot-messages-except-engine-${theme}-${size.name}.png`);

        await choose("No bot");
        await expect(line).toHaveText("No other bot can message Otto.");
        await expect(switches).toHaveCount(0);
        await choose("Every bot");
        await shows("Every bot");
        expect(await asked()).toEqual([[others[0]], "all", null]);
      });

      test("#5170: the keyboard is back in a choice after its save and after a press on an empty spot, unless something else has it", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        await botMessagesOtto(page);
        // Each save waits for `answer`.
        await page.evaluate(() => {
          const shown = window as unknown as {
            clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
            answer: () => void;
          };
          const fixture = shown.clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            if (command.type === "setBotClosedTo")
              await new Promise<void>((done) => (shown.answer = done));
            return invoke(command);
          };
        });
        const answer = () =>
          page.evaluate(() => (window as unknown as { answer: () => void }).answer());
        const tab = page.getByTestId("bot-settings");
        const choice = tab.getByRole("button", { name: /^Messages from other bots: / });
        const checked = page.getByRole("menuitemradio", { checked: true });
        // Chosen by the keyboard, and saved.
        await choice.press("ArrowDown");
        await expect(checked).toBeFocused();
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        await expect(choice).toBeDisabled();
        await answer();
        await expect(choice).toBeEnabled();
        await expect(choice).toHaveAccessibleName("Messages from other bots: No bot");
        await expect(choice).toBeFocused();
        // Moved on while it saves: the keyboard stays where the person took it.
        const other = tab.getByTestId("bot-ask-first").getByRole("switch");
        await pickFrom(choice, "Every bot");
        await expect(choice).toBeDisabled();
        await other.focus();
        await answer();
        await expect(choice).toBeEnabled();
        await expect(other).toBeFocused();
        // So does the panel around it, which a press on it takes the keyboard to.
        const line = tab.getByTestId("bot-messages-line");
        const press = () => line.click({ position: { x: 2, y: 2 } });
        await pickFrom(choice, "No bot");
        await expect(choice).toBeDisabled();
        await press();
        await expect(page.locator("#work-tabpanel-settings")).toBeFocused();
        await answer();
        await expect(choice).toBeEnabled();
        await expect(page.locator("#work-tabpanel-settings")).toBeFocused();
        // A press on an empty spot closes the menu.
        await choice.click();
        await expect(checked).toBeFocused();
        await press();
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(choice).toBeFocused();
        // Turned off while its menu is open, and on again.
        const manages = (canManage: boolean) =>
          page.evaluate((canManage) => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, canManage },
            }));
          }, canManage);
        await choice.click();
        await expect(checked).toBeFocused();
        await manages(false);
        await expect(choice).toBeDisabled();
        await expect(page.getByRole("menu")).toHaveCount(0);
        await manages(true);
        await expect(choice).toBeEnabled();
        await expect(choice).toBeFocused();
      });
    });

    test.describe(`Daily run limit on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));
      const at = (page: Page) => {
        const tab = page.getByTestId("bot-settings");
        return {
          card: tab.getByTestId("bot-run-limit"),
          toggle: tab.getByRole("switch", { name: "Daily run limit" }),
          number: tab.getByRole("spinbutton", { name: "Runs a day" }),
          used: tab.getByTestId("bot-runs-used"),
        };
      };

      test("#4319: off until a person turns it on, then a number of runs a day saved as they leave it", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        const { card, toggle, number, used } = at(page);
        // An engine from before keeps no limit, so there is none to set.
        await expect(page.getByTestId("bot-ask-first")).toBeVisible();
        await expect(card).toHaveCount(0);
        await runLimit(page, null, 7);
        await expect(toggle).not.toBeChecked();
        await expect(card).toContainText("Otto runs as often as its routines and other bots ask.");
        await expect(number).toHaveCount(0);
        await card.scrollIntoViewIfNeeded();
        await picture(page, `bot-settings-limit-off-engine-${theme}-${size.name}.png`);

        await toggle.click();
        await expect(toggle).toBeChecked();
        await expect(number).toHaveValue("20");
        await expect(used).toHaveText("7 of 20 used today. Starts again at midnight.");
        await card.scrollIntoViewIfNeeded();
        await picture(page, `bot-settings-limit-on-engine-${theme}-${size.name}.png`);

        await number.fill("30");
        await number.press("Tab");
        await expect(used).toHaveText("7 of 30 used today. Starts again at midnight.");
        await toggle.click();
        await expect(number).toHaveCount(0);
        expect(
          await page.evaluate(() =>
            (window as unknown as { asked: { runsADay: unknown }[] }).asked.map(
              ({ runsADay }) => runsADay,
            ),
          ),
        ).toEqual([20, 30, null]);
      });

      test("#4319: at its limit and past it, and when it starts again", async ({ page }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        await runLimit(page, 20, 20);
        const { card, used } = at(page);
        await expect(used).toHaveText("All 20 used today. Starts again at midnight.");
        await card.scrollIntoViewIfNeeded();
        await picture(page, `bot-settings-limit-used-engine-${theme}-${size.name}.png`);

        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        await runLimit(page, 20, 23, 3);
        await expect(used).toHaveText("23 used today, 3 over the limit. Starts again at 3:00 AM.");
        await card.getByRole("button", { name: "About Daily run limit" }).click();
        await expect(card.getByRole("note")).toHaveText(
          "Your own messages always run, and count. A run that has started is never cut short. At the limit, Otto can't start tasks of its own either.",
        );
        await card.scrollIntoViewIfNeeded();
        await picture(page, `bot-settings-limit-over-engine-${theme}-${size.name}.png`);
      });

      if (size.name === "1440")
        test("#4319: Change limit under the chat's line lands on the number", async ({ page }) => {
          await openFixture(page, PANE, theme);
          await onEngine(page, true);
          await runLimit(page, 20, 20);
          await runsUsedLine(page);
          await page
            .getByTestId("transcript")
            .getByRole("button", { name: "Change limit" })
            .click();
          await expect(at(page).number).toBeFocused();
          await expect(at(page).number).toBeInViewport();
        });
    });

    test.describe(`Ask before changes on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("off for a bot that never asks; a press turns it on from the record", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        await asksFirst(page, "full");
        const tab = page.getByTestId("bot-settings");
        const row = tab.getByTestId("bot-ask-first");
        const toggle = tab.getByRole("switch", { name: "Ask before changes" });
        await expect(toggle).not.toBeChecked();
        await expect(tab.getByTestId("bot-ask-first-line")).toHaveText(
          "Otto can change or delete files and run commands without checking with you. " +
            "A change here applies from the next run. To end a run, open its chat and press Stop.",
        );
        await row.scrollIntoViewIfNeeded();
        await picture(page, `bot-settings-ask-off-engine-${theme}-${size.name}.png`);

        await toggle.click();
        await expect(toggle).toBeChecked();
        await expect(toggle).toBeEnabled();
        const asked = () => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked);
        expect(await asked()).toEqual([
          expect.objectContaining({ type: "setBotPermissions", botId: "otto", permissions: "ask" }),
        ]);
        await picture(page, `bot-settings-ask-on-engine-${theme}-${size.name}.png`);

        // A refused write: the engine's sentence in the row, and the switch back at the record's.
        await page.evaluate(() => {
          (window as unknown as { refuse: string }).refuse = "That bot does not exist.";
        });
        await toggle.click();
        await expect(tab.getByTestId("bot-ask-first-line")).toHaveText("That bot does not exist.");
        await expect(toggle).toBeChecked();
        expect(await asked()).toHaveLength(2);
      });

      test("with its program too old to ask, the switch says what to update", async ({ page }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        await asksFirst(page, "ask");
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            accounts: {
              ...state.accounts,
              accounts: state.accounts.accounts.map((each) => ({ ...each, programNeeds: "asks" })),
            },
          }));
        });
        const tab = page.getByTestId("bot-settings");
        await expect(tab.getByTestId("bot-ask-first-line")).toHaveText(
          /^Update .+ on this Mac to use Ask before changes\.$/,
        );
        await expect(tab.getByRole("switch", { name: "Ask before changes" })).toBeEnabled();
        await tab.getByTestId("bot-ask-first").scrollIntoViewIfNeeded();
        await picture(page, `bot-settings-cant-ask-engine-${theme}-${size.name}.png`);
      });

      test("a viewer who can't manage the bot sees its state, and can't press", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, true);
        await asksFirst(page, "ask");
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, canManage: false },
          }));
        });
        const toggle = page
          .getByTestId("bot-settings")
          .getByRole("switch", { name: "Ask before changes" });
        await expect(toggle).toBeChecked();
        await expect(toggle).toBeDisabled();
        await toggle.click({ force: true });
        expect(
          await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked),
        ).toEqual([]);
      });
    });
  }
}
