// #6567: a chat's own model says it is that chat's alone, with one press that gives it to the bot;
// the routine editor names the model a routine runs on, with the bot's own picker; and Search finds
// the bot's model by the word.
import {
  initialConnectionState,
  initialState,
  type Bot,
  type BotBinding,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { BOTS_MODEL_WORDS, RoutineModel } from "../src/bots/BotsModel.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { SearchPalette, type SearchTarget } from "../src/search/SearchPalette.tsx";
import { CHAT_MODEL_WORDS, TaskModel } from "../src/TaskModel.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (each: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.stubGlobal("innerHeight", 900);
vi.stubGlobal("innerWidth", 1440);
vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
vi.stubGlobal(
  "document",
  Object.assign(new EventTarget(), {
    activeElement: null,
    getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
    querySelector: () => null,
    // The avatars' one style element is there already.
  }),
);

/** What the desktop app puts before a refusal's own words. */
const ELECTRON = "Error invoking remote method 'clawtrate:command': Error: ";
const STAMP = { gatewayId: "engine", target: 2 };
const connection: ConnectionState = {
  ...initialConnectionState,
  ...STAMP,
  ...{ status: "connected", engine: true, computer: "homelab" },
  ...{ canOperate: true, canManage: true },
};
const ADA = { id: "ada", name: "Ada" } as Bot;
const model = (id: string, name: string, today?: string) => ({
  ...{ provider: "codex", id, name, available: true, defaultLevel: null },
  levels: [],
  ...(today === undefined ? {} : { today }),
});
const MODELS = [
  model("default", "Codex picks", "Loam"),
  model("loam", "Loam"),
  model("clay", "Clay"),
];
const taskOf = (more: Partial<Task> = {}) =>
  ({
    ...{ key: "beds", botId: "ada", sessionId: "beds", title: "Beds", updatedAt: 40 },
    ...{ inheritedModel: "codex/loam", ...more },
  }) as Task;

const stateOf = (more: {
  model?: string;
  tasks?: Task[];
  connection?: Partial<ConnectionState>;
}): ClawtrateState => {
  const on = { ...connection, ...more.connection };
  const readOn = { ...STAMP, connectedAt: on.connectedAt };
  return {
    ...initialState,
    connection: on,
    bots: [ADA, { ...ADA, id: "moss", name: "Moss" }],
    discovery: { ...initialState.discovery, tasksRead: readOn },
    accounts: {
      ...initialState.accounts,
      ...{ status: "ready", modelsStatus: "ready", readOn, models: MODELS },
      bindings: [
        {
          ...{ botId: "ada", provider: "codex", account: null, effort: null },
          model: more.model ?? "loam",
        } as unknown as BotBinding,
      ],
    },
    tasksByBot: { ada: more.tasks ?? [] },
  };
};

/** `draw(state)` on a bridge that answers `setBotModel` as each test lets it. */
async function mount(first: ClawtrateState, draw: (state: ClawtrateState) => ReactElement) {
  let state = first;
  const writes: Record<string, unknown>[] = [];
  let answer = Promise.withResolvers<void>();
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: () => Promise.resolve(),
    invoke: (command: { type: string; patch?: unknown }) => {
      if (command.type === "listTaskModels")
        return Promise.resolve({ status: "ready", models: MODELS });
      if (!command.type.startsWith("set")) return new Promise(() => {});
      writes.push(command);
      if (command.type !== "setTaskModel") return answer.promise;
      const receipt = { at: 50, patch: command.patch, previousEffort: null };
      return answer.promise.then(() => receipt);
    },
  } as unknown as ClawtrateBridge;
  const element = () => createElement(BridgeProvider, { bridge, children: draw(state) });
  let view!: Renderer;
  await act(async () => {
    view = create(element());
  });
  onTestFinished(() => act(() => view.unmount()));
  const text = (each: Instance | string): string =>
    typeof each === "string" ? each : each.children.map(text).join("");
  return {
    writes,
    text: () => text(view.root),
    button: (words: string) =>
      view.root.findAll((each) => each.type === "button" && text(each) === words)[0],
    press: (each: Instance | undefined) =>
      act(async () => (each!.props.onClick as (event: unknown) => void)({})),
    find: (match: (each: Instance) => boolean) => view.root.findAll(match)[0],
    answer: (error?: Error) =>
      act(async () => {
        if (error) answer.reject(error);
        else answer.resolve();
        answer = Promise.withResolvers<void>();
      }),
    show: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        view.update(element());
      }),
  };
}

