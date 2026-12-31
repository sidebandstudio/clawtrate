// A bot starts on the OpenCode model its screen shows. Saying yes to the free models makes the engine
// read OpenCode again, and its pick can change with that: first setup keeps the model shown, and a
// bot moved to OpenCode chooses its model where the engine would refuse the move.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { firstDraft } from "../src/bots/first-request.ts";
import { remember } from "../src/bots/memory.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { REVIEW_AGAIN } from "../src/bots/reviewed-start.ts";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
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
  remember(firstDraft("gw"), null);
  vi.unstubAllGlobals();
});

const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const connection = {
  ...{ ...initialState.connection, ...read, status: "connected" as const },
  ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
};
const NOTE = "Free. Its maker may use your chats.";
const FREE = "opencode/demo-free";
const PAID = "studio/standard";
const NAMES: Record<string, string> = { [FREE]: "Demo Free", [PAID]: "Studio Standard" };

/** The accounts as the engine tells them, with OpenCode listing `listed` and picking the first. */
const accountsWith = (listed: string[], agents = ["codex", "opencode"]) => {
  const plan = (id: string) => ({
    ...{ id, agent: id, name: "Default", isDefault: true, limits: null, out: null, models: [] },
    ...{ modelsListed: false, modelsAt: null },
  });
  const model = (id: string, at: number) => ({
    ...{ id, name: NAMES[id] ?? id, isDefault: at === 0, efforts: [], defaultEffort: null },
    ...{ fast: false, ...(id === FREE && { note: NOTE, pickNote: NOTE }) },
  });
  const shell = {
    ...{ sequence: 1, tasks: [] },
    bots: [
      {
        ...{ id: "otto", name: "Otto", picture: null, agent: "codex", model: null, effort: null },
        ...{ subscription: "codex", createdAt: 1, status: "ready", failure: null },
      },
    ],
    subscriptions: agents.map(plan),
    agents: agents.map((agent) => ({
      ...{ agent, state: "ready", modelsListed: true },
      models: (agent === "opencode" ? listed : ["gpt-a"]).map(model),
    })),
  } as unknown as Parameters<typeof foldAccounts>[1];
  return foldAccounts({ ...initialState, connection }, shell, read, 9).accounts;
};

type Sent = BridgeCommand & Record<string, unknown>;
/** `child` over a state that `change` sets; `yes` is what a yes to the free models changes in it. */
async function drawn(
  start: Partial<ClawtrateState>,
  child: (state: ClawtrateState) => ReturnType<typeof createElement>,
  yes: Partial<ClawtrateState> = {},
) {
  let state = {
    ...{ ...initialState, connection },
    engineAgents: ["codex", "opencode"].map((agent) => ({
      agent,
      state: "ready",
      canAskFirst: true,
    })),
    ...start,
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const change = (more: Partial<ClawtrateState>) => {
    state = { ...state, ...more };
    for (const listener of listeners) listener();
  };
  const sent: Sent[] = [];
  let refusal: string | undefined;
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe, send: () => Promise.resolve() },
    invoke: (command: Sent) => {
      sent.push(command);
      // Answered, so no Create is held for the next check.
      if (command.type === "createBot")
        return refusal === undefined
          ? Promise.resolve({ botId: "made", createdAt: 1 })
          : Promise.reject(new Error(refusal));
      if (command.type === "refreshAccounts") return Promise.resolve();
      if (command.type === "changeBotAccount" && refusal !== undefined)
        return Promise.reject(new Error(refusal));
      if (command.type !== "useFreeModels") return new Promise(() => {});
      change({ freeModelChoice: "chosen", ...yes });
      return Promise.resolve();
    },
  } as unknown as ClawtrateBridge;
  const Screen = () => child(useSyncExternalStore(subscribe, () => state));
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
  });
  trees.push(tree);
  const { root } = tree;
  const button = (name: string) =>
    root.findAll((node) => node.type === "button" && textOf(node) === name)[0];
  const press = (node: Instance | undefined) =>
    act(async () => (node!.props.onClick as () => void)());
  return {
    ...{ root, sent, button, press },
    change: (more: Partial<ClawtrateState>) => act(async () => change(more)),
    /** From here on, the engine answers a Create and a move with these words. */
    refuse: (words: string) => void (refusal = words),
    text: () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()),
    of: (type: string) => sent.filter((each) => each.type === type),
  };
}

