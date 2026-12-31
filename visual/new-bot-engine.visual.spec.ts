// New bot and first-bot setup on the engine against approved baselines, dark, at 1440 and at
// phone width (the Runs on step in light too): each account in its own words beside its agent's
// logo, the one model as words, an account that can't answer saying why, and none of the
// gateway's lines or choices. The fixture's state is made the
// engine's as its client folds it (packages/engine-client/src/fold/accounts.ts); the accounts are
// made up.
import { test, type Page } from "@playwright/test";
import {
  unreadEvidence,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GatewayAccount,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { reconnect } from "./link-chips-helpers.ts";

const newBot = (page: Page) => page.getByTestId("new-bot");

/** Codex's own subscription, by its one name: its program's. Another of its goes on with " · ". */
const CODEX = /^Codex(,|$)/;

/** New bot's Runs on step on the engine, with "Codex" chosen: its radio group. */
async function accountStep(page: Page, theme: Theme = "dark") {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, theme);
  await onEngine(page);
  await page.keyboard.press("ControlOrMeta+n");
  await expect(newBot(page)).toBeVisible();
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  const choices = newBot(page).getByRole("radiogroup", { name: "Subscriptions" });
  await choices.getByRole("radio", { name: CODEX }).click();
  await expect(choices.getByRole("radio", { name: CODEX })).toBeChecked();
  // Each account beside its agent's logo, one that can't answer too; its name is its own.
  for (const [name, logo] of [
    [CODEX, "codex"],
    [/^Claude Code(,|$)/, "claude-code"],
    [/^Codex\s·\sWork(,|$)/, "codex"],
  ] as const)
    await expect(
      choices.getByRole("radio", { name }).locator(`.agent-tile[data-logo="${logo}"] svg`),
    ).toBeVisible();
  return choices;
}

/**
 * The fixture as the engine's client has it: its accounts and their one model each, or with
 * `listed`, the models Codex lists after its default.
 */
async function onEngine(page: Page, listed = false) {
  await page.evaluate((listed) => {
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
    const model = (provider: string, name: string, id = "default", levels: string[] = []) => ({
      provider,
      id,
      name,
      available: true,
      levels,
      defaultLevel: levels.length > 0 ? "medium" : null,
      supportsFast: levels.length > 0,
    });
    const efforts = ["low", "medium", "high"];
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
            detail: "Through Claude Code.",
            status: "not-found",
          }),
          account("codex:work", {
            label: "Work",
            title: "Work",
            detail: "Through Codex on this Mac.",
            status: "missing",
          }),
        ],
        models: listed
          ? [
              model("codex", "Codex picks", "default", efforts),
              model("codex", "GPT-5.5", "gpt-5.5", efforts),
              model("codex", "GPT-5.5 mini", "gpt-5.5-mini"),
              model("claude", "Claude Code picks"),
            ]
          : [model("codex", "Codex picks"), model("claude", "Claude Code picks")],
      },
    }));
  }, listed);
}

/**
 * New bot's Runs on step with no accounts, the Claude Code check answering that it couldn't look:
 * on the engine (with `agents`, the rows that let this person set agents up), or on a gateway.
 */
