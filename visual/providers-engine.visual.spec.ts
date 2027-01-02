// On the engine, what a bot runs on, dark, at 1440 and at phone width: its Runs on row with the
// tightest limit, the sheet that moves it in one press, Settings › Subscriptions with each
// subscription's plan and bots (and amber when signed out) and the one new bots start on, and one
// subscription's page, where a name is changed, new bots are started on it, and it is removed with
// its bots moved, each in one write. Add a subscription, where the engine can start the sign-in,
// adds a named one from its own page; a long name wraps whole in the Runs on sheet. The
// subscriptions are made up, as the engine's client folds them (packages/engine-client/src/fold).
import { test, type Locator, type Page } from "@playwright/test";
import type { BotBinding, ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import { SUBSCRIPTION_NAME_MAX_CHARS } from "../packages/engine/src/wire/frames.ts";
import { signedOutRun } from "./engine-subscriptions.ts";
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
  pictureOnly,
} from "./fixture.ts";

const stamp = expect.objectContaining({ target: expect.any(Number), hello: expect.any(Number) });

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;
const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

/**
 * Otto on Claude Code's own (Max, 62% left), Marlow on an added Claude Code "Work" (Team, 94%
 * left), Pip on Codex's own (Plus, 12% left), every other bot on Claude Code's own; an added Codex "Side project" with no bot. New
 * bots start on Claude Code's own.
 * `signedOut`: Codex's own is signed out, and the engine's agent rows say so. `none`: no subscription at all. `changed`: Work's folder
 * has moved or changed, on the owner's own app. An added one carries the engine's longest name, as
 * the engine's client folds it.
 */
async function providers(page: Page, signedOut = false, none = false, changed = false) {
  const shown = { signedOut, none, changed, nameMax: SUBSCRIPTION_NAME_MAX_CHARS };
  await page.evaluate(({ signedOut, none, changed, nameMax }) => {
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
    const accounts = none
      ? []
      : [
          account("claude:claude", { plan: "max", startsHere: true }),
          account("codex:codex", { plan: "plus", status: signedOut ? "missing" : "ok" }),
          account("claude:work", {
            label: "Work",
            plan: "team",
            nameMax,
            ...(changed ? { homeChanged: true as const } : {}),
          }),
          account("codex:side", { label: "Side project", nameMax }),
        ];
    const now = Date.now();
    const limit = (usedPercent: number, minutes: number | null) => ({
      label: "5-hour",
      usedPercent,
      resetAt: minutes === null ? null : now + minutes * 60_000,
    });
    const limits = [
      [
        "claude:claude",
        "Claude Code",
        [limit(38, 134), { ...limit(29, 4 * 24 * 60), label: "Weekly" }],
      ],
      ["codex:codex", "Codex", [limit(88, 38)]],
      ["claude:work", "Work", [limit(6, null)]],
    ] as const;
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
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          ...(changed ? { scopes: ["read", "operate", "manage", "owner"] } : {}),
        },
        ...(signedOut
          ? {
              engineAgents: (["claude", "codex"] as const).map((agent) => ({
                agent,
                state: agent === "codex" ? ("not-signed-in" as const) : ("ready" as const),
                canInstall: true,
                canSignIn: true,
                installCommand: null,
                installing: false,
                installUnfinished: false,
                signingIn: false,
                lastSignIn: null,
              })),
            }
          : {}),
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          accounts,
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
            bound("marlow", "claude:work"),
            bound("pip", "codex:codex"),
            // Every bot the engine has runs on one.
            ...state.bots
              .filter((bot) => !["otto", "marlow", "pip"].includes(bot.id))
              .map((bot) => bound(bot.id, "claude:claude")),
          ],
        },
        usage: {
          ...state.usage!,
          limits: {
            status: "ok",
            updatedAt: now,
            refreshing: false,
            providers: limits.map(([account, displayName, windows]) => ({
              provider: account.split(":")[0]!,
              displayName,
              windows: [...windows],
              error: null,
              account,
            })),
          },
        },
      };
    });
  }, shown);
}

/**
 * Every bridge command from here on, kept on the page; each answered as the fixture would, or with
 * `held`, never.
 */
async function keepCommands(page: Page, held = false) {
  await page.evaluate((held) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const kept = window as unknown as { commands: { type: string }[] };
    kept.commands = [];
    fixture.invoke = (command) => {
      kept.commands.push(command);
      return held
        ? new Promise(() => {})
        : Promise.resolve(command.type === "readBotChanges" ? [] : undefined);
    };
  }, held);
}
/** Every bridge command from here on, sent or invoked, kept on the page and answered as done. */
async function keepEveryCommand(page: Page) {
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
/** Every bridge command from here on kept, each answered only when `refuseHeld` says. */
async function holdCommands(page: Page) {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const kept = window as unknown as {
      commands: { type: string }[];
      held: ((error: Error) => void)[];
    };
    kept.commands = [];
    kept.held = [];
    fixture.invoke = (command) => {
      kept.commands.push(command);
      return new Promise((_, reject) => kept.held.push(reject));
    };
  });
}
/** Refuses the held command at `index` with the engine's `sentence`. */
const refuseHeld = (page: Page, index: number, sentence: string) =>
  page.evaluate(
    ([index, sentence]) =>
      (window as unknown as { held: ((error: Error) => void)[] }).held[index as number]!(
        new Error(sentence as string),
      ),
    [index, sentence] as const,
  );
/** Work's and Side project's folders as the record says them, moved or not. */
const markChanged = (page: Page, ids: string[]) =>
  page.evaluate((ids) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) => {
          const { homeChanged: _, ...rest } = each;
          return ids.includes(each.id) ? { ...rest, homeChanged: true as const } : rest;
        }),
      },
    }));
  }, ids);
/** Every bridge command from here on refused with the engine's `sentence`. */
async function refuseCommands(page: Page, sentence: string) {
  await page.evaluate((sentence) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    fixture.invoke = () => Promise.reject(new Error(sentence));
  }, sentence);
}
/** The engine's refusal in the page's alert line, grey as a hint is, never amber or red. */
async function expectGreyRefusal(page8: Locator, sentence: string) {
  const line = page8.getByRole("alert");
  await expect(line).toHaveText(sentence);
  await expect(line).toHaveClass("b-hint");
}
/** The commands kept, but reads of who changed a bot and of the bots' jobs. */
const commands = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { commands: Record<string, unknown>[] }).commands.filter(
      (each) => each.type !== "readBotJob" && each.type !== "readBotChanges",
    ),
  );

/** The moves alone of the commands kept: a screen that lists models reads them too. */
const moves = async (page: Page) =>
  (await commands(page)).filter((each) => each.type === "changeBotAccount");

/**
 * Otto's chat, its last turn stopped by Claude Code's own usage limit, which resets at 7:20 PM
 * (`forNow`: the agent gave no time). The record says the first of `out` is used up until then and
 * the rest until an hour later, and the turn failed on that limit. `movedTo`: Otto has since been
 * moved onto that subscription.
 */
async function usedUp(
  page: Page,
  out: string[],
  {
    forNow = false,
    movedTo,
    access = "admin",
  }: { forNow?: boolean; movedTo?: string; access?: "admin" | "read" } = {},
) {
  await openFixture(page, `scene=not-run-no-account&access=${access}&${OTTO_DISK}`);
  await expect(page.getByTestId("turn-error")).toBeVisible();
  await providers(page);
  const shown = { out, forNow, ...(movedTo === undefined ? {} : { movedTo }) };
  await page.evaluate(({ out, forNow, movedTo }) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const until = forNow ? null : Date.parse("2026-11-16T19:20:00-05:00");
    const untilOf = (index: number) =>
      until === null || index === 0 ? until : until + 60 * 60_000;
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) =>
          out.includes(each.id) ? { ...each, out: { until: untilOf(out.indexOf(each.id)) } } : each,
        ),
        bindings: state.accounts.bindings.map((each) =>
          each.botId === "otto" && movedTo !== undefined
            ? { ...each, account: movedTo, primary: `claude/default@${movedTo}` }
            : each,
        ),
      },
      transcripts: Object.fromEntries(
        Object.entries(state.transcripts).map(([key, transcript]) => [
          key,
          {
            ...transcript,
            runs: transcript.runs.map((run) =>
              run.error
                ? {
                    ...run,
                    error: {
                      message: "Usage limit reached.",
                      kind: "usage-limit",
                      ...(until === null ? {} : { resetsAt: until }),
                      // The one it ran on, as the record kept it.
                      subscription: out[0]!.split(":")[1]!,
                    },
                  }
                : run,
            ),
          },
        ]),
      ),
    }));
  }, shown);
}

/** The turn `usedUp` stopped, as one OpenCode's free models stopped, with Otto on OpenCode. */
async function freeModelsUsedUp(page: Page, model?: string) {
  await page.evaluate((model) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => {
      const runs = Object.values(state.transcripts).flatMap((each) => each.runs);
      const until = runs.find((run) => run.error)?.error?.resetsAt ?? null;
      const [other] = state.accounts.accounts;
      return {
        ...state,
        accounts: {
          ...state.accounts,
          accounts: [
            ...state.accounts.accounts,
            {
              ...other!,
              ...{ id: "opencode:opencode", provider: "opencode", subscription: "opencode" },
              ...{ title: "OpenCode", detail: "Through OpenCode on this Mac.", status: "unknown" },
              out: { until },
            },
          ],
          bindings: state.accounts.bindings.map((each) =>
            each.botId === "otto"
              ? {
                  ...{ ...each, account: "opencode:opencode", provider: "opencode" },
                  ...(model !== undefined && { model, primary: `opencode/${model}` }),
                }
              : each,
          ),
        },
        transcripts: Object.fromEntries(
          Object.entries(state.transcripts).map(([key, transcript]) => [
            key,
            {
              ...transcript,
              runs: transcript.runs.map((run) =>
                run.error
                  ? { ...run, error: { ...run.error, free: true, subscription: "opencode" } }
                  : run,
              ),
            },
          ]),
        ),
      } as ClawtrateState;
    });
  }, model);
}

/**
 * Otto on Work, its turn stopped by Work's usage limit, on a page clock stopped a minute after the
 * fixture's time. The turn's own reset and Work's mark are each 12,345 ms after that plus `turnAt`
 * and `markAt`, or not known (null); every command from then on is kept.
 */
async function usedUpAt(page: Page, turnAt: number | null, markAt: number | null) {
  await page.clock.install({ time: NOW });
  await usedUp(page, ["claude:work"], { movedTo: "claude:work" });
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  await page.clock.setSystemTime(new Date(NOW.getTime() + 60_000));
  await page.evaluate(
    ({ turnAt, markAt }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      const due = Date.now() + 12_345;
      clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          accounts: state.accounts.accounts.map((each) =>
            each.id === "claude:work"
              ? { ...each, out: { until: markAt === null ? null : due + markAt } }
              : each,
          ),
        },
        transcripts: Object.fromEntries(
          Object.entries(state.transcripts).map(([key, transcript]) => [
            key,
            {
              ...transcript,
              runs: transcript.runs.map((run) => {
                if (!run.error) return run;
                const { resetsAt: _, ...error } = run.error;
                return {
                  ...run,
                  error: turnAt === null ? error : { ...error, resetsAt: due + turnAt },
                };
              }),
            },
          ]),
        ),
      }));
    },
    { turnAt, markAt },
  );
  await keepEveryCommand(page);
}

/** The subscription `id`'s program is no longer on the computer, as the engine's client folds it. */
const notFound = (page: Page, id: string) =>
  page.evaluate((id) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) =>
          each.id === id
            ? { ...each, status: "not-found" as const, detail: "Through Claude Code." }
            : each,
        ),
      },
    }));
  }, id);

async function openProviders(page: Page, signedOut = false, none = false, changed = false) {
  await openFixture(page, ADMIN);
  await providers(page, signedOut, none, changed);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Providers/ })
    .first()
    .click();
  await expect(settings.locator("#b-section-title")).toHaveText("Providers");
  return settings;
}

/** What the list says of a removed subscription's folder on this Mac, by what became of it. */
const FOLDER_LINES = {
  deleted:
    "Subscription removed. Clawtrate deleted the empty folder on this Mac. You may still be signed in.",
  gone: "Subscription removed. Its folder on this Mac was already gone. You may still be signed in.",
  kept: "Subscription removed. Clawtrate kept the folder on this Mac because it may contain your files. Sign-in data may still be there.",
  given:
    "Subscription removed. Clawtrate left the folder you chose on this Mac untouched. Sign-in data may still be there.",
  unchecked:
    "Subscription removed. Clawtrate couldn't check the folder on this Mac. You may still be signed in.",
  unknown:
    "Subscription removed. Clawtrate couldn't confirm whether the folder on this Mac was removed. You may still be signed in.",
};
const HOME = "/srv/clawtrate/subscriptions/w";

type Removals = {
  clawtrateFixture: {
    invoke(command: { type: string; profileId?: string }): Promise<unknown>;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
  removals: { profileId: string; answer: (answer: unknown) => void }[];
};

/** Every removal from here on waits for its answer, given by `answerRemoval`, in pressed order. */
async function holdRemovals(page: Page) {
  await page.evaluate(() => {
    const held = window as unknown as Removals;
    held.removals = [];
    held.clawtrateFixture.invoke = (command) =>
      command.type === "disconnectAccount"
        ? new Promise((answer) => held.removals.push({ profileId: command.profileId!, answer }))
        : Promise.resolve(undefined);
  });
}

/** The `index`-th removal's subscription leaves the list, as the shell says once it is removed. */
async function shellDrops(page: Page, index: number) {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Removals).removals.length))
    .toBeGreaterThan(index);
  await page.evaluate((index) => {
    const held = window as unknown as Removals;
    const { profileId } = held.removals[index]!;
    held.clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.filter((each) => each.id !== profileId),
      },
    }));
  }, index);
}