describe("#6461: the first bot after a yes to the free models", () => {
  const first = (listed: string[], yes: string[]) =>
    drawn(
      { accounts: accountsWith(listed, ["opencode"]) },
      (state) =>
        createElement(NewBot, {
          ...{ state, first: true, canSetUp: true, onClose: () => {}, onCreated: () => {} },
        } as unknown as Parameters<typeof NewBot>[0]),
      { accounts: accountsWith(yes, ["opencode"]) },
    );
  type At = Awaited<ReturnType<typeof first>>;
  const pair = ({ root }: At) =>
    root.findAll((each) => (each.type as unknown) === ModelPair)[0]!.props;
  /** Chooses `id` in the model menu, as nothing is chosen while OpenCode's own pick is free. */
  const choose = (at: At, id: string) =>
    act(async () => (pair(at).onModel as (id: string, row: undefined) => void)(id, undefined));
  const create = ({ root }: At) =>
    root.findAll((node) => node.type === "button" && node.props["data-testid"] === "create")[0]!;

  it("#6461: starts on the model shown when OpenCode's pick changes with the yes", async () => {
    const at = await first([FREE, PAID], [PAID, FREE]);
    expect([pair(at).model, create(at).props.disabled]).toEqual([null, true]);
    await choose(at, FREE);
    expect(at.text()).toContain(NOTE);
    expect(create(at).props.disabled).toBe(true);
    await at.press(at.button("Enable free models"));
    expect(pair(at).model).toBe(FREE);
    expect(at.of("createBot")).toEqual([]);
    await at.press(create(at));
    expect(at.of("createBot")).toMatchObject([{ model: FREE }]);
  });

  it("#6461: goes to OpenCode's new pick only once the person chooses it", async () => {
    const at = await first([FREE, PAID], [PAID, FREE]);
    await choose(at, FREE);
    await at.press(at.button("Enable free models"));
    await choose(at, PAID);
    await at.press(create(at));
    expect(at.of("createBot")).toMatchObject([{ model: PAID }]);
  });

  it("#6461: asks again when OpenCode no longer lists the model shown", async () => {
    const at = await first([FREE, PAID], [PAID]);
    await choose(at, FREE);
    await at.press(at.button("Enable free models"));
    expect(at.text()).toContain("OpenCode no longer lists that model at that cost.");
    expect(create(at).props.disabled).toBe(true);
    await at.press(create(at));
    expect(at.of("createBot")).toEqual([]);
    await choose(at, PAID);
    await at.press(create(at));
    expect(at.of("createBot")).toMatchObject([{ model: PAID }]);
  });
});

