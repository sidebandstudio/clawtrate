// Update for an OpenCode too old for a bot, against approved records, dark, at 1440 and at phone
// width: on the first start, in New bot, in a bot's settings and on the card of the last run it
// couldn't start; while the update waits for a bot at work and while it runs, after one that failed,
// for a copy from Homebrew and for one that only the person can update. The agents and accounts are made up, as the engine's
// client folds them; the answers are the test's.
import { test, type Locator, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateState,
  EngineAgent,
  GatewayAccount,
} from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";
import { OPEN, TASK } from "./link-chips-helpers.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;
const OLD = "Update OpenCode on this Mac to use Ask before changes.";
const FROM_HOMEBREW = "Homebrew offers OpenCode 2, but bots need OpenCode 1.";
const YOURSELF = "Clawtrate can't update this copy of OpenCode to version 1.19.6.";
const COMMAND = "npm install -g --allow-scripts=opencode-ai@1.19.6 opencode-ai@1.19.6";
const CAN: Partial<EngineAgent> = {
  programNeeds: "asks",
  canUpdate: true,
  updateCommand: COMMAND,
};
const HOMEBREW: Partial<EngineAgent> = { programNeeds: "asks", homebrewAhead: true };
/** Too old for any bot, and from before the version that shows its older chats. */
const OLDEST: Partial<EngineAgent> = { ...CAN, programNeeds: "runs", updateLosesChats: true };
const LOSES =
  "Any chats you had in OpenCode itself won't show there after this update. Their files stay on this Mac.";
/** A copy that only the person can update. */
const UNKNOWN: Partial<EngineAgent> = { programNeeds: "asks", updateTo: "1.19.6" };

type Host = {
  clawtrateFixture: {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
  /** The updates asked for, each answered when the test says. */
  updates: ((answer: unknown) => void)[];
};

/**
 * OpenCode's row as `is` says, ready but for that, after the `others`. One that looks says nothing
 * else, while its account keeps what was known.
 */
const rows = (is: Partial<EngineAgent>, others: EngineAgent["state"] = "ready"): EngineAgent[] =>
  (["claude", "codex", "opencode"] as const).map((agent) => ({
    ...{ agent, state: agent === "opencode" ? "ready" : others },
    ...{ canInstall: true, canSignIn: agent !== "opencode", installCommand: null },
    ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
    ...{
      canAskFirst: true,
      ...(agent === "opencode" && (is.state === "looking" ? { state: is.state } : is)),
    },
  }));

/** Each update asked for from now on, or Check again, waits until the test ends it. */
const holdsUpdates = (page: Page, type: BridgeCommand["type"] = "updateAgent") =>
  page.evaluate((type) => {
    const host = window as unknown as Host;
    const fixture = host.clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    host.updates = [];
    fixture.invoke = (command) =>
      command.type === type
        ? new Promise((resolve) => host.updates.push(resolve))
        : invoke(command);
  }, type);

/** The engine owner's first start, with OpenCode alone on this Mac: its row there. */
async function firstStart(page: Page, is: Partial<EngineAgent>): Promise<Locator> {
  await openFixture(page, "scene=first-bot&access=admin&accounts=none", "dark");
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await holdsUpdates(page);
  await page.evaluate(
    (engineAgents) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...{ ...state.connection, engine: true, computer: "this Mac" },
          scopes: ["read", "operate", "manage", "owner"],
        },
        engineAgents,
      })),
    rows({ canSignIn: false, ...is, programNeeds: "runs" }, "not-found"),
  );
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  const row = shown.locator('[data-agent="opencode"].fr-agent');
  await expect(row).toContainText("OpenCode on this Mac needs an update.");
  return row;
}

/** Otto on OpenCode, asking first, beside Codex, both signed in; OpenCode's row as `is` says. */
async function openCodeThat(page: Page, is: Partial<EngineAgent>, computer = "this Mac") {
  await page.evaluate(
    ({ is, engineAgents, computer }) => {
      const agents = [
        ["codex", "Codex", {}],
        ["opencode", "OpenCode", is],
      ] as const;
      const account = (provider: string, title: string, needs: Partial<EngineAgent>) =>
        ({
          ...{ id: `${provider}:${provider}`, provider, label: "Default", type: null },
          ...{ status: "ok", expiresAt: null, kind: "subscription", made: null, keptBy: null },
          ...{ logoutSupported: false, subscription: provider },
          ...{ title, detail: `Through ${title} on ${computer}.` },
          ...(needs.programNeeds && { programNeeds: needs.programNeeds }),
        }) as GatewayAccount;
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer },
        engineAgents,
        bots: state.bots.map((each) =>
          each.id === "otto" ? { ...each, permissions: "ask" as const } : each,
        ),
        accounts: {
          ...state.accounts,
          ...{ status: "ready", modelsStatus: "ready", error: null, defaultModel: null },
          accounts: agents.map(([provider, title, more]) => account(provider, title, more)),
          models: agents.map(([provider, title]) => ({
            ...{ provider, id: "default", name: `${title} picks`, available: true, levels: [] },
            ...{ defaultLevel: null, supportsFast: false },
          })),
          bindings: state.accounts.bindings.map((each) =>
            each.botId !== "otto"
              ? each
              : {
                  ...each,
                  ...{ primary: "opencode/default@opencode:opencode", provider: "opencode" },
                  ...{ model: "default", account: "opencode:opencode" },
                  ...{ mode: "account" as const, fallbacks: null, suffixLost: false },
                  ...{
                    accountMissing: false,
                    effort: null,
                    order: null,
                    fallbacksUnwritten: false,
                  },
                  evidence: { ...each.evidence, status: "none" as const, lostAt: null },
                },
          ),
        },
      }));
    },
    { is, engineAgents: rows(is), computer },
  );
}