/**
 * The `index`-th removal pressed answers, its folder's outcome as given. As the client does, the
 * answer comes after the shell has dropped the subscription, unless `shell` is false: an answer
 * from a machine no longer connected changes nothing this one lists.
 */
async function answerRemoval(
  page: Page,
  index: number,
  folder: { outcome: string; home?: string },
  shell = true,
) {
  if (shell) await shellDrops(page, index);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Removals).removals.length))
    .toBeGreaterThan(index);
  await page.evaluate(
    ([index, folder]) =>
      (window as unknown as Removals).removals[index as number]!.answer({ folder }),
    [index, folder] as const,
  );
}

/** Codex · Side project removed from its page, the `held`-th removal sent. */
async function removeSide(page: Page, settings: Locator, held = 0) {
  await settings.locator('[data-account="codex:side"]').click();
  await settings.locator('[data-bs="remove-subscription"]').click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Removals).removals.length))
    .toBe(held + 1);
}

/** Another engine on another machine, connected now in place of this one. */
const ANOTHER_MACHINE = { computer: "Ben's Mac", gatewayId: "engine-b", nextTarget: true };

async function setConnection(
  page: Page,
  change: { computer: string; gatewayId?: string; nextTarget?: boolean },
) {
  await page.evaluate((change) => {
    (window as unknown as Removals).clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        computer: change.computer,
        ...(change.gatewayId === undefined ? {} : { gatewayId: change.gatewayId }),
        ...(change.nextTarget ? { target: state.connection.target + 1 } : {}),
      },
    }));
  }, change);
}

