// Only bots on some models can use a Google account. In each list of models or subscriptions of a
// bot that is held to them, a choice it can't have is greyed out, does nothing when pressed and says
// why; for every other bot the lists are as they were. The engine says both, the app only shows it.
import {
  initialState,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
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
import { WhereItWorks } from "../src/bots/WorksOn.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { AbilityRows, ModelLine } from "../src/connections/AccountPage.tsx";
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

/** `child` drawn over the engine's state with `bot` in it, and each command it sends. */
async function mounted(bot: Bot, child: ReactElement, workMachines: WorkMachine[] = []) {
  const state: ClawtrateState = {
    ...{ ...initialState, connection, accounts, bots: [bot], workMachines },
    discovery: { ...initialState.discovery, tasksRead: read },
  };
  const sent: { type: string }[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: (command: { type: string }) => {
      sent.push(command);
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
  return { root: tree.root, sent, drawn };
}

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
  const sheet = async (bot: Bot) => {
    const { root } = await mounted(
      bot,
      createElement(WhereItWorks, {
        ...{ bot, machines: [GARDEN], accounts, connection, announce: () => {} },
        ...{ homeRunsOn: null, next: { current: null } },
      }),
      [GARDEN],
    );
    const place = root.findAll((node) => node.props.testId === "works-on")[0]!;
    await act(async () => (place.props.onChoose as (id: string) => void)("m1"));
    const one = (test: string, value: string) =>
      root.findAll((node) => node.type === "button" && node.props[test] === value)[0]!;
    return { choice: one("data-account", "kiro:kiro"), go: one("data-testid", "move-bot-confirm") };
  };

  it("#5570: a held bot isn't offered an agent there with no model it can have, and Move waits", async () => {
    const { choice, go } = await sheet(HELD);
    expect(choice.props).toMatchObject({ "aria-disabled": true, "aria-checked": false });
    expect(textOf(choice)).toContain(KIRO);
    expect(go.props.disabled).toBe(true);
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
  const words = (child: ReactElement) =>
    renderToStaticMarkup(child).replaceAll("&#x27;", "'").replaceAll("&#39;", "'");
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
