// A bot moved between subscriptions of the agent it has goes on what the press shows: how hard it
// thinks there, in the Runs on sheet and on a used-up card, and the model where that isn't simply
// the one it has: it has none, a free one nobody said yes to, or one the subscription doesn't list.
// Every name is made up.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BotSettings } from "../src/bots/BotSettings.tsx";
import type { SelectRow } from "../src/bots/parts.tsx";
import { REVIEW_AGAIN } from "../src/bots/reviewed-start.ts";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import { requestBotSettings } from "../src/bots/settings-request.ts";
import { UsedUp } from "../src/bots/UsedUp.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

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

const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const connection = {
  ...{ ...initialState.connection, ...read, status: "connected" as const },
  ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
};
/** A chat with something said in it. */
const CHAT = "agent:otto:plans";
const goesAlong = (name: string) =>
  `Your next message in this chat uses ${name}. The conversation so far goes along.`;
const NOTE = "Free. Its maker may use your chats.";
const FREE = "opencode/demo-free";

type Listed = { id: string; efforts?: string[]; note?: string };
const rows = (listed: Listed[]) =>
  listed.map(({ id, efforts = [], note }, at) => ({
    ...{ id, name: id, isDefault: at === 0, efforts, defaultEffort: null, fast: false },
    ...(note !== undefined && { note, pickNote: note }),
  }));
/** Otto on `agent`'s own subscription, whose agent lists `here`; Codex has another, "Work". */
const accountsWith = (
  bot: { agent: string; model: string | null; effort: string | null },
  here: Listed[],
  work: Listed[] | null = null,
) => {
  const plan = (id: string, agent: string, name: string, models: Listed[] | null) => ({
    ...{ id, agent, name, isDefault: id === agent, limits: null, out: null },
    ...{ models: rows(models ?? []), modelsListed: models !== null, modelsAt: null },
  });
  const shell = {
    ...{ sequence: 1, tasks: [] },
    bots: [
      {
        ...{ id: "otto", name: "Otto", picture: null, subscription: bot.agent, ...bot },
        ...{ createdAt: 1, status: "ready", failure: null },
      },
    ],
    subscriptions: [
      plan(bot.agent, bot.agent, "Default", null),
      ...(bot.agent === "codex" ? [plan("work", "codex", "Work", work)] : []),
    ],
    agents: [{ agent: bot.agent, state: "ready", modelsListed: true, models: rows(here) }],
  } as unknown as Parameters<typeof foldAccounts>[1];
  return foldAccounts({ ...initialState, connection }, shell, read, 9).accounts;
};

type Sent = BridgeCommand & Record<string, unknown>;
async function drawn(
  accounts: ClawtrateState["accounts"],
  child: (state: ClawtrateState) => ReturnType<typeof createElement>,
  refusal?: string,
  answer?: Promise<void>,
) {
  let state = {
    ...{ ...initialState, connection, accounts },
    bots: [{ id: "otto", name: "Otto", permissions: "full" }],
    transcripts: { [CHAT]: { items: [{ id: "1" }], runs: [] } },
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const sent: Sent[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe, send: () => Promise.resolve() },
    invoke: async (command: Sent) => {
      sent.push(command);
      if (command.type === "changeBotAccount" && refusal !== undefined) throw new Error(refusal);
      if (command.type === "changeBotAccount") return answer;
      // What a page reads as it is drawn waits.
      if (command.type !== "useFreeModels") return new Promise(() => {});
      state = { ...state, freeModelChoice: "chosen" };
      for (const listener of listeners) listener();
    },
  } as unknown as ClawtrateBridge;
  const Screen = () => child(useSyncExternalStore(subscribe, () => state));
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
  });
  trees.push(tree);
  const { root } = tree;
  const find = (key: string, value: string) =>
    root.findAll((node) => node.type === "button" && node.props[key] === value)[0]!;
  const button = (name: string) =>
    root.findAll((node) => node.type === "button" && textOf(node) === name)[0]!;
  return {
    ...{ root, find, button },
    press: (node: ReturnType<typeof find>) => act(async () => (node.props.onClick as () => void)()),
    text: () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()),
    moves: () => sent.filter((each) => each.type === "changeBotAccount"),
  };
}

const bindingOf = (accounts: ClawtrateState["accounts"]) =>
  accounts.bindings.find((each) => each.botId === "otto")!;