const details = (state: ClawtrateState) =>
  createElement(TaskModel, {
    ...{ bot: ADA, task: state.tasksByBot.ada![0]!, transcript: undefined },
    ...{ connection: state.connection, interactive: true, visible: true, announce: () => {} },
  });
const EVERYTHING = CHAT_MODEL_WORDS.everything("Ada");
const OWN = taskOf({ modelOverride: "codex/clay" });

it("#6567: a chat on a model of its own says Only for this chat, and one press gives it to the bot, once", async () => {
  const view = await mount(stateOf({ tasks: [OWN] }), details);
  expect(view.text()).toContain("Only for this chat.");
  expect(view.writes).toEqual([]);
  await view.press(view.button("Use for everything Ada does"));
  // A second press while the first is on its way writes nothing more.
  expect(view.button(EVERYTHING)?.props.disabled).toBe(true);
  await view.press(view.button(EVERYTHING));
  expect(view.writes).toEqual([
    {
      ...{ type: "setBotModel", botId: "ada", model: "clay", effort: null, shownEffort: null },
      stamp: STAMP,
    },
  ]);
  await view.answer();
  await view.show(
    stateOf({ model: "clay", tasks: [{ ...OWN, inheritedModel: "codex/clay" } as Task] }),
  );
  expect(view.text()).not.toContain("Only for this chat.");
  expect(view.button(EVERYTHING)).toBeUndefined();
});

it("#6567: a refused change of the bot's model is said in the chat's Details, and can be pressed again", async () => {
  const view = await mount(stateOf({ tasks: [OWN] }), details);
  await view.press(view.button(EVERYTHING));
  await view.answer(new Error(`${ELECTRON}Ada is on another subscription now.`));
  expect(view.text()).toContain("Couldn't change Ada's model: Ada is on another subscription now.");
  await view.press(view.button(EVERYTHING));
  expect(view.writes).toHaveLength(2);
});

it("#6567: why the bot couldn't have the chat's model goes once another model is picked for the chat", async () => {
  const view = await mount(stateOf({ tasks: [OWN] }), details);
  await view.press(view.button(EVERYTHING));
  await view.answer(new Error(`${ELECTRON}Ada is on another subscription now.`));
  expect(view.text()).toContain("Couldn't change Ada's model");
  const menu = view.find((each) => each.props.testId === "task-model-select");
  await act(async () => (menu!.props.onChoose as (model: string) => void)("default"));
  expect(view.writes.at(-1)).toMatchObject({
    type: "setTaskModel",
    patch: { model: "codex/default" },
  });
  // The engine sends the chat's row, then its answer.
  await view.show(stateOf({ tasks: [taskOf({ modelOverride: "codex/default" })] }));
  await view.answer();
  // Still a model of the chat's own, with nothing refused about it.
  expect(view.text()).toContain("Only for this chat.");
  expect(view.text()).not.toContain("Couldn't change");
  expect(view.button(EVERYTHING)?.props.disabled).toBe(false);
});

it("#6567: a chat on its bot's model says neither, and someone who can't change the bot gets only the words", async () => {
  const same = await mount(stateOf({ tasks: [taskOf()] }), details);
  expect(same.text()).not.toContain("Only for this chat.");
  const member = await mount(stateOf({ tasks: [OWN], connection: { canManage: false } }), details);
  expect(member.text()).toContain("Only for this chat.");
  expect(member.button(EVERYTHING)).toBeUndefined();
});

