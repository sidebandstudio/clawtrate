import { test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, hold, NOW, openFixture, release, settle, SIZES } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway";

async function providers(page: Page) {
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "Connect an account" })).toBeVisible();
  return dialog;
}

async function signIn(page: Page) {
  const dialog = await providers(page);
  await dialog.getByRole("button", { name: /^OpenAI$/ }).click();
  await dialog.getByRole("button", { name: "Use a device code", exact: false }).click();
  return dialog;
}

async function outsideAccounts(page: Page, connected: boolean, labels: string[]) {
  await page.evaluate(
    ({ connected, labels }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const connectedAt = (state.connection.connectedAt ?? 0) + Number(connected);
        return {
          ...state,
          connection: {
            ...state.connection,
            connectedAt,
            status: connected ? "connected" : "reconnecting",
            canAdmin: connected,
          },
          accounts: {
            ...state.accounts,
            readOn: state.accounts.readOn && { ...state.accounts.readOn, connectedAt },
            accounts: labels.map((label, index) => ({
              id: `openai:outside-${index}`,
              label,
              provider: "openai",
              type: "api_key",
              status: "static",
              expiresAt: null,
              kind: "gateway",
              made: null,
              keptBy: null,
              logoutSupported: false,
            })),
          },
        };
      });
    },
    { connected, labels },
  );
}

/** A later read on the same connection: the accounts it found, or that it failed. */
async function readAgain(page: Page, labels: string[], failed = false) {
  await page.evaluate(
    ({ labels, failed }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          status: failed ? "error" : "ready",
          error: failed ? "models.authStatus is unavailable right now." : null,
          accounts: labels.map((label, index) => ({
            id: `openai:outside-${index}`,
            label,
            provider: "openai",
            type: "api_key",
            status: "static",
            expiresAt: null,
            kind: "gateway",
            made: null,
            keptBy: null,
            logoutSupported: false,
          })),
        },
      }));
    },
    { labels, failed },
  );
}

/**
 * The gateway drops the connection and comes back. On its return the accounts are copies of
 * `from` under the ids given (all of them when `ids` is null), and the sheet's sign-in, if `ended`
 * names an account, ended with the connection and its read found that account.
 */
async function restart(
  page: Page,
  { ids = null, from = "openai:second", ended = null }: Restart = {},
) {
  for (const connected of [false, true])
    await page.evaluate(
      ({ connected, ids, from, ended }) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const connectedAt = (state.connection.connectedAt ?? 0) + Number(connected);
          type Account = ClawtrateState["accounts"]["accounts"][number];
          const base: Account = state.accounts.accounts.find((account) => account.id === from) ?? {
            id: from,
            label: null,
            provider: "openai",
            type: "api_key",
            status: "static",
            expiresAt: null,
            kind: "gateway",
            made: null,
            keptBy: null,
            logoutSupported: false,
          };
          const accounts =
            connected && ids
              ? ids.map((id) => ({ ...base, id, label: id.slice(id.indexOf(":") + 1) }))
              : state.accounts.accounts;
          const signIn =
            ended && state.accounts.signIn
              ? {
                  ...state.accounts.signIn,
                  stage: "ended" as const,
                  step: null,
                  result: connected
                    ? {
                        added: [ended],
                        landed: "shared" as const,
                        keptBy: null,
                        readFailed: false,
                        locks: [],
                        modelChange: null,
                        model: null,
                      }
                    : null,
                }
              : state.accounts.signIn;
          return {
            ...state,
            connection: {
              ...state.connection,
              connectedAt,
              status: connected ? "connected" : "reconnecting",
              canAdmin: connected,
            },
            accounts: {
              ...state.accounts,
              readOn: state.accounts.readOn && { ...state.accounts.readOn, connectedAt },
              accounts,
              signIn,
            },
          };
        });
      },
      { connected, ids, from, ended },
    );
}
type Restart = { ids?: string[] | null; from?: string; ended?: string | null };

/** The models setup may offer: none for now, or back as they were. */
async function firstModels(page: Page, shown: boolean) {
  await page.evaluate((shown) => {
    const scope = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      keptModels?: ClawtrateState["accounts"]["firstBotModels"];
    };
    scope.clawtrateFixture.setState((state) => {
      const { firstBotModels, ...rest } = state.accounts;
      if (!shown) scope.keptModels = firstBotModels;
      const kept = scope.keptModels;
      const accounts = !shown
        ? { ...rest, firstBotModels: [] }
        : kept
          ? { ...rest, firstBotModels: kept }
          : rest;
      return { ...state, accounts };
    });
  }, shown);
}

/** A complete read on the same connection listing copies of the sheet's own sign-in, by id. */
async function listed(page: Page, ids: string[]) {
  await page.evaluate((ids) => {
    const scope = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      signedInAccount?: ClawtrateState["accounts"]["accounts"][number] | undefined;
    };
    scope.clawtrateFixture.setState((state) => {
      scope.signedInAccount ??= state.accounts.accounts.find((a) => a.id === "openai:second");
      const template = scope.signedInAccount;
      if (!template) throw new Error("The fixture has no sign-in.");
      return {
        ...state,
        accounts: {
          ...state.accounts,
          status: "ready",
          accounts: ids.map((id) => ({ ...template, id })),
        },
      };
    });
  }, ids);
}

/** A complete read on the same connection listing the account the sheet's sign-in named. */
async function listedAfterSignIn(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        status: "ready",
        accounts: [
          {
            id: "openai:second",
            label: null,
            provider: "openai",
            type: "oauth",
            status: "ok",
            expiresAt: null,
            kind: "subscription",
            made: "sign-in",
            keptBy: null,
            logoutSupported: true,
          },
        ],
      },
    }));
  });
}

/** Setup waits for the person to name the account a sign-in may have saved, then uses it. */
async function expectNamedByThem(page: Page, dialog: Locator) {
  const account = dialog.getByRole("combobox", { name: "Account" });
  await expect(account).toHaveValue("");
  await expect(account.locator("option[value='openai:second']")).toHaveCount(1);
  await account.selectOption("openai:second");
  await dialog.getByRole("button", { name: "Create bot" }).click();
  await expect.poll(() => createdWith(page)).toEqual(["openai:second"]);
}

const createdWith = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { sent: BridgeCommand[] };
    };
    return clawtrateFixture.sent.flatMap((command) =>
      command.type === "createBot" ? [command.account] : [],
    );
  });

const refreshes = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { sent: BridgeCommand[] };
    };
    return clawtrateFixture.sent.filter((command) => command.type === "refreshAccounts").length;
  });

/**
 * A sign-in begun on another screen, still waiting for its code, as the gateway's slot shows it.
 * With `ended`, the first snapshot of it already shows it ended, the gateway listing those
 * accounts and the sign-in naming the last as its own.
 */
