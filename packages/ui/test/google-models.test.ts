// Only bots on some models can use a Google account. In each list of models or subscriptions of a
// bot that is held to them, a choice it can't have is greyed out, does nothing when pressed and says
// why; for every other bot the lists are as they were. The engine says both, the app only shows it.
import {
  initialState,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineLine,
  type GoogleAccount,
  type Task,
  type WorkMachine,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BotSettings } from "../src/bots/BotSettings.tsx";
import { RunsOnSheet } from "../src/bots/RunsOnSubscription.tsx";
import { RunsOnLine } from "../src/bots/SettingLine.tsx";
import { WhereItWorks } from "../src/bots/WorksOn.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { AbilityRows, AccessEnd, ModelLine } from "../src/connections/AccountPage.tsx";
import { BotPage } from "../src/connections/BotPage.tsx";
import { TaskModel } from "../src/TaskModel.tsx";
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

const WHY =
  "Turn off Otto's Google access first. This model's maker may use chats to improve its AI.";
const KIRO = "Turn off Otto's Google access first. Kiro may use chats to improve its AI.";
const CANT =
  "Otto can't use your Google account on this model. Its maker may use chats to improve its AI.";
const OTTO = {
  ...{ id: "otto", name: "Otto", emoji: null, avatarUrl: null, theme: null, model: null },
  ...{ isDefault: false, permissions: "full" },
} as Bot;
const HELD: Bot = { ...OTTO, google: { choice: WHY, agents: { kiro: KIRO } } };

const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const connection = {
  ...{ ...initialState.connection, ...read, status: "connected" as const },
  ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
};
const model = (id: string, name: string, more: object = {}) => ({
  ...{ id, name, isDefault: false, efforts: [], defaultEffort: null, fast: false },
  ...more,
});
const plan = (id: string, more: object = {}) => ({
  ...{ id, agent: id, name: "Default", isDefault: true, limits: null, out: null, models: [] },
  ...{ modelsListed: false, modelsAt: null, ...more },
});
const program = (agent: string, models: object[]) => ({
  ...{ agent, state: "ready", modelsListed: true, models },
});
/** Otto on OpenCode, whose first model it can't have; and Kiro, with none it can. */
const SHELL = {
  ...{ sequence: 1, tasks: [] },
  bots: [
    {
      ...{ id: "otto", name: "Otto", picture: null, agent: "opencode", model: "opencode/paid" },
      ...{ subscription: "opencode", modelSubscription: "opencode", effort: null, createdAt: 1 },
      ...{ status: "ready", failure: null },
    },
  ],
  subscriptions: [plan("codex"), plan("opencode"), plan("kiro", { noGoogle: true })],
  agents: [
    program("codex", [model("gpt-a", "GPT A", { isDefault: true })]),
    program("opencode", [
      model("opencode/free", "Free One", { noGoogle: true, note: "Free." }),
      model("opencode/paid", "Paid"),
    ]),
    program("kiro", [model("k-1", "K One", { noGoogle: true })]),
  ],
} as unknown as Parameters<typeof foldAccounts>[1];
const { accounts } = foldAccounts({ ...initialState, connection }, SHELL, read, 9);
const binding = accounts.bindings.find((each) => each.botId === "otto")!;

/**
 * `child` drawn over the engine's state with `bot` in it, and each command it sends. Kiro decides by
 * itself when it asks, so a bot that asks first is asked about before it goes there. `refuses`: what
 * the engine answers each change of what the bot runs on.
 */
async function mounted(
  bot: Bot,
  child: ReactElement,
  workMachines: WorkMachine[] = [],
  refuses?: string,
) {
  const canAskFirst = ({ agent }: { agent: string }) => agent !== "kiro";
  let state = {
    ...{ ...initialState, connection, accounts, bots: [bot], workMachines },
    engineAgents: SHELL.agents!.map((each) => ({ ...each, canAskFirst: canAskFirst(each) })),
    discovery: { ...initialState.discovery, tasksRead: read },
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const sent: { type: string }[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: (command: { type: string }) => {
      sent.push(command);
      if (refuses !== undefined && command.type !== "listTaskModels")
        return Promise.reject(new Error(refuses));
      return command.type === "listTaskModels"
        ? Promise.resolve({
            status: "ready",
            models: accounts.models.filter((each) => each.provider === "opencode"),
          })
        : new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: child }));
  });
  trees.push(tree);
  const drawn = () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON());
  /** The bot as the engine says it is since. */
  const becomes = (now: Bot) =>
    act(async () => {
      state = { ...state, bots: [now] };
      for (const listener of listeners) listener();
    });
  return { root: tree.root, sent, drawn, becomes };
}