async function emptyAccountStep(page: Page, engine: boolean, agents = engine) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&accounts=none&claude=unknown${engine ? "" : "&gateway=on"}`,
  );
  if (engine)
    await page.evaluate(
      (agents) =>
        (
          window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, engine: true, computer: "this Mac" },
          ...(agents
            ? {
                engineAgents: (["claude", "codex"] as const).map((agent) => ({
                  agent,
                  state: agent === "claude" ? ("not-found" as const) : ("not-signed-in" as const),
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
        })),
      agents,
    );
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(newBot(page).getByTestId("no-accounts")).toBeVisible();
}

/**
 * No agent ready on the engine: Claude Code isn't on this Mac and Codex isn't signed in, its
 * subscriptions with it, as the engine's agent rows and its client's fold say.
 */
async function noneReady(page: Page) {
  await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) => ({
          ...each,
          status: each.provider === "claude" ? ("not-found" as const) : ("missing" as const),
        })),
      },
      engineAgents: (["claude", "codex"] as const).map((agent) => ({
        agent,
        state: agent === "claude" ? ("not-found" as const) : ("not-signed-in" as const),
        canInstall: true,
        canSignIn: true,
        installCommand: null,
        installing: false,
        installUnfinished: false,
        signingIn: false,
        lastSignIn: null,
      })),
    })),
  );
}

/** OpenCode there with only its own free models, which nobody chose yet; `owner`: of a team's Owner. */
async function freeModelsOffered(page: Page, owner: boolean) {
  await page.evaluate(
    (owner) =>
      (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, ...(owner ? {} : { cantRunComputer: true as const }) },
        accounts: {
          ...state.accounts,
          accounts: [
            ...state.accounts.accounts,
            {
              ...state.accounts.accounts[0]!,
              id: "opencode:opencode",
              provider: "opencode",
              title: "OpenCode",
              detail: "Through OpenCode on this Mac.",
              status: "unknown",
              freeModels: "offered" as const,
            },
          ],
        },
        engineAgents: [
          {
            agent: "opencode",
            state: "unknown",
            freeModels: "offered",
            canInstall: true,
            canSignIn: false,
            installCommand: null,
            signInCommand: "opencode auth login",
            installing: false,
            installUnfinished: false,
            signingIn: false,
            lastSignIn: null,
          },
        ],
      })),
    owner,
  );
}

/** Codex ready on this Mac, Claude Code not there, and OpenCode as `openCode` says. */
async function openCodeIs(page: Page, openCode: "not-found" | "ready") {
  await page.evaluate(
    (openCode) =>
      (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, scopes: ["read", "operate", "manage", "owner"] },
        accounts: {
          ...state.accounts,
          accounts: [
            ...state.accounts.accounts.filter((each) => each.provider !== "opencode"),
            {
              ...state.accounts.accounts[0]!,
              id: "opencode:opencode",
              provider: "opencode",
              title: "OpenCode",
              detail: "Through OpenCode.",
              status: openCode === "ready" ? ("ok" as const) : ("not-found" as const),
            },
          ],
          models: [
            ...state.accounts.models.filter((each) => each.provider !== "opencode"),
            { ...state.accounts.models[0]!, provider: "opencode", name: "OpenCode picks" },
          ],
        },
        engineAgents: (["claude", "codex", "opencode"] as const).map((agent) => ({
          agent,
          state: { claude: "not-found" as const, codex: "ready" as const, opencode: openCode }[
            agent
          ],
          canInstall: true,
          canSignIn: agent !== "opencode",
          installCommand: null,
          installing: false,
          installUnfinished: false,
          signingIn: false,
          lastSignIn: null,
        })),
      })),
    openCode,
  );
}

/**
 * OpenCode there and signed in, but too old for any bot (`runs`) or for one that asks (`asks`), or
 * of a version no bot runs on yet.
 */
async function openCodeThat(
  page: Page,
  is: Pick<GatewayAccount, "programNeeds" | "programUntried">,
) {
  await page.evaluate(
    (is) =>
      (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          accounts: [
            ...state.accounts.accounts,
            {
              ...state.accounts.accounts[0]!,
              id: "opencode:opencode",
              provider: "opencode",
              title: "OpenCode",
              detail: "Through OpenCode on this Mac.",
              ...is,
            },
          ],
          models: [
            ...state.accounts.models,
            { ...state.accounts.models[0]!, provider: "opencode", name: "OpenCode picks" },
          ],
        },
      })),
    is,
  );
}

const NONE_READY = "No agent is ready on this Mac yet.";
const SET_UP_AGENTS = "Set up an agent";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`New bot on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("New bot's Runs on step: the accounts in their words, the model as words", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      // One that can't answer can't be chosen.
      for (const name of [/Not on this Mac$/, /Not signed in$/])
        await expect(choices.getByRole("radio", { name })).toBeDisabled();
      await expect(newBot(page).getByTestId("model-plain")).toHaveText("Codex picks");
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
      await expect(newBot(page).getByText(/gateway/i)).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-dark-${size.name}.png`);
    });

    test("#5148: New bot's jobs open in the app's own menu, by letters, arrows and Escape", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+n");
      const jobs = newBot(page).getByRole("button", { name: /^Choose a job: / });
      const job = newBot(page).getByRole("textbox", { name: "What is it for?" });
      const row = (name: string) => page.getByRole("menuitemradio", { name, exact: true });
      await job.fill("Keeps my notes in order.");
      await jobs.focus();
      // A letter opens the list on the job it starts; a space goes on with the word.
      await page.keyboard.press("m");
      await expect(row("Meeting prep")).toBeFocused();
      await page.keyboard.type("eeting p");
      await expect(row("Meeting prep")).toBeFocused();
      await expect(job).toHaveValue("Keeps my notes in order.");
      // Escape closes the list alone.
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(newBot(page)).toBeVisible();
      await expect(jobs).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(row("Write my own")).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(row("Daily brief")).toBeFocused();
      // The whole list stands inside the dialog.
      const list = (await page.getByRole("menu", { name: "Choose a job" }).boundingBox())!;
      const sheet = (await newBot(page).boundingBox())!;
      expect(list.x).toBeGreaterThanOrEqual(sheet.x);
      expect(list.x + list.width).toBeLessThanOrEqual(sheet.x + sheet.width);
      expect(list.y + list.height).toBeLessThanOrEqual(sheet.y + sheet.height);
      await settle(page);
      await picture(page, `new-bot-jobs-open-dark-${size.name}.png`);
      await page.keyboard.press("Enter");
      await expect(jobs).toHaveAccessibleName("Choose a job: Daily brief");
      await expect(jobs).toBeFocused();
      await expect(job).toHaveValue(/Ask before setting up a recurring brief/);
      await jobs.click();
      await row("Write my own").click();
      await expect(job).toHaveValue("Keeps my notes in order.");
    });

    test("#4119: a long subscription name wraps whole on New bot's Runs on step", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      const long = "Side project for the spring catalogue and the shop";
      await page.evaluate((long) => {
        (
          window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: state.accounts.accounts.map((each) =>
              each.id === "codex:work" ? { ...each, label: long, title: long } : each,
            ),
          },
        }));
      }, long);
      const title = choices
        .locator('[data-value="codex:work"] .b-choice-title')
        .filter({ hasText: long });
      await expect(title).toHaveText(`Codex · ${long}`);
      // Whole: nothing of it is cut off at its end.
      expect(await title.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await picture(page, `new-bot-engine-long-name-dark-${size.name}.png`);
    });

    test("#6485: an added subscription signed out by its own look stays chosen, holds Create and leads to its sign-in", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      const work = (ownSignIn: "ready" | "not-signed-in") =>
        page.evaluate((ownSignIn) => {
          (
            window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            }
          ).clawtrateFixture.setState((state) => ({
            ...state,
            engineAgents: (["claude", "codex"] as const).map((agent) => ({
              ...{ agent, state: agent === "codex" ? ("ready" as const) : ("not-found" as const) },
              ...{ canInstall: true, canSignIn: true, installCommand: null, installing: false },
              ...{ installUnfinished: false, signingIn: false, lastSignIn: null },
            })),
            accounts: {
              ...state.accounts,
              accounts: state.accounts.accounts.map((each) => ({
                ...each,
                subscription: each.id.split(":")[1]!,
                // As the engine gives it: the status of Codex's own, and what its own look found.
                ...(each.id === "codex:work" && { status: "ok" as const, ownSignIn }),
              })),
            },
          }));
        }, ownSignIn);
      await work("ready");
      const row = choices.locator('[data-value="codex:work"]');
      await row.click();
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
      await expect(newBot(page).getByRole("button", { name: "Sign in" })).toHaveCount(0);
      await work("not-signed-in");
      await expect(row).toHaveAttribute("aria-checked", "true");
      await expect(choices.getByRole("radio", { name: CODEX })).not.toBeChecked();
      await expect(newBot(page).getByTestId("create")).toBeDisabled();
      await expect(newBot(page)).toContainText(
        /Codex\s·\sWork isn't signed in on this Mac, so it can't run this bot\./,
      );
      await picture(page, `new-bot-engine-own-signed-out-dark-${size.name}.png`);
      await newBot(page).getByRole("button", { name: "Sign in" }).click();
      await expect(newBot(page)).toHaveCount(0);
    });

    test("#6485: a chosen subscription that was removed leaves nothing chosen, with a line that says why", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      const listed = (work: boolean) =>
        page.evaluate((work) => {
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
              accounts: state.accounts.accounts.flatMap((each) =>
                each.id !== "codex:work"
                  ? [each]
                  : work
                    ? [{ ...each, status: "ok" as const }]
                    : [],
              ),
            },
          }));
        }, work);
      await listed(true);
      await choices.locator('[data-value="codex:work"]').click();
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
      await listed(false);
      await expect(choices.getByRole("radio")).toHaveCount(2);
      await expect(choices.getByRole("radio", { checked: true })).toHaveCount(0);
      await expect(newBot(page).getByTestId("create")).toBeDisabled();
      await expect(newBot(page)).toContainText(
        /Codex\s·\sWork isn't available right now\. Choose a subscription\./,
      );
      await picture(page, `new-bot-engine-chosen-gone-dark-${size.name}.png`);
      await choices.getByRole("radio", { name: CODEX }).click();
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
    });

    test("New bot's Runs on step on an agent that lists its models: model and effort", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page, true);
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      const choices = newBot(page).getByRole("radiogroup", { name: "Subscriptions" });
      await choices.getByRole("radio", { name: CODEX }).click();
      await expect(newBot(page).getByTestId("model-plain")).toHaveCount(0);
      await expect(newBot(page).getByTestId("model-select")).toHaveAccessibleName(
        "Model: Codex picks",
      );
      await expect(newBot(page).getByTestId("effort-select")).toHaveAccessibleName(
        "How hard it thinks: Medium",
      );
      await expect(newBot(page).getByText(/gateway/i)).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-models-engine-dark-${size.name}.png`);
    });

    test("#5402: each free model says so in the Model menu, and what its maker may do with chats", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page, true);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        const model = (id: string, name: string, note?: string) => ({
          provider: "opencode",
          id,
          name,
          available: true,
          levels: [],
          defaultLevel: null,
          supportsFast: false,
          ...(note === undefined ? {} : { note }),
        });
        clawtrateFixture.setState((state) => ({
          ...state,
          freeModelChoice: "chosen",
          accounts: {
            ...state.accounts,
            accounts: [
              ...state.accounts.accounts,
              {
                ...state.accounts.accounts[0]!,
                id: "opencode:opencode",
                provider: "opencode",
                title: "OpenCode",
                detail: "Through OpenCode on this Mac.",
              },
            ],
            models: [
              ...state.accounts.models,
              model("default", "OpenCode picks", "Free. The model's maker may use your chats."),
              model("bravo/large", "bravo/large"),
              model("opencode/one", "opencode/one", "Free"),
              model("opencode/two", "opencode/two", "Free. Its maker may use your chats."),
              model(
                "opencode/three",
                "opencode/three",
                "Free. Its maker may use your chats. Don't send anything private.",
              ),
            ],
          },
        }));
      });
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      const choices = newBot(page).getByRole("radiogroup", { name: "Subscriptions" });
      await choices.locator('[data-value="opencode:opencode"]').click();
      await newBot(page).getByTestId("model-select").click();
      const row = (name: string) =>
        page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio", { name, exact: true });
      await expect(row("bravo/large")).toHaveText("bravo/large");
      await expect(row("opencode/one")).toHaveAccessibleDescription("Free");
      await expect(row("opencode/two")).toHaveAccessibleDescription(
        "Free. Its maker may use your chats.",
      );
      // Read whole, on as many lines as it takes.
      const note = row("opencode/three").locator(".menu-note");
      await expect(note).toHaveText(
        "Free. Its maker may use your chats. Don't send anything private.",
      );
      expect(await note.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-free-models-dark-${size.name}.png`);
      // Chosen, its line stands over Create and describes the select.
      await row("opencode/two").click();
      const line = "Free. Its maker may use your chats.";
      await expect(newBot(page).getByTestId("model-note")).toHaveText(line);
      await expect(newBot(page).getByTestId("model-select")).toHaveAccessibleDescription(line);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-free-model-chosen-dark-${size.name}.png`);
    });

    test("#6461: the model stays put when OpenCode changes its pick and a free model waits for permission", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await freeModelsOffered(page, true);
      const look = (pick: string) =>
        page.evaluate((pick) => {
          const fixture = (window as unknown as HomesFixture).clawtrateFixture;
          fixture.setState((state) => {
            const standard = {
              ...state.accounts.models[0]!,
              provider: "opencode",
              name: "Studio Standard",
              id: "studio/standard",
            };
            const free = {
              ...standard,
              id: "opencode/demo-free",
              name: "Demo Free",
              note: "Free. Its maker may use your chats.",
            };
            return {
              ...state,
              accounts: {
                ...state.accounts,
                accounts: state.accounts.accounts.map((row) => {
                  if (row.provider !== "opencode") return row;
                  const { freeModels: _offered, ...other } = row;
                  return { ...other, status: "ok" as const };
                }),
                models: [
                  ...state.accounts.models.filter((row) => row.provider !== "opencode"),
                  { ...standard, id: "default", name: "OpenCode picks", startingModelId: pick },
                  standard,
                  free,
                ],
              },
            };
          });
        }, pick);
      await look("studio/standard");
      await choices.locator('[data-value="opencode:opencode"]').click();
      const form = newBot(page);
      const model = form.getByTestId("model-select");
      const request = form.getByRole("textbox", { name: "First request" });
      await request.fill("Plan a walk.");
      await expect(model).toHaveAccessibleName("Model: Studio Standard");
      await look("opencode/demo-free");
      await expect(model).toHaveAccessibleName("Model: Studio Standard");
      await expect(form.getByTestId("create")).toBeEnabled();
      await model.click();
      await page.getByRole("menuitemradio", { name: "Demo Free", exact: true }).click();
      await expect(form.getByTestId("create")).toBeDisabled();
      await expect(form.getByTestId("create-only")).toBeDisabled();
      await expect(form.getByRole("button", { name: "Enable free models" })).toBeVisible();
      await expect(form.getByTestId("model-note")).toContainText("may use your chats");
      await expect(request).toHaveValue("Plan a walk.");
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-consent-dark-${size.name}.png`);
      await model.click();
      await page.getByRole("menuitemradio", { name: "Studio Standard", exact: true }).click();
      await expect(form.getByTestId("create")).toBeEnabled();
      await expect(form.getByTestId("create-only")).toBeEnabled();
      await expect(request).toHaveValue("Plan a walk.");
      expect(
        (await commands(page)).filter((c) => c.type === "useFreeModels" || c.type === "createBot"),
      ).toEqual([]);
    });

    test("New bot's Runs on step with no accounts", async ({ page }) => {
      await emptyAccountStep(page, true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-empty-dark-${size.name}.png`);
    });

    test("F-034: Set up opens what the bots run on; Done comes back to the draft's Runs on step, with what is ready now", async ({
      page,
    }) => {
      await emptyAccountStep(page, true);
      await newBot(page).getByRole("button", { name: "Set up", exact: true }).click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun).toBeVisible();
      await expect(newBot(page)).toHaveCount(0);
      // Codex is signed in while the page is open.
      await onEngine(page);
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(firstRun).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Runs on", level: 2 })).toBeVisible();
      await expect(newBot(page).getByText("Choose the subscription Viral runs on.")).toBeVisible();
      await expect(
        newBot(page)
          .getByRole("radiogroup", { name: "Subscriptions" })
          .getByRole("radio", { name: CODEX }),
      ).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-set-up-back-dark-${size.name}.png`);
    });

    test("while nobody chose OpenCode's free models, its row on Runs on has Set up, which leads to that step and back", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await freeModelsOffered(page, true);
      const row = choices.getByRole("radio", { name: "OpenCode, Not set up" });
      await expect(row).toBeDisabled();
      // Its button stands in the row, not under it.
      const [line, button] = await Promise.all([
        row.boundingBox(),
        choices.getByRole("button", { name: "Set up OpenCode" }).boundingBox(),
      ]);
      expect(button!.y).toBeGreaterThanOrEqual(line!.y);
      expect(button!.y + button!.height).toBeLessThanOrEqual(line!.y + line!.height);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-free-models-dark-${size.name}.png`);
      await choices.getByRole("button", { name: "Set up OpenCode" }).click();
      const firstRun = page.getByTestId("first-run");
      await expect(newBot(page)).toHaveCount(0);
      await expect(firstRun.getByRole("button", { name: "Enable these models" })).toBeVisible();
      await expect(firstRun).toContainText(
        "These models will be available to all bots on this Mac.",
      );
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(newBot(page).getByRole("heading", { name: "Runs on", level: 2 })).toBeVisible();
    });

    test("#7491: Set up opens Claude Code directly and Escape keeps the whole New bot draft", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await openCodeIs(page, "ready");
      const request = newBot(page).getByRole("textbox", { name: "First request" });
      await request.fill("Plan a walk.");
      await choices.getByRole("button", { name: "Set up Claude Code" }).click();
      const setup = page.getByTestId("first-run");
      await expect(setup.getByRole("heading", { name: "Set up Claude Code" })).toBeVisible();
      await expect(setup.locator("[data-agent]")).toHaveCount(1);
      await expect(setup.getByRole("button", { name: "Install Claude Code" })).toBeVisible();
      await expect(setup.getByRole("button", { name: /Set up/ })).toHaveCount(0);
      await expect(setup).toContainText("Needs a paid Claude plan");
      await page.keyboard.press("Escape");
      await expect(request).toHaveValue("Plan a walk.");
      await expect(choices.getByRole("radio", { name: CODEX })).toBeChecked();
      await newBot(page).getByRole("button", { name: "Back to the picture" }).click();
      await expect(newBot(page).getByRole("textbox", { name: "Name" })).toHaveValue("Viral");
      await expect(newBot(page).getByRole("textbox", { name: "What is it for?" })).toHaveValue(
        "Keeps my notes in order.",
      );
      expect((await commands(page)).filter((c) => c.type === "installAgent")).toEqual([]);
    });

    test("#6980: Set up beside an agent that isn't on this Mac opens its row, in view, and Done comes back to what was typed", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await openCodeIs(page, "not-found");
      const request = newBot(page).getByRole("textbox", { name: "First request" });
      await request.fill("Plan a walk.");
      const openCode = choices.locator('[data-value="opencode:opencode"]');
      await expect(openCode).toBeDisabled();
      await expect(openCode).toContainText("Not on this Mac");
      const setUp = choices.getByRole("button", { name: "Set up OpenCode" });
      await setUp.click();
      await expect(newBot(page)).toHaveCount(0);
      const firstRun = page.getByTestId("first-run");
      const row = firstRun.locator('[data-agent="opencode"]');
      await expect(row.getByRole("button", { name: "Install OpenCode" })).toBeVisible();
      await picture(firstRun, `new-bot-engine-set-up-missing-dark-${size.name}.png`);
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(choices.getByRole("radio", { name: CODEX })).toBeChecked();
      // In a low window the rows above it don't keep it out of sight.
      await page.setViewportSize({ width: size.width, height: 420 });
      await setUp.click();
      await expect(row.getByRole("button", { name: "Install OpenCode" })).toBeInViewport();
      await openCodeIs(page, "ready");
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(request).toHaveValue("Plan a walk.");
      await expect(setUp).toHaveCount(0);
      await expect(openCode).toBeChecked();
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
    });

    test("a person who isn't an Owner reads on Runs on that OpenCode is an Owner's to set up, with nothing to press", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await freeModelsOffered(page, false);
      await expect(
        choices.getByRole("radio", { name: "OpenCode, Not set up. Only the owner can do this." }),
      ).toBeDisabled();
      await expect(newBot(page).getByRole("button", { name: /Set up/ })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-owner-sets-up-dark-${size.name}.png`);
    });

    test("an OpenCode too old for any bot can't be chosen on Runs on, and its row says so", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await openCodeThat(page, { programNeeds: "runs" });
      await expect(
        choices.getByRole("radio", { name: "OpenCode, Needs an update" }),
      ).toBeDisabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-needs-update-dark-${size.name}.png`);
    });

    test("#5467: an OpenCode no bot runs on yet can't be chosen on Runs on, and its row says which version", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await openCodeThat(page, { programUntried: 2 });
      await expect(
        choices.getByRole("radio", { name: "OpenCode, Version 2 doesn't work yet" }),
      ).toBeDisabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-version-2-dark-${size.name}.png`);
    });

    test("an OpenCode too old to ask first says what to update, and Create waits while the bot is to ask", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      await openCodeThat(page, { programNeeds: "asks" });
      await choices.getByRole("radio", { name: "OpenCode" }).click();
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
      await newBot(page).getByRole("radio", { name: "Ask me first" }).click();
      const line = newBot(page).getByRole("status").filter({
        hasText: "Update OpenCode on this Mac to use Ask before changes.",
      });
      await expect(line).toBeVisible();
      await expect(newBot(page).getByTestId("create")).toBeDisabled();
      await line.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-cant-ask-dark-${size.name}.png`);
      await newBot(page).getByRole("radio", { name: "Let it work without asking" }).click();
      await expect(line).toHaveCount(0);
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
    });

    test("F-034: with no agent ready, Runs on says so and Set up opens the agents to set up; Create stays off", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page);
      await noneReady(page);
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      const dialog = newBot(page);
      await expect(dialog.getByText(NONE_READY, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-none-ready-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: SET_UP_AGENTS }).click();
      await expect(page.getByTestId("first-run")).toBeVisible();
      await expect(newBot(page)).toHaveCount(0);
    });

    test("F-034: first-bot setup with no agent ready says so, with Set up; Create bot stays off", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none");
      await onEngine(page);
      await noneReady(page);
      // The welcome offers the agents first; skipped, New bot is where a bot is made.
      await page.getByTestId("first-run").getByRole("button", { name: "Skip for now" }).click();
      await expect(page.getByTestId("first-run")).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+n");
      const dialog = newBot(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByText(NONE_READY, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: SET_UP_AGENTS })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-engine-none-ready-dark-${size.name}.png`);
      // Set up opens the welcome's agents; closed, it comes back to first-bot setup.
      await dialog.getByRole("button", { name: SET_UP_AGENTS }).click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun.getByText("What your bots run on")).toBeVisible();
      await expect(newBot(page)).toHaveCount(0);
      await firstRun.getByRole("button", { name: "Skip for now" }).click();
      await expect(
        newBot(page).getByRole("heading", { name: "Make your first bot" }),
      ).toBeVisible();
    });

    test("first-bot setup lists every account, one that can't answer saying why", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none");
      await onEngine(page);
      await page.getByRole("button", { name: "Get started" }).click();
      const dialog = newBot(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      const choices = dialog.getByRole("radiogroup", { name: "Subscription" });
      await expect(choices.getByRole("radio", { name: CODEX })).toBeChecked();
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

  test.describe(`New bot on the engine, light, at ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("New bot's Runs on step: each account beside its agent's logo", async ({ page }) => {
      await accountStep(page, "light");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-light-${size.name}.png`);
    });
  });
}

// With no accounts, the Claude plan offer is the gateway's: the engine can't check Claude Code's
// sign-in (`claude=unknown` is what the page makes of the refusal). On the engine New bot stays on
// Runs on and says what to set up, with Set up only where this person may. A gateway is the control.
const EMPTY_LINE = "To run Viral, set up an agent on this Mac.";

/** How many times the page asked the host to check Claude Code's sign-in. */
const claudeChecks = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((each) => each.type === "checkClaudeCode").length,
  );

test.describe("New bot with no accounts", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  for (const agents of [true, false])
    test(`F-034: on the engine, Runs on says what to set up${agents ? ", with Set up" : ", where setup isn't offered"}`, async ({
      page,
    }) => {
      await emptyAccountStep(page, true, agents);
      const dialog = newBot(page);
      await expect(dialog.getByText(EMPTY_LINE, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Set up", exact: true })).toHaveCount(
        agents ? 1 : 0,
      );
      await expect(dialog.getByText(/Neither Claude Code nor Codex/)).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /Connect/ })).toHaveCount(0);
      await expect(dialog.getByText(/gateway/i)).toHaveCount(0);
      await expect(dialog.getByTestId("claude-plan-offer")).toHaveCount(0);
      expect(await claudeChecks(page)).toBe(0);
    });
});

type HomesFixture = {
  clawtrateFixture: ClawtrateBridge & {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    sent: BridgeCommand[];
  };
  answerFocus: (accepted: boolean) => void;
  releaseCreate: () => void;
  releasePicture: () => Promise<void>;
};

const commands = (page: Page) =>
  page.evaluate(() => (window as unknown as HomesFixture).clawtrateFixture.sent);

const machine = (page: Page) => newBot(page).getByRole("button", { name: /^Machine:/ });

async function chooseMachine(
  page: Page,
  { message, refuseSetup }: { message?: string; refuseSetup?: boolean } = {},
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&create=release${refuseSetup ? "&firstmsg=refused" : ""}`,
  );
  await onEngine(page, true);
  await page.evaluate(() => {
    const fixture = window as unknown as HomesFixture;
    const bridge = fixture.clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    let local: ClawtrateState;
    bridge.invoke = ((command: BridgeCommand) => {
      if (command.type !== "useBotHome") return invoke(command);
      bridge.sent.push(command);
      if (command.homeId === "local") {
        bridge.setState(() => local);
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        fixture.answerFocus = resolve;
      });
    }) as ClawtrateBridge["invoke"];
    bridge.setState((state) => {
      const { gatewayId, target, connectedAt } = state.connection;
      return {
        ...state,
        botHomeId: "local",
        botHomes: [
          {
            id: "local",
            name: "this Mac",
            kind: "here",
            current: true,
            connected: true,
            gatewayId,
            bots: state.bots,
            tasksByBot: state.tasksByBot,
          },
          {
            id: "remote",
            name: "Studio",
            current: false,
            connected: true,
            gatewayId: "studio-engine",
            bots: [],
            tasksByBot: {},
          },
          {
            id: "away",
            name: "Laptop",
            current: false,
            connected: false,
            bots: [],
            tasksByBot: {},
          },
        ],
        accounts: { ...state.accounts, readOn: { gatewayId, target, connectedAt } },
      };
    });
    local = bridge.getState();
  });
  if (message) await page.getByTestId("composer-input").fill(message);
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = newBot(page);
  await dialog.getByRole("textbox", { name: "Name" }).fill("Wren");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keep a reading list.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("radio", { name: CODEX }).click();
  await expect(dialog.getByTestId("create")).toBeEnabled();
  await machine(page).press("ArrowDown");
  await expect(dialog.getByRole("menuitemradio", { name: "This Mac" })).toBeFocused();
}