async function foreignSignIn(page: Page, ended: string[] | null = null) {
  await page.evaluate((ended) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        ...(ended
          ? {
              status: "ready" as const,
              accounts: ended.map((id) => ({
                id,
                label: id.slice(id.indexOf(":") + 1),
                provider: "openai",
                type: "oauth" as const,
                status: "ok" as const,
                expiresAt: null,
                kind: "subscription" as const,
                made: "sign-in" as const,
                keptBy: null,
                logoutSupported: true,
              })),
            }
          : {}),
        signIn: {
          id: "made-up-elsewhere",
          method: "openai/openai-device-code",
          provider: "openai",
          label: "ChatGPT",
          flow: "code",
          forBot: "main",
          keptOnly: false,
          stage: "waiting",
          step: {
            id: "code",
            type: "progress",
            title: null,
            message: null,
            url: "https://sign-in.example/device",
            code: "WX7M-3KQP",
            expiresInMinutes: 15,
            placeholder: null,
            sensitive: false,
          },
          error: null,
          cancelling: false,
          saving: false,
          startedAt: 0,
          result: null,
          byKey: false,
          known: state.accounts.accounts.map((each) => each.id),
          cancelUnknown: false,
          unsure: false,
          ...(ended
            ? {
                stage: "ended" as const,
                step: null,
                result: {
                  added: [ended.at(-1)!],
                  landed: "shared" as const,
                  keptBy: null,
                  readFailed: false,
                  locks: [],
                  modelChange: null,
                  model: null,
                },
              }
            : {}),
        },
      },
    }));
  }, ended);
}

/**
 * That sign-in connects: the gateway lists `ids`, and the sign-in names the last as its own. With
 * `unconfirmed`, it ends "Saved, not confirmed" with that account instead.
 */
async function foreignConnects(page: Page, ids: string[], unconfirmed = false) {
  await page.evaluate(
    ({ ids, unconfirmed }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          status: "ready",
          accounts: ids.map((id) => ({
            id,
            label: id.slice(id.indexOf(":") + 1),
            provider: "openai",
            type: "oauth",
            status: "ok",
            expiresAt: null,
            kind: "subscription",
            made: "sign-in",
            keptBy: null,
            logoutSupported: true,
          })),
          signIn: state.accounts.signIn && {
            ...state.accounts.signIn,
            stage: unconfirmed ? "unconfirmed" : "connected",
            step: null,
            ...(unconfirmed
              ? { error: "The gateway saved the sign-in but didn't say which account it is." }
              : {}),
            result: {
              added: [ids.at(-1)!],
              landed: "shared",
              keptBy: null,
              readFailed: false,
              locks: [],
              modelChange: null,
              model: null,
            },
          },
        },
      }));
    },
    { ids, unconfirmed },
  );
}

const finishedWith = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { sent: BridgeCommand[] };
    };
    return clawtrateFixture.sent.flatMap((command) =>
      command.type === "finishBot" ? [command.account ?? null] : [],
    );
  });