/** The question before a bot that asks first goes to Kiro, by its button; undefined with none. */
const goOn = (root: Instance) =>
  root.findAll((node) => node.type === "button" && textOf(node).startsWith("Change to"))[0];

type Choice = { value: string; label: string; disabled?: boolean; note?: string };
/** The rows of the menu the select `testId` opens. */
const choicesOf = (root: Instance, testId: string) =>
  root.findAll((node) => node.props.testId === testId && node.props.choices !== undefined)[0]!
    .props as unknown as { choices: Choice[]; rows: (Choice & { label: string })[] };

const settings = (bot: Bot) =>
  createElement(BotSettings, {
    ...{ bot, accounts, bots: [bot], tasks: [], transcripts: {}, connection },
    ...{ visible: true, announce: () => {} },
  });

describe("a bot's own model", () => {
  const rows = async (bot: Bot) => {
    const { root } = await mounted(bot, settings(bot));
    const menu = root.findAll(
      (node) =>
        Array.isArray(node.props.choices) &&
        (node.props.choices as Choice[]).some((each) => each.value === "opencode/free"),
    )[0]!;
    return (menu.props.choices as Choice[]).map(({ value, disabled, note }) => ({
      ...{ value, disabled, note },
    }));
  };

  it("#5570: in a held bot's settings one it can't have is greyed out and says why", async () => {
    expect(await rows(HELD)).toEqual([
      { value: "opencode/free", disabled: true, note: WHY },
      { value: "opencode/paid", disabled: false, note: undefined },
    ]);
  });

  it("#5570: for every other bot its settings' menu is as it was", async () => {
    expect(await rows(OTTO)).toEqual([
      { value: "opencode/free", disabled: false, note: "Free." },
      { value: "opencode/paid", disabled: false, note: undefined },
    ]);
  });
});

describe("a chat's own model", () => {
  const menu = async (bot: Bot, inherited = "opencode/opencode/paid") => {
    const task = {
      ...{ key: "t1", botId: "otto", sessionId: "t1", title: "Notes", inheritedModel: inherited },
      modelOverride: "opencode/opencode/paid",
    } as Task;
    const details = createElement(TaskModel, {
      ...{ bot, task, transcript: undefined, connection },
      ...{ interactive: true, visible: true, announce: () => {} },
    });
    return choicesOf((await mounted(bot, details)).root, "task-model-select");
  };

  it("#5570: in a held bot's chat one it can't have is greyed out and says why, the bot's own among them", async () => {
    const { choices, rows } = await menu(HELD, "opencode/opencode/free");
    expect(choices.find((each) => each.value === "opencode/free")).toMatchObject({
      ...{ disabled: true, note: WHY },
    });
    expect(choices.find((each) => each.value === "opencode/paid")!.disabled).toBeUndefined();
    expect(rows[0]).toMatchObject({ label: "Use Otto's own", disabled: true, note: WHY });
    expect((await menu(HELD)).rows[0]!.disabled).toBeUndefined();
  });

  it("#5570: for every other bot the chat's menu is as it was", async () => {
    const { choices, rows } = await menu(OTTO, "opencode/opencode/free");
    expect(choices.find((each) => each.value === "opencode/free")).toMatchObject({ note: "Free." });
    expect([...choices, ...rows].some((each) => each.disabled)).toBe(false);
  });
});