const STUDIO_PLAN = /^Codex, ChatGPT Pro$/;
const STUDIO_WORKS =
  "It can change or delete files and run commands on Studio without checking with you.";

// Studio has a subscription with the same id but no model list.
async function showStudio(page: Page, fresh: boolean) {
  await page.evaluate((fresh) => {
    (window as unknown as HomesFixture).clawtrateFixture.setState((state) => {
      const read = { gatewayId: "studio-engine", target: 12, connectedAt: Date.now() };
      return {
        ...state,
        botHomeId: "remote",
        botHomes: state.botHomes!.map((each) => ({ ...each, current: each.id === "remote" })),
        connection: { ...state.connection, ...read, computer: "Studio" },
        bots: [],
        tasksByBot: {},
        discovery: { ...state.discovery, botsRead: read, tasksRead: read },
        accounts: fresh
          ? {
              ...state.accounts,
              readOn: read,
              accounts: [
                {
                  ...state.accounts.accounts[0]!,
                  title: "Studio plan",
                  detail: "Through Codex on Studio.",
                  plan: "pro",
                },
              ],
              models: [state.accounts.models[0]!],
            }
          : state.accounts,
      };
    });
  }, fresh);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`New bot across machines at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#3721: choosing a machine keeps the draft and opens the new bot after a reconnect", async ({
      page,
    }) => {
      await chooseMachine(page);
      const dialog = newBot(page);
      await picture(dialog, `new-bot-machines-dark-${size.name}.png`);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(machine(page)).toHaveAccessibleName("Machine: Studio");
      await expect(dialog.getByRole("radio")).toHaveCount(0);
      await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
      await expect(dialog.getByRole("radio")).toHaveCount(0);
      await showStudio(page, false);
      await expect(dialog.getByText("Checking subscriptions…")).toBeVisible();
      await expect(dialog.getByRole("radio")).toHaveCount(0);
      await showStudio(page, true);
      await expect(dialog.getByRole("radio")).toHaveCount(1);
      const plan = dialog.getByRole("radio", { name: STUDIO_PLAN });
      await expect(plan).not.toBeChecked();
      await expect(dialog.getByTestId("create")).toBeDisabled();
      await dialog.getByRole("button", { name: "Back to the picture" }).click();
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Wren");
      await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
        "Keep a reading list.",
      );
      await expect(dialog.getByTestId("permission-line")).toHaveText(STUDIO_WORKS);
      await dialog.getByRole("button", { name: "Next" }).click();
      await plan.click();
      await expect(dialog.getByTestId("model-select")).toHaveCount(0);
      await picture(dialog, `new-bot-studio-dark-${size.name}.png`);
      // A first request, so Create and ask has something to send on the chosen machine.
      await dialog.getByRole("textbox", { name: "First request" }).fill("Start my reading list.");
      await dialog.getByRole("button", { name: "Create and ask" }).click();
      await reconnect(page, "dropped");
      await reconnect(page, "greeted");
      await reconnect(page, "read");
      await page.evaluate(() => (window as unknown as HomesFixture).releaseCreate());
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".title-pill").first()).toHaveAttribute("aria-label", /^Wren/);
      await expect
        .poll(async () => (await commands(page)).filter((c) => c.type === "sendSetupMessage"))
        .toMatchObject([
          { text: "Start my reading list.", stamp: { gatewayId: "studio-engine", target: 12 } },
        ]);
      const sent = await commands(page);
      expect(sent.filter((c) => c.type === "useBotHome")).toEqual([
        { type: "useBotHome", homeId: "remote" },
      ]);
      expect(sent.filter((c) => c.type === "createBot")).toMatchObject([
        {
          name: "Wren",
          job: "Keep a reading list.",
          account: "codex:codex",
          provider: "codex",
          model: "default",
          stamp: { gatewayId: "studio-engine", target: 12 },
        },
      ]);
    });

    test("#3721: an offline machine offers its own reconnect and a removed machine never falls back", async ({
      page,
    }) => {
      await chooseMachine(page);
      const dialog = newBot(page);
      await dialog.getByRole("menuitemradio", { name: /Laptop.*Offline/ }).click();
      await picture(dialog, `new-bot-offline-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Reconnect" }).click();
      const sent = await commands(page);
      expect(sent).toContainEqual({ type: "retryBotHome", homeId: "away" });
      await page.evaluate(() =>
        (window as unknown as HomesFixture).clawtrateFixture.setState(
          ({ botHomes: _homes, ...state }) => state,
        ),
      );
      await expect(machine(page)).toHaveAccessibleName("Machine: Choose a machine");
      await expect(dialog.getByRole("radio")).toHaveCount(0);
      await expect(dialog.getByTestId("create")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+n");
      await expect(machine(page)).toHaveAccessibleName("Machine: Choose a machine");
      await expect(dialog.getByText(/no longer available/)).toBeVisible();
    });
  });
}