/** The update asked for ends, OpenCode then as `is` says. */
async function ends(page: Page, answer: object, is: Partial<EngineAgent>) {
  await openCodeThat(page, is);
  await page.evaluate((answer) => (window as unknown as Host).updates.shift()!(answer), answer);
}
const FAILED = { result: "failed", reason: "installer-failed" };

/** How far below the card before it `update` begins, by the first thing in it. */
const underCard = (update: Locator) =>
  update.evaluate((block) => {
    const above = block.previousElementSibling!.getBoundingClientRect().bottom;
    return Math.round(block.firstElementChild!.getBoundingClientRect().top - above);
  });

/** Otto's chats all stand at `status`. */
const ottoIs = (page: Page, status: "running" | "waiting") =>
  page.evaluate(
    (status) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((task) => ({ ...task, status })),
        },
      })),
    status,
  );

/** New bot's Runs on step, nothing chosen on it yet. */
async function runsOnStep(page: Page, is: Partial<EngineAgent>): Promise<Locator> {
  await openFixture(page, OPEN, "dark");
  await holdsUpdates(page);
  await openCodeThat(page, is);
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Viral");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await dialog.getByRole("button", { name: "Next" }).click();
  return dialog;
}

/** There with OpenCode chosen, the bot to ask before changes. */
async function newBotOnOpenCode(page: Page, is: Partial<EngineAgent>): Promise<Locator> {
  const dialog = await runsOnStep(page, is);
  const choices = dialog.getByRole("radiogroup", { name: "Subscriptions" });
  await choices.getByRole("radio", { name: /^OpenCode/ }).click();
  await dialog.getByRole("radio", { name: "Ask me first" }).click();
  await expect(dialog.getByText(OLD)).toBeVisible();
  return dialog;
}