/** Every bot Create sent, by name, and every bot Finish sent, by id. */
const madeAndFinished = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { sent: BridgeCommand[] };
    };
    return {
      made: clawtrateFixture.sent.flatMap((command) =>
        command.type === "createBot" ? [command.name] : [],
      ),
      finished: clawtrateFixture.sent.flatMap((command) =>
        command.type === "finishBot" ? [command.botId] : [],
      ),
    };
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`first bot at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-504: the empty state leads straight to the provider tiles", async ({ page }) => {
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("heading", { name: "Set up your first bot" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-empty-dark-${size.name}.png`);
      await page.getByRole("button", { name: "Get started" }).click();
      await providers(page);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-providers-dark-${size.name}.png`);
    });

    test("found accounts come first, and a slow finder never holds the tiles", async ({ page }) => {
      await openFixture(page, `${FIRST}&found=slow`);
      const dialog = await providers(page);
      // The tiles show at once; nothing says the finder is still out.
      await expect(dialog.getByRole("list", { name: "Providers" })).toBeVisible();
      await expect(dialog.getByTestId("found")).toHaveCount(0);
      await page.evaluate(() =>
        (globalThis as unknown as { releaseFound: () => void }).releaseFound(),
      );
      const found = dialog.getByTestId("found");
      await expect(found.locator("[data-found]")).toHaveCount(2);
      await expect(found).not.toContainText(/connected|ready|signed in/i);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-found-dark-${size.name}.png`);
      await found.getByRole("button", { name: /^Anthropic/ }).click();
      await expect(dialog.getByTestId("api-key")).toBeVisible();
    });

    test("F-504: the gateway's sign-in steps stay in the setup dialog", async ({ page }) => {
      await openFixture(page, FIRST);
      const dialog = await signIn(page);
      await expect(dialog.locator(".b-code code")).toHaveText("QK4F-7PZD");
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-sign-in-dark-${size.name}.png`);
    });

    test("F-504: sign-in offers a name and one press to create the bot", async ({ page }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeFocused();
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Juniper");
      await expect(dialog.getByText("Uses OpenAI.")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-ready-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Send a message to start" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-conversation-dark-${size.name}.png`);
    });

    test("F-676: two starter bots ticked count in Create, and are made after the first bot, with their jobs and no first message", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await expect(starters.getByRole("checkbox")).toHaveCount(4);
      for (const box of await starters.getByRole("checkbox").all())
        await expect(box).not.toBeChecked();
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await expect(dialog.getByRole("button", { name: "Create 2 bots" })).toBeEnabled();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await starters.getByRole("checkbox", { name: /^Scout/ }).check();
      await starters.getByRole("checkbox", { name: /^Scout/ }).uncheck();
      await expect(dialog.getByRole("button", { name: "Create 3 bots" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await expect(dialog).toHaveCount(0);
      const sent = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: BridgeCommand[] };
        };
        return clawtrateFixture.sent.flatMap((command) =>
          command.type === "createBot"
            ? [
                {
                  name: command.name,
                  job: command.job ?? null,
                  check: !!command.verifyAccountModel,
                },
              ]
            : command.type === "sendSetupMessage"
              ? [{ name: "setup message", job: null, check: false }]
              : [],
        );
      });
      expect(sent.map((each) => [each.name, each.check])).toEqual([
        ["Juniper", true],
        ["Sol", false],
        ["Keeper", false],
      ]);
      expect(sent[1]!.job).toMatch(/^Run my routines\./);
      expect(sent[2]!.job).toMatch(/^Look after the health of the machine you run on/);
    });

    test("F-676: each starter shows its progress, and one that fails offers Try again without stopping the next", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&starter=hold:Keeper`);
      let dialog = await signIn(page);
      let starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(dialog.getByText("Juniper is ready.")).toBeVisible();
      await expect(starters.locator('[data-starter="sol"]')).toContainText("Added");
      await expect(starters.locator('[data-starter="keeper"]')).toContainText("Adding…");
      await expect(dialog.getByRole("button", { name: "Adding starter bots…" })).toBeDisabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-adding-dark-${size.name}.png`);

      await openFixture(page, `${FIRST}&signin=connected&starter=fail:Sol`);
      dialog = await signIn(page);
      starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(starters.locator('[data-starter="keeper"]')).toContainText("Added");
      await expect(starters.getByRole("alert")).toHaveText(
        "Couldn’t add Sol. The gateway didn't answer in time.Try again",
      );
      await expect(dialog.getByRole("button", { name: "Try again to add Sol" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Open Juniper" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-failed-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Open Juniper" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
    });

    test("F-676: a starter left unfinished offers Finish, and the next waits for it and is made after", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&starter=partial:Sol`);
      const dialog = await signIn(page);
      let starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(starters.locator('[data-starter="sol"]')).toContainText(
        "Sol was added but not finished.",
      );
      await expect(starters.locator('[data-starter="keeper"]')).toHaveText(
        /Ask it about its machine’s disks, logs and backupsWaiting$/,
      );
      await expect(dialog.getByRole("button", { name: "Try again to add Keeper" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-unfinished-dark-${size.name}.png`);
      // Its Finish goes on to make Keeper, then opens the first bot.
      await dialog.getByRole("button", { name: "Finish adding Sol" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await madeAndFinished(page)).toEqual({
        made: ["Juniper", "Sol", "Keeper"],
        finished: ["sol"],
      });
    });

    test("F-676: starters ticked before a first bot left unfinished are made after its Finish, once each", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=partial-first`);
      const dialog = await signIn(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await dialog.getByRole("button", { name: "Finish Juniper" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await madeAndFinished(page)).toEqual({
        made: ["Juniper", "Sol", "Keeper"],
        finished: ["juniper"],
      });
    });

    test("F-676: starters ticked before a Create that failed outright stay ticked, and the next Create makes each once", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=failed-once`);
      const dialog = await signIn(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await expect(dialog.getByTestId("create-failed")).toBeVisible();
      await expect(starters.getByRole("checkbox", { name: /^Sol/ })).toBeChecked();
      await expect(starters.getByRole("checkbox", { name: /^Keeper/ })).toBeChecked();
      await expect(starters.getByRole("checkbox", { name: /^Scout/ })).not.toBeChecked();
      await expect(dialog.getByRole("button", { name: "Create 3 bots" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-create-failed-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
      // The first Juniper is the Create the gateway refused.
      expect(await madeAndFinished(page)).toEqual({
        made: ["Juniper", "Juniper", "Sol", "Keeper"],
        finished: [],
      });
    });

    test("F-676: after an account check that didn't finish, Create counts the ticked starters and makes each once", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-unchecked-once`);
      const dialog = await signIn(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Scout/ }).check();
      await starters.getByRole("checkbox", { name: /^Patch/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await expect(dialog.getByText("Clawtrate couldn’t check this account.")).toBeVisible();
      await expect(starters.getByRole("checkbox", { name: /^Scout/ })).toBeChecked();
      await expect(starters.getByRole("checkbox", { name: /^Patch/ })).toBeChecked();
      const create = dialog.getByTestId("create");
      await expect(create).toHaveText("Create 3 bots");
      await expect(create).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(
        `first-bot-starters-account-unchecked-dark-${size.name}.png`,
      );
      await create.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
      // The first Juniper is the Create whose account check didn't finish.
      expect(await madeAndFinished(page)).toEqual({
        made: ["Juniper", "Juniper", "Scout", "Patch"],
        finished: [],
      });
    });

    test("F-676: starters are not offered while a Create the gateway left in doubt is checked again", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=uncertain`);
      const dialog = await signIn(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await dialog.getByRole("button", { name: "Create 2 bots" }).click();
      await expect(
        dialog.getByText(
          "The gateway didn’t confirm whether it made your bot. Create bot checks before trying again.",
        ),
      ).toBeVisible();
      await expect(starters).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
    });

    test("F-676: a connection without admin access is offered no starter bots", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("group", { name: "Add starter bots too" })).toBeVisible();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, canAdmin: false },
        }));
      });
      await expect(dialog.getByRole("group", { name: "Add starter bots too" })).toHaveCount(0);
    });

    test("F-504: a saved sign-in carries on after the gateway reconnects", async ({ page }) => {
      await openFixture(page, `${FIRST}&signin=reconnected`);
      const dialog = await signIn(page);
      await expect(
        dialog.getByText(
          "Waiting for your gateway to reconnect. Clawtrate will check your account when it returns.",
        ),
      ).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
    });

    test("F-504: a disconnect while the fixture's sign-in reconnects is not undone by it", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${FIRST}&signin=reconnected`);
      const dialog = await signIn(page);
      await page.clock.runFor(800);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: { send(command: BridgeCommand): Promise<unknown> };
          }
        ).clawtrateFixture.send({ type: "disconnect", gatewayUrl: "ws://127.0.0.1:18789" }),
      );
      await expect(page.getByTestId("bot-list")).toHaveCount(0);
      // The reconnect's own delay passes: the disconnect stands.
      await page.clock.runFor(1_500);
      await expect(page.getByTestId("bot-list")).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
    });

    test("F-504: reconnect reads an account saved elsewhere and advances without another press", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, ["Workshop"]);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      await outsideAccounts(page, true, ["Workshop"]);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await expect(dialog.getByText("Uses OpenAI · Workshop.")).toBeVisible();
    });

    test("F-504: after a reconnect, a later read that finds the account moves setup on", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, []);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      // The returned gateway's first read lists nothing yet, as one still starting may answer.
      await outsideAccounts(page, true, []);
      await providers(page);
      // Setup asks again on its own, and the next read has the account.
      const asked = await refreshes(page);
      await page.clock.fastForward(5_000);
      await expect.poll(() => refreshes(page)).toBeGreaterThan(asked);
      await readAgain(page, ["Workshop"]);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await expect(dialog.getByText("Uses OpenAI · Workshop.")).toBeVisible();
    });

    test("F-504: the account read can land before the returned gateway names itself", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, []);
      // Back, and the account read lands while the gateway hasn't named itself on this connection.
      const named = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        let id: string | null = null;
        clawtrateFixture.setState((state) => {
          id = state.connection.gatewayId;
          const connectedAt = (state.connection.connectedAt ?? 0) + 1;
          return {
            ...state,
            connection: {
              ...state.connection,
              connectedAt,
              status: "connected",
              canAdmin: true,
              gatewayId: null,
            },
            accounts: {
              ...state.accounts,
              readOn: state.accounts.readOn && {
                ...state.accounts.readOn,
                connectedAt,
                gatewayId: null,
              },
              accounts: [
                {
                  id: "openai:outside-0",
                  label: "Workshop",
                  provider: "openai",
                  type: "api_key",
                  status: "static",
                  expiresAt: null,
                  kind: "gateway",
                  made: null,
                  keptBy: null,
                  logoutSupported: false,
                },
              ],
            },
          };
        });
        return id;
      });
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toHaveCount(0);
      // Then it names itself, and the read already made counts.
      await page.evaluate((id) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, gatewayId: id },
          accounts: {
            ...state.accounts,
            readOn: state.accounts.readOn && { ...state.accounts.readOn, gatewayId: id },
          },
        }));
      }, named);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByText("Uses OpenAI · Workshop.")).toBeVisible();
    });

    test("F-504: a failed account read after a reconnect waits and reads again instead of showing the tiles", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, []);
      await outsideAccounts(page, true, []);
      await readAgain(page, [], true);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Show more" })).toHaveCount(0);
      const asked = await refreshes(page);
      await page.clock.runFor(5_000);
      await expect.poll(() => refreshes(page)).toBeGreaterThan(asked);
      // Past the reconnect wait it asks only now and then, not every five seconds: a slower
      // gateway is found too.
      await page.clock.runFor(40_000);
      const later = await refreshes(page);
      await page.clock.runFor(25_000);
      expect(await refreshes(page)).toBe(later);
      await page.clock.runFor(6_000);
      await expect.poll(() => refreshes(page)).toBe(later + 1);
      await readAgain(page, ["Workshop", "Studio"]);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      await account.selectOption({ label: "OpenAI · Workshop" });
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
    });

    test("F-504: reconnect leaves provider tiles for no account and asks when several arrive", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, []);
      await outsideAccounts(page, true, []);
      await providers(page);
      await outsideAccounts(page, false, ["Workshop", "Studio"]);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      await outsideAccounts(page, true, ["Workshop", "Studio"]);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toHaveCount(0);
      await account.selectOption({ label: "OpenAI · Studio" });
      await expect(create).toBeEnabled();
      await expect(dialog.getByText("Uses OpenAI · Studio.")).toBeVisible();
    });

    test("F-504: an ended sign-in leaves the chooser to several accounts found on reconnect", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      const dialog = await signIn(page);
      await expect(dialog.locator(".b-code code")).toBeVisible();
      // The sheet's own sign-in ends with its connection; two accounts arrive by another route.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            signIn: state.accounts.signIn && {
              ...state.accounts.signIn,
              stage: "ended",
              step: null,
            },
          },
        }));
      });
      await outsideAccounts(page, false, ["Workshop", "Studio"]);
      await outsideAccounts(page, true, ["Workshop", "Studio"]);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      await expect(dialog.getByText("The sign-in ended")).toHaveCount(0);
      await account.selectOption({ label: "OpenAI · Studio" });
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await expect(dialog.getByText("Uses OpenAI · Studio.")).toBeVisible();
    });

    test("F-504 #932: an account a sign-in left unsure is used only once the person names it", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=unsure`);
      const dialog = await signIn(page);
      await expect(dialog.getByText("Couldn't confirm the connection")).toBeVisible();
      // The read after it lists the account the sign-in may have saved, with a model.
      await listedAfterSignIn(page);
      await settle(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toHaveCount(0);
      await expect(dialog.getByText("Couldn't confirm the connection")).toBeVisible();
      // Closing and opening setup again doesn't make it the account to use either.
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await settle(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toHaveCount(0);
      await expect(dialog.getByText("Couldn't confirm the connection")).toBeVisible();
      await dialog.getByRole("button", { name: "Name it" }).click();
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect.poll(() => createdWith(page)).toEqual(["openai:second"]);
    });

    for (const [stage, title] of [
      ["unconfirmed", "Saved, not confirmed"],
      ["unverified", "Signed in, not confirmed"],
    ] as const)
      test(`F-504 #932: a sign-in ${stage} leaves the account it may have saved to the person`, async ({
        page,
      }) => {
        await openFixture(page, `${FIRST}&signin=${stage}`);
        const dialog = await signIn(page);
        await expect(dialog.getByText(title)).toBeVisible();
        await listedAfterSignIn(page);
        await settle(page);
        await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toHaveCount(0);
        await expect(dialog.getByText(title)).toBeVisible();
        await dialog.getByRole("button", { name: "Close" }).click();
        await page.getByRole("button", { name: "Get started" }).click();
        await settle(page);
        await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toHaveCount(0);
        await expect(dialog.getByText(title)).toBeVisible();
        expect(await createdWith(page)).toEqual([]);
        if (stage === "unconfirmed") {
          await dialog.getByRole("button", { name: "Continue" }).click();
          await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
          await dialog.getByRole("button", { name: "Create bot" }).click();
          await expect.poll(() => createdWith(page)).toEqual(["openai:second"]);
        }
      });

    for (const [stage, title] of [
      ["unsure", "Couldn't confirm the connection"],
      ["unconfirmed", "Saved, not confirmed"],
      ["unverified", "Signed in, not confirmed"],
    ] as const)
      test(`F-504 #932: after Back, an account a sign-in left ${stage} is still the person's to name`, async ({
        page,
      }) => {
        await openFixture(page, `${FIRST}&signin=${stage}`);
        const dialog = await signIn(page);
        await expect(dialog.getByText(title)).toBeVisible();
        await listedAfterSignIn(page);
        await settle(page);
        await dialog.getByRole("button", { name: "Back to sign-in methods" }).click();
        await settle(page);
        // Setup goes on, but asks which account: the one the sign-in may have saved isn't chosen.
        const account = dialog.getByRole("combobox", { name: "Account" });
        await expect(account).toHaveValue("");
        await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
        // Closing and opening setup again keeps it so.
        await dialog.getByRole("button", { name: "Close" }).click();
        await page.getByRole("button", { name: "Get started" }).click();
        await settle(page);
        await expect(account).toHaveValue("");
        await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
        expect(await createdWith(page)).toEqual([]);
        await account.selectOption("openai:second");
        await dialog.getByRole("button", { name: "Create bot" }).click();
        await expect.poll(() => createdWith(page)).toEqual(["openai:second"]);
      });

    test("F-504 #932: a chosen account gone leaves the one a sign-in left unsure to the person", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      await providers(page);
      await outsideAccounts(page, false, ["Workshop", "Studio"]);
      await outsideAccounts(page, true, ["Workshop", "Studio"]);
      const dialog = page.getByTestId("new-bot");
      const account = dialog.getByRole("combobox", { name: "Account" });
      await account.selectOption({ label: "OpenAI · Studio" });
      // Another account's sign-in ends unsure; the read after it no longer lists the one chosen.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            signIn: {
              id: "made-up-unsure",
              method: "openai/openai-device-code",
              provider: "openai",
              label: "OpenAI",
              flow: "code",
              forBot: "main",
              keptOnly: false,
              stage: "failed",
              step: null,
              error: "The gateway sent a step Clawtrate can't read.",
              cancelling: false,
              saving: false,
              startedAt: 0,
              result: null,
              byKey: false,
              known: state.accounts.accounts.map((each) => each.id),
              cancelUnknown: false,
              unsure: true,
            },
          },
        }));
      });
      await settle(page);
      await listedAfterSignIn(page);
      await settle(page);
      // Setup opened again: the choice is gone, and the account left is not chosen for them.
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await settle(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
      expect(await createdWith(page)).toEqual([]);
      await expectNamedByThem(page, dialog);
    });

    test("F-504 #932: an unsure ending recorded as the chosen account goes keeps its record after closing", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      await providers(page);
      await outsideAccounts(page, false, ["Workshop", "Studio"]);
      await outsideAccounts(page, true, ["Workshop", "Studio"]);
      const dialog = page.getByTestId("new-bot");
      await dialog
        .getByRole("combobox", { name: "Account" })
        .selectOption({ label: "OpenAI · Studio" });
      await dialog.getByRole("button", { name: "Close" }).click();
      // While setup is closed a sign-in ends unsure, and the read after it lists only the account
      // it may have saved: the opening that follows records the ending and clears the choice.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const studio = state.accounts.accounts.find((each) => each.label === "Studio")!;
          return {
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [{ ...studio, id: "openai:second", label: null }],
              signIn: {
                id: "made-up-unsure",
                method: "openai/openai-device-code",
                provider: "openai",
                label: "OpenAI",
                flow: "code",
                forBot: "main",
                keptOnly: false,
                stage: "failed",
                step: null,
                error: "The gateway sent a step Clawtrate can't read.",
                cancelling: false,
                saving: false,
                startedAt: 0,
                result: null,
                byKey: false,
                known: state.accounts.accounts.map((each) => each.id),
                cancelUnknown: false,
                unsure: true,
              },
            },
          };
        });
      });
      await page.getByRole("button", { name: "Get started" }).click();
      await settle(page);
      await dialog.getByRole("button", { name: "Close" }).click();
      // The sign-in is let go; only what setup saved remembers how it ended.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: { ...state.accounts, signIn: null },
        }));
      });
      await page.getByRole("button", { name: "Get started" }).click();
      await settle(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
      expect(await createdWith(page)).toEqual([]);
      await expectNamedByThem(page, dialog);
    });

    test("F-504 #932: after a failed check, the account a sign-in left unsure is offered in one list", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-unusable`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      // A sign-in ends unsure; the read after it lists only the account it may have saved.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const chosen = state.accounts.accounts.find((each) => each.id === "openai:second")!;
          return {
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [{ ...chosen, id: "openai:fresh", label: "Fresh" }],
              signIn: {
                id: "made-up-unsure",
                method: "openai/openai-device-code",
                provider: "openai",
                label: "OpenAI",
                flow: "code",
                forBot: "main",
                keptOnly: false,
                stage: "failed",
                step: null,
                error: "The gateway sent a step Clawtrate can't read.",
                cancelling: false,
                saving: false,
                startedAt: 0,
                result: null,
                byKey: false,
                known: state.accounts.accounts.map((each) => each.id),
                cancelUnknown: false,
                unsure: true,
              },
            },
          };
        });
      });
      await settle(page);
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await settle(page);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveCount(1);
      await expect(account).toHaveValue("");
      await account.selectOption({ label: "OpenAI · Fresh" });
      await expect(dialog.getByText("Uses OpenAI.")).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect.poll(() => createdWith(page)).toEqual(["openai:second", "openai:fresh"]);
    });

    for (const [replacements, unsure] of [
      [["openai:first", "openai:other"], false],
      [["openai:fresh"], true],
    ] as const)
      test(`F-504 #932: a bot left without its account's model is finished with one chosen from one list (${unsure ? "one left unsure" : "two usable"})`, async ({
        page,
      }) => {
        await openFixture(page, `${FIRST}&signin=connected`);
        const dialog = await signIn(page);
        await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
        await dialog.getByRole("button", { name: "Close" }).click();
        // The bot was made, its account's model wasn't confirmed, and the account checked is gone.
        await page.evaluate(
          ({ replacements, unsure }) => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => {
              const chosen = state.accounts.accounts.find((each) => each.id === "openai:second")!;
              return {
                ...state,
                accounts: {
                  ...state.accounts,
                  accounts: replacements.map((id) => ({ ...chosen, id, label: id.slice(7) })),
                  creation: {
                    name: "Juniper",
                    status: "partial",
                    slow: false,
                    botId: "juniper",
                    error: null,
                    accountChecked: "openai:second",
                    missing: ["account-model"],
                    uncertain: false,
                  },
                  signIn: unsure
                    ? {
                        id: "made-up-unsure",
                        method: "openai/openai-device-code",
                        provider: "openai",
                        label: "OpenAI",
                        flow: "code",
                        forBot: "main",
                        keptOnly: false,
                        stage: "failed",
                        step: null,
                        error: "The gateway sent a step Clawtrate can't read.",
                        cancelling: false,
                        saving: false,
                        startedAt: 0,
                        result: null,
                        byKey: false,
                        known: state.accounts.accounts.map((each) => each.id),
                        cancelUnknown: false,
                        unsure: true,
                      }
                    : null,
                },
              };
            });
          },
          { replacements: [...replacements], unsure },
        );
        await page.getByRole("button", { name: "Get started" }).click();
        await settle(page);
        await expect(
          dialog.getByText("Choose another account to finish setup.", { exact: false }),
        ).toBeVisible();
        const account = dialog.getByRole("combobox", { name: "Account" });
        await expect(account).toHaveCount(1);
        await expect(account).toHaveValue("");
        const pick = replacements.at(-1)!;
        await account.selectOption(pick);
        await dialog.getByRole("button", { name: "Finish" }).click();
        await expect
          .poll(() =>
            page.evaluate(() => {
              const { clawtrateFixture } = window as unknown as {
                clawtrateFixture: { sent: BridgeCommand[] };
              };
              return clawtrateFixture.sent.flatMap((command) =>
                command.type === "finishBot" ? [command.account ?? null] : [],
              );
            }),
          )
          .toEqual([pick]);
      });

    test("F-504: an interrupted sign-in offers Try again after 45 seconds", async ({ page }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, []);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await page.clock.fastForward(45_000);
      await expect(
        dialog.getByText("Your gateway hasn’t reconnected. Try again to finish setup."),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Try again" }).click();
      const commands = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: BridgeCommand[] };
        };
        return clawtrateFixture.sent.filter((command) => command.type === "retry");
      });
      expect(commands).toHaveLength(1);
    });

    test("F-504: create keeps the confirmed account after an empty gateway reconnects", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot-zero&access=admin&accounts=none&signin=connected");
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      const changeConnection = (connected: boolean) =>
        page.evaluate((connected) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => {
            const connectedAt = (state.connection.connectedAt ?? 0) + Number(connected);
            const selected = state.accounts.accounts.find(
              (account) => account.id === "openai:second",
            );
            if (!selected || !state.accounts.readOn) throw new Error("The fixture has no sign-in.");
            return {
              ...state,
              connection: {
                ...state.connection,
                connectedAt,
                status: connected ? "connected" : "reconnecting",
                canAdmin: connected,
              },
              accounts: {
                ...state.accounts,
                readOn: { ...state.accounts.readOn, connectedAt },
                accounts: [{ ...selected, id: "openai:work" }, selected],
              },
            };
          });
        }, connected);
      await changeConnection(false);
      await expect(
        dialog.getByText(
          "Waiting for your gateway to reconnect. Setup will continue when it returns.",
        ),
      ).toBeVisible();
      await changeConnection(true);
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      const created = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: BridgeCommand[] };
        };
        return clawtrateFixture.sent.find((command) => command.type === "createBot");
      });
      expect(created?.account).toBe("openai:second");
    });

    test("F-504: only a saved private sign-in leads to the existing bot", async ({ page }) => {
      await openFixture(page, `${FIRST}&kept=1&signin=connected`);
      const dialog = await providers(page);
      await expect(dialog.getByText(/keeps this sign-in for/)).toHaveCount(0);
      await signIn(page);
      await expect(
        dialog.getByText(
          "This gateway keeps the sign-in for its own bot. You can use it with that bot.",
          { exact: true },
        ),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Start a conversation with this bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
    });

    test("F-504: after failed checks every saved account stays in reach, and Create uses the one chosen", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-unusable`);
      const dialog = await signIn(page);
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toBeEnabled();
      const info = dialog.getByRole("button", { name: "About checking this account" });
      await info.click();
      await expect(dialog.getByRole("note")).toHaveText(
        "When you press Create bot, Clawtrate asks your gateway to send one short test message through this account to check that it can run the model. It is a real request: your provider may bill it or count it against your account’s allowance, and a failed test can be noted on the account.",
      );
      await info.press("Escape");
      await expect(dialog.getByRole("note")).toHaveCount(0);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const selected = state.accounts.accounts.find(
            (account) => account.id === "openai:second",
          );
          if (!selected) throw new Error("The fixture has no sign-in.");
          return {
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [
                selected,
                { ...selected, id: "openai:unusable", label: "Work" },
                { ...selected, id: "openai:key", type: "api_key", kind: "key", label: "API key" },
              ],
            },
          };
        });
      });
      await hold(page);
      await create.click();
      await expect(
        dialog.locator(".b-body").getByText("Checking this account…", { exact: true }),
      ).toBeVisible();
      await release(page);
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      await expect(page.getByTestId("bot")).toHaveCount(1);
      await expect(page.getByTestId("composer-input")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Connect another account" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-account-unusable-dark-${size.name}.png`);
      // Every saved account is offered, not a toggle between two: a second failure still leaves
      // the third in reach, and Create uses it.
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account.locator("option")).toHaveText([
        "OpenAI openai:second",
        "OpenAI · Work",
        "OpenAI · API key",
      ]);
      await account.focus();
      await account.selectOption({ label: "OpenAI · Work" });
      // The list stays while the failed check stands: choosing keeps it, and focus with it.
      await expect(account).toBeFocused();
      await expect(account).toHaveValue("openai:unusable");
      await create.click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      await account.selectOption({ label: "OpenAI · API key" });
      await create.click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      const sent = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: BridgeCommand[] };
        };
        return clawtrateFixture.sent.flatMap((command) =>
          command.type === "createBot" ? [command.account] : [],
        );
      });
      expect(sent).toEqual(["openai:second", "openai:unusable", "openai:key"]);
    });

    test("F-504: the typed name survives closing first bot setup", async ({ page }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Iris");
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Iris");
    });

    test("F-504: an uncertain creation keeps its original name after reopening", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=uncertain`);
      const dialog = await signIn(page);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Iris");
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(
        dialog.getByText(
          "The gateway didn’t confirm whether it made your bot. Create bot checks before trying again.",
        ),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Iris");
      await expect(dialog.getByRole("textbox", { name: "Name" })).toBeDisabled();
    });

    test("F-504: a gateway with zero bots creates the first one from the existing account chosen among several", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot-zero&access=admin");
      await page.getByRole("button", { name: "Get started" }).click();
      const dialog = page.getByTestId("new-bot");
      // Several usable accounts and none chosen: nothing is sent through one picked unseen.
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toHaveCount(0);
      await account.selectOption({ label: "OpenAI · Home" });
      await expect(dialog.getByText("Uses OpenAI · Home.")).toBeVisible();
      await create.click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:home"]);
    });

    test("F-504: a saved account that is gone gives way to one that can still run a model", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Close" }).click();
      // The account setup kept is removed; another one is on the gateway.
      await readAgain(page, ["Workshop"]);
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:outside-0"]);
    });

    test("F-504: a kept account that gains its model on a later read after a reconnect moves setup on", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Close" }).click();
      await firstModels(page, false);
      await page.getByRole("button", { name: "Get started" }).click();
      await providers(page);
      // The returned gateway's first read still has no model for it; a later one does.
      await restart(page);
      await providers(page);
      await firstModels(page, true);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:second"]);
    });

    test("F-504: a saved choice survives an empty read after a reconnect, and setup moves on when it returns", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Close" }).click();
      // Reopened while a complete read can't offer the saved account.
      await listed(page, []);
      await page.getByRole("button", { name: "Get started" }).click();
      await providers(page);
      // The gateway restarts; its first read is empty, a later one has the account again.
      await restart(page);
      await providers(page);
      await listed(page, ["openai:second"]);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:second"]);
    });

    test("F-504: past the tiles, a failed read after a reconnect is read again by itself", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toBeEnabled();
      // As the gateway lists it now (kept for the read that has it again).
      await listed(page, ["openai:second"]);
      // The gateway restarts, and its first read fails while it starts.
      await restart(page);
      await readAgain(page, [], true);
      await expect(
        dialog.getByText("Couldn’t load this gateway’s accounts and models."),
      ).toBeVisible();
      const asked = await refreshes(page);
      await page.clock.runFor(5_000);
      await expect.poll(() => refreshes(page)).toBeGreaterThan(asked);
      // Nothing pressed: the next read has the account, and setup carries on with it.
      await listed(page, ["openai:second"]);
      await expect(create).toBeEnabled();
      await create.click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:second"]);
    });

    test("F-504: a read under way after a failed one keeps the waiting line and its Try again", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      await outsideAccounts(page, false, []);
      await outsideAccounts(page, true, []);
      await readAgain(page, [], true);
      await page.clock.runFor(45_000);
      const stalled = dialog.getByText(
        "Your gateway hasn’t reconnected. Try again to finish setup.",
      );
      await expect(stalled).toBeVisible();
      // The next read starts: the error is cleared and the accounts load.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: { ...state.accounts, status: "loading", error: null },
        }));
      });
      await expect(stalled).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Show more" })).toHaveCount(0);
    });

    test("F-504: the account a sign-in confirmed across a reconnect is used over the one chosen before", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${FIRST}&signin=connected&create=account-unusable`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      // The fixture would finish the next sign-in by itself; its clock stops, so the reconnect
      // ends it instead.
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      await dialog.getByRole("button", { name: "Connect another account" }).click();
      await dialog.getByRole("button", { name: /^OpenAI/ }).click();
      await dialog.getByRole("button", { name: "Use a device code", exact: false }).click();
      await page.clock.runFor(300);
      await expect(dialog.locator(".b-code code")).toBeVisible();
      await restart(page, { ids: ["openai:second", "openai:third"], ended: "openai:third" });
      await page.clock.resume();
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByText("Uses OpenAI · third.")).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:second", "openai:third"]);
    });

    test("F-504: a sign-in setup moved on from is let go, so Connect another account starts afresh", async ({
      page,
    }) => {
      // The sheet's own sign-in ends with a reconnect, and the read after it finds the account.
      await openFixture(page, `${FIRST}&signin=reconnected&create=account-unusable`);
      const dialog = await signIn(page);
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toBeEnabled();
      await create.click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      await dialog.getByRole("button", { name: "Connect another account" }).click();
      // The provider tiles at the first press, not the old sign-in choosing the same account again.
      await expect(dialog.getByRole("button", { name: /^OpenAI/ })).toBeVisible();
      await expect(dialog.getByRole("heading", { name: "Connect an account" })).toBeVisible();
    });

    test("F-504: a saved choice replaced while the gateway was away gives way to the account that can run a model", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Close" }).click();
      // Reopened on an empty read, the gateway restarts and reads empty again, then a complete
      // read lists only another account.
      await listed(page, []);
      await page.getByRole("button", { name: "Get started" }).click();
      await providers(page);
      await restart(page);
      await providers(page);
      await listed(page, ["openai:other"]);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByText("Uses OpenAI openai:other.")).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:other"]);
    });

    test("F-504: past the tiles, a read after a reconnect where only another account can run a model offers it", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toBeEnabled();
      await restart(page, { ids: ["openai:other"] });
      await expect(dialog.getByText("Uses OpenAI · other.")).toBeVisible();
      await create.click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await createdWith(page)).toEqual(["openai:other"]);
    });

    test("F-504: one new account among several leaves the tiles for the chooser, not for that account", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot-zero&access=admin");
      await page.getByRole("button", { name: "Get started" }).click();
      const dialog = page.getByTestId("new-bot");
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      await dialog.getByRole("button", { name: "Connect an account" }).click();
      await providers(page);
      // A read on the same connection adds one account.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const [first] = state.accounts.accounts;
          if (!first) throw new Error("The fixture has no account.");
          return {
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [...state.accounts.accounts, { ...first, id: "openai:lab", label: "Lab" }],
            },
          };
        });
      });
      await expect(account).toHaveValue("");
      await expect(account.locator("option", { hasText: "OpenAI · Lab" })).toHaveCount(1);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
    });

    test("F-504: an uncertain Create keeps the account it was made with, and its retry uses it", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=uncertain`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(
        dialog.getByText(
          "The gateway didn’t confirm whether it made your bot. Create bot checks before trying again.",
        ),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Close" }).click();
      // A complete read without that account, then one with it again beside another.
      await listed(page, ["openai:other"]);
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /^Connect/ })).toHaveCount(0);
      await listed(page, ["openai:other", "openai:second"]);
      await expect(dialog.getByText("Uses OpenAI openai:second.")).toBeVisible();
      await expect(dialog.getByRole("combobox", { name: "Account" })).toHaveCount(0);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText(/didn’t confirm whether it made your bot/)).toBeVisible();
      expect(await createdWith(page)).toEqual(["openai:second", "openai:second"]);
    });

    test("F-504: a sign-in started on another screen doesn't choose the account in first setup", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-unusable`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      await dialog.getByRole("button", { name: "Connect another account" }).click();
      await providers(page);
      // Another screen's sign-in ends in the gateway's one slot, having added an account.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const selected = state.accounts.accounts.find((a) => a.id === "openai:second");
          if (!selected) throw new Error("The fixture has no sign-in.");
          return {
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [selected, { ...selected, id: "openai:third" }],
              signIn: {
                id: "elsewhere",
                method: "openai/openai-device-code",
                provider: "openai",
                label: "ChatGPT",
                flow: "code",
                forBot: "main",
                keptOnly: false,
                stage: "ended",
                step: null,
                error: null,
                cancelling: false,
                saving: false,
                startedAt: Date.now(),
                result: {
                  added: ["openai:third"],
                  landed: "shared",
                  keptBy: null,
                  readFailed: false,
                  locks: [],
                  modelChange: null,
                  model: null,
                },
                byKey: false,
                known: ["openai:second"],
                cancelUnknown: false,
                unsure: false,
              },
            },
          };
        });
      });
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      expect(await createdWith(page)).toEqual(["openai:second", "openai:second"]);
    });

    test("F-504: the existing bot's action works again after its answer came while the gateway was away", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&kept=1&signin=connected`);
      const dialog = await signIn(page);
      const start = dialog.getByRole("button", { name: "Start a conversation with this bot" });
      await expect(start).toBeEnabled();
      const connectionTo = (connected: boolean) =>
        page.evaluate((connected) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          clawtrateFixture.setState((state) => {
            const connectedAt = (state.connection.connectedAt ?? 0) + Number(connected);
            return {
              ...state,
              connection: {
                ...state.connection,
                connectedAt,
                status: connected ? "connected" : "reconnecting",
              },
              accounts: {
                ...state.accounts,
                readOn: state.accounts.readOn && { ...state.accounts.readOn, connectedAt },
              },
            };
          });
        }, connected);
      const rail = (call: "holdRail" | "releaseRail") =>
        page.evaluate((call) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { holdRail(type: string): void; releaseRail(): void };
          };
          if (call === "holdRail") clawtrateFixture.holdRail("newMainTask");
          else clawtrateFixture.releaseRail();
        }, call);
      await rail("holdRail");
      await start.click();
      await connectionTo(false);
      // The answer comes while the gateway is away.
      await rail("releaseRail");
      // The answer has landed (its conversation is made) while the gateway is still away.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            let seen = "";
            clawtrateFixture.setState((state) => {
              seen = `${state.connection.status}:${(state.tasksByBot.main ?? []).length}`;
              return state;
            });
            return seen;
          }),
        )
        .toBe("reconnecting:1");
      await connectionTo(true);
      await expect(start).toBeEnabled();
    });

    test("F-504: a retry during the fixture's sign-in reconnect isn't completed by the old reconnect", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${FIRST}&signin=reconnected`);
      const dialog = await signIn(page);
      await expect(dialog.getByText(/Waiting for your gateway to reconnect/)).toBeVisible();
      // A retry on the same target, whose own answer is held past the reconnect's delay.
      await hold(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { send(command: BridgeCommand): Promise<unknown> };
        };
        void clawtrateFixture.send({ type: "retry" });
      });
      await page.clock.runFor(1_500);
      const status = () =>
        page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          let status = "";
          clawtrateFixture.setState((state) => {
            status = state.connection.status;
            return state;
          });
          return status;
        });
      expect(await status()).toBe("reconnecting");
      await release(page);
      await expect.poll(status).toBe("connected");
    });

    for (const ids of [["openai:found"], ["openai:home", "openai:found"]])
      test(`F-504: a sign-in from another screen, running as setup opens, chooses no account (${ids.length} usable)`, async ({
        page,
      }) => {
        await openFixture(page, FIRST);
        const dialog = await providers(page);
        await dialog.getByRole("button", { name: "Close" }).click();
        // Begun elsewhere, still under way when setup opens: it is shown here.
        await foreignSignIn(page);
        await page.getByRole("button", { name: "Get started" }).click();
        await expect(dialog.locator(".b-code code")).toHaveText("WX7M-3KQP");
        await foreignConnects(page, ids);
        // Its account is the person's to name, even when it is the only one.
        const account = dialog.getByRole("combobox", { name: "Account" });
        await expect(account).toHaveValue("");
        await expect(account.locator("option:not([disabled])")).toHaveCount(ids.length);
        await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
        await account.selectOption("openai:found");
        await dialog.getByRole("button", { name: "Create bot" }).click();
        await expect.poll(() => createdWith(page)).toEqual(["openai:found"]);
      });

    for (const ids of [["openai:found"], ["openai:home", "openai:found"]])
      test(`F-504: a sign-in from another screen that ends saved, not confirmed, chooses no account on Continue (${ids.length} usable)`, async ({
        page,
      }) => {
        await openFixture(page, FIRST);
        const dialog = await providers(page);
        await dialog.getByRole("button", { name: "Close" }).click();
        await foreignSignIn(page);
        await page.getByRole("button", { name: "Get started" }).click();
        await expect(dialog.locator(".b-code code")).toHaveText("WX7M-3KQP");
        await foreignConnects(page, ids, true);
        await expect(dialog.getByText("Saved, not confirmed")).toBeVisible();
        await dialog.getByRole("button", { name: "Continue" }).click();
        // As on its connected ending: the account is the person's to name.
        const account = dialog.getByRole("combobox", { name: "Account" });
        await expect(account).toHaveValue("");
        await expect(account.locator("option:not([disabled])")).toHaveCount(ids.length);
        await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
        await account.selectOption("openai:found");
        await dialog.getByRole("button", { name: "Create bot" }).click();
        await expect.poll(() => createdWith(page)).toEqual(["openai:found"]);
      });

    test("F-504: a sign-in from another screen whose first snapshot shows it ended chooses no account", async ({
      page,
    }) => {
      await openFixture(page, FIRST);
      const dialog = await providers(page);
      // One snapshot: the sign-in, its ending and its only account, all at once.
      await foreignSignIn(page, ["openai:found"]);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      await expect(account.locator("option:not([disabled])")).toHaveCount(1);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
    });

    test("F-504: setup reopened while its own sign-in runs shows that sign-in, not the account left", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Close" }).click();
      // Closed while a sign-in the sheet sent runs; the account chosen before is gone, and one
      // other account can run a model.
      await listed(page, ["openai:other"]);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: {
            sent: BridgeCommand[];
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
        };
        const sent = clawtrateFixture.sent.flatMap((command) =>
          command.type === "startSignIn" && command.signInId ? [command.signInId] : [],
        );
        const request = sent.at(-1)!;
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            signIn: {
              id: request,
              request,
              method: "openai/openai-device-code",
              provider: "openai",
              label: "ChatGPT",
              flow: "code",
              forBot: "main",
              keptOnly: false,
              stage: "waiting",
              step: {
                id: "code",
                type: "progress",
                title: null,
                message: null,
                url: "https://sign-in.example/device",
                code: "RN2C-8WTA",
                expiresInMinutes: 15,
                placeholder: null,
                sensitive: false,
              },
              error: null,
              cancelling: false,
              saving: false,
              startedAt: 0,
              result: null,
              byKey: false,
              known: state.accounts.accounts.map((each) => each.id),
              cancelUnknown: false,
              unsure: false,
            },
          },
        }));
      });
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.locator(".b-code code")).toHaveText("RN2C-8WTA");
      await expect(dialog.getByRole("button", { name: "Create bot" })).toHaveCount(0);
      // Its ending chooses its account.
      await foreignConnects(page, ["openai:other", "openai:found"]);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect.poll(() => createdWith(page)).toEqual(["openai:found"]);
    });

    test("F-504: Finish after a catalogue read that didn't complete sends only an account the person names", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-model`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      const finish = dialog.getByRole("button", { name: "Finish Juniper" });
      await expect(finish).toBeVisible();
      // A complete read lists only another account.
      await listed(page, ["openai:other"]);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await expect(account).toHaveValue("");
      // Finish checks the same account again: the one setup came to by itself isn't sent.
      await finish.click();
      await expect.poll(() => finishedWith(page)).toEqual([null]);
    });

    test("F-504: Finish on another account after a catalogue read that didn't complete needs it named", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-model`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByRole("button", { name: "Finish Juniper" })).toBeVisible();
      await listed(page, ["openai:other"]);
      const account = dialog.getByRole("combobox", { name: "Account" });
      await account.selectOption("openai:other");
      await dialog.getByRole("button", { name: "Finish Juniper" }).click();
      await expect.poll(() => finishedWith(page)).toEqual(["openai:other"]);
    });

    for (const refused of [false, true])
      test(`F-504: a partial bot reopened finds one account by a late read and leaves it to be named (${refused ? "refused" : "unchecked"})`, async ({
        page,
      }) => {
        await openFixture(page, `${FIRST}&signin=connected&create=account-model`);
        const dialog = await signIn(page);
        await dialog.getByRole("button", { name: "Create bot" }).click();
        await expect(dialog.getByRole("button", { name: "Finish Juniper" })).toBeVisible();
        if (refused)
          await page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => ({
              ...state,
              accounts: {
                ...state.accounts,
                creation: state.accounts.creation && {
                  ...state.accounts.creation,
                  accountChecked: "openai:second",
                },
              },
            }));
          });
        // The account it was made with is gone; another is found.
        await listed(page, ["openai:other"]);
        const account = dialog.getByRole("combobox", { name: "Account" });
        await expect(account).toHaveValue("");
        await dialog.getByRole("button", { name: "Close" }).click();
        // Reopened on a read that finds nothing, then a later read finds the other again.
        await listed(page, []);
        await page.keyboard.press("ControlOrMeta+n");
        await expect(dialog).toBeVisible();
        await listed(page, ["openai:other"]);
        await expect(account).toHaveValue("");
        if (refused) {
          await expect(dialog.getByRole("button", { name: "Finish Juniper" })).toHaveCount(0);
        } else {
          await dialog.getByRole("button", { name: "Finish Juniper" }).click();
          await expect.poll(() => finishedWith(page)).toEqual([null]);
          return;
        }
        await account.selectOption("openai:other");
        await dialog.getByRole("button", { name: "Finish Juniper" }).click();
        await expect.poll(() => finishedWith(page)).toEqual(["openai:other"]);
      });

    test("F-504: an account the sheet's own sign-in confirmed is used when the one chosen before is gone", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${FIRST}&signin=connected&create=account-unusable`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      await dialog.getByRole("button", { name: "Connect another account" }).click();
      await dialog.getByRole("button", { name: /^OpenAI/ }).click();
      await dialog.getByRole("button", { name: "Use a device code", exact: false }).click();
      await page.clock.runFor(300);
      await expect(dialog.locator(".b-code code")).toBeVisible();
      // The read after the reconnect no longer lists the account chosen before; two others can
      // run a model, one of them the sign-in's.
      await restart(page, { ids: ["openai:other", "openai:third"], ended: "openai:third" });
      await page.clock.resume();
      await expect(dialog.getByText("Uses OpenAI · third.")).toBeVisible();
      await expect(dialog.getByRole("combobox", { name: "Account" })).toHaveCount(0);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect.poll(() => createdWith(page)).toEqual(["openai:second", "openai:third"]);
    });

    test("F-504: an uncertain Create whose account is missing reads again by itself, and its retry uses that account", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${FIRST}&signin=connected&create=uncertain`);
      const dialog = await signIn(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText(/didn’t confirm whether it made your bot/)).toBeVisible();
      await listed(page, ["openai:other"]);
      await expect(
        dialog.getByText(
          "Your gateway doesn’t list the account this bot was being created with right now. Clawtrate checks again by itself.",
        ),
      ).toBeVisible();
      const asked = await refreshes(page);
      await page.clock.runFor(5_000);
      await expect.poll(() => refreshes(page)).toBeGreaterThan(asked);
      // Past the first 45 seconds it reads now and then, not every five seconds.
      await page.clock.runFor(40_000);
      const later = await refreshes(page);
      await page.clock.runFor(25_000);
      expect(await refreshes(page)).toBe(later);
      await page.clock.runFor(6_000);
      await expect.poll(() => refreshes(page)).toBe(later + 1);
      await listed(page, ["openai:other", "openai:second"]);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect.poll(() => createdWith(page)).toEqual(["openai:second", "openai:second"]);
    });

    test("F-504: a saved choice that can't run a model any more leaves the tiles for the account that can", async ({
      page,
    }) => {
      await openFixture(page, `${FIRST}&signin=connected&create=account-unusable`);
      const dialog = await signIn(page);
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      // Two usable accounts, the first chosen.
      await listed(page, ["openai:second", "openai:other"]);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog.getByText("This account can’t run a model here.")).toBeVisible();
      await dialog.getByRole("button", { name: "Connect another account" }).click();
      await providers(page);
      // A complete read no longer lists the chosen one: setup leaves the tiles for the other.
      await listed(page, ["openai:other"]);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect.poll(() => createdWith(page)).toEqual(["openai:second", "openai:other"]);
    });
  });
}