test("#3721: a matching snapshot cannot replace a refused switch, even with large text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await chooseMachine(page);
  const dialog = newBot(page);
  await dialog.getByRole("menuitemradio", { name: "Studio" }).click();
  await showStudio(page, true);
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(false));
  await expect(dialog.getByText(/Couldn’t confirm/)).toBeVisible();
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Try again" }).click();
  await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
  await dialog.getByRole("radio", { name: STUDIO_PLAN }).click();
  await page.addStyleTag({
    content:
      ":root { --text-xs: 17px; --text-sm: 18px; --text-md: 20px; --text-base: 21px; --text-lg: 23px; }",
  });
  await picture(dialog, "new-bot-studio-large-dark-320.png");
  expect(
    await dialog.locator(".b-body").evaluate((body) => body.scrollWidth <= body.clientWidth),
  ).toBe(true);
  await expect(dialog.getByTestId("create")).toBeInViewport({ ratio: 1 });
});

for (const pending of [true, false]) {
  test(`#3721: closing New bot restores the conversation while a switch is ${pending ? "pending" : "confirmed"}`, async ({
    page,
  }) => {
    const message = "Leave this in the conversation.";
    await chooseMachine(page, { message });
    const dialog = newBot(page);
    await dialog.getByRole("menuitemradio", { name: "Studio" }).click();
    if (pending) {
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
    } else {
      await showStudio(page, true);
      await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
      await dialog.getByRole("radio", { name: STUDIO_PLAN }).click();
      await dialog.getByRole("button", { name: "Close" }).click();
    }
    await expect(dialog).toHaveCount(0);
    const sent = await commands(page);
    expect(sent.filter((c) => c.type === "useBotHome")).toEqual([
      { type: "useBotHome", homeId: "remote" },
      { type: "useBotHome", homeId: "local" },
    ]);
    await expect(page.getByTestId("composer-input")).toHaveValue(message);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(machine(page)).toHaveAccessibleName("Machine: Studio");
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Back to the picture" }).click();
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Wren");
    await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
      "Keep a reading list.",
    );
    // The machine chosen for this bot, not the one the window is back on.
    await expect(dialog.getByTestId("permission-line")).toHaveText(STUDIO_WORKS);
  });
}