const sheet = (accounts: ClawtrateState["accounts"], chosen = true, chat?: string) =>
  drawn(accounts, (state) =>
    createElement(RunsOnSheet, {
      ...{ botId: "otto", botName: "Otto", accounts: state.accounts, connection, admin: true },
      ...{ binding: bindingOf(state.accounts), announce: () => {}, onClose: () => {}, chosen },
      chat,
    }),
  );

it("#9328: a move that goes through after its sheet was closed closes no other sheet", async () => {
  const accounts = accountsWith({ agent: "codex", model: "gpt-a", effort: null }, [
    { id: "gpt-a" },
  ]);
  const onClose = vi.fn();
  let arrive = () => {};
  const at = await drawn(
    accounts,
    (state) =>
      createElement(RunsOnSheet, {
        ...{ botId: "otto", botName: "Otto", accounts, connection, admin: true, chosen: true },
        ...{ binding: bindingOf(state.accounts), announce: () => {}, onClose },
      }),
    undefined,
    new Promise((done) => (arrive = done)),
  );
  await at.press(at.find("data-account", "codex:work"));
  expect(at.moves()).toHaveLength(1);
  await act(() => trees.pop()!.unmount());
  await act(async () => arrive());
  expect(onClose).not.toHaveBeenCalled();
});

const usedUp = (accounts: ClawtrateState["accounts"], refusal?: string, chat?: string) =>
  drawn(
    accounts,
    (state) =>
      createElement(UsedUp, {
        ...{ runId: "run-1", botName: "Otto", accounts: state.accounts, connection, retry: null },
        ...{ binding: bindingOf(state.accounts), chat },
        used: {
          account: state.accounts.accounts.find((each) => each.id === "codex:codex")!,
          until: null,
        } as Parameters<typeof UsedUp>[0]["used"],
      }),
    refusal,
  );
type At = Awaited<ReturnType<typeof drawn>>;

const LEVELS = ["low", "medium", "high"];
const MOVES = [
  ["Runs on", sheet, (at: At) => at.find("data-account", "codex:work")],
  ["a used-up card", usedUp, (at: At) => at.find("data-testid", "move-to")],
] as const;

describe.each(MOVES)("#6462: a move from %s", (_name, open, target) => {
  // Kept from a model that took it: Settings shows Medium for it on a model that doesn't (#4240).
  const kept = { agent: "codex", model: "gpt-a", effort: "max" };
  const here = [{ id: "gpt-a", efforts: LEVELS }];

  it.each([
    ["takes it", [...LEVELS, "max"], "Max", "max"],
    ["doesn't", LEVELS, "Medium", "medium"],
  ])("#6462: shows and sends one effort where the target %s", async (_, efforts, word, level) => {
    const at = await open(accountsWith(kept, here, [{ id: "gpt-a", efforts }]));
    const shown = at.root.findAll((node) => node.props["data-testid"] === "move-effort");
    expect(shown.map(textOf)).toEqual([`How hard it thinks: ${word}`]);
    await at.press(target(at));
    expect(at.moves()).toMatchObject([
      { model: "gpt-a", effort: level, reviewed: { model: "gpt-a", effort: level } },
    ]);
  });

  it("#6462: keeps and shows the effort where nothing says which the target takes", async () => {
    const at = await open(accountsWith(kept, []));
    expect(at.text()).toContain("Max");
    await at.press(target(at));
    expect(at.moves()).toMatchObject([{ effort: "max", reviewed: { effort: "max" } }]);
  });
});

it("#6462: a used-up card says why a model dropped after the last look doesn't move", async () => {
  const said = `Codex no longer lists gpt-a. ${REVIEW_AGAIN}`;
  const bot = { agent: "codex", model: "gpt-a", effort: null };
  const at = await usedUp(
    accountsWith(bot, [{ id: "gpt-a" }], [{ id: "gpt-a" }]),
    `Error invoking remote method 'clawtrate:command': Error: ${said}`,
  );
  await at.press(at.find("data-testid", "move-to"));
  expect(at.moves()[0]!.reviewed).not.toHaveProperty("unlisted");
  expect(at.text()).toContain(said);
  expect(at.text()).not.toContain("remote method");
});

