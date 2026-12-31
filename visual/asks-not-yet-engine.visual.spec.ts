// OpenCode where its bots can't ask before changes yet, against approved records at 1440 and at
// phone width: the bot's own Ask before changes, New bot's choice, off and with the reason, the same
// choice as a bot comes from a file, and Duplicate, which makes no such bot. The agents, computers and accounts are made up, as the engine's
// client folds them.
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  GatewayAccount,
  Transcript,
} from "../packages/core/src/index.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { asksNotYetLine, fullNotAllowedLine } from "../packages/engine/src/bots/ask-words.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  showList,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";
import { OPEN, TASK, onEngine } from "./link-chips-helpers.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;
const CHAT = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const FACT = "Asking before changes doesn't work with OpenCode on Windows yet.";
const line = (name: string) => `${FACT} Choose another agent, or give ${name} full access.`;

type Host = {
  clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
};

/** Otto on OpenCode, asking first, beside Claude Code, on a Windows computer. */
const onWindows = (page: Page) =>
  page.evaluate(() => {
    const agents = ["claude", "opencode"] as const;
    const not = (kind: string) => (kind === "opencode" ? { asksNotYet: true as const } : {});
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this PC" },
      workMachines: [],
      engineAgents: agents.map((kind) => ({
        ...{ agent: kind, state: "ready" as const, canInstall: true, canSignIn: true },
        ...{ installCommand: null, installing: false, installUnfinished: false },
        ...{ signingIn: false, lastSignIn: null, canAskFirst: true, ...not(kind) },
      })),
      bots: state.bots.map((each) =>
        each.id === "otto" ? { ...each, permissions: "ask" as const } : each,
      ),
      accounts: {
        ...state.accounts,
        ...{ status: "ready", modelsStatus: "ready", error: null },
        accounts: agents.map((provider): GatewayAccount => ({
          ...{ id: `${provider}:${provider}`, provider, label: "Default", type: null },
          ...{ status: "ok", expiresAt: null, kind: "subscription", made: null, keptBy: null },
          ...{ logoutSupported: false, subscription: provider, ...not(provider) },
        })),
        models: agents.map((provider) => ({
          ...{ provider, id: "default", available: true, levels: [], defaultLevel: null },
          name: provider === "claude" ? "Claude Code picks" : "OpenCode picks",
          supportsFast: false,
        })),
        bindings: state.accounts.bindings.map((each) =>
          each.botId !== "otto"
            ? each
            : {
                ...each,
                ...{ primary: "opencode/default@opencode:opencode", provider: "opencode" },
                ...{ model: "default", account: "opencode:opencode", mode: "account" as const },
                ...{ fallbacks: null, suffixLost: false, accountMissing: false, effort: null },
                ...{ order: null, fallbacksUnwritten: false },
                evidence: { ...each.evidence, status: "none" as const, lostAt: null },
              },
        ),
      },
    }));
  });

