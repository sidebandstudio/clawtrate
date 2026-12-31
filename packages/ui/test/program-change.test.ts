// A bot changed to another program in Runs on: one that needs a chosen model shows it first, or why
// it can't take the bot yet; what goes back in the bot's chats is said before the press; and a
// refusal is the engine's own sentence, without what the desktop app puts before it.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { noModelYetLine } from "../../engine/src/bots/record.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { RUNS_ON_WORDS } from "../src/bots/runs-on-words.ts";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { plainRefusal, refusalWords } from "../src/refusal-words.ts";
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

type Lists = Record<string, string[]>;
type Own = { chats: number; effort?: true };
const AGENTS = ["codex", "claude", "opencode", "kiro"];
const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const connection = {
  ...{ ...initialState.connection, ...read, status: "connected" as const },
  ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
};
const NOTE = "Free. Its maker may use your chats.";

/** Pip on Codex with `model`, and what each program lists: its first is its own pick. */
function stateOf(lists: Lists, model: string | null, ownModels?: Own): ClawtrateState {
  const plan = (id: string) => ({
    ...{ id, agent: id, name: "Default", isDefault: true, limits: null, out: null, models: [] },
    ...{ modelsListed: false, modelsAt: null },
  });
  const row = (id: string, at: number) => ({
    ...{ id, name: `${id} (name)`, isDefault: at === 0, efforts: [], defaultEffort: null },
    ...{ fast: false, ...(id.endsWith("-free") && { note: NOTE, pickNote: NOTE }) },
  });
  const pip = {
    ...{ id: "pip", name: "Pip", picture: null, agent: "codex", model, effort: null },
    ...{ subscription: "codex", createdAt: 1, status: "ready", failure: null },
  };
  const shell = {
    ...{ sequence: 1, tasks: [], bots: [pip], subscriptions: AGENTS.map(plan) },
    agents: AGENTS.map((agent) => ({
      ...{ agent, state: "ready", modelsListed: lists[agent] !== undefined },
      models: (lists[agent] ?? []).map(row),
    })),
  } as unknown as Parameters<typeof foldAccounts>[1];
  return {
    ...{ ...initialState, connection, freeModelChoice: undefined },
    engineAgents: AGENTS.map((agent) => ({ agent, state: "ready", canAskFirst: true })),
    bots: [{ id: "pip", name: "Pip", permissions: "full", ...(ownModels && { ownModels }) }],
    accounts: foldAccounts({ ...initialState, connection }, shell, read, 9).accounts,
  } as unknown as ClawtrateState;
}

/** Pip's sheet over `start`; `refusal`: what the engine answers a move with. */
async function sheet(start: ClawtrateState, refusal?: string) {
  let state = start;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const sent: (BridgeCommand & Record<string, unknown>)[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe, send: () => Promise.resolve() },
    invoke: async (command: BridgeCommand & Record<string, unknown>) => {
      sent.push(command);
      if (refusal !== undefined) throw new Error(refusal);
    },
  } as unknown as ClawtrateBridge;
  let closed = false;
  const Screen = () => {
    const { accounts } = useSyncExternalStore(subscribe, () => state);
    return createElement(RunsOnSheet, {
      ...{ botId: "pip", botName: "Pip", accounts, connection, admin: true },
      binding: accounts.bindings.find((each) => each.botId === "pip")!,
      announce: () => {},
      onClose: () => void (closed = true),
    });
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
  });
  trees.push(tree);
  const { root } = tree;
  const find = (match: (node: Instance) => boolean) => root.findAll(match)[0];
  const row = (agent: string) =>
    find((node) => node.type === "button" && node.props["data-account"] === `${agent}:${agent}`);
  const button = (name: string) => find((node) => node.type === "button" && textOf(node) === name);
  const press = (node: Instance | undefined) =>
    act(async () => (node!.props.onClick as () => void)());
  const pair = () => root.findAll((node) => (node.type as unknown) === ModelPair)[0]?.props;
  return {
    ...{ sent, row, button, press, pair },
    text: () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()),
    closed: () => closed,
    choose: (id: string) =>
      act(async () => (pair()!.onModel as (id: string, row: undefined) => void)(id, undefined)),
    change: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        for (const listener of listeners) listener();
      }),
  };
}