/** Otto's last run, which OpenCode was too old to start: its card. */
async function failedRun(page: Page): Promise<Locator> {
  await page.evaluate(
    ({ key, line, at }) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const asked = {
          ...{ id: "asked", messageId: "asked", role: "user" as const, timestamp: at, model: null },
          blocks: [{ kind: "text" as const, text: "Which folders can go?" }],
        };
        const run = {
          ...{ ...chat.runs[0]!, id: "too-old", state: "failed" as const, outcomeKnown: true },
          ...{ anchorItemId: asked.id, anchorKeyed: true as const, messageId: null },
          ...{ startedAt: at, endedAt: at + 1_000, text: "", steps: [] },
          error: { message: line, kind: "other" as const },
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...chat, items: [asked], runs: [run], outbox: [] },
          },
        };
      }),
    { key: TASK, line: OLD, at: NOW.getTime() - 60_000 },
  );
  return page.getByTestId("turn-error");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Update for an old OpenCode at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#5658: on the first start an old OpenCode has Update, which says while it runs and that it didn't work", async ({
      page,
    }) => {
      const row = await firstStart(page, CAN);
      await expect(row.getByRole("button")).toHaveText(["Update"]);
      await picture(page, `agent-update-first-start-dark-${size.name}.png`);

      await row.getByRole("button", { name: "Update" }).click();
      await expect(row.getByRole("status")).toHaveText("Updating OpenCode…");
      await expect(row.getByRole("button")).toHaveCount(0);
      await picture(page, `agent-update-first-start-updating-dark-${size.name}.png`);

      await page.evaluate((answer) => (window as unknown as Host).updates.shift()!(answer), FAILED);
      await expect(row.getByRole("alert")).toHaveText("OpenCode didn't update.");
      await expect(row.getByRole("button")).toHaveText(["Try again"]);
      await row.getByText("Other ways").click();
      await expect(row.locator("code")).toHaveText(COMMAND);
      await picture(page, `agent-update-first-start-failed-dark-${size.name}.png`);
    });

    for (const [name, is, line] of [
      ["homebrew", HOMEBREW, FROM_HOMEBREW],
      ["yourself", UNKNOWN, YOURSELF],
    ] as const)
      test(`#5658: on the first start a copy that is the person's to update says so, with Get OpenCode and Check again (${name})`, async ({
        page,
      }) => {
        const row = await firstStart(page, is);
        await expect(row).toContainText(line);
        await expect(row.getByRole("button")).toHaveText(["Get OpenCode", "Check again"]);
        await expect(row.locator("code")).toHaveCount(0);
        await picture(page, `agent-update-first-start-${name}-dark-${size.name}.png`);
      });

    test("#5658: on the first start it says before Update that OpenCode's own chats won't show after it", async ({
      page,
    }) => {
      const row = await firstStart(page, OLDEST);
      await expect(row.getByText(LOSES)).toBeVisible();
      await picture(page, `agent-update-first-start-chats-dark-${size.name}.png`);
      await row.getByRole("button", { name: "Update" }).click();
      await expect(row.getByText(LOSES)).toHaveCount(0);
    });

    test("#5658: New bot has Update under the row of an OpenCode too old for any bot, which can be chosen once it is done", async ({
      page,
    }) => {
      const dialog = await runsOnStep(page, OLDEST);
      const openCode = dialog.getByRole("radio", { name: /^OpenCode/ });
      await expect(openCode).toBeDisabled();
      const update = dialog.getByTestId("agent-update");
      await expect(update.getByText(LOSES)).toBeVisible();
      await expect(update.getByRole("button")).toHaveText(["Update"]);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-new-bot-any-dark-${size.name}.png`);

      await update.getByRole("button", { name: "Update" }).click();
      await expect(update.getByRole("status")).toHaveText("Updating OpenCode…");
      await expect(update.getByText(LOSES)).toHaveCount(0);
      await ends(page, { result: "installed" }, {});
      await expect(update).toHaveCount(0);
      await openCode.click();
      await expect(dialog.getByTestId("create")).toBeEnabled();
    });

    test("#5658: New bot has Update under its line, and Create goes on once it is done", async ({
      page,
    }) => {
      const dialog = await newBotOnOpenCode(page, CAN);
      const update = dialog.getByTestId("agent-update");
      await expect(update.getByRole("button")).toHaveText(["Update"]);
      await expect(dialog.getByTestId("create")).toBeDisabled();
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-new-bot-dark-${size.name}.png`);

      await update.getByRole("button", { name: "Update" }).click();
      await expect(update.getByRole("status")).toHaveText("Updating OpenCode…");
      await expect(update.getByRole("button")).toHaveCount(0);
      await expect(dialog.getByTestId("create")).toBeDisabled();
      await picture(page, `agent-update-new-bot-updating-dark-${size.name}.png`);

      await ends(page, { result: "installed" }, {});
      await expect(update).toHaveCount(0);
      await expect(dialog.getByText(OLD)).toHaveCount(0);
      await expect(dialog.getByTestId("create")).toBeEnabled();
    });

    test("#5658: New bot says why a copy from Homebrew has no Update, and shows no command", async ({
      page,
    }) => {
      const dialog = await newBotOnOpenCode(page, HOMEBREW);
      const update = dialog.getByTestId("agent-update");
      await expect(update.locator("p")).toHaveText(FROM_HOMEBREW);
      await expect(update.getByRole("button")).toHaveText(["Get OpenCode", "Check again"]);
      await expect(update.locator("code")).toHaveCount(0);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-new-bot-homebrew-dark-${size.name}.png`);
    });

    test("#5658: a bot's settings have Update under Ask before changes, what it waits for, and its command once it failed", async ({
      page,
    }) => {
      await openFixture(page, PANE, "dark");
      await holdsUpdates(page);
      await openCodeThat(page, CAN);
      const settings = page.getByTestId("bot-settings");
      await expect(settings.getByText(OLD)).toBeVisible();
      const update = settings.getByTestId("agent-update");
      await expect(update.getByRole("button")).toHaveText(["Update"]);
      expect(await underCard(update)).toBe(10);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-dark-${size.name}.png`);

      await update.getByRole("button", { name: "Update" }).click();
      await ottoIs(page, "running");
      await openCodeThat(page, { ...CAN, updateWaits: true });
      await expect(update.getByRole("status")).toHaveText("OpenCode updates once Otto finishes.");
      await expect(update.getByRole("button")).toHaveCount(0);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-waits-dark-${size.name}.png`);
      await ottoIs(page, "waiting");
      await expect(update.getByRole("status")).toHaveText(
        "OpenCode updates once Otto finishes. Otto is waiting for an answer.",
      );
      expect(await underCard(update)).toBe(10);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-waits-answer-dark-${size.name}.png`);

      await openCodeThat(page, { ...CAN, updating: true });
      await expect(update.getByRole("status")).toHaveText("Updating OpenCode…");
      await ends(page, FAILED, CAN);
      await expect(update.getByRole("alert")).toHaveText("OpenCode didn't update.");
      await expect(update.getByRole("button")).toHaveText(["Try again"]);
      expect(await underCard(update)).toBe(10);
      await expect(update.locator("code")).toBeHidden();
      await update.getByText("Other ways").click();
      await expect(update.locator("code")).toHaveText(COMMAND);
      await expect(update.getByText("After the update, press Check again.")).toBeVisible();
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-failed-dark-${size.name}.png`);
    });

    test("#5658: a bot's settings say under what it runs on that it is too old for any bot, with Update", async ({
      page,
    }) => {
      await openFixture(page, PANE, "dark");
      await holdsUpdates(page);
      await openCodeThat(page, OLDEST);
      const settings = page.getByTestId("bot-settings");
      const line = settings.getByText(
        "OpenCode on this Mac needs an update, so it can't run this bot.",
      );
      await expect(line).toBeVisible();
      const update = settings.getByTestId("agent-update");
      await expect(update.getByText(LOSES)).toBeVisible();
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-any-dark-${size.name}.png`);
      await update.getByRole("button", { name: "Update" }).click();
      await expect(update.getByRole("status")).toHaveText("Updating OpenCode…");
      await ends(page, { result: "installed" }, {});
      await expect(update).toHaveCount(0);
      await expect(line).toHaveCount(0);
    });

    test("#5658: a bot's settings say how to update a copy Clawtrate can't, with Get OpenCode and Check again", async ({
      page,
    }) => {
      await openFixture(page, PANE, "dark");
      await openCodeThat(page, UNKNOWN);
      const update = page.getByTestId("bot-settings").getByTestId("agent-update");
      await expect(update.locator("p")).toHaveText(YOURSELF);
      expect(await underCard(update)).toBe(10);
      await expect(update.getByRole("button")).toHaveText(["Get OpenCode", "Check again"]);
      await expect(update.locator("code")).toHaveCount(0);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-yourself-dark-${size.name}.png`);
    });

    test("#8992: on Windows a bot's settings show the command that updates this copy, open, with no Get, and name an old copy found again", async ({
      page,
    }) => {
      await openFixture(page, PANE, "dark");
      const command =
        'npm.cmd install -g --prefix "$env:APPDATA\\npm" --allow-scripts=opencode-ai opencode-ai@1';
      const npm = { updateCommand: command, installCommand: command };
      await openCodeThat(page, { programNeeds: "asks", ...npm }, "this PC");
      const update = page.getByTestId("bot-settings").getByTestId("agent-update");
      await expect(update.locator("p")).toHaveText(
        "Run this in PowerShell to update it, then press Check again.",
      );
      expect(await underCard(update)).toBe(10);
      await expect(update.locator("code")).toBeVisible();
      await expect(update.locator("code")).toHaveText(command);
      await expect(update.getByRole("button")).toHaveText(["Copy", "Check again"]);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-windows-dark-${size.name}.png`);
      const still = "Clawtrate still finds the old copy first.";
      await expect(update).not.toContainText(still);
      await holdsUpdates(page, "refreshAccounts");
      await update.getByRole("button", { name: "Check again" }).click();
      const was = { programNeeds: "asks", ...npm } as const;
      await openCodeThat(page, { ...was, state: "looking" }, "this PC");
      await expect(update).toHaveCount(0);
      await page.evaluate(() => (window as unknown as Host).updates.shift()!(undefined));
      await openCodeThat(page, { ...was, sameCopy: true }, "this PC");
      await expect(update).toContainText(still);
      await update.scrollIntoViewIfNeeded();
      await picture(page, `agent-update-settings-windows-still-dark-${size.name}.png`);
    });

    test("#5658: the last run it couldn't start has Update on its card, until it is done", async ({
      page,
    }) => {
      await openFixture(page, OPEN, "dark");
      await holdsUpdates(page);
      await openCodeThat(page, CAN);
      const card = await failedRun(page);
      await expect(card).toContainText(OLD);
      const update = card.getByTestId("agent-update");
      await expect(update.getByRole("button")).toHaveText(["Update"]);
      await picture(page, `agent-update-run-dark-${size.name}.png`);

      await update.getByRole("button", { name: "Update" }).click();
      await expect(update.getByRole("status")).toHaveText("Updating OpenCode…");
      await ends(page, { result: "installed" }, {});
      await expect(update).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
    });
  });
}
