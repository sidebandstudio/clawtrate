// A bot whose plan is used up, with no other plan of its program but another program ready: the card
// says which, and the press opens the Runs on sheet and moves nothing by itself. Every name is made up.
import {
  initialState,
  type Bot,
  type BotBinding,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { carryOnElsewhere } from "../src/bots/runs-on-words.ts";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import { UsedUp } from "../src/bots/UsedUp.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
const trees: ReturnType<typeof create>[] = [];
afterEach(async () => {
  await act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  vi.unstubAllGlobals();
});

const NOW = Date.now();
const LATER = NOW + 60 * 60_000;
const account = (id: string, more: Partial<GatewayAccount> = {}) =>
  ({
    ...{ id, provider: id.split(":")[0]!, subscription: id.split(":")[1]!, status: "ok" },
    ...{ label: "Default", type: null, expiresAt: null, kind: "subscription", made: null },
    ...{ keptBy: null, logoutSupported: false },
    ...more,
  }) as GatewayAccount;
const CODEX = account("codex:codex", { out: { until: LATER } });
const CLAUDE = account("claude:claude");
const pip = (more: Partial<Bot> = {}) =>
  ({ id: "pip", name: "Pip", permissions: "full", ...more }) as Bot;
const goesTo = (accounts: GatewayAccount[], bot = pip()) =>
  carryOnElsewhere(bot, CODEX, [CODEX, ...accounts], NOW)?.id;

it("#7417: a bot can go on with another program that is ready, on the plan new bots start on there", () => {
  expect(goesTo([])).toBeUndefined();
  expect(goesTo([CLAUDE])).toBe("claude:claude");
  expect(goesTo([CLAUDE, account("claude:work", { startsHere: true })])).toBe("claude:work");
  // Its own program's other plan is Move to's.
  expect(goesTo([account("codex:side")])).toBeUndefined();
  // A mark whose reset has passed doesn't count, and the next program is found past one used up.
  expect(goesTo([account("claude:claude", { out: { until: NOW - 1 } })])).toBe("claude:claude");
  expect(
    goesTo([account("claude:claude", { out: { until: null } }), account("opencode:opencode")]),
  ).toBe("opencode:opencode");
});

it("#7417: a program that isn't there, signed in, up to date or set up is never offered", () => {
  for (const more of [
    { out: { until: LATER } },
    { status: "missing" },
    { status: "not-found" },
    { status: "unchecked" },
    { programNeeds: "runs" },
    { programUntried: 3 },
    { freeModels: "offered" },
    { homeChanged: true },
  ] as Partial<GatewayAccount>[])
    expect(goesTo([account("claude:claude", more)]), JSON.stringify(more)).toBeUndefined();
});

it("#7417: a program this bot can't be held to or have is never offered to it", () => {
  const asks = pip({ permissions: "ask" });
  for (const more of [
    { asksNotYet: true },
    { programNeeds: "asks" },
  ] as Partial<GatewayAccount>[]) {
    expect(goesTo([account("claude:claude", more)], asks)).toBeUndefined();
    expect(goesTo([account("claude:claude", more)])).toBe("claude:claude");
  }
  const held = account("claude:claude", { noGoogle: true });
  expect(goesTo([held], pip({ google: { choice: "It has mail." } }))).toBeUndefined();
  expect(goesTo([held])).toBe("claude:claude");
  // What is ready here says nothing of the computer it works on.
  expect(goesTo([CLAUDE], pip({ worksOn: "studio" }))).toBeUndefined();
});

/** Pip's card, on Codex used up, with `others` beside it. */
async function card(others: GatewayAccount[], canManage = true) {
  const connection = {
    ...{ ...initialState.connection, status: "connected" as const, gatewayId: "gw" },
    ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage },
  };
  const binding = {
    ...{ botId: "pip", account: CODEX.id, provider: "codex", model: "default", effort: null },
  } as BotBinding;
  const accounts = {
    ...initialState.accounts,
    ...{ status: "ready" as const, accounts: [CODEX, ...others], bindings: [binding] },
  };
  const state: ClawtrateState = { ...initialState, connection, accounts, bots: [pip()] };
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe: () => () => {}, send: () => Promise.resolve() },
    invoke: async (command: BridgeCommand) => void sent.push(command),
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(UsedUp, {
          ...{ runId: "run-1", botName: "Pip", used: { account: CODEX, until: LATER } },
          ...{ binding, accounts, connection, retry: null },
        }),
      }),
    );
  });
  trees.push(tree);
  const all = (match: (node: Instance) => boolean) => tree.root.findAll(match);
  return {
    sent,
    buttons: () => all((node) => node.type === "button").map(textOf),
    sheet: () => all((node) => (node.type as unknown) === RunsOnSheet)[0]?.props,
    press: (name: string) =>
      act(async () => {
        const [button] = all((node) => node.type === "button" && textOf(node) === name);
        (button!.props.onClick as () => void)();
      }),
  };
}

it("#7417: the used-up card names the other program, and its press opens the sheet and moves nothing", async () => {
  const at = await card([CLAUDE]);
  expect(at.buttons()).toEqual(["Use Claude Code instead", "View in Providers"]);
  expect(at.sheet()).toBeUndefined();
  await at.press("Use Claude Code instead");
  expect(at.sheet()).toMatchObject({ botId: "pip", to: { id: "claude:claude" } });
  expect(at.sent.filter(({ type }) => type === "changeBotAccount")).toEqual([]);
});

it("#7417: another plan of the bot's own program comes first, and someone who can't move the bot isn't offered another", async () => {
  expect((await card([CLAUDE, account("codex:side", { label: "Side" })])).buttons()).toEqual([
    "Move to Codex\u00a0·\u00a0Side",
    "View in Providers",
  ]);
  expect((await card([CLAUDE], false)).buttons()).toEqual(["View in Providers"]);
  expect((await card([])).buttons()).toEqual(["View in Providers"]);
});