test("#3721: a change of machine while drawing the picture neither creates nor takes back focus", async ({
  page,
}) => {
  await chooseMachine(page);
  const dialog = newBot(page);
  await dialog.getByRole("menuitemradio", { name: "Studio" }).click();
  await showStudio(page, true);
  await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
  await dialog.getByRole("radio", { name: STUDIO_PLAN }).click();
  await dialog.getByRole("button", { name: "Back to the picture" }).click();
  await dialog.getByRole("radio", { name: "Shellfolk" }).click();
  await dialog.getByRole("button", { name: "Next" }).click();
  await page.evaluate(() => {
    const real = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      return new Promise<void>((resolve, reject) => {
        (window as unknown as HomesFixture).releasePicture = () =>
          real.call(this).then(resolve, reject);
      });
    };
  });
  await dialog.getByTestId("create").click();
  await expect(dialog.getByTestId("create")).toHaveText("Creating…");
  await page.evaluate(async () => {
    const fixture = window as unknown as HomesFixture;
    // Even identical gateway stamps on another home must not authorize this write.
    fixture.clawtrateFixture.setState((state) => ({
      ...state,
      botHomeId: "away",
      botHomes: state.botHomes!.map((home) => ({
        ...home,
        connected: true,
        current: home.id === "away",
      })),
    }));
    await fixture.releasePicture();
  });
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const sent = await commands(page);
  expect(sent.filter((c) => c.type === "useBotHome" || c.type === "createBot")).toEqual([
    { type: "useBotHome", homeId: "remote" },
  ]);
});