describe("#6462: first setup's choice stays one", () => {
  /** First setup, OpenCode the one agent signed in as it opens; `engine` keeps what was typed. */
  const first = (accounts: ClawtrateState["accounts"]) =>
    drawn({ accounts, freeModelChoice: "chosen" }, (state) =>
      createElement(NewBot, {
        ...{ state, first: true, canSetUp: true, onClose: () => {}, onCreated: () => {} },
      } as unknown as Parameters<typeof NewBot>[0]),
    );
  type At = Awaited<ReturnType<typeof first>>;
  const pair = ({ root }: At) =>
    root.findAll((each) => (each.type as unknown) === ModelPair)[0]?.props;
  const choose = (at: At, id: string) =>
    act(async () => (pair(at)!.onModel as (id: string, row: undefined) => void)(id, undefined));
  const create = ({ root }: At) =>
    root.findAll((node) => node.type === "button" && node.props["data-testid"] === "create")[0]!;

  it("#6462: Codex signing in later doesn't take the bot from the model and plan chosen, also once the form is opened again", async () => {
    const at = await first(accountsWith([FREE, PAID], ["opencode"]));
    await choose(at, FREE);
    // Codex is where first setup starts by itself, and OpenCode's own pick is another by now.
    const both = accountsWith([PAID, FREE], ["codex", "opencode"]);
    await at.change({ accounts: both });
    expect(pair(at)?.model).toBe(FREE);
    const again = await first(both);
    expect(pair(again)?.model).toBe(FREE);
    await again.press(create(again));
    expect(again.of("createBot")).toMatchObject([
      {
        ...{ account: "opencode:opencode", provider: "opencode", model: FREE },
        reviewed: { subscription: "opencode", model: FREE, note: NOTE, permissions: "full" },
      },
    ]);
  });

  it("#6462: a Create refused for what changed says it, and Look again leaves the person to choose", async () => {
    const at = await first(accountsWith([PAID, FREE], ["opencode"]));
    const said = `OpenCode no longer lists ${PAID}. ${REVIEW_AGAIN}`;
    at.refuse(said);
    await at.press(create(at));
    expect(at.text()).toContain(said);
    expect(at.text()).not.toContain("couldn’t confirm");
    await at.change({ accounts: accountsWith([FREE], ["opencode"]) });
    await at.press(at.button("Look again"));
    expect(at.text()).not.toContain(said);
    expect([pair(at)?.model, create(at).props.disabled]).toEqual([null, true]);
    expect(at.of("createBot")).toHaveLength(1);
  });
});