/** Otto's task with one message whose run didn't start, for `line`, as the engine's client folds it. */
async function notStarted(page: Page, line: string) {
  const at = NOW.getTime() - 60_000;
  const asked = {
    ...{
      id: "asked",
      taskId: TASK,
      role: "person",
      text: "Clear the old backups.",
      status: "whole",
    },
    ...{ turnId: null, fromBot: null, commandId: null, file: null, files: [], links: [] },
    ...{ checkInId: null, line: null, reactions: [], createdAt: at, ordinal: 1 },
  };
  const turn = {
    ...{ id: "turn-1", taskId: TASK, messageId: "asked", status: "failed", canSteer: false },
    ...{ stopRequested: false, createdAt: at, startedAt: at, endedAt: at, handed: false },
    ...{ failureKind: "other", failureMessage: line, resetsAt: null, stopReason: null },
  };
  const held = {
    ...{ sequence: 2, task: { botId: "otto" }, messages: [asked], turns: [turn], items: [] },
    ...{ requests: [], earlier: false, live: {} },
  } as unknown as TaskRecord;
  await page.evaluate(
    ({ task, folded }) => {
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: { ...state.transcripts[task]!, ...folded, sessionKey: task } as Transcript,
        },
      }));
    },
    { task: TASK, folded: transcriptOf(TASK, held, NOW.getTime()) },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES as readonly Theme[]) {
    test.describe(`An agent that can't ask first yet at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("a bot's settings say why it can't ask, and its switch still turns off", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onWindows(page);
        const row = page.getByTestId("bot-settings").getByTestId("bot-ask-first");
        await expect(row).toContainText(line("Otto"));
        await expect(row.getByRole("switch")).toBeEnabled();
        await row.scrollIntoViewIfNeeded();
        await picture(page, `asks-not-yet-settings-${theme}-${size.name}.png`);
      });

      test("#6247: Duplicate checks whether the bot can ask on its own computer", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onWindows(page);
        const there = (limited: boolean) =>
          page.evaluate((limited) => {
            (window as unknown as Host).clawtrateFixture.setState((state) => ({
              ...state,
              botsElsewhere: true,
              bots: state.bots.map((each) =>
                each.id === "otto"
                  ? { ...each, worksOn: "air", createdAt: 1, botSequence: 1 }
                  : each,
              ),
              workMachines: [
                {
                  id: "air",
                  name: "Air",
                  connected: true,
                  lastSeenAt: 0,
                  canDuplicate: true,
                  ...(limited && { asksNotYet: { agents: ["opencode"], limited: true as const } }),
                },
              ],
            }));
          }, limited);
        await there(false);
        await page.getByRole("button", { name: "Duplicate…" }).click();
        const dialog = page.getByTestId("duplicate-bot");
        await expect(dialog.getByTestId("copy-send")).toBeEnabled();
        await there(true);
        await expect(dialog.getByTestId("copy-send")).toBeDisabled();
        await expect(dialog.getByTestId("copy-not-yet")).toHaveText(
          fullNotAllowedLine("OpenCode", "Otto"),
        );
      });

      test("Duplicate of a bot that asks says why it can't be made, and isn't offered", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onWindows(page);
        await page.getByRole("button", { name: "Duplicate…" }).click();
        const dialog = page.getByTestId("duplicate-bot");
        await expect(dialog.getByTestId("copy-not-yet")).toHaveText(line("Otto"));
        await expect(dialog.getByTestId("copy-name")).toHaveValue("Otto copy");
        await expect(dialog.getByTestId("copy-send")).toBeDisabled();
        await picture(page, `asks-not-yet-duplicate-${theme}-${size.name}.png`);
      });

      for (const [name, why, says] of [
        ["asks", "a bot that asks", asksNotYetLine("OpenCode", "Otto")],
        ["limited", "a computer without full access", fullNotAllowedLine("OpenCode", "Otto")],
      ] as const)
        test(`a message whose run didn't start for ${why} says why whole, and can go again`, async ({
          page,
        }) => {
          await openFixture(page, OPEN, theme);
          await onEngine(page);
          await notStarted(page, says);
          const card = page.getByTestId("turn-error");
          await expect(card).toContainText(says);
          await expect(card.getByText(says)).toBeInViewport({ ratio: 1 });
          await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
          await picture(page, `asks-not-yet-run-${name}-${theme}-${size.name}.png`);
        });

      test("New bot shows Ask me first turned off with the reason, and what working without asking means", async ({
        page,
      }) => {
        await openFixture(page, CHAT, theme);
        await onWindows(page);
        await page.keyboard.press("ControlOrMeta+n");
        const dialog = page.getByTestId("new-bot");
        await dialog.getByRole("textbox", { name: "Name" }).fill("Viral");
        await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes.");
        await dialog.getByRole("button", { name: "Next" }).click();
        await dialog.getByRole("radio", { name: /^OpenCode/ }).click();
        const why = dialog.getByText(FACT);
        await expect(why).toHaveText(FACT);
        const off = dialog.getByRole("radio", { name: "Ask me first" });
        const free = dialog.getByRole("radio", { name: "Let it work without asking" });
        await expect(off).toBeDisabled();
        const color = (choice: typeof off) =>
          choice.evaluate((element) => getComputedStyle(element).color);
        expect(await color(off), "it looks turned off").not.toBe(await color(free));
        await expect(free).toBeChecked();
        await expect(dialog.getByTestId("create")).toBeEnabled();
        await why.scrollIntoViewIfNeeded();
        await picture(page, `asks-not-yet-new-bot-${theme}-${size.name}.png`);
      });

      test("a bot from a file is added only once the person chooses, with Ask me first turned off", async ({
        page,
      }) => {
        await openFixture(page, `gateway=on&${CHAT}`, theme);
        await onWindows(page);
        // The engine would put this file's bot on OpenCode.
        await page.evaluate(() => {
          const bridge = (window as unknown as { clawtrateFixture: ClawtrateBridge })
            .clawtrateFixture;
          const invoke = bridge.invoke.bind(bridge);
          bridge.invoke = (async (command: BridgeCommand) => {
            const answer = await invoke(command as never);
            if (command.type !== "checkBotImport") return answer;
            const runsOn = { agent: "opencode", model: null, effort: null };
            return { ...(answer as object), runsOn };
          }) as ClawtrateBridge["invoke"];
        });
        await showList(page);
        await page.locator(".rail-footer .gateway-pill").last().click();
        await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
        const dialog = page.getByTestId("import-bot");
        const bot = { ...{ name: "Wren", label: null, picture: null, model: null, effort: null } };
        const file = {
          ...{ format: "clawtrate.bot", formatVersion: 1, writtenBy: "Clawtrate 0.4.0" },
          bot: { ...bot, job: "Keeps the garden notes.", instructions: {} },
        };
        await dialog.getByTestId("import-input").setInputFiles({
          ...{ name: "wren.clawtrate-bot.json", mimeType: "application/json" },
          buffer: Buffer.from(JSON.stringify(file)),
        });
        const why = dialog.getByText(`${FACT} To add Wren here, give it full access.`);
        await expect(why).toBeVisible();
        await expect(dialog.getByRole("radio", { name: "Ask me first" })).toBeDisabled();
        await expect(dialog.getByTestId("import-add")).toBeDisabled();
        await why.scrollIntoViewIfNeeded();
        await picture(page, `asks-not-yet-import-${theme}-${size.name}.png`);
        await dialog.getByRole("radio", { name: "Let it work without asking" }).click();
        await expect(why).toHaveCount(0);
        await expect(dialog.getByTestId("import-add")).toBeEnabled();
      });
    });
  }
}
