// A switch in a bot's settings whose press the engine refuses says why, and a screen reader reads it
// (#7047); and "Uses your profile" says what the bot gets as it stands.
import { initialState, type Bot, type BridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BotMessagesRow } from "../src/bots/BotMessages.tsx";
import { BotFastMode } from "../src/bots/FastModeSwitch.tsx";
import { MAC_CHANGE_WORDS } from "../src/bots/mac-change.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

const WHY = "The engine can't do that now.";
const PIP = {
  ...{ id: "pip", name: "Pip", permissions: "full", canUseMac: false, usesProfile: true },
} as Bot;
const JUNE = { id: "june", name: "June" } as Bot;
/** The bot on the engine's Codex subscription, as its client folds it: its permissions show then. */
const SHELL = {
  sequence: 1,
  tasks: [],
  bots: [{ id: "pip", name: "Pip", agent: "codex", subscription: "codex", status: "ready" }],
  subscriptions: [{ id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null }],
  agents: [{ agent: "codex", state: "ready" }],
} as unknown as Parameters<typeof foldAccounts>[1];

const pressing = async (press: () => void) => {
  await act(async () => {
    press();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
/** What is drawn, with the switch and the line of `testId`, and all that a screen reader is read. */
async function drawn(element: ReactElement) {
  if (tree) await act(async () => tree!.unmount());
  await act(async () => void (tree = create(element)));
  const at = (test: Record<string, unknown>) =>
    tree!.root.findAllByProps(test).filter(({ type }) => typeof type === "string");
  return {
    alerts: () => at({ role: "alert" }).map(textOf),
    line: (testId: string) => at({ "data-testid": `${testId}-line` }).map(textOf),
    toggle: (testId: string, index = 0) =>
      pressing(at({ "data-testid": `${testId}-switch` })[index]!.props.onClick as () => void),
  };
}

/** Pip's settings over an engine that refuses every change, and what they announced. */
async function settings(more: Partial<Bot> = {}, owner = true) {
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", engine: true, gatewayId: "engine-1", target: 1, connectedAt: 1 },
    ...{ computer: "this Mac", scopes: ["read", "operate", "manage", "owner"] },
    ...{ canOperate: true, canManage: true, ...(!owner && { ownersAlone: true }) },
  } as typeof initialState.connection;
  const bots = [{ ...PIP, ...more }, JUNE];
  const reading = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
  const base = { ...initialState, bots, connection };
  const state = { ...base, accounts: foldAccounts(base, SHELL, reading, 1).accounts };
  const said: string[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: ({ type }: BridgeCommand) =>
      type.startsWith("setBot") ? Promise.reject(new Error(WHY)) : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const page = await drawn(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(BotSettingsWithUsage, {
        ...{ bot: bots[0]!, bots, accounts: state.accounts, tasks: [], transcripts: {} },
        ...{ connection, visible: true, task: null },
        announce: (text: string) => void said.push(text),
      }),
    }),
  );
  return { ...page, said };
}

describe("#7047: a refused switch is read to a screen reader, once", () => {
  it.each([
    ["Uses your profile", "bot-uses-profile", WHY],
    ["Ask before changes", "bot-ask-first", WHY],
    ["Can use this Mac", "bot-computer", MAC_CHANGE_WORDS.failed],
  ])("#7047: %s", async (_, testId, why) => {
    const page = await settings();
    expect(page.alerts()).toEqual([]);
    await page.toggle(testId);
    // From its own line, or, of the Mac, where the settings announce its changes: never both.
    expect([...page.alerts(), ...page.said]).toEqual([why]);
    expect(page.line(testId)).toEqual([why]);
  });

  it("#7047: fast mode", async () => {
    const page = await drawn(
      createElement(BotFastMode, {
        ...{ binding: { fast: false }, gatewayDefault: null, admin: true, model: "GPT" },
        save: () => Promise.reject(new Error(WHY)),
      }),
    );
    expect(page.alerts()).toEqual([]);
    await page.toggle("bot-fast-mode");
    expect(page.alerts()).toHaveLength(1);
    expect(page.line("bot-fast-mode")).toEqual(page.alerts());
  });

  it("#7047: messages from other bots, and the next press takes it away until it is refused again", async () => {
    const refuse: ((why: Error) => void)[] = [];
    const page = await drawn(
      createElement(BotMessagesRow, {
        ...{ bot: { ...PIP, closedTo: ["june"] } as Bot, others: [JUNE], admin: true },
        save: () => new Promise<void>((_, reject) => void refuse.push(reject)),
      }),
    );
    for (const press of [0, 1]) {
      await page.toggle("bot-messages-bot");
      expect(page.alerts()).toEqual([]);
      await pressing(() => refuse[press]!(new Error(WHY)));
      expect(page.alerts()).toEqual([WHY]);
      expect(page.line("bot-messages")).toEqual([WHY]);
    }
  });
});

it("#7047: Uses your profile says that the bot doesn't get it while it is off", async () => {
  const line = async (usesProfile: boolean) =>
    (await settings({ usesProfile })).line("bot-uses-profile");
  expect(await line(true)).toEqual(["Pip gets what you've shared in About you."]);
  expect(await line(false)).toEqual(["Pip doesn't get what you've shared in About you."]);
});

it("#7153: to anyone but the owner, the switch says that the profile is the owner's", async () => {
  const line = async (usesProfile: boolean) =>
    (await settings({ usesProfile }, false)).line("bot-uses-profile");
  expect(await line(true)).toEqual(["Pip gets what the owner shared in About you."]);
  expect(await line(false)).toEqual(["Pip doesn't get what the owner shared in About you."]);
});