test("#3721: missing access hides subscriptions, and Set up stays on the chosen machine", async ({
  page,
}) => {
  await chooseMachine(page);
  const dialog = newBot(page);
  await dialog.getByRole("menuitemradio", { name: "Studio" }).click();
  await showStudio(page, true);
  await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
  await dialog.getByRole("radio", { name: STUDIO_PLAN }).click();
  const access = (allowed: boolean) =>
    page.evaluate((allowed) => {
      (window as unknown as HomesFixture).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, canManage: allowed },
      }));
    }, allowed);
  await access(false);
  await expect(dialog.getByText(/You can’t create bots/)).toBeVisible();
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByTestId("create")).toHaveCount(0);
  await access(true);
  await expect(dialog.getByRole("radio", { name: STUDIO_PLAN })).not.toBeChecked();
  await noneReady(page);
  await dialog.getByRole("button", { name: SET_UP_AGENTS }).click();
  const setup = page.getByTestId("first-run");
  await expect(setup).toBeVisible();
  await setup.getByRole("button", { name: "Done" }).click();
  await expect(machine(page)).toHaveAccessibleName("Machine: Studio");
  await page.evaluate(() => {
    (window as unknown as HomesFixture).clawtrateFixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.current ? { ...home, connected: false } : home,
      ),
      connection: {
        ...state.connection,
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "Access ended.", hint: null },
      },
    }));
  });
  await expect(dialog.getByText(/no longer available/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Reconnect" })).toHaveCount(0);
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  const sent = await commands(page);
  expect(sent.filter((c) => c.type === "useBotHome")).toEqual([
    { type: "useBotHome", homeId: "remote" },
  ]);
});