const routine = (taskKey?: string) => (state: ClawtrateState) =>
  createElement(RoutineModel, { state, bot: ADA, taskKey });

it("#6567: a routine names the bot's model, and today's where the agent picks", async () => {
  expect((await mount(stateOf({}), routine())).text()).toBe("ModelLoamChange model");
  const picks = await mount(stateOf({ model: "default" }), routine());
  expect(picks.text()).toBe("ModelCodex picks · Loam todayChange model");
  const member = await mount(stateOf({ connection: { canManage: false } }), routine());
  expect(member.text()).toBe("ModelLoam");
});

it("#6567: on a computer whose models aren't known, a routine names no model as today's", async () => {
  const picks = stateOf({ model: "default" });
  const there = (models?: typeof MODELS) =>
    mount(
      {
        ...picks,
        workMachines: [
          {
            ...{ id: "den", name: "Den", connected: true, lastSeenAt: 0 },
            ...(models === undefined ? {} : { models }),
          },
        ],
      },
      (state) =>
        createElement(RoutineModel, {
          ...{ state, taskKey: undefined },
          bot: { ...ADA, worksOn: "den" },
        }),
    );
  expect((await there()).text()).toBe("ModelCodex picksChange model");
  const known = await there([model("default", "Codex picks", "Clay")]);
  expect(known.text()).toBe("ModelCodex picks · Clay todayChange model");
});

it("#6567: Change model opens the bot's picker in the editor, says whose model it is, and writes the choice to the bot once", async () => {
  const view = await mount(stateOf({}), routine());
  await view.press(view.button(BOTS_MODEL_WORDS.change));
  expect(view.writes).toEqual([]);
  expect(view.text()).toContain(BOTS_MODEL_WORDS.forAll("Ada"));
  // The picker names the model in the line's place: it isn't there twice.
  expect(view.text().match(/Loam/g)).toHaveLength(1);
  const picker = view.find((each) => typeof each.props.onModel === "function");
  await act(async () =>
    (picker!.props.onModel as (id: string, row: unknown) => void)("clay", MODELS[2]),
  );
  expect(view.writes).toMatchObject([{ type: "setBotModel", botId: "ada", model: "clay" }]);
  await view.answer(new Error(`${ELECTRON}Not now.`));
  expect(view.text()).toContain("Couldn’t change Ada’s model: Not now.");
});

it("#6567: a routine that keeps one task shows that task's own model, and says nothing of a task not read", async () => {
  const view = await mount(stateOf({ tasks: [OWN] }), routine("beds"));
  expect(view.text()).toBe(`ModelClay${BOTS_MODEL_WORDS.own}`);
  expect((await mount(stateOf({}), routine("beds"))).text()).toBe("");
  expect((await mount(stateOf({ tasks: [taskOf()] }), routine("beds"))).text()).toContain("Loam");
});

it.each(["mo", "model", "Models"])(
  "#6567: searching %s leads to the model of the bot in view",
  async (term) => {
    const opened: SearchTarget[] = [];
    const view = await mount(stateOf({}), (state) =>
      createElement(SearchPalette, {
        ...{ state, term, bot: "moss", mac: true, onClose: () => {} },
        onOpen: (target: SearchTarget) => void opened.push(target),
      }),
    );
    const row = view.find((each) => each.props["aria-label"] === "Setting Model, Moss");
    await view.press(row);
    expect(opened).toEqual([{ kind: "bot-model", botId: "moss" }]);
  },
);

it("#6567: other words don't find a bot's model, nor does a search with no engine", async () => {
  const drawn = (term: string, state = stateOf({})) =>
    mount(state, () =>
      createElement(SearchPalette, { state, term, mac: true, onOpen() {}, onClose() {} }),
    );
  const row = (each: Instance) => String(each.props["aria-label"]).startsWith("Setting Model");
  expect((await drawn("voice")).find(row)).toBeUndefined();
  const { engine: _, ...gateway } = connection;
  const without = { ...stateOf({}), connection: gateway };
  expect((await drawn("model", without)).find(row)).toBeUndefined();
});