/** Two frames: whatever an answer would do to the screen, and to focus, has been done. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`What a bot runs on, on the engine, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#8666: the owner can review the engine update without resetting the free model choice", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await page.evaluate(() => {
        (window as unknown as Removals).clawtrateFixture.setState((state) => {
          // The engine inside the app updates with the app. This one has an update of its own.
          const { bundledEngine: _inApp, ...connection } = state.connection;
          return {
            ...state,
            connection: { ...connection, serverVersion: "9.0.0" },
            engineUpdate: { phase: "available", current: "9.0.0", newest: "9.1.0" },
            freeModelChoice: "legacy",
          };
        });
      });
      const row = settings.getByTestId("free-models-choice");
      const view = row.getByRole("button", { name: "View engine updates" });
      await expect(row).toContainText(
        "The engine on this Mac needs an update to change this choice.",
      );
      await expect(row.getByRole("button")).toHaveCount(1);
      await view.scrollIntoViewIfNeeded();
      await picture(page, `providers-engine-needed-dark-${size.name}.png`);
      await keepEveryCommand(page);
      await view.click();
      await expect(settingsPage(page).getByTestId("updates-computers")).toContainText("9.1.0");
      expect(
        (await commands(page)).filter(
          ({ type }) => type === "resetFreeModels" || type === "updateEngine",
        ),
      ).toEqual([]);
    });

    test("#6461: Providers lets the owner ask again on this computer and retry a refused change", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      const choice = settings.getByTestId("free-models-choice");
      const ask = choice.getByRole("button", { name: "Ask again for new bots" });
      await expect(choice).toHaveCount(0);
      const saved = (value: "chosen" | "legacy" | null) =>
        page.evaluate((value) => {
          (window as unknown as Removals).clawtrateFixture.setState((state) => {
            const { freeModelChoice: _previous, ...rest } = state;
            return { ...rest, ...(value && { freeModelChoice: value }) };
          });
        }, value);
      await saved("legacy");
      await expect(choice).toContainText(
        "The engine on this Mac needs an update to change this choice.",
      );
      await expect(ask).toHaveCount(0);
      await saved("chosen");
      await expect(ask).toBeEnabled();
      await ask.scrollIntoViewIfNeeded();
      await picture(page, `providers-free-models-dark-${size.name}.png`);
      await holdCommands(page);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as Removals;
        Object.assign(fixture, { send: fixture.invoke });
      });
      await ask.click();
      await expect(ask).toBeDisabled();
      await expect
        .poll(() => commands(page))
        .toMatchObject([{ type: "resetFreeModels", stamp: expect.any(Object) }]);
      await refuseHeld(page, 0, "Disconnected");
      await expect(settings.getByRole("alert")).toContainText("Try again");
      await expect(ask).toBeEnabled();

      await keepEveryCommand(page);
      await ask.click();
      await expect.poll(() => commands(page)).toMatchObject([{ type: "resetFreeModels" }]);
      await saved(null);
      await expect(choice).toHaveCount(0);
      await expect(settings.getByTestId("providers")).toBeVisible();
    });

    test("a bot's Runs on row: its agent, its subscription and the tightest limit", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await providers(page);
      const row = page.getByTestId("bot-settings").locator('[data-bs="subscription"]');
      await expect(row).toHaveAccessibleName(
        "Runs on, Claude Code, 62% left, resets in 2 h 14 min. Open.",
      );
      await expect(row.locator('.agent-tile[data-logo="claude-code"] svg')).toBeVisible();
      // "Runs on", then what it runs on, beside it or under it, then the limit last. By their
      // bottoms: beside it, the logo's tile stands taller than the title.
      const bottom = (selector: string) =>
        row.locator(selector).evaluate((each) => each.getBoundingClientRect().bottom);
      const title = await bottom(".b-row-main");
      const value = await bottom(".b-open-value");
      const limit = await bottom(".b-runs-on-line");
      expect(value).toBeGreaterThanOrEqual(title);
      expect(limit).toBeGreaterThan(value);
      await picture(page, `providers-runs-on-dark-${size.name}.png`);
    });

    test("the sheet: every subscription with what's left; a yes moves the bot", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await providers(page);
      await page.getByTestId("bot-settings").locator('[data-bs="subscription"]').click();
      const sheet = page.getByRole("dialog", { name: "Otto runs on" });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("radio")).toHaveCount(4);
      await expect(sheet.getByRole("radio", { checked: true })).toContainText("Max");
      await expect(sheet.getByText("12% left, resets in 38 min")).toHaveAttribute(
        "data-tone",
        "warn",
      );
      await expect(
        sheet.getByText(
          "Otto moves from your next message. Messages you already sent finish where they started.",
        ),
      ).toBeVisible();
      await expect(sheet.getByText("Add a subscription")).toHaveCount(0);
      await picture(page, `providers-runs-on-sheet-dark-${size.name}.png`);

      await keepCommands(page);
      await sheet.getByRole("radio", { name: /^Claude Code\s·\sWork/ }).click();
      // Said before anything is written: where the open chat's next message goes, and what with it.
      const change = page.getByRole("alertdialog", { name: /^Change to Claude Code\s·\sWork\?$/ });
      await expect(change).toContainText(
        /Your next message in this chat uses Claude Code\s·\sWork\. The conversation so far goes along\./,
      );
      expect(await commands(page)).toEqual([]);
      await change.getByRole("button", { name: "Change", exact: true }).click();
      await expect(sheet).toHaveCount(0);
      // One write: the subscription chosen, with the bot's model kept.
      expect(await commands(page)).toEqual([
        expect.objectContaining({
          type: "changeBotAccount",
          botId: "otto",
          account: "claude:work",
          provider: "claude",
          model: "default",
          effort: null,
        }),
      ]);
    });

    test("Settings › Subscriptions: each subscription, its plan and its bots", async ({ page }) => {
      const settings = await openProviders(page);
      const rows = settings.getByTestId("providers").locator(".b-choice");
      await expect(rows).toHaveText([
        "Claude CodeDefaultClaude MaxSigned in+1",
        "Claude Code · WorkClaude Team",
        "CodexChatGPT PlusSigned in",
        "Codex · Side projectNo bots",
      ]);
      await expect(
        settings.getByTestId("providers").getByText("Default", { exact: true }),
      ).toHaveCount(1);
      for (const gone of ["See usage", "Add a subscription", "Sign in"])
        await expect(settings.getByText(gone)).toHaveCount(0);
      await picture(page, `providers-list-dark-${size.name}.png`);
    });

    test("#4119: Add a subscription: its agent, its name, and the new folder it makes", async ({
      page,
    }) => {
      // The engine's agent rows say both can be signed in on this Mac.
      const settings = await openProviders(page, true);
      const open = settings.locator('[data-page="add-subscription"]');
      await expect(open).toHaveText("Add account");
      await open.click();
      await expect(settings.locator("#b-section-title")).toHaveText("Add a subscription");
      const add = settings.getByTestId("add-subscription");
      await expect(add.getByRole("radio")).toHaveText([
        "Claude CodeClaude plan",
        "CodexChatGPT plan",
      ]);
      await expect(add.getByRole("radio", { checked: true })).toHaveText("Claude CodeClaude plan");
      // Focus goes to the Name box, inside a group named by the page's title.
      await expect(add).toHaveAttribute("role", "group");
      await expect(add).toHaveAccessibleName("Add a subscription");
      const name = add.getByRole("textbox", { name: "Name" });
      await expect(name).toBeFocused();
      await expect(name).toHaveAttribute("placeholder", "Work");
      await expect(name).toHaveAccessibleDescription(
        "You sign in next. Your other subscriptions stay as they are.",
      );
      const button = add.locator('[data-bs="add-subscription"]');
      await expect(button).toHaveText("Add");
      await expect(button).toBeDisabled();
      await add.getByRole("radio", { name: "Codex" }).click();
      await name.fill("Personal 2");
      await expect(button).toBeEnabled();
      await picture(page, `providers-add-dark-${size.name}.png`);

      // One press, one write; the engine's answer names the new one, whose page opens.
      await page.evaluate(() => {
        const held = window as unknown as Removals & { commands: { type: string }[] };
        held.commands = [];
        held.clawtrateFixture.invoke = (command) => {
          held.commands.push(command);
          if (command.type !== "addSubscription") return Promise.resolve(undefined);
          held.clawtrateFixture.setState((state) => ({
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [
                ...state.accounts.accounts,
                {
                  ...state.accounts.accounts.find((each) => each.id === "codex:side")!,
                  id: "codex:new",
                  subscription: "new",
                  label: "Personal 2",
                },
              ],
            },
          }));
          return Promise.resolve({ profileId: "codex:new" });
        };
      });
      await button.click();
      await expect(settings.locator("#b-section-title")).toHaveText("Codex · Personal 2");
      expect(await commands(page)).toEqual([
        expect.objectContaining({ type: "addSubscription", agent: "codex", name: "Personal 2" }),
      ]);
      // Adding moves no bot and leaves where new bots start.
      await expect(settings.getByTestId("subscription")).toContainText("None yet");
      await expect(settings.getByRole("switch", { name: "New bots start here" })).not.toBeChecked();
    });

    test("#4119: Add a subscription says a name that is taken, or the engine's own refusal, in the grey line's place", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      await settings.locator('[data-page="add-subscription"]').click();
      const add = settings.getByTestId("add-subscription");
      const name = add.getByRole("textbox", { name: "Name" });
      await name.fill("work");
      await page.evaluate(() => {
        (window as unknown as Removals).clawtrateFixture.invoke = () =>
          Promise.reject(new Error("Another subscription of that agent has that name."));
      });
      await add.locator('[data-bs="add-subscription"]').click();
      const taken = "You already have Claude Code · Work.";
      await expect(add.getByRole("alert")).toHaveText(taken);
      await expect(name).toHaveAccessibleDescription(taken);
      await expect(name).toHaveAttribute("aria-invalid", "true");
      await expect(add.getByText("You sign in next.")).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Add a subscription");
      await picture(page, `providers-add-refused-dark-${size.name}.png`);
      // Any other refusal is in the engine's words, though the list has that name.
      await page.evaluate(() => {
        (window as unknown as Removals).clawtrateFixture.invoke = () =>
          Promise.reject(new Error("The subscription's folder couldn't be made."));
      });
      await add.locator('[data-bs="add-subscription"]').click();
      await expect(add.getByRole("alert")).toHaveText(
        "The subscription's folder couldn't be made.",
      );
      // Another name, and the grey line is back; its refusal is the engine's too.
      await name.fill("Shop");
      await expect(add.getByRole("alert")).toHaveCount(0);
      await expect(add.getByText("You sign in next.")).toBeVisible();
      await page.evaluate(() => {
        (window as unknown as Removals).clawtrateFixture.invoke = () =>
          Promise.reject(new Error("Its folder couldn't be made."));
      });
      await add.locator('[data-bs="add-subscription"]').click();
      await expect(add.getByRole("alert")).toHaveText("Its folder couldn't be made.");
      // Back leads to the list, on the row that opened the page.
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await expect(settings.locator('[data-page="add-subscription"]')).toBeFocused();
    });

    test("#4119: Add a subscription is offered only where the engine can start the sign-in", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      await expect(settings.locator('[data-page="add-subscription"]')).toHaveCount(1);
      // A Windows engine starts no sign-in: its agent rows say so, and nothing is offered.
      await page.evaluate(() => {
        (window as unknown as Removals).clawtrateFixture.setState((state) => ({
          ...state,
          engineAgents: (state.engineAgents ?? []).map((each) => ({ ...each, canSignIn: false })),
        }));
      });
      await expect(settings.locator('[data-page="add-subscription"]')).toHaveCount(0);
    });

    test("#4119: a long subscription name wraps whole in the Runs on sheet and New bot", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await providers(page);
      const long = "Side project for the spring catalogue and the shop";
      await page.evaluate((long) => {
        (window as unknown as Removals).clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "codex:side" ? { ...each, label: long } : each,
            ),
          },
        }));
      }, long);
      await page.getByTestId("bot-settings").locator('[data-bs="subscription"]').click();
      const sheet = page.getByRole("dialog", { name: "Otto runs on" });
      const name = sheet.locator('[data-account="codex:side"] .b-choice-name');
      await expect(name).toHaveText(`Codex · ${long}`);
      // Whole: nothing of it is cut off at its end.
      expect(await name.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await picture(page, `providers-runs-on-long-name-dark-${size.name}.png`);
    });

    test("Settings › Subscriptions: a signed-out one is amber, its bot waiting", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      const row = settings.locator('[data-account="codex:codex"]');
      await expect(row).toHaveText("CodexSigned out. Its bot waits.");
      await expect(row.getByText("Signed out. Its bot waits.")).toHaveAttribute(
        "data-tone",
        "warn",
      );
      const signIn = settings.locator('li:has([data-account="codex:codex"]) [data-bs="sign-in"]');
      await expect(settings.getByRole("button", { name: "Sign in" })).toHaveCount(1);
      await expect(signIn).toHaveText("Sign in");
      const under = await signIn.evaluate(
        (pill) =>
          pill.closest("li")!.getBoundingClientRect().bottom - pill.getBoundingClientRect().bottom,
      );
      expect(under).toBe(12);
      await picture(page, `providers-signed-out-dark-${size.name}.png`);
    });

    test("#4119: a named subscription signed out opens on its sign-in, which waits for the page there", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      // Side project's own look found it signed out; this is the owner's app.
      await page.evaluate(() => {
        const held = window as unknown as Removals & { commands: { type: string }[] };
        held.commands = [];
        held.clawtrateFixture.invoke = (command) => {
          held.commands.push(command);
          return command.type === "signInAgent"
            ? Promise.resolve({
                ...{ result: "started", id: "side-1" },
                link: "https://auth.example.invalid/oauth/authorize?state=synthetic",
              })
            : Promise.resolve(undefined);
        };
        held.clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["read", "operate", "manage", "owner"] },
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "codex:side" ? { ...each, ownSignIn: "not-signed-in" as const } : each,
            ),
          },
        }));
      });
      const row = settings.locator('li:has([data-account="codex:side"])');
      await expect(row.locator('[data-bs="sign-in"]')).toHaveText("Sign in");
      await row.locator('[data-bs="sign-in"]').click();
      await expect(settings.locator("#b-section-title")).toHaveText("Codex · Side project");
      const card = settings.getByTestId("subscription-sign-in");
      await expect(card.locator("p.b-hint")).toHaveText(
        "Sign in with the account for Side project.",
      );
      await expect(card.locator(".fr-title")).toHaveText("Sign in");
      await expect(card.locator(".fr-line")).toHaveText(
        "Codex opens its sign-in page in your browser. Clawtrate never sees your sign-in.",
      );
      // First on the page, before what it has.
      await expect(
        settings.getByTestId("subscription").locator(":scope > *").first(),
      ).toHaveAttribute("data-testid", "subscription-sign-in");
      await picture(page, `providers-named-sign-in-dark-${size.name}.png`);

      // Pressed: its own sign-in, by its account, and the card waits until the engine says.
      await card.getByRole("button", { name: "Sign in", exact: true }).click();
      expect(await commands(page)).toEqual([
        { type: "signInAgent", agent: "codex", profileId: "codex:side" },
      ]);
      await page.evaluate(() => {
        (window as unknown as Removals).clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "codex:side"
                ? { ...each, ownSigningIn: true as const, ownSigningInId: "side-1" }
                : each,
            ),
          },
        }));
      });
      await expect(card.locator(".fr-title")).toHaveText("Codex is signing you in");
      await expect(card.locator(".fr-line")).toHaveText(
        "Finish there within 10 minutes. This page shows Signed in when you're done.",
      );
      await expect(card.getByRole("status")).toHaveText("Waiting for Codex");
      await picture(page, `providers-named-signing-in-dark-${size.name}.png`);

      // It has waited a while: the page again, but no command, which would sign in Codex's own.
      const slow = (waits: boolean) =>
        page.evaluate((waits) => {
          (window as unknown as Removals).clawtrateFixture.setState((state) => ({
            ...state,
            accounts: {
              ...state.accounts,
              accounts: state.accounts.accounts.map((each) => {
                if (each.id !== "codex:side") return each;
                const { ownSignInSlow: _, ...own } = each;
                return waits ? { ...own, ownSignInSlow: true as const } : own;
              }),
            },
          }));
        }, waits);
      await slow(true);
      await expect(card.getByRole("button")).toHaveText([
        ...["Open the page again", "Copy link"],
        ...["Start again", "Sign in with a code", "Cancel"],
      ]);
      await expect(card.locator("details")).toHaveCount(0);
      await picture(page, `providers-named-no-page-opened-dark-${size.name}.png`);
      await slow(false);

      // Cancelled with no answer: it may still run, so no other start is offered (#6858).
      await page.evaluate(() => {
        const held = window as unknown as Removals;
        const answer = held.clawtrateFixture.invoke.bind(held.clawtrateFixture);
        held.clawtrateFixture.invoke = (command) =>
          command.type === "stopAgentSignIn"
            ? answer(command).then(() => Promise.reject(new Error("refused")))
            : answer(command);
      });
      await card.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(card.getByRole("status")).toHaveText("Sign-in may still be running.");
      await expect(card.locator(".fr-line")).toHaveText(
        "Couldn't confirm that it stopped, so check again or cancel it again.",
      );
      await expect(card.getByRole("button")).toHaveText(["Check again", "Cancel"]);
      expect(await commands(page)).toEqual([
        { type: "signInAgent", agent: "codex", profileId: "codex:side" },
        { type: "stopAgentSignIn", agent: "codex", profileId: "codex:side", attempt: "side-1" },
      ]);
      await pictureOnly(page).toHaveScreenshot(`providers-named-stop-dark-${size.name}.png`);
    });

    test("Settings › Subscriptions: a subscription whose program isn't on this Mac says so in amber", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await notFound(page, "claude:work");
      const row = settings.locator('[data-account="claude:work"]');
      await expect(row).toHaveText("Claude Code · WorkNot on this Mac");
      await expect(row.getByText("Not on this Mac")).toHaveAttribute("data-tone", "warn");
      await expect(settings.getByText("Needs sign-in")).toHaveCount(0);
      await picture(page, `providers-not-found-dark-${size.name}.png`);
    });

    test("a bot's Runs on row: a subscription whose program isn't on this Mac says so in amber", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await providers(page);
      await notFound(page, "claude:claude");
      const row = page.getByTestId("bot-settings").locator('[data-bs="subscription"]');
      await expect(row).toHaveAccessibleName("Runs on, Claude Code, Not on this Mac. Open.");
      await expect(row.getByText("Not on this Mac")).toBeVisible();
      await picture(page, `providers-runs-on-not-found-dark-${size.name}.png`);
    });

    test("Sign in on a signed-out row opens first run's sign-in at that agent, adding nothing", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      await keepCommands(page);
      await settings.locator('li:has([data-account="codex:codex"]) [data-bs="sign-in"]').click();
      await expect(settings).toHaveCount(0);
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun).toBeVisible();
      await expect(firstRun.locator('[data-agent="codex"].fr-agent')).toBeVisible();
      // Opening it writes nothing: no subscription is added, and the sign-in is first run's own.
      // It reads only what first run reads as it opens, the bots it could bring over.
      expect((await commands(page)).map((each) => each.type)).toEqual(["importHomes"]);
    });

    test("Sign in from Subscriptions: once the record shows it signed in, back on Subscriptions", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      await settings.locator('li:has([data-account="codex:codex"]) [data-bs="sign-in"]').click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun).toBeVisible();
      await expect(settings).toHaveCount(0);
      // The engine's record: Codex's own is signed in now.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          engineAgents: (state.engineAgents ?? []).map((each) =>
            each.agent === "codex" ? { ...each, state: "ready" as const } : each,
          ),
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "codex:codex" ? { ...each, status: "ok" } : each,
            ),
          },
        }));
      });
      await expect(firstRun).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      await expect(settings.locator('[data-account="codex:codex"]')).toHaveText(
        "CodexChatGPT PlusSigned in",
      );
      await expect(settings.locator('[data-bs="sign-in"]')).toHaveCount(0);
    });

    test("Sign in from Subscriptions, then Done or Esc: back on Subscriptions", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      const firstRun = page.getByTestId("first-run");
      const signIn = settings.locator('li:has([data-account="codex:codex"]) [data-bs="sign-in"]');
      await signIn.click();
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(firstRun).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");

      await signIn.click();
      await expect(firstRun).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(firstRun).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      await expect(signIn).toBeVisible();
    });

    test("Sign in while the record already reads its agent signed in: first run stays open", async ({
      page,
    }) => {
      const settings = await openProviders(page, true);
      // The engine's row reads Codex signed in; its subscription's row still reads signed out.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          engineAgents: (state.engineAgents ?? []).map((each) => ({
            ...each,
            state: "ready" as const,
          })),
        }));
      });
      await settings.locator('li:has([data-account="codex:codex"]) [data-bs="sign-in"]').click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun).toBeVisible();
      await page.waitForTimeout(300);
      await expect(firstRun).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
    });

    test("with no subscriptions, first run from Subscriptions comes back to Subscriptions", async ({
      page,
    }) => {
      const settings = await openProviders(page, false, true);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          engineAgents: (["claude", "codex"] as const).map((agent) => ({
            agent,
            state: "not-signed-in" as const,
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
      await settings.getByRole("button", { name: "Set up Codex" }).click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun).toBeVisible();
      // At Codex: its steps are open, and no other agent's.
      await expect(firstRun.locator('[data-agent="codex"].fr-agent .fr-steps')).toBeVisible();
      await expect(firstRun.locator(".fr-steps")).toHaveCount(1);
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(firstRun).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
    });

    test("first run opened from a chat's card still closes to the chat", async ({ page }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      const row = (agent: "claude" | "codex", state: "ready" | "not-signed-in") => ({
        agent,
        state,
        canInstall: true,
        canSignIn: true,
        installCommand: null,
        installing: false,
        installUnfinished: false,
        signingIn: false,
        lastSignIn: null,
      });
      await signedOutRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "ready")],
        "not-signed-in",
      );
      await keepCommands(page);
      const card = page.getByTestId("agent-missing");
      await card.getByRole("button", { name: "Sign in" }).click();
      const repair = page.getByTestId("run-sign-in");
      await expect(repair).toBeVisible();
      await repair.getByRole("button", { name: "Back" }).click();
      await expect(repair).toHaveCount(0);
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(card).toBeVisible();
    });

    test("F-480: a turn its agent couldn't run says once the agent is ready, and Try again sends it again", async ({
      page,
    }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      const agents = (claude: "ready" | "not-found") =>
        page.evaluate((claude) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => {
            // Looked at a second after the turn ended: what the look says is newer than the turn.
            const ended = Object.values(state.transcripts)
              .flatMap((each) => each.runs)
              .find((run) => run.error)!.endedAt!;
            const row = (agent: "claude" | "codex", state: "ready" | "not-found") => ({
              agent,
              state,
              canInstall: true,
              canSignIn: true,
              installCommand: null,
              installing: false,
              installUnfinished: false,
              signingIn: false,
              lastSignIn: null,
              lookedAt: ended + 1_000,
            });
            return {
              ...state,
              connection: {
                ...state.connection,
                engine: true,
                computer: "this Mac",
                scopes: ["read", "operate", "manage", "owner"],
              },
              engineAgents: [row("claude", claude), row("codex", "ready")],
              accounts: {
                ...state.accounts,
                bindings: state.accounts.bindings.map((each) =>
                  each.botId === "otto" ? { ...each, provider: "claude" } : each,
                ),
              },
              transcripts: Object.fromEntries(
                Object.entries(state.transcripts).map(([key, transcript]) => [
                  key,
                  {
                    ...transcript,
                    runs: transcript.runs.map((run) =>
                      run.error ? { ...run, error: { message: "", kind: "not-found" } } : run,
                    ),
                  },
                ]),
              ),
            };
          });
        }, claude);
      await agents("not-found");
      const card = page.getByTestId("agent-missing");
      await expect(card).toContainText("Claude Code isn't on this Mac.");
      await expect(card.getByRole("button")).toHaveText(["Set up", "Get help"]);
      await picture(page, `engine-first-run-from-a-chat-missing-dark-${size.name}.png`);
      // Set up, then Ready: the card says so, and offers the run's own Try again.
      await agents("ready");
      await expect(card.locator(".fr-name")).toHaveText("Claude Code is ready on this Mac.");
      await expect(card).not.toContainText("isn't on");
      await expect(card.getByRole("button")).toHaveText(["Try again"]);
      await picture(page, `engine-first-run-from-a-chat-ready-dark-${size.name}.png`);
      await keepEveryCommand(page);
      await card.getByRole("button", { name: "Try again" }).click();
      const sent = await commands(page);
      expect(sent).toHaveLength(1);
      expect(["retryNotRun", "sendAgain"]).toContain(sent[0]!.type);
    });

    test("#1649: Get help on a used-up card opens the panel about that bot and that run", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      const card = page.getByTestId("used-up");
      const runId = await card.getAttribute("data-run");
      await keepEveryCommand(page);
      await card.getByRole("button", { name: "Get help" }).click();
      await expect(page.getByTestId("get-help-panel")).toBeVisible();
      expect(await commands(page)).toMatchObject([
        { type: "helpCheck", subject: { botId: "otto", run: { runId } } },
      ]);
    });

    test("used up, before the move: which and until when, and Move to in one write", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText("Claude Code is used up until 7:20 PM.");
      const move = card.getByTestId("move-to");
      await expect(move).toHaveText("Move to Claude Code · Work");
      await expect(card.getByRole("button")).toHaveText([
        "Try again at 7:20 PM, if this Mac is awake",
        "Move to Claude Code · Work",
        "View in Providers",
        "Get help",
      ]);
      await picture(page, `used-up-move-dark-${size.name}.png`);

      await refuseCommands(page, "That subscription does not exist.");
      await move.click();
      await expect(card.getByRole("alert")).toHaveText("That subscription does not exist.");

      await keepCommands(page, true);
      await move.click();
      await expect(move).toBeDisabled();
      // One press, one write: the bot moved onto Work, its model kept; nothing runs again.
      expect(await commands(page)).toEqual([
        expect.objectContaining({
          type: "changeBotAccount",
          botId: "otto",
          account: "claude:work",
          provider: "claude",
          model: "default",
        }),
      ]);
    });

    test("#8812: used up: no button at the reset for a message the engine would refuse there", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      const card = page.getByTestId("used-up");
      // As on the engine: the message is in the chat, the run names it, and `marked` says the rest.
      const asked = (marked: boolean) =>
        page.evaluate((marked) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            transcripts: Object.fromEntries(
              Object.entries(state.transcripts).map(([key, transcript]) => {
                const run = transcript.runs.find((each) => each.error?.kind === "usage-limit");
                const text = transcript.outbox[0]?.text;
                const items = transcript.items.filter(({ id }) => id !== "asked");
                const before = transcript.items.find(({ id }) => id === "asked");
                if (!run || (!text && !before)) return [key, transcript];
                const message = before ?? {
                  id: "asked",
                  role: "user" as const,
                  timestamp: run.startedAt,
                  blocks: [{ kind: "text" as const, text: text! }],
                  model: null,
                };
                return [
                  key,
                  {
                    ...transcript,
                    items: [...items, { ...message, ...(marked && { notAtReset: true as const }) }],
                    runs: transcript.runs.map((each) =>
                      each === run
                        ? { ...run, anchorItemId: "asked", anchorKeyed: true as const }
                        : each,
                    ),
                    outbox: [],
                  },
                ];
              }),
            ),
          }));
        }, marked);
      await asked(false);
      await expect(page.getByText("backup log from last night")).toHaveCount(1);
      await expect(card.getByTestId("try-at-reset")).toBeVisible();
      await asked(true);
      await expect(card.getByRole("button")).toHaveText([
        "Move to Claude Code · Work",
        "View in Providers",
        "Get help",
      ]);
      await picture(page, `used-up-not-at-reset-dark-${size.name}.png`);
    });

    test("#5276: used up: its message waits for the reset with Cancel, and says after that it was tried again", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      const card = page.getByTestId("used-up");
      await card.getByTestId("try-at-reset").click();
      const waits = card.getByTestId("waits-for-reset");
      await expect(waits.getByRole("status")).toHaveText(
        "Trying again at 7:20 PM, if this Mac is awake",
      );
      await expect(card.getByTestId("try-at-reset")).toHaveCount(0);
      await expect(waits.getByRole("button", { name: "Cancel" })).toBeFocused();
      await picture(page, `used-up-waits-dark-${size.name}.png`);
      await waits.getByRole("button", { name: "Cancel" }).click();
      await expect(waits).toHaveCount(0);
      await expect(card.getByTestId("try-at-reset")).toBeFocused();

      // It went at the reset: the same words again below it, with their answer.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          // The chat's row goes by its newest run, which finished.
          tasksByBot: Object.fromEntries(
            Object.entries(state.tasksByBot).map(([botId, tasks]) => [
              botId,
              tasks.map((task) =>
                task.status === "failed" &&
                state.transcripts[task.key]?.runs.some((run) => run.error?.kind === "usage-limit")
                  ? { ...task, status: "done" as const }
                  : task,
              ),
            ]),
          ),
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => {
              const run = transcript.runs.find((each) => each.error?.kind === "usage-limit");
              const [waited] = transcript.outbox;
              if (!run || !waited) return [key, transcript];
              const at = run.error!.resetsAt!;
              // As on the engine: the message is in the chat, and the run names it.
              const asked = {
                id: "asked",
                role: "user" as const,
                timestamp: run.startedAt,
                blocks: [{ kind: "text" as const, text: waited.text }],
                model: null,
              };
              const theirs = { anchorItemId: asked.id, anchorKeyed: true as const };
              const { error: _, ...ran } = run;
              return [
                key,
                {
                  ...transcript,
                  items: [
                    ...transcript.items,
                    asked,
                    { ...asked, id: "asked-again", timestamp: at },
                    {
                      id: "answered",
                      role: "assistant" as const,
                      timestamp: at + 60_000,
                      blocks: [{ kind: "text" as const, text: "Last night's backup finished." }],
                      model: null,
                    },
                  ],
                  runs: [
                    ...transcript.runs.map((each) =>
                      each === run
                        ? { ...run, ...theirs, atReset: { at, state: "sent" as const } }
                        : each,
                    ),
                    {
                      ...ran,
                      ...{ id: "tried-again", state: "completed" as const, error: null },
                      ...{ anchorItemId: "asked-again", anchorKeyed: true as const },
                      ...{ startedAt: at, endedAt: at + 60_000 },
                    },
                  ],
                  outbox: [],
                },
              ];
            }),
          ),
        }));
      });
      await expect(page.getByTestId("used-up")).toHaveCount(0);
      await expect(page.getByTestId("tried-at-reset")).toHaveText("Tried again at 7:20 PM");
      await picture(page, `used-up-tried-dark-${size.name}.png`);
    });

    test("used up, moving to the agent's own with no plan: Move to its Default, and the write goes to it", async ({
      page,
    }) => {
      // Otto on Work, used up; the agent's own reports no plan: never guessed, it is Default.
      await usedUp(page, ["claude:work"], { movedTo: "claude:work" });
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) => {
              if (each.id !== "claude:claude") return each;
              const { plan: _plan, ...rest } = each;
              return rest;
            }),
          },
        }));
      });
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText(
        "Claude Code · Work is used up until 7:20 PM.",
      );
      const move = card.getByTestId("move-to");
      await expect(move).toHaveText("Move to Claude Code");
      await keepCommands(page, true);
      await move.click();
      await expect(move).toBeDisabled();
      // One press, one write, to the one the button named.
      expect(await commands(page)).toEqual([
        expect.objectContaining({
          type: "changeBotAccount",
          botId: "otto",
          account: "claude:claude",
        }),
      ]);
    });

    /** Work renamed `name`, as the engine keeps a name. */
    const renameWork = (page: Page, name: string) =>
      page.evaluate((name) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "claude:work" ? { ...each, label: name } : each,
            ),
          },
        }));
      }, name);

    for (const [out, label] of [
      ["the agent's own (plan Max) used up, Work named Max", "claude:claude"],
      ["Work, named Max, used up, the agent's own (plan Max) free", "claude:work"],
    ] as const) {
      test(`used up, ${out}: the two named apart, and Move writes to the one it names`, async ({
        page,
      }) => {
        await usedUp(page, [label], label === "claude:work" ? { movedTo: "claude:work" } : {});
        await renameWork(page, "Max");
        const card = page.getByTestId("used-up");
        const [from, to, target] =
          label === "claude:claude"
            ? ["Claude Code", "Claude Code · Max", "claude:work"]
            : ["Claude Code · Max", "Claude Code", "claude:claude"];
        await expect(card.locator(".fr-name")).toHaveText(`${from} is used up until 7:20 PM.`);
        const move = card.getByTestId("move-to");
        await expect(move).toHaveText(`Move to ${to}`);
        await keepCommands(page, true);
        await move.click();
        expect(await commands(page)).toEqual([
          expect.objectContaining({ type: "changeBotAccount", botId: "otto", account: target }),
        ]);
      });
    }

    test("used up, left on screen while its reset passes: it hit a usage limit, with nothing sent", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await usedUp(page, ["claude:claude"]);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      // The fixture's fixed time let go of, so the time moves as the clock runs.
      await page.clock.setSystemTime(new Date(NOW.getTime() + 60_000));
      await expect(page.getByTestId("used-up")).toBeVisible();
      await keepCommands(page, true);
      // 7:20 PM passes with the card on screen, its clock ticking through it.
      await page.clock.runFor(110 * 60_000);
      await expect(page.getByTestId("used-up")).toHaveCount(0);
      const card = page.getByTestId("turn-error");
      await expect(card.getByText("This turn hit a usage limit.", { exact: true })).toHaveCount(1);
      await expect(card.getByText(/7:20|used up|Move to|reset/)).toHaveCount(0);
      expect(await commands(page)).toEqual([]);
    });

    test("used up, after the move: where the bot runs now, and Try again in one write", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"], { movedTo: "claude:work" });
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText("Otto now runs on Claude Code · Work.");
      const again = card.getByTestId("used-up-retry");
      await expect(again).toHaveText("Try again");
      await expect(card.getByRole("button")).toHaveCount(1);
      await picture(page, `used-up-moved-dark-${size.name}.png`);

      await keepCommands(page, true);
      await again.click();
      await expect(again).toBeDisabled();
      // The not-run card's own Try again: the stopped message sent again, once.
      const sent = await commands(page);
      expect(sent).toHaveLength(1);
      expect(["retryNotRun", "sendAgain"]).toContain(sent[0]!.type);
    });

    test("used up, after the move: Try again waits while the chat catches up after a reconnect", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"], { movedTo: "claude:work" });
      const card = page.getByTestId("used-up");
      const again = card.getByTestId("used-up-retry");
      await expect(again).toBeEnabled();
      // Back after a reconnect, this chat's follow not answered yet: nothing is sent again.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              { ...transcript, behind: true as const },
            ]),
          ),
        }));
      });
      await expect(again).toBeDisabled();
      await picture(page, `used-up-held-dark-${size.name}.png`);
      await keepCommands(page, true);
      await again.click({ force: true });
      expect(await commands(page)).toEqual([]);
    });

    test("used up with no reset time: used up for now, and Move to", async ({ page }) => {
      await usedUp(page, ["claude:claude"], { forNow: true });
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText("Claude Code is used up for now.");
      await expect(card.getByTestId("move-to")).toHaveText("Move to Claude Code · Work");
      await expect(card.getByRole("button", { name: "View in Providers" })).toHaveAttribute(
        "data-account",
        "claude:claude",
      );
      await expect(card.getByTestId("used-up-retry")).toHaveText("Try again");
      await picture(page, `used-up-for-now-dark-${size.name}.png`);
    });

    for (const forNow of [false, true]) {
      test(`OpenCode's free models used up, ${forNow ? "with no time" : "until 7:20 PM"}: the chat names them`, async ({
        page,
      }) => {
        await usedUp(page, ["opencode:opencode"], { forNow });
        await freeModelsUsedUp(page);
        const card = page.getByTestId("used-up");
        await expect(card.locator(".fr-name")).toHaveText(
          `OpenCode's free models are used up ${forNow ? "for now" : "until 7:20 PM"}.`,
        );
        await expect(card.getByRole("button")).toHaveText([
          ...(forNow ? [] : ["Try again at 7:20 PM, if this Mac is awake"]),
          "Use Claude Code instead",
          ...(forNow ? ["Try again"] : []),
          "View in Providers",
          "Get help",
        ]);
        await picture(page, `used-up-free-${forNow ? "for-now-" : ""}dark-${size.name}.png`);
      });
    }

    test("#5634: OpenCode's free models used up, another provider's model chosen since: Try again now, beside the reset", async ({
      page,
    }) => {
      await usedUp(page, ["opencode:opencode"]);
      await freeModelsUsedUp(page, "bravo/small");
      const card = page.getByTestId("used-up");
      await expect(card.getByRole("button")).toHaveText([
        "Try again",
        "Try again at 7:20 PM, if this Mac is awake",
        "View in Providers",
        "Get help",
      ]);
      await picture(page, `used-up-free-other-model-dark-${size.name}.png`);
    });

    test("a usage-limited turn from before the update: its two facts, then nothing sent as its reset passes", async ({
      page,
    }) => {
      // The page's clock, run by the test: the card stays on screen while its reset passes.
      await page.clock.install({ time: NOW });
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      // The fixture's fixed time let go of, so the time moves as the clock runs.
      await page.clock.setSystemTime(new Date(NOW.getTime() + 60_000));
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await providers(page);
      // Recorded before the update: no subscription on the turn, and Max and Work both used up
      // until the reset it reported, ten minutes after the clock stops.
      const until = NOW.getTime() + 11 * 60_000;
      await page.evaluate((until) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: {
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
            invoke(command: { type: string }): Promise<unknown>;
            send(command: { type: string }): Promise<unknown>;
          };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "claude:claude" || each.id === "claude:work"
                ? { ...each, out: { until } }
                : each,
            ),
          },
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              {
                ...transcript,
                runs: transcript.runs.map((run) =>
                  run.error
                    ? {
                        ...run,
                        error: {
                          message: "Usage limit reached.",
                          kind: "usage-limit",
                          resetsAt: until,
                        },
                      }
                    : run,
                ),
              },
            ]),
          ),
        }));
        // From here on, every command either path sends is kept, and none is answered.
        const kept = window as unknown as { commands: { type: string }[] };
        kept.commands = [];
        const keep = (command: { type: string }) => {
          kept.commands.push(command);
          return new Promise(() => {});
        };
        clawtrateFixture.invoke = keep;
        clawtrateFixture.send = keep;
      }, until);
      const card = page.getByTestId("turn-error");
      await expect(card.getByText("This turn hit a usage limit.", { exact: true })).toHaveCount(1);
      const reset = card.getByText(/^The reported reset time is /);
      await expect(reset).toHaveText("The reported reset time is 5:51 PM.");
      await expect(page.getByTestId("used-up")).toHaveCount(0);
      await expect(card.getByText(/Work|Max|Move to/)).toHaveCount(0);

      // The reset passes with the card on screen, its clock ticking through it.
      await page.clock.runFor(12 * 60_000);
      await expect(reset).toHaveCount(0);
      await expect(card.getByText("This turn hit a usage limit.", { exact: true })).toHaveCount(1);
      expect(await commands(page)).toEqual([]);
    });

    test("used up with no other of the agent's: the chat says so, with no Move to, and #7417 the other program that is ready opens Runs on", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude", "claude:work"]);
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText("Claude Code is used up until 7:20 PM.");
      await expect(card.getByRole("button")).toHaveText([
        "Try again at 7:20 PM, if this Mac is awake",
        "Use Codex instead",
        "View in Providers",
        "Get help",
      ]);
      await picture(page, `used-up-dark-${size.name}.png`);
      // The engine keeps the person's message under its own id, even after a failed turn.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const key = "agent:otto:disk-space";
          const chat = state.transcripts[key]!;
          const question = {
            id: "question",
            role: "user" as const,
            timestamp: Date.now(),
            blocks: [{ kind: "text" as const, text: "Check the log." }],
            model: null,
          };
          return {
            ...state,
            connection: { ...state.connection, retryTargets: true },
            workMachines: [],
            transcripts: {
              ...state.transcripts,
              [key]: {
                ...chat,
                items: [...chat.items, question],
                outbox: [],
                runs: chat.runs.map((run) => ({
                  ...run,
                  anchorItemId: question.id,
                  anchorKeyed: true as const,
                  reportedStartAt: run.startedAt,
                })),
              },
            },
          };
        });
      });
      await holdCommands(page);
      await card.getByRole("button", { name: "Use Codex instead" }).click();
      const sheet = page.getByTestId("runs-on");
      const current = sheet.getByRole("radio", { checked: true });
      await expect(current).toContainText("Used up, resets at 7:20 PM");
      await expect(current).not.toContainText("% left");
      await expect(sheet).toContainText(
        "When you change plans, Clawtrate resends your unanswered message once.",
      );
      await picture(page, `used-up-choice-dark-${size.name}.png`);
      if (size.phone) {
        await page.setViewportSize({ width: 320, height: size.height });
        const detail = current.locator(".b-choice-sub");
        expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await sheet
        .getByRole("radio", { name: /^Codex/ })
        .first()
        .click();
      const change = page.getByRole("alertdialog", { name: "Change to Codex?" });
      await expect(change).toContainText("resends your unanswered message once on Codex");
      expect(await commands(page)).toEqual([]);
      await change.getByRole("button", { name: "Change", exact: true }).click();
      await expect.poll(() => commands(page)).toMatchObject([{ type: "changeBotAccount" }]);
      await refuseHeld(page, 0, "The plan changed.");
      await expect(sheet.getByRole("alert")).toContainText("The plan changed.");
      expect(await commands(page)).toHaveLength(1);
      await keepCommands(page);
      await sheet.getByRole("radio", { name: /Side project/ }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Change", exact: true })
        .click();
      await expect(sheet).toHaveCount(0);
      expect(await commands(page)).toMatchObject([
        { type: "changeBotAccount", account: "codex:side" },
        {
          type: "sendAgain",
          messageId: "question",
          retryOn: { subscription: "side", worksOn: null },
        },
      ]);
    });

    test("#6730: the move and its chat notice follow the same replacement subscription", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      const card = page.getByTestId("used-up");
      const move = card.getByTestId("move-to");
      await expect(move).toHaveText("Move to Claude Code · Work");
      await expect(move).toHaveAccessibleDescription(/in this chat uses Claude Code\s·\sWork\./);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "claude:work"
                ? { ...each, id: "claude:studio", subscription: "studio", label: "Studio" }
                : each,
            ),
          },
        }));
      });
      await expect(move).toHaveText("Move to Claude Code · Studio");
      await expect(move).toHaveAccessibleDescription(/in this chat uses Claude Code\s·\sStudio\./);
      await expect(card).not.toContainText("Work");
      await keepCommands(page, true);
      await move.click();
      expect(await commands(page)).toEqual([
        expect.objectContaining({ type: "changeBotAccount", account: "claude:studio" }),
      ]);
    });

    /** Otto on a model at high effort, with one other model in its agent's lists, or it listed too. */
    const onModel = (page: Page, id: string, listed: boolean) =>
      page.evaluate(
        ([id, listed]) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          const row = (id: string) => ({
            ...{ provider: "claude", id, name: id, available: true },
            ...{ levels: ["low", "high"], defaultLevel: "low", supportsFast: false },
          });
          clawtrateFixture.setState((state) => ({
            ...state,
            accounts: {
              ...state.accounts,
              models: [
                ...state.accounts.models.filter((each) => each.id === "default"),
                ...[row("opus"), ...(listed ? [row(id)] : [])],
              ],
              accounts: state.accounts.accounts.map((each) =>
                each.id === "claude:work" ? { ...each, models: [row("opus")] } : each,
              ),
              bindings: state.accounts.bindings.map((each) =>
                each.botId === "otto" ? { ...each, model: id, effort: "high" } : each,
              ),
            },
          }));
        },
        [id, listed] as const,
      );
    const TYPED = "vendor/opus-typed-2026-12-01";
    const kept = expect.objectContaining({
      ...{ type: "changeBotAccount", botId: "otto", account: "claude:work" },
      ...{ model: TYPED, effort: "high" },
      reviewed: expect.objectContaining({ model: TYPED, effort: "high", unlisted: true }),
    });

    test("#6768: a used-up card asks before it moves a bot on a model no list has, and moves it once kept", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      await onModel(page, TYPED, false);
      await keepCommands(page, true);
      const move = page.getByTestId("used-up").getByTestId("move-to");
      await move.click();
      const sheet = page.getByTestId("runs-on");
      await expect(sheet.getByRole("status")).toHaveText(
        "Claude Code doesn't list this model. Keep it if you typed its id yourself, or choose another.",
      );
      await expect(sheet.getByTestId("runs-on-move")).toBeDisabled();
      await picture(page, `used-up-typed-model-dark-${size.name}.png`);
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(move).toBeFocused();
      expect(await moves(page)).toEqual([]);
      await move.click();
      await sheet.getByRole("button", { name: "Keep this model" }).click();
      await expect(sheet.getByTestId("runs-on-move")).toBeFocused();
      await sheet.getByTestId("runs-on-move").click();
      await page.getByRole("button", { name: "Change", exact: true }).click();
      expect(await moves(page)).toEqual([kept]);
    });

    test("#6768: Change account asks the same of a typed model, and offers no such thing for one that was listed", async ({
      page,
    }) => {
      await openFixture(page, `scene=not-run-api-key&access=admin&${OTTO_DISK}`);
      await providers(page);
      await onModel(page, TYPED, false);
      await keepCommands(page, true);
      await page.getByTestId("turn-error").getByRole("button", { name: "Change account" }).click();
      const settings = page.getByTestId("bot-settings");
      const save = settings.getByRole("button", { name: "Save" });
      await settings.getByRole("radio", { name: /Work/ }).click();
      await expect(settings.getByRole("button", { name: "Keep this model" })).toBeVisible();
      await expect(save).toBeDisabled();
      await picture(page, `change-account-typed-model-dark-${size.name}.png`);
      await settings.getByRole("button", { name: "Keep this model" }).click();
      await expect(save).toBeFocused();
      await settings.getByRole("button", { name: "Cancel" }).click();
      expect(await moves(page)).toEqual([]);
      await settings.getByRole("button", { name: "Change account" }).click();
      await settings.getByRole("radio", { name: /Work/ }).click();
      await settings.getByRole("button", { name: "Keep this model" }).click();
      await save.click();
      expect(await moves(page)).toEqual([kept]);
      await settings.getByRole("button", { name: "Back to account" }).click();
      await onModel(page, "opus-old", true);
      await settings.getByRole("button", { name: "Change account" }).click();
      await settings.getByRole("radio", { name: /Work/ }).click();
      await expect(settings.getByRole("status")).toHaveText(
        "Claude no longer lists this model. Choose another model.",
      );
      await expect(settings.getByRole("button", { name: "Keep this model" })).toHaveCount(0);
    });

    test("F-480: used up, the agent's other one signed out by its own look: no Move to", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "claude:work" ? { ...each, ownSignIn: "not-signed-in" as const } : each,
            ),
          },
        }));
      });
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText("Claude Code is used up until 7:20 PM.");
      await expect(card.getByRole("button")).toHaveText([
        "Try again at 7:20 PM, if this Mac is awake",
        "Use Codex instead",
        "View in Providers",
        "Get help",
      ]);
      await expect(card).not.toContainText("Your next message in this chat");
      await picture(page, `used-up-other-signed-out-dark-${size.name}.png`);
    });

    test("#3828: a busy service names the agent and puts Try again first", async ({ page }) => {
      await openFixture(page, `scene=run-failed&access=admin&${OTTO_DISK}`);
      const card = page.getByTestId("turn-error");
      await expect(card).toBeVisible();
      await providers(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        const error = {
          kind: "busy",
          message: "Claude Code is busy right now",
          detail: "Overloaded",
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              {
                ...transcript,
                runs: transcript.runs.map((run) => (run.error ? { ...run, error } : run)),
              },
            ]),
          ),
        }));
      });
      await expect(card.locator(".turn-error-title")).toHaveText("Claude Code is busy right now");
      const first = card.locator(".turn-error-actions button").first();
      await expect(first).toHaveText("Try again");
      await expect(first).toHaveAttribute("data-variant", "primary");
      await picture(card, `agent-busy-dark-${size.name}.png`);
    });

    test("F-480: a refused model names the model, keeps the program's words in Details, and Change model opens the bot's model menu", async ({
      page,
    }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await providers(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            models: [
              ...state.accounts.models,
              {
                provider: "claude",
                id: "claude-quill-9",
                name: "Quill 9",
                available: true,
                levels: [],
                defaultLevel: null,
                supportsFast: false,
              },
            ],
          },
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              {
                ...transcript,
                runs: transcript.runs.map((run) =>
                  run.error
                    ? {
                        ...run,
                        error: {
                          message:
                            "The agent would not run this model or effort. Pick another one and send again.",
                          kind: "model-refused",
                          choice: "claude-quill-9",
                          detail: "model 'claude-quill-9' is not available on this plan",
                        },
                      }
                    : run,
                ),
              },
            ]),
          ),
        }));
      });
      const card = page.getByTestId("turn-error");
      await expect(card.locator(".turn-error-reason")).toHaveText(
        "The agent wouldn't run Quill 9 for this turn.",
      );
      await expect(card.locator(".turn-error-actions button")).toHaveText([
        "Change model",
        "Try again",
        "Get help",
        "Details",
      ]);
      await card.getByRole("button", { name: "Details" }).click();
      await expect(card.getByTestId("turn-error-raw")).toHaveText(
        "model 'claude-quill-9' is not available on this plan",
      );
      await picture(page, `model-refused-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Change model" }).click();
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitemradio").first()).toBeVisible();
    });

    test("#5230: Change model on a run of a chat with a model of its own opens that chat's menu", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=not-run-no-account&access=admin&${OTTO_DISK}&panel=closed&taskmodel=own`,
      );
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await providers(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        const error = { message: "", kind: "model-refused" as const, choice: "dev-2" };
        clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot["otto"]!.map((task) => ({
              ...task,
              modelOverride: "scripted/dev-2",
            })),
          },
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              {
                ...transcript,
                runs: transcript.runs.map((run) => (run.error ? { ...run, error } : run)),
              },
            ]),
          ),
        }));
      });
      const card = page.getByTestId("turn-error");
      await card.getByRole("button", { name: "Change model" }).click();
      const model = page.getByTestId("task-model-select");
      await expect(model).toHaveAccessibleName("Model: dev-2");
      await expect(model).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByTestId("model-select")).toHaveCount(0);
      // Once: closed, it stays closed.
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(model).toBeFocused();
    });

    test("F-477 F-480: used up: View in Providers opens the page of the subscription the turn's record names, says it's used up, and writes nothing", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      const card = page.getByTestId("used-up");
      const view = card.getByRole("button", { name: "View in Providers" });
      await expect(view).toHaveAttribute("data-account", "claude:claude");
      const settings = settingsPage(page);
      const kinds = async () => (await commands(page)).map((each) => each.type).sort();
      // What Settings sends of its own as Subscriptions opens, opened the usual way first.
      await keepEveryCommand(page);
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settings.first()).toBeVisible();
      await settings
        .getByRole("button", { name: /^Providers/ })
        .first()
        .click();
      // General, where it opens, looks at no account: the one look is Providers' own.
      await expect.poll(kinds).toContain("refreshAccounts");
      // General reads the deleted bots, and View in Providers never opens General.
      const settingsOwn = (await kinds()).filter((type) => type !== "listDeletedBots");
      await escapeSettings(page);
      await frames(page);

      await keepEveryCommand(page);
      await view.click();
      const opened = settings.getByTestId("subscription");
      // Its own page, not the other of the agent's, and not Codex's.
      await expect(opened).toHaveAttribute("data-account", "claude:claude");
      // It says it is used up, as its row in the list does.
      await expect(opened.getByTestId("used-up-line")).toHaveText("Used up until 7:20 PM");
      await picture(page, `used-up-view-providers-dark-${size.name}.png`);
      // The press sends nothing of its own: only what Settings sends as it opens, reads all.
      await expect.poll(kinds).toEqual(settingsOwn);

      // Closed, focus comes back to the button that opened it, a frame later.
      await escapeSettings(page);
      await frames(page);
      await expect(view).toBeFocused();
    });

    test("used up, on a connection that may only read: View in Providers opens an added subscription's page, its writes there but off", async ({
      page,
    }) => {
      // Otto on the added Work, whose usage limit stopped the turn; this connection may only read.
      await usedUp(page, ["claude:work"], { access: "read", movedTo: "claude:work" });
      const card = page.getByTestId("used-up");
      await expect(card.locator(".fr-name")).toHaveText(
        "Claude Code · Work is used up until 7:20 PM.",
      );
      const view = card.getByRole("button", { name: "View in Providers" });
      await expect(view).toHaveAttribute("data-account", "claude:work");
      const settings = settingsPage(page);
      const kinds = async () => (await commands(page)).map((each) => each.type).sort();
      // What Settings sends of its own as Subscriptions opens, opened the usual way first.
      await keepEveryCommand(page);
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settings.first()).toBeVisible();
      await settings
        .getByRole("button", { name: /^Providers/ })
        .first()
        .click();
      // General, where it opens, looks at no account: the one look is Providers' own.
      await expect.poll(kinds).toContain("refreshAccounts");
      // General reads the deleted bots, and View in Providers never opens General.
      const settingsOwn = (await kinds()).filter((type) => type !== "listDeletedBots");
      await escapeSettings(page);
      await frames(page);

      await keepEveryCommand(page);
      await view.click();
      const opened = settings.getByTestId("subscription");
      await expect(opened).toHaveAttribute("data-account", "claude:work");
      // An added one's own writes are there, and off on this connection.
      await expect(opened.locator('[data-bs="rename"]')).toBeDisabled();
      await expect(opened.locator('[data-bs="starts-here"]')).toBeDisabled();
      await expect(opened.locator('[data-bs="remove-subscription"]')).toHaveCount(0);
      await expect.poll(kinds).toEqual(settingsOwn);
    });

    // Where the keyboard goes when View in Providers opens Settings (#2712): once, on the page's own
    // heading, as Subscriptions' own pages take it; every element that takes focus is recorded.
    const focusMoves = (page: Page) =>
      page.evaluate(() => {
        const moves: string[] = [];
        (window as unknown as { focusMoves: string[] }).focusMoves = moves;
        document.addEventListener("focusin", (event) => {
          const target = event.target as HTMLElement;
          moves.push(`${target.tagName}#${target.id}|${target.textContent?.trim().slice(0, 40)}`);
        });
      });
    const movesNow = (page: Page) =>
      page.evaluate(() => (window as unknown as { focusMoves: string[] }).focusMoves);

    for (const [grant, account, access] of [
      ["admin", "claude:claude", "admin"],
      ["read only", "claude:work", "read"],
    ] as const)
      test(`used up, ${grant}: View in Providers puts the keyboard once on that subscription's own heading, keeps it through a refresh, and Back returns to its row (#2712)`, async ({
        page,
      }) => {
        await usedUp(page, [account], {
          access,
          ...(account === "claude:work" ? { movedTo: account } : {}),
        });
        const settings = settingsPage(page);
        const heading = settings.locator("#b-section-title");
        const view = page.getByTestId("used-up").getByRole("button", { name: "View in Providers" });
        await focusMoves(page);
        await view.click();
        await expect(settings.getByTestId("subscription")).toHaveAttribute("data-account", account);
        await expect(heading).toBeFocused();
        const title = (await heading.textContent())!.trim();
        expect(title).not.toBe("Providers");
        await frames(page);
        await frames(page);
        expect(
          (await movesNow(page)).filter((move) => move.startsWith("H3#b-section-title")),
        ).toEqual([`H3#b-section-title|${title}`]);
        // A refresh of the accounts while it is open: the keyboard stays where it is.
        const before = (await movesNow(page)).length;
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            accounts: {
              ...state.accounts,
              accounts: state.accounts.accounts.map((each) => ({ ...each })),
            },
          }));
        });
        await frames(page);
        await frames(page);
        await expect(heading).toBeFocused();
        expect((await movesNow(page)).length).toBe(before);
        // Back: to the row of the subscription it showed.
        await page.getByTestId("settings").getByRole("button", { name: /^Back/ }).first().click();
        await expect(settings.locator(`[data-account="${account}"]`).first()).toBeFocused();
      });

    test("used up: View in Providers for a subscription gone meanwhile puts the keyboard on the Subscriptions heading (#2712)", async ({
      page,
    }) => {
      await usedUp(page, ["claude:work"], { movedTo: "claude:work" });
      const view = page.getByTestId("used-up").getByRole("button", { name: "View in Providers" });
      await expect(view).toHaveAttribute("data-account", "claude:work");
      // Pressed, and Work removed elsewhere in the same moment, before Settings is drawn: the card no
      // longer offers the press once Work is gone, so only this order reaches a page that is gone.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        document
          .querySelector<HTMLElement>('[data-testid="used-up"] button[data-account="claude:work"]')!
          .click();
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.filter((each) => each.id !== "claude:work"),
          },
        }));
      });
      const settings = settingsPage(page);
      await expect(settings.first()).toBeVisible();
      await expect(settings.getByTestId("subscription")).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      await expect(settings.locator("#b-section-title")).toBeFocused();
    });

    // An update while Settings is open swaps Work's page and the Subscriptions list: the keyboard on the
    // heading that went goes to the one that came, once; anywhere else, it stays where it is.
    const setWork = (page: Page, shown: boolean) =>
      page.evaluate((shown) => {
        const shell = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          heldAccounts?: ClawtrateState["accounts"]["accounts"];
        };
        shell.clawtrateFixture.setState((state) => {
          shell.heldAccounts ??= state.accounts.accounts;
          const accounts = shell.heldAccounts.filter((each) => shown || each.id !== "claude:work");
          return {
            ...state,
            accounts: {
              ...state.accounts,
              status: shown ? "ready" : state.accounts.status,
              accounts,
            },
          };
        });
      }, shown);
    const keyboardAt = (page: Page) =>
      page.evaluate(() => {
        const at = document.activeElement as HTMLElement | null;
        return at ? `${at.tagName}#${at.id}|${at.textContent?.trim().slice(0, 40)}` : "none";
      });
    const toWork = async (page: Page) => {
      const settings = settingsPage(page);
      const heading = settings.locator("#b-section-title");
      await page.getByTestId("used-up").getByRole("button", { name: "View in Providers" }).click();
      await expect(settings.getByTestId("subscription")).toHaveAttribute(
        "data-account",
        "claude:work",
      );
      await expect(heading).toBeFocused();
      return { settings, heading };
    };

    for (const [grant, access] of [
      ["admin", "admin"],
      ["read only", "read"],
    ] as const) {
      test(`used up, ${grant}: Work removed while its page's heading has the keyboard, it goes to the Subscriptions heading, once (#2712)`, async ({
        page,
      }) => {
        await usedUp(page, ["claude:work"], { access, movedTo: "claude:work" });
        await focusMoves(page);
        const { settings, heading } = await toWork(page);
        await frames(page);
        const before = (await movesNow(page)).length;
        await setWork(page, false);
        await expect(settings.getByTestId("subscription")).toHaveCount(0);
        await expect(heading).toHaveText("Providers");
        await frames(page);
        await frames(page);
        expect(await keyboardAt(page)).toBe("H3#b-section-title|Providers");
        expect((await movesNow(page)).slice(before)).toEqual(["H3#b-section-title|Providers"]);
      });

      // Wide only: at phone width a section stands alone, without Back to chats on screen.
      if (!size.phone)
        test(`used up, ${grant}: Work removed while Back to chats has the keyboard, nothing moves (#2712)`, async ({
          page,
        }) => {
          await usedUp(page, ["claude:work"], { access, movedTo: "claude:work" });
          await focusMoves(page);
          const { settings, heading } = await toWork(page);
          const close = settings.locator(".settings-close");
          await close.focus();
          await expect(close).toBeFocused();
          const at = await keyboardAt(page);
          const before = (await movesNow(page)).length;
          await setWork(page, false);
          await expect(heading).toHaveText("Providers");
          await frames(page);
          await frames(page);
          await expect(close).toBeFocused();
          expect(await keyboardAt(page)).toBe(at);
          expect((await movesNow(page)).slice(before)).toEqual([]);
        });

      // A control made here, not what a real engine is shown to do: Settings opens on the list while
      // Work is not read yet, and its page arrives after.
      test(`used up, ${grant}: Work's page arriving after Settings opened on the list takes the keyboard from the Subscriptions heading, never via Close (#2712)`, async ({
        page,
      }) => {
        await usedUp(page, ["claude:work"], { access, movedTo: "claude:work" });
        await focusMoves(page);
        // Pressed (a click from the page, so the button itself takes no focus), and the list emptied
        // in the same moment, before Settings is drawn.
        await page.evaluate(() => {
          const shell = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
            heldAccounts?: ClawtrateState["accounts"]["accounts"];
          };
          document
            .querySelector<HTMLElement>(
              '[data-testid="used-up"] button[data-account="claude:work"]',
            )!
            .click();
          shell.clawtrateFixture.setState((state) => {
            shell.heldAccounts = state.accounts.accounts;
            return { ...state, accounts: { ...state.accounts, status: "loading", accounts: [] } };
          });
        });
        const settings = settingsPage(page);
        const heading = settings.locator("#b-section-title");
        await expect(heading).toHaveText("Providers");
        await expect(heading).toBeFocused();
        await frames(page);
        const before = (await movesNow(page)).length;
        await setWork(page, true);
        await expect(settings.getByTestId("subscription")).toHaveAttribute(
          "data-account",
          "claude:work",
        );
        const title = (await heading.textContent())!.trim();
        expect(title).not.toBe("Providers");
        await frames(page);
        await frames(page);
        expect(await keyboardAt(page)).toBe(`H3#b-section-title|${title}`);
        expect((await movesNow(page)).slice(before)).toEqual([`H3#b-section-title|${title}`]);
      });
    }

    test("Settings opened the usual way puts the keyboard on Subscriptions: its heading, or at phone width its place in the list (#2712)", async ({
      page,
    }) => {
      await usedUp(page, ["claude:claude"]);
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await expect(settings.first()).toBeVisible();
      await expect(
        size.phone
          ? settings.locator(".b-nav-item[aria-current]")
          : settings.locator("#b-section-title"),
      ).toBeFocused();
    });

    // A row of Subscriptions' list removed while it has the keyboard (#2720), in Settings opened the
    // usual way: the keyboard goes to the section's heading, once. Anywhere else, the keyboard stays.
    // What opened Settings, given the keyboard back once it closes: a control of the page at each
    // width, there for both grants.
    const opener = (page: Page) =>
      size.phone
        ? page.getByRole("button", { name: "Back to bots" })
        : page.locator(".rail-top").getByRole("button", { name: "Search", exact: true });
    const listWithKeyboard = async (page: Page, access: "admin" | "read") => {
      await openFixture(page, ADMIN.replace("access=admin", `access=${access}`));
      await providers(page);
      await opener(page).focus();
      await expect(opener(page)).toBeFocused();
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings
        .getByRole("button", { name: /^Providers/ })
        .first()
        .click();
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      return settings;
    };

    for (const [grant, access] of [
      ["admin", "admin"],
      ["read only", "read"],
    ] as const) {
      test(`${grant}: a subscription's row removed while it has the keyboard puts it on the heading, once; Escape then gives it back to what opened Settings (#2720)`, async ({
        page,
      }) => {
        const settings = await listWithKeyboard(page, access);
        const row = settings.locator('[data-account="claude:work"]').first();
        await row.focus();
        await expect(row).toBeFocused();
        await focusMoves(page);
        await setWork(page, false);
        await expect(settings.locator('[data-account="claude:work"]')).toHaveCount(0);
        await frames(page);
        await frames(page);
        await expect(settings.locator("#b-section-title")).toBeFocused();
        expect(await movesNow(page)).toEqual(["H3#b-section-title|Providers"]);
        await escapeSettings(page);
        await expect(opener(page)).toBeFocused();
      });

      for (const [kept, aim] of [
        ["another row", '[data-account="claude:claude"]'],
        // At phone width the section stands alone: its own Back is the one on screen.
        ["the Back on screen", size.phone ? '[data-b="to-nav"]' : ".settings-close"],
      ] as const)
        test(`${grant}: ${kept} has the keyboard as a subscription's row is removed: it keeps it (#2720)`, async ({
          page,
        }) => {
          const settings = await listWithKeyboard(page, access);
          const control = settings.locator(aim).first();
          await control.focus();
          await expect(control).toBeFocused();
          await focusMoves(page);
          await setWork(page, false);
          await expect(settings.locator('[data-account="claude:work"]')).toHaveCount(0);
          await frames(page);
          await frames(page);
          await expect(control).toBeFocused();
          expect(await movesNow(page)).toEqual([]);
        });
    }

    // Another dialog over Settings: the Remove question of Side project's page, with the keyboard.
    test("admin: the Remove question of another subscription has the keyboard as Work is removed: it keeps it (#2720)", async ({
      page,
    }) => {
      const settings = await listWithKeyboard(page, "admin");
      await settings.locator('[data-account="codex:side"]').first().click();
      await expect(settings.getByTestId("subscription")).toHaveAttribute(
        "data-account",
        "codex:side",
      );
      await settings.locator('[data-bs="remove-subscription"]').click();
      const question = page.getByRole("alertdialog").filter({ hasText: "Side project" });
      const cancel = question.getByRole("button", { name: "Cancel" });
      await cancel.focus();
      await expect(cancel).toBeFocused();
      await focusMoves(page);
      await setWork(page, false);
      await expect(settings.locator('[data-account="claude:work"]')).toHaveCount(0);
      await frames(page);
      await frames(page);
      await expect(cancel).toBeFocused();
      expect(await movesNow(page)).toEqual([]);
    });

    // Subscriptions' own moves give the keyboard a frame later: a row pressed opens its page, Cancel
    // returns to Remove, a confirmed Remove goes back to the list. None of them passes by Close on
    // the way (#2720). Every element that takes focus is recorded, Close by name.
    test("admin: a row opened by a click and by Enter, Remove cancelled, Remove confirmed: the keyboard goes where Subscriptions puts it, never by Close (#2720)", async ({
      page,
    }) => {
      const settings = await listWithKeyboard(page, "admin");
      const heading = settings.locator("#b-section-title");
      const record = () =>
        page.evaluate(() => {
          const shell = window as unknown as { keyMoves?: string[] };
          if (shell.keyMoves) return void shell.keyMoves.splice(0);
          const moves: string[] = [];
          shell.keyMoves = moves;
          document.addEventListener("focusin", (event) => {
            const at = event.target as HTMLElement;
            moves.push(
              at.classList.contains("settings-close")
                ? "Close"
                : `${at.tagName} ${(at.getAttribute("aria-label") ?? at.textContent ?? "").trim().slice(0, 40)}`,
            );
          });
        });
      const recorded = async () => {
        await frames(page);
        await frames(page);
        return page.evaluate(() => (window as unknown as { keyMoves: string[] }).keyMoves.slice());
      };
      const side = settings.locator('[data-account="codex:side"]').first();
      // A click on its row.
      await record();
      await side.click();
      await expect(settings.getByTestId("subscription")).toHaveAttribute(
        "data-account",
        "codex:side",
      );
      await expect(heading).toBeFocused();
      const title = (await heading.textContent())!.trim();
      expect(await recorded()).not.toContain("Close");
      expect((await recorded()).at(-1)).toBe(`H3 ${title}`);
      // Enter on its row.
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await expect(side).toBeFocused();
      await record();
      await page.keyboard.press("Enter");
      await expect(heading).toBeFocused();
      expect(await recorded()).toEqual([`H3 ${title}`]);
      // Remove, then Cancel: back to Remove.
      const remove = settings.locator('[data-bs="remove-subscription"]');
      await remove.click();
      await record();
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
      await expect(remove).toBeFocused();
      expect(await recorded()).not.toContain("Close");
      // Remove confirmed and answered: the list, its heading with the keyboard.
      await holdRemovals(page);
      await remove.click();
      await record();
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
      await answerRemoval(page, 0, { outcome: "deleted", home: HOME });
      await expect(heading).toHaveText("Providers");
      await expect(heading).toBeFocused();
      const moves = await recorded();
      expect(moves).not.toContain("Close");
      expect(moves.at(-1)).toBe("H3 Providers");
    });

    // A reset 12,345 ms after the page's clock stops, between the shared clock's 30-second ticks: the
    // turn's own, its subscription's mark, both (the earlier one ends it), or neither ("for now").
    for (const [due, turnAt, markAt] of [
      ["the turn's reset before the mark's", 0, 120_000],
      ["the mark's before the turn's", 120_000, 0],
      ["the turn's reset alone", 0, null],
      ["the mark's alone", null, 0],
      ["both at once", 0, 0],
    ] as const) {
      test(`used up, ${due}: the card and View in Providers end exactly at it, and nothing is written`, async ({
        page,
      }) => {
        await usedUpAt(page, turnAt, markAt);
        const active = page.getByTestId("used-up");
        const view = page.getByRole("button", { name: "View in Providers" });
        const reason = page
          .getByTestId("turn-error")
          .getByText("This turn hit a usage limit.", { exact: true });
        // A millisecond before: still used up, the way to Subscriptions there.
        await page.clock.runFor(12_344);
        await expect(active).toHaveCount(1);
        await expect(view).toHaveCount(1);
        await expect(reason).toHaveCount(0);
        // Exactly at it, time held there: over, the ordinary reason once.
        await page.clock.runFor(1);
        await expect(active).toHaveCount(0);
        await expect(view).toHaveCount(0);
        await expect(reason).toHaveCount(1);
        // And after it.
        await page.clock.runFor(3_000);
        await expect(active).toHaveCount(0);
        await expect(reason).toHaveCount(1);
        await page.clock.runFor(30_000);
        await expect(view).toHaveCount(0);
        await expect(reason).toHaveCount(1);
        expect(await commands(page)).toEqual([]);
      });
    }

    test("used up for now, with no reset known: the card and View in Providers stay", async ({
      page,
    }) => {
      await usedUpAt(page, null, null);
      const active = page.getByTestId("used-up");
      await page.clock.runFor(12_345 + 60_000);
      await expect(active).toContainText("is used up for now.");
      await expect(page.getByRole("button", { name: "View in Providers" })).toHaveCount(1);
      expect(await commands(page)).toEqual([]);
    });

    test("one subscription: its name, plan and bots; renamed in one write", async ({ page }) => {
      const settings = await openProviders(page);
      await settings.locator('[data-account="claude:work"]').click();
      await expect(settings.locator("#b-section-title")).toHaveText("Claude Code · Work");
      const page8 = settings.getByTestId("subscription");
      await expect(page8.locator('[data-bs="rename"]')).toContainText("Work");
      await expect(page8.getByText("Team")).toBeVisible();
      await expect(page8.locator("dd").filter({ hasText: "Marlow" })).toHaveText("Marlow");

      await keepCommands(page);
      await page8.locator('[data-bs="rename"]').click();
      const field = page8.getByRole("textbox", { name: "Name" });
      // Bounded to the engine's own limit; emptied, our own words, and Done off.
      await expect(field).toHaveAttribute("maxlength", String(SUBSCRIPTION_NAME_MAX_CHARS));
      await field.fill("");
      await expect(page8.getByText("Give it a name.")).toBeVisible();
      await expect(page8.getByRole("button", { name: "Done" })).toBeDisabled();
      await field.fill("Studio");
      await expect(page8.getByText("Give it a name.")).toHaveCount(0);
      await page8.getByRole("button", { name: "Done" }).click();
      await expect(page8.getByRole("textbox", { name: "Name" })).toHaveCount(0);
      expect(await commands(page)).toEqual([
        {
          type: "setAccountLabel",
          profileId: "claude:work",
          label: "Studio",
          stamp: expect.objectContaining({ target: expect.any(Number) }),
          was: "Work",
        },
      ]);
    });

    test("a rename from before another device's is refused, and Done again keeps it", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await settings.locator('[data-account="claude:work"]').click();
      const page8 = settings.getByTestId("subscription");
      await page8.locator('[data-bs="rename"]').click();
      const field = page8.getByRole("textbox", { name: "Name" });
      await field.fill("Attic");
      // Another device renames it while the box is open.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "claude:work" ? { ...each, label: "Garden" } : each,
            ),
          },
        }));
      });
      const refusal = "It was renamed to Garden in the meantime.";
      await refuseCommands(page, refusal);
      await page8.getByRole("button", { name: "Done" }).click();
      await expectGreyRefusal(page8, refusal);
      await expect(field).toHaveValue("Attic");
      await picture(page, `providers-rename-refused-dark-${size.name}.png`);

      await keepCommands(page);
      await page8.getByRole("button", { name: "Done" }).click();
      await expect(field).toHaveCount(0);
      expect(await commands(page)).toEqual([
        expect.objectContaining({ label: "Attic", was: "Garden" }),
      ]);
    });

    test("with one subscription for each agent, nothing says where new bots start", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.filter(
              (each) => each.id === "claude:claude" || each.id === "codex:codex",
            ),
          },
        })),
      );
      const rows = settings.getByTestId("providers").locator(".b-choice");
      await expect(rows).toHaveText([
        "Claude CodeClaude MaxSigned in+1",
        "CodexChatGPT PlusSigned in",
      ]);
      await expect(settings.getByText("Default", { exact: true })).toHaveCount(0);
      await picture(page, `providers-one-each-dark-${size.name}.png`);
      await settings.locator('[data-account="claude:claude"]').click();
      await expect(settings.getByTestId("subscription")).toBeVisible();
      await expect(settings.getByRole("switch", { name: "New bots start here" })).toHaveCount(0);
    });

    test("New bots start here: one press, one write; a refusal shown", async ({ page }) => {
      const settings = await openProviders(page);
      await settings.locator('[data-account="codex:side"]').click();
      const page8 = settings.getByTestId("subscription");
      const control = page8.getByRole("switch", { name: "New bots start here" });
      await expect(control).toHaveAttribute("aria-checked", "false");
      await picture(page, `providers-starts-here-dark-${size.name}.png`);

      await keepCommands(page);
      await control.click();
      await expect(control).toBeEnabled();
      expect(await commands(page)).toEqual([
        { type: "setNewBotsStart", profileId: "codex:side", stamp },
      ]);

      await refuseCommands(page, "That subscription does not exist.");
      await control.click();
      await expectGreyRefusal(page8, "That subscription does not exist.");

      // The one they start on: on, and it stays on.
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await settings.locator('[data-account="claude:claude"]').click();
      const own = settings.getByRole("switch", { name: "New bots start here" });
      await expect(own).toHaveAttribute("aria-checked", "true");
      await expect(own).toBeDisabled();
    });

    test("Remove names where its bots move, asks once, and moves them in one write", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await settings.locator('[data-account="claude:work"]').click();
      const page8 = settings.getByTestId("subscription");
      const remove = page8.locator('[data-bs="remove-subscription"]');
      await expect(remove).toHaveText("Remove…");
      await expect(remove).toHaveAccessibleDescription("Marlow moves to Claude Code.");
      await picture(page, `providers-remove-dark-${size.name}.png`);

      // Asked once; Cancel sends nothing.
      await keepCommands(page);
      await remove.click();
      const ask = page.getByRole("alertdialog", { name: "Remove Claude Code · Work?" });
      await expect(ask).toHaveAccessibleDescription(
        "Marlow moves to Claude Code. If a message is waiting for this subscription, the chat will ask before sending it with another one. Clawtrate keeps folders that may contain your files. Sign-in data may stay on this Mac.",
      );
      await expect(ask.getByRole("button")).toHaveText(["Cancel", "Remove"]);
      await picture(page, `providers-remove-confirm-dark-${size.name}.png`);
      await ask.getByRole("button", { name: "Cancel" }).click();
      await expect(ask).toHaveCount(0);
      expect(await commands(page)).toEqual([]);

      // A refusal, only in a race: the engine's sentence, grey.
      await refuseCommands(
        page,
        "Its bots can move only to another subscription of the same agent.",
      );
      await remove.click();
      await ask.getByRole("button", { name: "Remove" }).click();
      await expect(ask).toHaveCount(0);
      await expectGreyRefusal(
        page8,
        "Its bots can move only to another subscription of the same agent.",
      );

      // The confirm's Remove: one write, its bots moved with it.
      await keepCommands(page);
      await remove.click();
      await ask.getByRole("button", { name: "Remove" }).click();
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      expect(await commands(page)).toEqual([
        expect.objectContaining({
          type: "disconnectAccount",
          profileId: "claude:work",
          moveBotsTo: "claude:claude",
        }),
      ]);
    });

    test("a moved folder: amber in its row, with one Confirm, off while it's sent", async ({
      page,
    }) => {
      const settings = await openProviders(page, false, false, true);
      const row = settings.locator('[data-account="claude:work"]');
      await expect(row).toHaveText("Claude Code · WorkIts folder has moved or changed.");
      await expect(row.getByText("Its folder has moved or changed.")).toHaveAttribute(
        "data-tone",
        "warn",
      );
      const confirm = settings.locator('[data-bs="confirm-home"]');
      await expect(confirm).toHaveCount(1);
      await expect(confirm).toHaveText("Confirm");

      // 12px from its pill to the divider under it: its row ends there.
      const under = await confirm.evaluate(
        (pill) =>
          pill.closest("li")!.getBoundingClientRect().bottom - pill.getBoundingClientRect().bottom,
      );
      expect(under).toBe(12);
      await picture(page, `providers-home-changed-dark-${size.name}.png`);

      await keepCommands(page, true);
      await confirm.click();
      await expect(confirm).toBeDisabled();
      expect(await commands(page)).toEqual([
        { type: "confirmAccountHome", profileId: "claude:work", stamp },
      ]);
    });

    test("a moved folder: the line on top of its page; a refusal shown grey", async ({ page }) => {
      const settings = await openProviders(page, false, false, true);
      await settings.locator('[data-account="claude:work"]').click();
      const page8 = settings.getByTestId("subscription");
      const top = page8.getByTestId("home-changed");
      await expect(page8.locator(":scope > *").first()).toHaveAttribute(
        "data-testid",
        "home-changed",
      );
      await expect(top).toHaveText("Its folder has moved or changed.Confirm");
      await picture(page, `providers-home-changed-page-dark-${size.name}.png`);

      await refuseCommands(page, "That path leads to another folder now.");
      await top.getByRole("button", { name: "Confirm" }).click();
      await expectGreyRefusal(page8, "That path leads to another folder now.");
    });

    test("#4124: a moved folder on this Mac's background bots says they can't confirm it yet", async ({
      page,
    }) => {
      const settings = await openProviders(page, false, false, true);
      await settings.locator('[data-account="claude:work"]').click();
      const top = settings.getByTestId("subscription").getByTestId("home-changed");
      await expect(top).toHaveText("Its folder has moved or changed.Confirm");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: {
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            scopes: ["read", "operate", "manage"],
            backgroundEngine: { state: "open", app: "on" },
          },
        }));
      });
      await expect(top).toHaveText(
        "Its folder has moved or changed, and bots that run in the background can't confirm it yet. Choose another subscription for the bots on it.",
      );
      await expect(top.getByRole("button")).toHaveCount(0);
      await picture(page, `providers-home-changed-background-dark-${size.name}.png`);
    });

    test("a chat's moved-folder line opens Subscriptions on the subscription the turn was to run on", async ({
      page,
    }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await providers(page, false, false, true);
      const line = "Work's folder has moved or changed, so this didn't run.";
      // Otto runs on Claude Code's own now; the turn names Work, which it was to run on.
      const fail = (kind: string) =>
        page.evaluate(
          ([line, kind]) => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => ({
              ...state,
              transcripts: Object.fromEntries(
                Object.entries(state.transcripts).map(([key, transcript]) => [
                  key,
                  {
                    ...transcript,
                    runs: transcript.runs.map((run) =>
                      run.error
                        ? { ...run, error: { message: line, kind, subscription: "work" } }
                        : run,
                    ),
                  },
                ]),
              ),
            }));
          },
          [line, kind] as const,
        );
      // Any other failure keeps the card as it is, whatever subscription it names.
      await fail("other");
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await expect(page.getByTestId("home-changed-line")).toHaveCount(0);
      await fail("home-changed");
      await page.getByTestId("home-changed-line").click();
      const settings = settingsPage(page);
      await expect(settings.locator("#b-section-title")).toHaveText("Claude Code · Work");
      await expect(settings.getByTestId("home-changed")).toBeVisible();
    });

    test("two Confirms pending: each stays off until its own answer", async ({ page }) => {
      const settings = await openProviders(page, false, false, true);
      await markChanged(page, ["claude:work", "codex:side"]);
      await holdCommands(page);
      const work = settings.locator(
        'li:has([data-account="claude:work"]) [data-bs="confirm-home"]',
      );
      const side = settings.locator('li:has([data-account="codex:side"]) [data-bs="confirm-home"]');
      await work.click();
      await side.click();
      await expect(work).toBeDisabled();
      await expect(side).toBeDisabled();
      expect(await commands(page)).toEqual([
        { type: "confirmAccountHome", profileId: "claude:work", stamp },
        { type: "confirmAccountHome", profileId: "codex:side", stamp },
      ]);
    });

    test("a late refusal shows on its own page only, and goes once the record clears", async ({
      page,
    }) => {
      const settings = await openProviders(page, false, false, true);
      await settings.locator('[data-account="claude:work"]').click();
      const page8 = settings.getByTestId("subscription");
      await holdCommands(page);
      await page8.getByTestId("home-changed").getByRole("button", { name: "Confirm" }).click();
      // Moved on to another page before the engine answers.
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await settings.locator('[data-account="codex:side"]').click();
      await expect(settings.locator("#b-section-title")).toHaveText("Codex · Side project");
      await refuseHeld(page, 0, "That path leads to another folder now.");
      await expect(page8.getByRole("alert")).toHaveCount(0);
      await expect(settings.locator("#b-section-title")).toHaveText("Codex · Side project");

      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await settings.locator('[data-account="claude:work"]').click();
      await expectGreyRefusal(page8, "That path leads to another folder now.");
      // Confirmed elsewhere: the record clears, and the refusal with it.
      await markChanged(page, []);
      await expect(page8.getByTestId("home-changed")).toHaveCount(0);
      await expect(page8.getByRole("alert")).toHaveCount(0);
      await markChanged(page, ["claude:work"]);
      await expect(page8.getByTestId("home-changed")).toBeVisible();
      await expect(page8.getByRole("alert")).toHaveCount(0);
    });

    test("after a removal, the list says what became of its folder, its path only where files may be", async ({
      page,
    }) => {
      for (const [outcome, said] of Object.entries(FOLDER_LINES)) {
        const settings = await openProviders(page);
        await holdRemovals(page);
        await removeSide(page, settings);
        await answerRemoval(page, 0, { outcome, home: HOME });
        await expect(settings.locator("#b-section-title")).toHaveText("Providers");
        const shown = outcome === "kept" || outcome === "given";
        await expect(settings.getByTestId("removed-folder")).toHaveText(
          said + (shown ? ` ${HOME}` : ""),
        );
        await expect(settings.getByTestId("removed-folder")).not.toContainText(/signed out/i);
        // The list is the shell's: the subscription removed is no longer in it.
        await expect(settings.locator('[data-account="codex:side"]')).toHaveCount(0);
        await picture(page, `providers-removed-${outcome}-dark-${size.name}.png`);
      }
    });

    test("a removal's line names the machine it was removed on, renamed since or not", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await holdRemovals(page);
      await removeSide(page, settings);
      await setConnection(page, { computer: "Ben's Mac" });
      await answerRemoval(page, 0, { outcome: "deleted", home: HOME });
      await expect(settings.getByTestId("removed-folder")).toHaveText(FOLDER_LINES.deleted);
    });

    test("another machine connected while a removal's answer is held: nothing of it reaches that screen", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await holdRemovals(page);
      await removeSide(page, settings);
      await setConnection(page, ANOTHER_MACHINE);
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await settings.locator('[data-account="claude:work"]').click();
      const title = settings.locator("#b-section-title");
      await expect(title).toBeFocused();
      await expect(title).not.toHaveText("Providers");
      const before = await title.textContent();
      await answerRemoval(page, 0, { outcome: "kept", home: HOME }, false);
      await frames(page);
      await expect(title).toHaveText(before!);
      await expect(title).toBeFocused();
      await expect(settings.getByTestId("removed-folder")).toHaveCount(0);
      await expect(settings.locator('[data-bs="remove-subscription"]')).toBeEnabled();
    });

    test("another machine connected after a removal's answer: its line stays with the machine it was for", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await holdRemovals(page);
      await removeSide(page, settings);
      await answerRemoval(page, 0, { outcome: "kept", home: HOME });
      await expect(settings.getByTestId("removed-folder")).toHaveText(
        `${FOLDER_LINES.kept} ${HOME}`,
      );
      await setConnection(page, ANOTHER_MACHINE);
      await expect(settings.getByTestId("removed-folder")).toHaveCount(0);
      await expect(page.getByTestId("settings")).not.toContainText("Ben's Mac");
    });

    test("an older removal's answer never replaces a newer removal's, nor its line", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await holdRemovals(page);
      await removeSide(page, settings);
      await setConnection(page, ANOTHER_MACHINE);
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await removeSide(page, settings, 1);
      await answerRemoval(page, 1, { outcome: "deleted", home: HOME });
      const note = settings.getByTestId("removed-folder");
      await expect(note).toHaveText(FOLDER_LINES.deleted.replace("this Mac", "Ben's Mac"));
      await answerRemoval(page, 0, { outcome: "kept", home: HOME }, false);
      await frames(page);
      await expect(note).toHaveText(FOLDER_LINES.deleted.replace("this Mac", "Ben's Mac"));
    });

    test("a late answer on the same machine leaves the page the person went on to, its typed name and its focus", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await holdRemovals(page);
      await removeSide(page, settings);
      // The shell drops the subscription before its answer comes, as the client waits for it.
      await shellDrops(page, 0);
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      await settings.locator('[data-account="claude:work"]').click();
      await settings.locator('[data-bs="rename"]').click();
      const field = settings.getByRole("textbox", { name: "Name" });
      await field.fill("Studio");
      await expect(field).toBeFocused();
      await answerRemoval(page, 0, { outcome: "kept", home: HOME }, false);
      await frames(page);
      await expect(settings.locator("#b-section-title")).not.toHaveText("Providers");
      await expect(field).toHaveValue("Studio");
      await expect(field).toBeFocused();
      await expect(settings.getByTestId("removed-folder")).toHaveCount(0);
    });

    test("a late answer after the person went to another section, or left Settings, changes nothing there", async ({
      page,
    }) => {
      for (const away of ["section", "closed"] as const) {
        const settings = await openProviders(page);
        await holdRemovals(page);
        await removeSide(page, settings);
        await shellDrops(page, 0);
        let kept: Locator;
        if (away === "section") {
          // At a narrow width the sections are listed behind Back.
          const back = settings.getByRole("button", { name: "Back to settings" });
          if (await back.isVisible()) await back.click();
          await settings
            .getByRole("button", { name: /^General/ })
            .first()
            .click();
          kept = settings.locator("#b-section-title");
          await expect(kept).not.toHaveText("Providers");
          const general = await kept.textContent();
          await kept.focus();
          await answerRemoval(page, 0, { outcome: "kept", home: HOME }, false);
          await frames(page);
          await expect(kept).toHaveText(general!);
          await expect(settings.getByTestId("removed-folder")).toHaveCount(0);
        } else {
          await escapeSettings(page);
          // Closed Settings hands focus back on the next frame: only then is the person's own
          // focus theirs to keep, before the late answer comes.
          await frames(page);
          kept = page.getByTestId("composer-input");
          await kept.focus();
          await expect(kept).toBeFocused();
          await answerRemoval(page, 0, { outcome: "kept", home: HOME }, false);
          await frames(page);
          await expect(settingsPage(page)).toHaveCount(0);
          await expect(page.getByTestId("removed-folder")).toHaveCount(0);
        }
        await expect(kept).toBeFocused();
      }
    });

    test("one with no bot on it asks once, then is removed in one write; an agent's own is never", async ({
      page,
    }) => {
      const settings = await openProviders(page);
      await settings.locator('[data-account="claude:claude"]').click();
      await expect(settings.locator('[data-bs="rename"]')).toHaveCount(0);
      await expect(settings.locator('[data-bs="remove-subscription"]')).toHaveCount(0);
      await settings.getByRole("button", { name: "Back to Providers" }).click();
      await settings.locator('[data-account="codex:side"]').click();
      await expect(settings.getByTestId("subscription").locator("dd.b-wrap-value")).toHaveText(
        "None yet",
      );
      // See usage and Remove… share a row, 18px under the card above it.
      const actions = settings.locator(".providers-actions");
      await expect(actions.getByRole("button")).toHaveText(["See usage", "Remove…"]);
      const gap = await actions.evaluate(
        (row) =>
          row.getBoundingClientRect().top -
          row.previousElementSibling!.getBoundingClientRect().bottom,
      );
      expect(gap).toBe(18);
      await keepCommands(page);
      await settings.locator('[data-bs="remove-subscription"]').click();
      const ask = page.getByRole("alertdialog", {
        name: "Remove Codex · Side project?",
      });
      await expect(ask).toHaveAccessibleDescription(
        "If a message is waiting for this subscription, the chat will ask before sending it with another one. Clawtrate keeps folders that may contain your files. Sign-in data may stay on this Mac.",
      );
      await picture(page, `providers-remove-confirm-none-dark-${size.name}.png`);
      expect(await commands(page)).toEqual([]);
      await ask.getByRole("button", { name: "Remove" }).click();
      await expect(settings.locator("#b-section-title")).toHaveText("Providers");
      const sent = await commands(page);
      expect(sent).toEqual([
        expect.objectContaining({ type: "disconnectAccount", profileId: "codex:side" }),
      ]);
      expect(sent[0]).not.toHaveProperty("moveBotsTo");
    });
  });
}