test("#3721: a first request that failed on one machine is never offered to a matching bot on another", async ({
  page,
}) => {
  await chooseMachine(page, { refuseSetup: true });
  await page.keyboard.press("Escape");
  await newBot(page).getByRole("textbox", { name: "First request" }).fill("Start my reading list.");
  await newBot(page).getByRole("button", { name: "Create and ask" }).click();
  await page.evaluate(() => (window as unknown as HomesFixture).releaseCreate());
  const ask = page.getByRole("button", { name: "Ask Wren", exact: true });
  await expect(ask).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as HomesFixture).clawtrateFixture.setState((state) => ({
      ...state,
      botHomeId: "remote",
      botHomes: state.botHomes!.map((home) => ({
        ...home,
        current: home.id === "remote",
        gatewayId: state.connection.gatewayId,
        bots: state.bots,
        tasksByBot: state.tasksByBot,
      })),
    }));
  });
  await expect(ask).toHaveCount(0);
  expect(
    (await commands(page)).filter((command) => command.type === "sendSetupMessage"),
  ).toHaveLength(1);
});

test("#3734: a lost Create, after a reconnect to the same engine, goes again with the subscription and model its press chose, not the plan suggested since", async ({
  page,
}) => {
  await chooseMachine(page);
  await page.keyboard.press("Escape");
  // Work can answer now, and the last bot made is on it: a plan suggested after a reconnect
  // would be Work, with its default model.
  await page.evaluate((evidence) => {
    const fixture = window as unknown as HomesFixture & { creates: BridgeCommand[] };
    const bridge = fixture.clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    fixture.creates = [];
    // Every Create is kept; the first one's answer is lost before it reaches the engine.
    bridge.invoke = ((command: BridgeCommand) => {
      if (command.type !== "createBot") return invoke(command);
      fixture.creates.push(command);
      if (fixture.creates.length === 1)
        return Promise.reject(
          new Error(
            "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
          ),
        );
      return new Promise(() => {});
    }) as ClawtrateBridge["invoke"];
    bridge.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) =>
          each.id === "codex:work" ? { ...each, status: "ok" as const } : each,
        ),
        bindings: [
          {
            botId: state.bots[0]!.id,
            primary: "codex/default@codex:work",
            provider: "codex",
            model: "default",
            account: "codex:work",
            mode: "account",
            fallbacks: null,
            suffixLost: false,
            accountMissing: false,
            effort: null,
            order: null,
            evidence,
            fallbacksUnwritten: false,
          },
        ],
      },
    }));
  }, unreadEvidence);
  const dialog = newBot(page);
  await expect(dialog.getByRole("radio", { name: CODEX })).toBeChecked();
  await dialog.getByTestId("model-select").click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitemradio", { name: /^GPT-5\.5(?! mini)\b/ })
    .click();
  await expect(dialog.getByTestId("model-select")).toHaveAccessibleName(/GPT-5\.5/);
  await dialog.getByTestId("create").click();
  await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();

  // The same engine on the same target, newly connected and read again; then a bot listed that
  // wasn't, so the Create goes again by itself.
  await page.evaluate(() => {
    (window as unknown as HomesFixture).clawtrateFixture.setState((state) => {
      const read = {
        gatewayId: state.connection.gatewayId,
        target: state.connection.target,
        connectedAt: (state.connection.connectedAt ?? 0) + 1,
      };
      return {
        ...state,
        connection: { ...state.connection, connectedAt: read.connectedAt },
        accounts: { ...state.accounts, readOn: read },
      };
    });
  });
  await expect(dialog.getByRole("radio", { name: CODEX })).toBeChecked();
  await page.evaluate(() => {
    (window as unknown as HomesFixture).clawtrateFixture.setState((state) => ({
      ...state,
      bots: [...state.bots, { ...state.bots[0]!, id: "pell", name: "Pell" }],
    }));
  });
  const creates = () =>
    page.evaluate(
      () =>
        (window as unknown as { creates: Extract<BridgeCommand, { type: "createBot" }>[] }).creates,
    );
  await expect.poll(async () => (await creates()).length).toBe(2);
  const [pressed, again] = await creates();
  expect(pressed).toMatchObject({ account: "codex:codex", model: "gpt-5.5" });
  expect(again!.commandId).toBe(pressed!.commandId);
  const { stamp: _pressed, ...sent } = pressed!;
  const { stamp: _again, ...tried } = again!;
  expect(tried).toEqual(sent);
});

test("#3931: a lost Create waits while the window is on another machine: New bot is empty there, and back on the chosen one it goes again once, as its press sent it", async ({
  page,
}) => {
  await chooseMachine(page);
  const dialog = newBot(page);
  await dialog.getByRole("menuitemradio", { name: "Studio" }).click();
  await showStudio(page, true);
  await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
  await dialog.getByRole("radio", { name: STUDIO_PLAN }).click();
  await page.evaluate(() => {
    const fixture = window as unknown as HomesFixture & { creates: BridgeCommand[] };
    const bridge = fixture.clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    fixture.creates = [];
    bridge.invoke = ((command: BridgeCommand) => {
      if (command.type !== "createBot") return invoke(command);
      fixture.creates.push(command);
      // The first Create's answer is lost; the next waits.
      if (fixture.creates.length === 1)
        return Promise.reject(
          new Error(
            "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
          ),
        );
      return new Promise(() => {});
    }) as ClawtrateBridge["invoke"];
  });
  await dialog.getByTestId("create").click();
  await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();
  // Closing goes back to This Mac, another engine: the Create waits for Studio.
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as HomesFixture).clawtrateFixture.getState().botHomeId,
      ),
    )
    .toBe("local");
  await page.keyboard.press("ControlOrMeta+n");
  const name = dialog.getByRole("textbox", { name: "Name" });
  await expect(name).toHaveValue("");
  await name.fill("Juno");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Plan the week.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByTestId("create-unconfirmed")).toHaveCount(0);
  const creates = () =>
    page.evaluate(
      () =>
        (window as unknown as { creates: Extract<BridgeCommand, { type: "createBot" }>[] }).creates,
    );
  expect(await creates()).toHaveLength(1);
  // On Studio again it goes by itself, and New bot there shows that Create, never Juno's draft.
  await machine(page).press("ArrowDown");
  await dialog.getByRole("menuitemradio", { name: "Studio" }).click();
  await showStudio(page, true);
  await page.evaluate(() => (window as unknown as HomesFixture).answerFocus(true));
  await expect(
    dialog.getByText("Choose where Wren lives and which subscription it uses."),
  ).toBeVisible();
  await expect(dialog.getByRole("radio", { name: STUDIO_PLAN })).toBeChecked();
  await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();
  await expect.poll(async () => (await creates()).length).toBe(2);
  const [pressed, again, ...more] = await creates();
  expect(more).toEqual([]);
  expect(pressed!.commandId).toBeTruthy();
  expect(pressed!.stamp.gatewayId).toBe("studio-engine");
  expect(again).toEqual({ ...pressed!, stamp: again!.stamp });
  expect(again!.stamp.gatewayId).toBe("studio-engine");
});