describe("#6462: Runs on shows the model where it isn't simply the bot's own", () => {
  const menu = (at: At) =>
    at.root.findAll(
      (node) => typeof node.props.onModel === "function" && node.props.provider !== undefined,
    )[0]!.props;
  const choose = (at: At, id: string) =>
    act(async () => (menu(at).onModel as (id: string, row: undefined) => void)(id, undefined));

  it.each([
    [FREE, "opencode", FREE, NOTE],
    ["studio/standard", "opencode", "studio/standard", null],
    [
      "opencode/new",
      "opencode",
      "opencode/new",
      "OpenCode didn't say what it costs. Its maker may use your chats.",
    ],
    ["codex/gpt-typed", "codex", "gpt-typed", null],
  ] as const)(
    "#6462: Use another model… carries %s through the field to Move",
    async (typed, agent, model, note) => {
      const bot = { agent, model: "missing", effort: null };
      const listed = [{ id: "studio/standard" }, { id: FREE, note: NOTE }];
      const at = await sheet(accountsWith(bot, listed, [{ id: "gpt-b" }]), false);
      const account = agent === "opencode" ? "opencode:opencode" : "codex:work";
      await at.press(at.find("data-account", account));
      const select = at.root.findAllByProps({ testId: "model-select" })[0]!;
      const rows = select.props.rows as SelectRow[];
      await act(() => rows.find((row) => row.label === "Use another model…")!.onSelect());
      const field = at.root.findAllByProps({ "data-testid": "model-id" })[0]!;
      const change = field.props.onChange as (event: { target: { value: string } }) => void;
      await act(() => change({ target: { value: typed } }));
      await at.press(at.button("Use"));
      expect(at.find("data-testid", "model-select").props["aria-label"]).toBe(`Model: ${model}`);
      expect(at.moves()).toEqual([]);
      if (note) {
        expect(at.text()).toContain(note);
        expect(at.button("Move").props.disabled).toBe(true);
        await at.press(at.button("Enable free models"));
      }
      expect(at.button("Move").props.disabled).toBe(false);
      await at.press(at.button("Move"));
      expect(at.moves()).toMatchObject([
        { account, model, reviewed: { model, ...(note && { note }) } },
      ]);
    },
  );

  it("#6462: a bot back from a removed computer with no model gets none by itself: the person chooses, and a free one waits for the yes", async () => {
    const bot = { agent: "opencode", model: null, effort: null };
    const listed = [{ id: FREE, note: NOTE }, { id: "studio/standard" }];
    const at = await sheet(accountsWith(bot, listed), false);
    await at.press(at.find("data-account", "opencode:opencode"));
    expect(at.moves()).toEqual([]);
    expect(menu(at).model).toBeNull();
    expect(at.text()).not.toContain("no longer lists");
    expect(at.button("Move").props.disabled).toBe(true);
    await act(async () =>
      (menu(at).onModel as (id: string, row: unknown) => void)(FREE, {
        ...{ id: FREE, provider: "opencode", name: FREE, available: true, note: NOTE },
        ...{ levels: [], defaultLevel: null },
      }),
    );
    expect(at.text()).toContain(NOTE);
    expect(at.button("Move").props.disabled).toBe(true);
    await at.press(at.button("Enable free models"));
    await at.press(at.button("Move"));
    expect(at.moves()).toMatchObject([{ model: FREE, reviewed: { model: FREE, note: NOTE } }]);
  });

  it("#6462: one that comes back with a free model of its own waits for the yes too, and a paid one moves at once", async () => {
    const listed = [{ id: "studio/standard" }, { id: FREE, note: NOTE }];
    const free = await sheet(
      accountsWith({ agent: "opencode", model: FREE, effort: null }, listed),
      false,
    );
    await free.press(free.find("data-account", "opencode:opencode"));
    expect(free.moves()).toEqual([]);
    expect(free.button("Enable free models")).toBeDefined();
    const paid = await sheet(
      accountsWith({ agent: "opencode", model: "studio/standard", effort: null }, listed),
      false,
    );
    await paid.press(paid.find("data-account", "opencode:opencode"));
    expect(paid.moves()).toMatchObject([{ model: "studio/standard" }]);
  });

  it("#7554: Move to a plan without this model lets you choose one there before moving", async () => {
    const bot = { agent: "codex", model: "gpt-a", effort: null };
    const at = await usedUp(accountsWith(bot, [{ id: "gpt-a" }], [{ id: "gpt-b" }]));
    await at.press(at.find("data-testid", "move-to"));
    expect(at.moves()).toEqual([]);
    expect(at.text()).toContain("Codex no longer lists this model. Choose another model.");
    expect(at.button("Move").props.disabled).toBe(true);
    await choose(at, "gpt-b");
    await at.press(at.button("Move"));
    expect(at.moves()).toMatchObject([
      { account: "codex:work", model: "gpt-b", reviewed: { model: "gpt-b" } },
    ]);
  });

  it("#6462: a model the other subscription doesn't list isn't sent as one typed: another is chosen, or it is typed", async () => {
    const bot = { agent: "codex", model: "gpt-a", effort: null };
    const accounts = accountsWith(bot, [{ id: "gpt-a" }], [{ id: "gpt-b" }]);
    for (const typed of [undefined, "gpt-typed", "gpt-a"]) {
      const at = await sheet(accounts);
      await at.press(at.find("data-account", "codex:work"));
      expect(at.moves()).toEqual([]);
      expect(at.text()).toContain("Codex no longer lists this model. Choose another model.");
      expect(at.button("Move").props.disabled).toBe(true);
      if (typed === undefined) continue;
      await choose(at, typed);
      await at.press(at.button("Move"));
      expect(at.moves()).toMatchObject([
        { account: "codex:work", model: typed, reviewed: { model: typed, unlisted: true } },
      ]);
    }
  });

  it("#6730: beside a chat, the model chosen is what goes once the change is confirmed, and Cancel keeps it chosen", async () => {
    const bot = { agent: "codex", model: "gpt-a", effort: null };
    const at = await sheet(accountsWith(bot, [{ id: "gpt-a" }], [{ id: "gpt-b" }]), true, CHAT);
    await at.press(at.find("data-account", "codex:work"));
    await choose(at, "gpt-typed");
    await at.press(at.button("Move"));
    expect(at.text()).toContain(goesAlong("Codex\u00a0·\u00a0Work"));
    expect(at.moves()).toEqual([]);
    await at.press(at.button("Cancel"));
    expect(menu(at).model).toBe("gpt-typed");
    await at.press(at.button("Move"));
    await at.press(at.button("Change"));
    expect(at.moves()).toMatchObject([
      { account: "codex:work", model: "gpt-typed", reviewed: { model: "gpt-typed" } },
    ]);
  });

  const offer =
    "If you move, your next message in this chat uses Codex\u00a0·\u00a0Work. The conversation so far goes along.";

  it("#7946: a refused move still offers the other plan until the binding changes", async () => {
    const bot = { agent: "codex", model: "gpt-a", effort: null };
    const accounts = accountsWith(bot, [{ id: "gpt-a" }], [{ id: "gpt-a" }]);
    const at = await usedUp(accounts, "Unable to move.", CHAT);
    expect(at.text()).toContain(offer);
    expect(at.moves()).toEqual([]);
    await at.press(at.find("data-testid", "move-to"));
    expect(at.text()).toContain("Unable to move.");
    expect(at.text()).toContain("Codex is used up for now.");
    expect(at.text()).toContain(offer);
    const moved = await usedUp(
      {
        ...accounts,
        bindings: [{ ...bindingOf(accounts), account: "codex:work" }],
      },
      undefined,
      CHAT,
    );
    expect(moved.text()).toContain("Otto now runs on Codex\u00a0·\u00a0Work.");
    expect(moved.text()).not.toContain("If you move");
  });

  it("#6730: a used-up card's Move says first what the chat's next message uses, and only where something was said", async () => {
    const bot = { agent: "codex", model: "gpt-a", effort: null };
    const accounts = accountsWith(bot, [{ id: "gpt-a" }], [{ id: "gpt-a" }]);
    const at = await usedUp(accounts, undefined, CHAT);
    expect(at.text()).toContain(offer);
    await at.press(at.find("data-testid", "move-to"));
    expect(at.moves()).toMatchObject([{ account: "codex:work", model: "gpt-a" }]);
    expect((await usedUp(accounts, undefined, "agent:otto:empty")).text()).not.toContain(
      "goes along",
    );
    expect((await usedUp(accounts)).text()).not.toContain("goes along");
  });
});