describe("#6461: a bot moved to OpenCode, whose pick is a free model", () => {
  const sheet = (more: Partial<ClawtrateState> = {}, listed = [FREE, PAID], yes = [PAID, FREE]) =>
    drawn(
      {
        accounts: accountsWith(listed),
        bots: [{ id: "otto", name: "Otto", permissions: "full" }] as ClawtrateState["bots"],
        ...more,
      },
      ({ accounts, connection }) =>
        createElement(RunsOnSheet, {
          ...{ botId: "otto", botName: "Otto", accounts, connection, admin: true },
          binding: accounts.bindings.find((each) => each.botId === "otto")!,
          ...{ announce: () => {}, onClose: () => {} },
        }),
      { accounts: accountsWith(yes) },
    );
  type At = Awaited<ReturnType<typeof sheet>>;
  const open = (at: At) =>
    at.press(
      at.root.findAll(
        (node) => node.type === "button" && node.props["data-account"] === "opencode:opencode",
      )[0],
    );
  /** Chooses `id` in the model menu. */
  const choose = (at: At, id: string) => {
    const menu = at.root.findAll(
      (node) => Array.isArray(node.props.choices) && node.props.onChoose !== undefined,
    )[0]!;
    return act(async () => (menu.props.onChoose as (id: string) => void)(id));
  };

  it("#6461: moves on the free model shown once an Owner says yes, whatever OpenCode picks by then", async () => {
    const at = await sheet();
    await open(at);
    expect(at.sent).toEqual([]);
    expect(at.text()).toContain(NOTE);
    expect(at.button("Move")!.props.disabled).toBe(true);
    await at.press(at.button("Enable free models"));
    expect(at.of("changeBotAccount")).toEqual([]);
    await at.press(at.button("Move"));
    expect(at.of("changeBotAccount")).toMatchObject([
      { account: "opencode:opencode", provider: "opencode", model: FREE },
    ]);
  });

  it("#6461: moves on another model without a yes, for an Owner or a Manager", async () => {
    for (const told of [{}, { cantRunComputer: true as const, ownersAlone: true as const }]) {
      const at = await sheet({ connection: { ...connection, ...told } });
      await open(at);
      expect(at.button("Enable free models") === undefined).toBe("cantRunComputer" in told);
      await choose(at, PAID);
      expect(at.button("Enable free models")).toBeUndefined();
      await at.press(at.button("Move"));
      expect(at.of("useFreeModels")).toEqual([]);
      expect(at.of("changeBotAccount")).toMatchObject([{ provider: "opencode", model: PAID }]);
    }
  });

  it("#6461: a second Owner can say yes, and Back changes nothing", async () => {
    const at = await sheet({ connection: { ...connection, ownersAlone: true } });
    await open(at);
    expect(at.button("Enable free models")).toBeDefined();
    await at.press(at.button("Back"));
    expect(at.sent).toEqual([]);
    expect(at.button("Move")).toBeUndefined();
  });

  it("#6461: waits for another choice when the model shown goes from OpenCode's list", async () => {
    const at = await sheet({}, [FREE, PAID], [PAID]);
    await open(at);
    await at.press(at.button("Enable free models"));
    expect(at.text()).toContain("no longer lists this model");
    expect(at.button("Move")!.props.disabled).toBe(true);
    await choose(at, PAID);
    await at.press(at.button("Move"));
    expect(at.of("changeBotAccount")).toMatchObject([{ model: PAID }]);
  });

  /** What a move carries as one choice, with `more` in place of the free model's. */
  const choiceOf = (more: object) => ({
    ...{ engine: "gw", agent: "opencode", subscription: "opencode", model: FREE, note: NOTE },
    ...{ effort: null, permissions: "full", ...more },
  });

  it("#6462: shows the model and its cost before it moves, also where the yes was given or it is paid", async () => {
    for (const [listed, reviewed] of [
      [[FREE, PAID], choiceOf({})],
      [[PAID, FREE], (({ note: _, ...rest }) => ({ ...rest, model: PAID }))(choiceOf({}))],
    ] as const) {
      const at = await sheet({ freeModelChoice: "chosen" }, [...listed]);
      await open(at);
      expect(at.sent).toEqual([]);
      expect(at.text()).toContain(NAMES[listed[0]]);
      expect(at.text().includes(NOTE)).toBe(listed[0] === FREE);
      expect(at.button("Enable free models")).toBeUndefined();
      await at.press(at.button("Move"));
      const [sent] = at.of("changeBotAccount");
      expect(sent).toMatchObject({ model: listed[0] });
      expect(sent!.reviewed).toEqual(reviewed);
    }
  });

  it("#6462: the model shown stays when OpenCode picks another, and waits once its cost changes", async () => {
    const at = await sheet({ freeModelChoice: "chosen" }, [PAID, FREE]);
    await open(at);
    await at.change({ accounts: accountsWith([FREE, PAID]) });
    expect(at.button("Move")!.props.disabled).toBe(false);
    const { accounts } = { accounts: accountsWith([FREE, PAID]) };
    const models = accounts.models.map((each) =>
      each.id === PAID ? { ...each, note: NOTE } : each,
    );
    await at.change({ accounts: { ...accounts, models } });
    expect(at.text()).toContain("OpenCode changed what this model costs.");
    expect(at.button("Move")!.props.disabled).toBe(true);
    expect(at.sent).toEqual([]);
  });

  it("#6462: what changed is said in the engine's words, and Look again starts over from what is there", async () => {
    const said = `OpenCode no longer lists ${PAID}. ${REVIEW_AGAIN}`;
    const at = await sheet({ freeModelChoice: "chosen" }, [PAID, FREE]);
    at.refuse(`Error invoking remote method 'clawtrate:command': Error: ${said}`);
    await open(at);
    await at.press(at.button("Move"));
    expect(at.text()).toContain(said);
    expect(at.text()).not.toContain("remote method");
    await at.press(at.button("Look again"));
    expect(at.of("refreshAccounts")).toEqual([{ type: "refreshAccounts", fresh: true }]);
    expect(at.text()).not.toContain(said);
    expect(at.button("Move")).toBeUndefined();
  });
});
