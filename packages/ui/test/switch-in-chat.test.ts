// What a change of subscription does in the chat it is made beside, said before anything is sent.
// Every bot, plan and message is made up.
import {
  initialState,
  type AccountsState,
  type Bot,
  type BotBinding,
  type ClawtrateBridge,
  type ClawtrateState,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import { nextHereLine } from "../src/bots/runs-on-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const trees: ReturnType<typeof create>[] = [];
afterEach(() => act(() => trees.splice(0).forEach((tree) => tree.unmount())));

const CHAT = "agent:ada:beds";
const FRESH = "agent:ada:pots";
const HERE =
  "Your next message in this chat uses Codex\u00a0·\u00a0Spare. The conversation so far goes along.";

const account = (id: string, label: string) =>
  ({ id, provider: "codex", label, status: "ok" }) as unknown as GatewayAccount;
const binding = { botId: "ada", account: "codex:work", provider: "codex", model: "first" };
const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const accounts = {
  ...{ ...initialState.accounts, readOn: read },
  accounts: [account("codex:work", "Work"), account("codex:spare", "Spare")],
  bindings: [binding as unknown as BotBinding],
} as AccountsState;
const state = (waitsAsSent = true, runs: { state: string }[] = []): ClawtrateState =>
  ({
    ...initialState,
    accounts,
    bots: [{ id: "ada", name: "Ada", permissions: "full" } as Bot],
    connection: {
      ...{ ...initialState.connection, ...read },
      ...{ status: "connected", engine: true, canOperate: true, canManage: true, waitsAsSent },
    },
    transcripts: { [CHAT]: { items: [{ id: "1" }], runs }, [FRESH]: { items: [], runs: [] } },
  }) as unknown as ClawtrateState;

/** The sheet beside `chat`, with Spare pressed. */
async function pressed(chat: string | undefined, now = state()) {
  const sent: { type: string; account?: string }[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    getState: () => now,
    subscribe: () => () => {},
    invoke: (command: { type: string }) => {
      sent.push(command);
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const sheet = createElement(RunsOnSheet, {
    ...{ botId: "ada", botName: "Ada", binding: accounts.bindings[0]!, accounts, chat },
    ...{ connection: now.connection, admin: true, announce: () => {}, onClose: () => {} },
  });
  await act(async () => {
    trees.push(create(createElement(BridgeProvider, { bridge, children: sheet })));
  });
  const tree = trees.at(-1)!;
  const { root } = tree;
  const drawn = () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON());
  const press = (found: (node: { props: Record<string, unknown> }) => boolean) =>
    act(async () => {
      const button = root.findAll((node) => node.type === "button" && found(node))[0]!;
      (button.props.onClick as (event: unknown) => void)({});
    });
  await press((node) => node.props["data-account"] === "codex:spare");
  return { drawn, sent, press };
}

it("#6730: beside a chat with something said, a change says first what the next message there uses", async () => {
  const { drawn, sent, press } = await pressed(CHAT);
  expect(drawn()).toContain(HERE);
  expect(sent).toEqual([]);
  await press((node) => textOf(node as never) === "Change");
  expect(sent).toMatchObject([{ type: "changeBotAccount", account: "codex:spare" }]);
  expect(sent[0]).not.toHaveProperty("withoutAsking");
});

it("#6730: Cancel changes nothing", async () => {
  const { drawn, sent, press } = await pressed(CHAT);
  expect(drawn()).toContain(HERE);
  await press((node) => textOf(node as never) === "Cancel");
  expect(drawn()).not.toContain(HERE);
  expect(sent).toEqual([]);
});

it("#6730: with nothing said in the chat, or no chat beside it, one press changes; nothing is said to go along in that chat", async () => {
  for (const chat of [FRESH, undefined]) {
    const { drawn, sent } = await pressed(chat);
    expect(drawn()).not.toContain("in this chat");
    // Beside no chat it is said of each of them (#6769).
    expect(drawn().includes("goes along")).toBe(chat === undefined);
    expect(sent).toMatchObject([{ type: "changeBotAccount", account: "codex:spare" }]);
  }
});

it("#6730: beside a run an older engine would put the next message into, nothing is promised of it", () => {
  const busy = [{ state: "running" }];
  expect(nextHereLine(state(false, busy), CHAT, "Codex")).toBeNull();
  expect(nextHereLine(state(true, busy), CHAT, "Codex")).toContain("uses Codex.");
  expect(nextHereLine(state(false), CHAT, "Codex")).toContain("uses Codex.");
});