describe("#6619: a program that needs a chosen model", () => {
  it.each(["opencode", "kiro"])(
    "#6619: %s shows its own pick first, and the bot moves on the model shown",
    async (agent) => {
      const at = await sheet(stateOf({ [agent]: ["acme/large", "acme/small"] }, "gpt-x"));
      await at.press(at.row(agent));
      expect(at.sent).toEqual([]);
      expect(at.pair()!.model).toBe("acme/large");
      await at.press(at.button("Move"));
      expect(at.sent).toMatchObject([
        { type: "changeBotAccount", account: `${agent}:${agent}`, model: "acme/large" },
      ]);
      expect(at.closed()).toBe(true);
    },
  );

  it("#6619: the bot's own model is chosen where that program lists it too", async () => {
    const lists = { kiro: ["acme/large", "acme/small"] };
    const at = await sheet(stateOf(lists, "acme/small"));
    await at.press(at.row("kiro"));
    expect(at.pair()!.model).toBe("acme/small");
    const gone = await sheet(stateOf(lists, "acme/gone"));
    await gone.press(gone.row("kiro"));
    expect(gone.pair()!.model).toBe("acme/large");
  });

  it("#6619: a free model still waits for its yes", async () => {
    const at = await sheet(stateOf({ opencode: ["opencode/demo-free", "acme/paid"] }, null));
    await at.press(at.row("opencode"));
    expect(at.text()).toContain(NOTE);
    expect(at.button("Move")!.props.disabled).toBe(true);
    expect(at.button("Enable free models")).toBeDefined();
  });

  it("#6619: a refused move says the engine's sentence alone and leaves the sheet open", async () => {
    const said = "That bot is deleting.";
    const at = await sheet(
      stateOf({ kiro: ["acme/large"] }, null),
      `Error invoking remote method 'clawtrate:command': EngineRefusal: ${said}`,
    );
    await at.press(at.row("kiro"));
    await at.press(at.button("Move"));
    expect(at.text()).toContain(said);
    expect(at.text()).not.toMatch(/remote method|EngineRefusal/);
    expect([at.closed(), at.pair()!.model]).toEqual([false, "acme/large"]);
  });
});

describe("#5968: a program that has listed no model yet", () => {
  it("#5968: the sheet says why the bot stays, in the engine's words, until its models are there", async () => {
    const at = await sheet(stateOf({}, "gpt-x"));
    await at.press(at.row("opencode"));
    const why = noModelYetLine("opencode", "Pip");
    expect(why).toBe(
      "OpenCode needs a model before Pip can switch. Try again once its models have loaded.",
    );
    expect(at.text()).toContain(why);
    expect([at.pair()!.model, at.button("Move")!.props.disabled]).toEqual([null, true]);
    await at.change(stateOf({ opencode: ["acme/large"] }, "gpt-x"));
    expect(at.text()).not.toContain(why);
    expect([at.pair()!.model, at.button("Move")!.props.disabled]).toEqual(["acme/large", false]);
    expect(at.sent).toEqual([]);
  });

  it("#5968: it takes a model the person types, as typed", async () => {
    const at = await sheet(stateOf({}, null));
    await at.press(at.row("kiro"));
    await at.choose("acme/typed");
    expect(at.text()).not.toContain("once its models have loaded");
    await at.press(at.button("Move"));
    expect(at.sent).toMatchObject([
      { model: "acme/typed", reviewed: { model: "acme/typed", unlisted: true } },
    ]);
  });
});

describe("#6619: a program that picks its own model", () => {
  it("#6619: takes the bot in one press, its row naming that model where it is known", async () => {
    const at = await sheet(stateOf({ claude: ["opus", "sonnet"] }, "gpt-x"));
    expect(textOf(at.row("claude")!)).toContain("Model: opus (name)");
    await at.press(at.row("claude"));
    expect(at.sent).toMatchObject([{ account: "claude:claude", model: "default" }]);
    const unknown = await sheet(stateOf({}, "gpt-x"));
    expect(textOf(unknown.row("claude")!)).not.toContain("Model:");
  });
});

describe("#5918: what goes back in the bot's chats", () => {
  it("#5918: is said under each other program and on the page of its model, never for its own", async () => {
    const back = "2 chats have their own model. They go back to Pip's.";
    const at = await sheet(stateOf({ kiro: ["acme/large"] }, "gpt-x", { chats: 2 }));
    expect(at.text().split(back)).toHaveLength(AGENTS.length);
    expect(at.row("codex")!.props["aria-describedby"]).toBeUndefined();
    expect(at.row("claude")!.props["aria-describedby"]).toBe("b-runs-on-back-claude");
    await at.press(at.row("kiro"));
    expect(at.text().split(back)).toHaveLength(2);
    // An engine that leaves the chats alone says none of them.
    const older = await sheet(stateOf({}, "gpt-x"));
    expect(older.text()).not.toContain("go back to");
  });

  it("#5918: names one chat, and an effort where a chat has only that", () => {
    const { chatsGoBack } = RUNS_ON_WORDS;
    expect(chatsGoBack("Pip", { chats: 1 })).toBe(
      "1 chat has its own model. It goes back to Pip's.",
    );
    expect(chatsGoBack("Pip", { chats: 3, effort: true })).toBe(
      "3 chats have their own model or effort. They go back to Pip's.",
    );
  });
});

describe("#6619: what the desktop app puts before a refusal", () => {
  const over = (rest: string) => `Error invoking remote method 'clawtrate:command': ${rest}`;

  it("#6619: goes, and a sentence that begins with a word and a colon stays whole", () => {
    const said = "Codex: sign in again first.";
    for (const before of ["Error: ", "EngineRefusal: ", "NotAvailable: ", "Error [E_GONE]: ", ""])
      expect(refusalWords(over(`${before}${said}`))).toBe(said);
    expect(refusalWords(said)).toBe(said);
    expect(refusalWords("Error: the bot said so.")).toBe("Error: the bot said so.");
  });

  it("#6619: the error keeps its class as its name", () => {
    const plain = plainRefusal(new Error(over("OutcomeUnknownError: No answer came."))) as Error;
    expect([plain.name, plain.message]).toEqual(["OutcomeUnknownError", "No answer came."]);
    const own = new Error("No answer came.");
    expect(plainRefusal(own)).toBe(own);
  });
});