test.describe("A chat whose message waits for the reset, in the list at 1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#5612: its row and its bot are failed after Cancel, and at rest while the message waits", async ({
    page,
  }) => {
    await usedUp(page, ["claude:claude"]);
    const otto = page
      .getByTestId("bot")
      .and(page.getByRole("button", { name: new RegExp("^Otto\\b") }));
    const chat = page
      .getByRole("list", { name: "Otto's tasks" })
      .getByTestId("task")
      .filter({ hasText: "Disk almost full on the media box" });
    const card = page.getByTestId("used-up");
    await card.getByTestId("try-at-reset").click();
    await card.getByRole("button", { name: "Cancel" }).click();
    await expect(chat).toHaveAttribute("data-state", "failed");
    await expect(otto).toHaveAccessibleName(/^Otto, a run failed,/);
    await card.getByTestId("try-at-reset").click();
    await expect(card.getByTestId("waits-for-reset")).toBeVisible();
    await expect(chat).toBeVisible();
    await expect(chat).not.toHaveAttribute("data-state");
    await expect(otto).not.toHaveAccessibleName(/failed/);
    await expect(otto.locator('.glyph[data-state="failed"]')).toHaveCount(0);
  });
});

test.describe("Subscriptions beside the other sections, on the engine, at 1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  // Beside the sections' list, so another can be chosen while a subscription's page is open.
  test("another section shown closes a subscription's page and its edit box", async ({ page }) => {
    const settings = await openProviders(page);
    await settings.locator('[data-account="claude:work"]').click();
    await settings.locator('[data-bs="rename"]').click();
    await expect(settings.getByRole("textbox", { name: "Name" })).toBeVisible();
    await settings
      .getByRole("button", { name: /^General/ })
      .first()
      .click();
    await settings
      .getByRole("button", { name: /^Providers/ })
      .first()
      .click();
    await expect(settings.locator("#b-section-title")).toHaveText("Providers");
    await expect(settings.getByTestId("providers")).toBeVisible();
    await expect(settings.getByRole("textbox", { name: "Name" })).toHaveCount(0);
  });

  test("#4654: with no subscriptions, Claude Code and Codex each with Set up", async ({ page }) => {
    const settings = await openProviders(page, false, true);
    const none = settings.getByTestId("no-subscriptions");
    await expect(none.locator(".sp-title")).toHaveText(["Claude Code", "Codex"]);
    await expect(none.locator(".sp-line")).toHaveText([
      /^Needs a paid Claude plan\./,
      /^Works with any ChatGPT plan, even the free one\./,
    ]);
    await expect(none.getByRole("button", { name: "Set up Claude Code" })).toBeVisible();
    await expect(settings.getByText("No subscriptions yet.")).toHaveCount(0);
    await expect(settings.getByTestId("providers")).toHaveCount(0);
    await expect(none.getByRole("button", { name: "Set up Codex" })).toBeVisible();
    await picture(page, "providers-none-dark-1440.png");
  });
});