async function offerProject(page: Page) {
  await page.evaluate(() => {
    const bridge = (window as unknown as HomesFixture).clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    bridge.chooseFolder = async () => "/Projects/Garden";
    bridge.invoke = ((command: BridgeCommand) =>
      command.type === "previewBotFolder"
        ? Promise.resolve({
            path: command.path,
            name: "Garden",
            job: "Grow herbs.",
            instructions:
              "Check the forecast before watering.\n\nThe project is in /Projects/Garden.\nIts skills: Sowing, Plan when to plant.",
            sources: ["AGENTS.md", "README.md", "skills/sowing/SKILL.md"],
            left: ["CLAUDE.md is a link, so it was left out."],
          })
        : invoke(command)) as ClawtrateBridge["invoke"];
    bridge.setState((state) => ({
      ...state,
      projectFolders: true,
      connection: { ...state.connection, scopes: [...state.connection.scopes, "owner"] },
    }));
  });
}

test("#8115: edited project words survive a reconnect and closing New bot until the engine withdraws access", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
  await onEngine(page);
  await offerProject(page);
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = newBot(page);
  await dialog.getByRole("button", { name: "From a folder" }).click();
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await instructions.fill("Only water the herbs.");
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Mint");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "Only water the herbs.",
  );
  await reconnect(page, "dropped");
  await expect(instructions).toBeDisabled();
  await expect(instructions).toHaveValue("Only water the herbs.");
  await reconnect(page, "greeted");
  await reconnect(page, "read");
  await expect(instructions).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+n");
  await expect(name).toHaveValue("Mint");
  await expect(instructions).toHaveValue("Only water the herbs.");
  await page.evaluate(() =>
    (window as unknown as HomesFixture).clawtrateFixture.setState(
      ({ projectFolders: _off, ...state }) => state,
    ),
  );
  await expect(instructions).toHaveCount(0);
  await offerProject(page);
  await expect(dialog.getByRole("button", { name: "From a folder" })).toBeVisible();
  await expect(name).toHaveValue("");
});

test("#8115: the first bot keeps its edited project through Set up an agent and a dropped connection", async ({
  page,
}) => {
  await openFixture(page, "scene=first-bot&access=admin&accounts=none");
  await onEngine(page);
  await noneReady(page);
  const welcome = page.getByTestId("first-run");
  const skip = welcome.getByRole("button", { name: "Skip for now" });
  await skip.click();
  await expect(welcome).toHaveCount(0);
  await offerProject(page);
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = newBot(page);
  await dialog.getByRole("button", { name: "From a folder" }).click();
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await instructions.fill("Water at dawn.");
  await dialog.getByRole("button", { name: SET_UP_AGENTS }).click();
  await expect(dialog).toHaveCount(0);
  await skip.click();
  await expect(instructions).toHaveValue("Water at dawn.");
  await reconnect(page, "dropped");
  await expect(instructions).toBeDisabled();
  await expect(dialog.locator('[data-testid="create"]:enabled')).toHaveCount(0);
  await reconnect(page, "greeted");
  await reconnect(page, "read");
  await page.evaluate(() =>
    (window as unknown as HomesFixture).clawtrateFixture.setState((state) => {
      const { gatewayId, target, connectedAt } = state.connection;
      return {
        ...state,
        accounts: { ...state.accounts, readOn: { gatewayId, target, connectedAt } },
      };
    }),
  );
  await expect(instructions).toBeEnabled();
  await expect(instructions).toHaveValue("Water at dawn.");
});

test("#8115: changing the bot's computer discards the previous computer's project", async ({
  page,
}) => {
  await chooseMachine(page);
  await page.keyboard.press("Escape");
  const dialog = newBot(page);
  await dialog.getByRole("button", { name: "Back to the picture" }).click();
  await offerProject(page);
  await dialog.getByRole("button", { name: "From a folder" }).click();
  await dialog.getByRole("textbox", { name: /Folder path on/ }).fill("/Projects/Garden");
  await dialog.getByRole("button", { name: "Read folder" }).click();
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await instructions.fill("Water at dawn.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await machine(page).press("ArrowDown");
  await dialog.getByRole("menuitemradio", { name: /Laptop.*Offline/ }).click();
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Wren");
  await expect(instructions).toHaveCount(0);
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A project in New bot at ${size.name} in ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("#8115: the Mac folder picker leaves a typed job and shows editable instructions and omitted files", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, theme);
        await onEngine(page);
        await page.keyboard.press("ControlOrMeta+n");
        const dialog = newBot(page);
        const choose = dialog.getByRole("button", { name: "From a folder" });
        await expect(dialog).toBeVisible();
        await expect(choose).toHaveCount(0);
        await offerProject(page);
        const job = dialog.getByRole("textbox", { name: "What is it for?" });
        await job.fill("Plan my vegetable garden.");
        await choose.focus();
        await page.keyboard.press("Enter");
        const text = dialog.getByRole("textbox", { name: "Instructions" });
        await expect(text).toBeFocused();
        await expect(job).toHaveValue("Plan my vegetable garden.");
        await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
          "Garden",
        );
        const read = dialog.getByRole("button", { name: "What was read" });
        const skipped = dialog.getByText("CLAUDE.md is a link, so it was left out.");
        await expect(skipped).toBeHidden();
        await expect(read).toHaveAttribute("aria-expanded", "false");
        await picture(page, `new-bot-project-${theme}-${size.name}.png`);
        await read.press("Enter");
        await expect(read).toHaveAttribute("aria-expanded", "true");
        await expect(
          dialog.getByText("Read AGENTS.md, README.md, skills/sowing/SKILL.md"),
        ).toBeVisible();
        await expect(skipped).toBeVisible();
        await dialog.getByRole("button", { name: "Clear", exact: true }).click();
        await expect(choose).toBeFocused();
        await expect(job).toHaveValue("Plan my vegetable garden.");
        await expect(text).toHaveCount(0);
      });
    });
  }
}