// Neither subscription lists the bot's model: it was typed, or it was listed once and is gone. The
// record doesn't say which, so the app asks, and nothing moves until the person has said.
describe("#6768: moving a bot whose model no list has", () => {
  const TYPED = "vendor/gpt-typed-2026-12-01";
  const ASKS =
    "Codex doesn't list this model. Keep it if you typed its id yourself, or choose another.";
  const typed = { agent: "codex", model: TYPED, effort: "high" };
  const LISTS = [{ id: "gpt-b", efforts: LEVELS }];
  const onTyped = (work: Listed[] = LISTS) => accountsWith(typed, LISTS, work);

  /** Settings' own Change account page, with Work chosen there. */
  const changeAccount = async (accounts: ClawtrateState["accounts"]) => {
    const at = await drawn({ ...accounts, status: "ready" }, (state) =>
      createElement(BotSettings, {
        ...{ bot: { ...state.bots[0]!, emoji: null, avatarUrl: null, theme: null } as Bot },
        ...{ accounts: state.accounts, bots: state.bots, tasks: [] },
        ...{ transcripts: {}, connection, visible: true, announce: () => {} },
      }),
    );
    await act(() => requestBotSettings("otto", "account"));
    await at.press(at.find("data-bs", "change"));
    const list = at.root.findAll((node) => typeof node.props.onChoose === "function");
    await act(async () => (list[0]!.props.onChoose as (id: string) => void)("codex:work"));
    return at;
  };
  const card = async (accounts: ClawtrateState["accounts"]) => {
    const at = await usedUp(accounts);
    await at.press(at.find("data-testid", "move-to"));
    return at;
  };
  const runsOn = async (accounts: ClawtrateState["accounts"]) => {
    const at = await sheet(accounts);
    await at.press(at.find("data-account", "codex:work"));
    return at;
  };
  const WAYS = [
    ["a used-up card", card, "Move", "Back"],
    ["Runs on", runsOn, "Move", "Back"],
    ["Change account", changeAccount, "Save", "Cancel"],
  ] as const;

  describe.each(WAYS)("#6768: from %s", (_name, open, go, leave) => {
    it("#6768: nothing is sent until the person keeps the model, then its whole id and effort go as typed", async () => {
      const at = await open(onTyped());
      expect(at.text()).toContain(ASKS);
      expect(at.moves()).toEqual([]);
      expect(at.button(go).props.disabled).toBe(true);
      await at.press(at.button("Keep this model"));
      expect(at.text()).not.toContain(ASKS);
      expect(at.text()).toContain("High");
      expect(at.moves()).toEqual([]);
      await at.press(at.button(go));
      expect(at.moves()).toMatchObject([
        {
          ...{ account: "codex:work", model: TYPED, effort: "high" },
          reviewed: { subscription: "work", model: TYPED, effort: "high", unlisted: true },
        },
      ]);
    });

    it(`#6768: ${leave} sends nothing, also once the model was kept`, async () => {
      const at = await open(onTyped());
      await at.press(at.button("Keep this model"));
      await at.press(at.button(leave));
      expect(at.moves()).toEqual([]);
      expect(at.text()).not.toContain("Keep this model");
    });

    it("#6768: one the other subscription lists moves with no question", async () => {
      const at = await open(onTyped([{ id: TYPED, efforts: LEVELS }]));
      expect(at.text()).not.toContain("Keep this model");
      if (go === "Save") await at.press(at.button(go));
      expect(at.moves()).toMatchObject([{ model: TYPED, effort: "high" }]);
      expect(at.moves()[0]!.reviewed).not.toHaveProperty("unlisted");
    });
  });

  it.each(WAYS.slice(1))(
    "#6768: from %s, a model the bot's own subscription lists is never offered as one typed",
    async (_name, open, go) => {
      const listed = { agent: "codex", model: "gpt-a", effort: "high" };
      const at = await open(accountsWith(listed, [{ id: "gpt-a", efforts: LEVELS }], LISTS));
      expect(at.text()).toContain("Codex no longer lists this model. Choose another model.");
      expect(at.text()).not.toContain("Keep this model");
      expect(at.button(go).props.disabled).toBe(true);
      expect(at.moves()).toEqual([]);
    },
  );

  it("#6768: a model typed on Change account for another agent goes as typed", async () => {
    const accounts = accountsWith(typed, LISTS, LISTS);
    const claude = { ...accounts.accounts[0]!, id: "claude:claude", provider: "claude" };
    const row = { ...accounts.models[0]!, provider: "claude", id: "opus", name: "opus" };
    const at = await changeAccount({
      ...accounts,
      accounts: [...accounts.accounts, { ...claude, models: [row] }],
      models: [...accounts.models, row],
    });
    const list = at.root.findAll((node) => typeof node.props.onChoose === "function");
    await act(async () => (list[0]!.props.onChoose as (id: string) => void)("claude:claude"));
    await act(async () => {
      const [pair] = at.root.findAll((node) => typeof node.props.onModel === "function");
      (pair!.props.onModel as (id: string, row: undefined) => void)("claude-typed", undefined);
    });
    await at.press(at.button("Save"));
    expect(at.moves()).toMatchObject([
      { account: "claude:claude", reviewed: { model: "claude-typed", unlisted: true } },
    ]);
  });
});