describe("Runs on", () => {
  const sheet = (bot: Bot) =>
    mounted(
      bot,
      createElement(RunsOnSheet, {
        ...{ botId: "otto", botName: "Otto", binding, accounts, connection, admin: true },
        ...{ announce: () => {}, onClose: () => {} },
      }),
    );
  const row = (root: Instance, account: string) =>
    root.findAll(
      (node) => node.type === "button" && node.props["data-account"] === `${account}:${account}`,
    )[0]!;
  const press = (node: Instance) =>
    act(async () => (node.props.onClick as (() => void) | undefined)?.());

  it("#5918: the same program has no history warning and a program that needs a choice promises no default", async () => {
    // Back from another computer on a model this bot cannot use here.
    const bot = { ...HELD, taskChoices: { total: 1, effortOnly: 1, mark: "abcd1234abcd1234" } };
    const { drawn, sent, root } = await mounted(
      bot,
      createElement(RunsOnSheet, {
        botId: "otto",
        botName: "Otto",
        accounts,
        connection,
        admin: true,
        chosen: false,
        binding: { ...binding, model: "opencode/free" },
        announce: () => {},
        onClose: () => {},
      }),
    );
    expect(drawn()).not.toContain("OpenCode then reads");
    expect(drawn()).toContain("Kiro then reads");
    expect(drawn()).not.toContain("Kiro · Uses its default model");
    expect(drawn()).toContain(KIRO);
    await press(row(root, "opencode"));
    expect(sent).toMatchObject([{ type: "changeBotAccount", provider: "opencode" }]);
    expect(sent[0]).not.toHaveProperty("model", "opencode/free");
    expect(sent[0]).not.toHaveProperty("runsOnWas.taskChoices");
  });

  it("#5918: a chat edit at the same count closes a stale Ask before changes question", async () => {
    const taskChoices = { total: 1, effortOnly: 0, mark: "abcd1234abcd1234" };
    const bot = { ...OTTO, permissions: "ask" as const, taskChoices };
    const { root, sent, becomes, drawn } = await sheet(bot);
    await press(row(root, "kiro"));
    expect(goOn(root)).toBeDefined();
    // A shell refresh while this bot is working leaves the same choices on the question.
    await becomes({ ...bot, usedAt: 10, taskChoices: { ...taskChoices } });
    expect(goOn(root)).toBeDefined();
    expect(sent).toEqual([]);
    await becomes({ ...bot, taskChoices: { ...taskChoices, mark: "abcd1234abcd1235" } });
    expect(goOn(root)).toBeUndefined();
    expect(sent).toEqual([]);
    expect(drawn()).toContain("This changed while you were choosing. Choose again.");
    await press(row(root, "kiro"));
    await press(goOn(root)!);
    expect(sent).toMatchObject([
      {
        type: "changeBotAccount",
        withoutAsking: "kiro",
        runsOnWas: {
          provider: "opencode",
          account: "opencode:opencode",
          taskChoices: { mark: "abcd1234abcd1235" },
        },
      },
    ]);
  });

  it("#5570: a subscription none of whose models a held bot can have is greyed out, says why and moves nothing", async () => {
    const { root, sent } = await sheet(HELD);
    const kiro = row(root, "kiro");
    expect(kiro.props["aria-disabled"]).toBe(true);
    expect(textOf(kiro)).toContain(KIRO);
    await press(kiro);
    expect(sent).toEqual([]);
    const codex = row(root, "codex");
    expect(codex.props["aria-disabled"]).toBeUndefined();
    expect(textOf(codex)).not.toMatch(/Google|improve/);
    // The one it is on is never greyed.
    expect(row(root, "opencode").props["aria-disabled"]).toBeUndefined();
    await press(codex);
    expect(sent.map((each) => each.type)).toEqual(["changeBotAccount"]);
  });

  it("#5570: one a held bot can't have looks closed, and asks nothing first of a bot that asks before changes", async () => {
    const asks = { permissions: "ask" as const };
    const { root, sent } = await sheet({ ...HELD, ...asks });
    expect(row(root, "kiro").props["data-held"]).toBe("");
    expect(row(root, "codex").props["data-held"]).toBeUndefined();
    await press(row(root, "kiro"));
    expect(goOn(root)).toBeUndefined();
    expect(sent).toEqual([]);
    // One that isn't held is asked about, and its yes goes with the change.
    const free = await sheet({ ...OTTO, ...asks });
    await press(row(free.root, "kiro"));
    await press(goOn(free.root)!);
    expect(free.sent).toEqual([expect.objectContaining({ withoutAsking: "kiro" })]);
  });

  it("#5570: a bot held while the question stands is not changed, and the question goes", async () => {
    const asks = { permissions: "ask" as const };
    const { root, sent, becomes } = await sheet({ ...OTTO, ...asks });
    await press(row(root, "kiro"));
    expect(goOn(root)).toBeDefined();
    await becomes({ ...HELD, ...asks });
    await press(goOn(root)!);
    expect(goOn(root)).toBeUndefined();
    expect(sent).toEqual([]);
    expect(textOf(row(root, "kiro"))).toContain(KIRO);
  });

  it("#5570: Undo back to an agent a held bot can't have asks nothing first, and says why it wasn't undone", async () => {
    const line = {
      ...{ kind: "runs-on-changed", changeId: "c1", botId: "otto", bot: "Otto", undone: false },
      from: { agent: "kiro", subscription: "kiro", model: "k-1", effort: null },
      to: { agent: "opencode", subscription: "opencode", model: "opencode/paid", effort: null },
    } as unknown as Extract<EngineLine, { kind: "runs-on-changed" }>;
    const undo = (bot: Bot) =>
      mounted(
        bot,
        createElement(RunsOnLine, { line, bot: { id: "otto", name: "Otto" } }),
        [],
        KIRO,
      );
    const pressed = async (bot: Bot) => {
      const at = await undo(bot);
      await press(at.root.findAll((node) => node.type === "button")[0]!);
      return at;
    };
    const held = await pressed({ ...HELD, permissions: "ask" });
    expect(goOn(held.root)).toBeUndefined();
    expect(held.sent.map((each) => each.type)).toEqual(["undoRunsOn"]);
    expect(held.drawn()).toContain(KIRO);
    const free = await pressed({ ...OTTO, permissions: "ask" });
    expect(goOn(free.root)).toBeDefined();
    expect(free.sent).toEqual([]);
  });

  it("#5570: for every other bot each subscription can be pressed, with not a word more", async () => {
    const { root, sent } = await sheet(OTTO);
    for (const each of ["kiro", "codex", "opencode"]) {
      expect(row(root, each).props["aria-disabled"]).toBeUndefined();
      expect(textOf(row(root, each))).not.toMatch(/Google|improve/);
    }
    await press(row(root, "kiro"));
    expect(sent.map((each) => each.type)).toEqual(["changeBotAccount"]);
  });
});

describe("where it works", () => {
  const GARDEN: WorkMachine = {
    ...{ id: "m1", name: "Garden Mac", connected: true, lastSeenAt: 9 },
    agents: [{ agent: "kiro", state: "ready" }],
    models: [{ provider: "kiro", id: "k-1", noGoogle: true } as CatalogModel],
  } as unknown as WorkMachine;
  const sheet = async (bot: Bot, machine = GARDEN) => {
    const { root, drawn } = await mounted(
      bot,
      createElement(WhereItWorks, {
        ...{ bot, machines: [machine], accounts, connection, announce: () => {} },
        ...{ homeRunsOn: null, next: { current: null } },
      }),
      [machine],
    );
    const place = root.findAll((node) => node.props.testId === "works-on")[0]!;
    await act(async () => (place.props.onChoose as (id: string) => void)("m1"));
    const one = (test: string, value: string) =>
      root.findAll((node) => node.type === "button" && node.props[test] === value)[0]!;
    const choice = one("data-account", "kiro:kiro");
    return { choice, go: one("data-testid", "move-bot-confirm"), drawn };
  };

  it("#5570: a held bot isn't offered an agent there with no model it can have, and Move waits", async () => {
    const { choice, go } = await sheet(HELD);
    expect(choice.props).toMatchObject({ "aria-disabled": true, "aria-checked": false });
    expect(textOf(choice)).toContain(KIRO);
    expect(go.props.disabled).toBe(true);
  });

  it("#5570: the same before that computer has said its models, and with nothing about asking first", async () => {
    const { models: _, ...silent } = GARDEN;
    const { choice, go, drawn } = await sheet(
      { ...HELD, permissions: "ask" },
      silent as WorkMachine,
    );
    expect(choice.props).toMatchObject({ "aria-disabled": true, "data-held": "" });
    expect(textOf(choice)).toContain(KIRO);
    expect(go.props.disabled).toBe(true);
    expect(drawn()).not.toContain("held to asking first");
  });

  it("#5570: every other bot is, as it was", async () => {
    const { choice, go } = await sheet(OTTO);
    expect(choice.props["aria-disabled"]).toBeUndefined();
    expect(choice.props["aria-checked"]).toBe(true);
    expect(textOf(choice)).not.toMatch(/Google|improve/);
    expect(go.props.disabled).toBe(false);
  });
});

describe("a bot's access", () => {
  const desk: GoogleAccount = {
    ...{ id: "desk", address: "desk@example.com", state: "connected", confirmed: true },
    ...{ offered: ["read", "draft", "calendar-read"], grantsKnown: true },
    bots: [{ botId: "otto", allowed: ["read"], renew: [], stored: true }],
  };
  const offer = { groups: ["mail" as const, "calendar" as const], disconnect: true };
  const words = (children: ReactElement) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, { bridge: {} as ClawtrateBridge, children }),
    ).replaceAll("&#x27;", "'");
  const on: Bot = { ...HELD, google: { choice: WHY, access: CANT } };
  const page = async (bot: Bot) => {
    const { drawn } = await mounted(
      bot,
      createElement(BotPage, {
        ...{ bot, accounts: [desk, { ...desk, id: "club", address: "club@example.com" }] },
        ...{ busy: false, answerOn: () => null, notRemoved: [], sendFor: () => null, offer },
        ...{ whoElse: null, places: [], onToggle: () => {}, onRemove: () => {} },
        ...{ onRemoveAll: () => {}, onPlace: () => {} },
      }),
    );
    return drawn();
  };
  /** Each switch: whether it is on, and whether it can be pressed. */
  const switches = (bot: Bot) => {
    const rows = words(
      createElement(AbilityRows, {
        ...{ account: desk, bot, busy: false, send: null, offer, onToggle: () => {} },
      }),
    );
    return [...rows.matchAll(/<[^>]*role="switch"[^>]*>/g)].map(([tag]) => ({
      on: tag.includes('aria-checked="true"'),
      stuck: /\sdisabled(=|\s|>)|aria-disabled="true"/.test(tag),
      told: tag.includes("cx-model-line"),
    }));
  };

  it("#5570: on a model that may not, no switch can be turned on, one that is on can go off, and each says why", () => {
    const shown = switches(on);
    expect(shown.filter((each) => each.on)).toEqual([{ on: true, stuck: false, told: true }]);
    expect(shown.filter((each) => !each.on).every((each) => each.stuck && each.told)).toBe(true);
    expect(shown).toHaveLength(3);
    expect(words(createElement(ModelLine, { bot: on }))).toContain(CANT);
  });

  it("#5570: Send email is off on such a model and says no reason of its own", () => {
    const send = { canAsk: true, reviewed: 1, onChoose: () => {} };
    const sends = (bot: Bot, bots = desk.bots) => {
      const account = { ...desk, bots };
      const given = { account, bot, busy: false, send, offer, onToggle: () => {} };
      // The note under Save drafts names it too: the last is the row's own.
      return words(createElement(AbilityRows, given)).split("Send email").at(-1)!;
    };
    const stale = [{ ...desk.bots[0]!, send: "stale" as const }];
    for (const bots of [desk.bots, stale]) {
      expect(sends(on, bots)).toContain("Requires your approval every time.");
      expect(sends(on, bots)).toMatch(/<span[^>]*aria-describedby="cx-model-line"[^>]*>Off</);
      expect(sends(on, bots)).not.toContain("<select");
      expect(sends(HELD, bots)).toContain("<select");
    }
    // One that was set to ask before can still go off.
    expect(sends(on, [{ ...desk.bots[0]!, send: "ask" }])).toContain("<select");
    const end = (bot: Bot) =>
      words(
        createElement(AccessEnd, {
          ...{ account: desk, bot, busy: false, send, offer, onRemove: () => {} },
        }),
      );
    expect(end(on)).not.toBe(end(HELD));
  });

  it("#5570: a bot's page says it once, however many accounts there are", async () => {
    expect((await page(on)).split(CANT)).toHaveLength(2);
  });

  it("#5570: for a bot on any other model nothing is said and each switch can be pressed", async () => {
    for (const bot of [OTTO, HELD]) {
      expect(switches(bot).some((each) => each.stuck || each.told)).toBe(false);
      expect(words(createElement(ModelLine, { bot }))).toBe("");
      const shown = await page(bot);
      expect(shown).toContain("desk@example.com");
      expect(shown).not.toContain("on this model");
    }
  });
});
