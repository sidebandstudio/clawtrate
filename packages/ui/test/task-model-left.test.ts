// #1383: a model change whose answer comes after the person left its Details: one that didn't go
// through is said in its chat, and a task come back to isn't left saving.
import {
  initialConnectionState,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { changesDue, changesHere, keptModelChanges } from "../src/task-model.ts";
import { TaskModel } from "../src/TaskModel.tsx";

type Instance = {
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = {
  root: Instance;
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// The select reads the window's size as it draws.
vi.stubGlobal("innerHeight", 900);
vi.stubGlobal("innerWidth", 1440);

const ADA = { id: "ada", name: "Ada", model: "codex/loam" } as Bot;
const STAMP = { gatewayId: "gw", target: 2 };
const connection: ConnectionState = {
  ...initialConnectionState,
  ...STAMP,
  status: "connected",
  engine: true,
};
const model = (id: string) => ({
  provider: "codex",
  id,
  name: null,
  available: true,
  levels: ["low", "high"],
  defaultLevel: "low",
});
const taskOf = (key: string): Task =>
  ({
    ...{ key, botId: "ada", sessionId: key, title: key, inheritedModel: "codex/loam" },
    updatedAt: 40,
  }) as Task;

/** Details open on the task `key`, Clay chosen there, and its answer still to come. */
async function changing(key: string) {
  const other = taskOf(`${key}-other`);
  let state: ClawtrateState = {
    ...initialState,
    connection,
    discovery: {
      ...initialState.discovery,
      tasksRead: { ...STAMP, connectedAt: connection.connectedAt },
    },
    tasksByBot: { ada: [taskOf(key), other] },
    transcripts: { [key]: { items: [{ timestamp: 60 }, { timestamp: null }] } as Transcript },
  };
  const answer = Promise.withResolvers<unknown>();
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: () => Promise.resolve(),
    invoke: (command: { type: string; task: { key: string } }) =>
      command.type === "listTaskModels"
        ? Promise.resolve({ status: "ready", models: [model("loam"), model("clay")] })
        : command.task.key === key
          ? answer.promise
          : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const announced: string[] = [];
  const details = (task: Task, visible = true) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(TaskModel, {
        bot: ADA,
        task,
        transcript: undefined,
        connection,
        interactive: true,
        visible,
        announce: (text: string) => void announced.push(text),
      }),
    });
  let view!: Renderer;
  await act(async () => {
    view = create(details(taskOf(key)));
  });
  onTestFinished(() => act(() => view.unmount()));
  const select = () => view.root.findAllByProps({ testId: "task-model-select" })[0]!;
  const choose = () => act(() => (select().props.onChoose as (value: string) => void)("clay"));
  await choose();
  expect(select().props.disabled).toBe(true);
  return {
    /** The task Details shows now, or whether its tab is in view. */
    show: (task: Task, visible?: boolean) => act(async () => view.update(details(task, visible))),
    close: () => act(() => view.unmount()),
    refuse: (error: Error) => act(async () => answer.reject(error)),
    choose,
    /** The engine took it, and its row says so, or never does. */
    take: (seen = true) =>
      act(async () => {
        const taken = { ...taskOf(key), modelOverride: "codex/clay" };
        if (seen) state = { ...state, tasksByBot: { ada: [taken, other] } };
        answer.resolve({ at: 5, patch: { model: "codex/clay" }, previousEffort: null });
      }),
    /** The grey lines a task's chat has. */
    lines: (task = taskOf(key)) => changesOf(task).map((change) => change.text),
    announced,
    select,
    shown: () => JSON.stringify(view.toJSON()),
    other,
  };
}

const changesOf = (task: Task) =>
  changesHere(keptModelChanges(), { ...task, sessionId: task.key }, STAMP);

const REFUSED = new Error("The bot was changed on another device.");
const SAID = "Couldn't change the model: The bot was changed on another device.";

it("#1383: a refused change is said in its chat once Details is closed or another tab is in view", async () => {
  const closed = await changing("closed");
  await closed.close();
  await closed.refuse(REFUSED);
  expect(closed.lines()).toEqual([SAID]);

  const behind = await changing("behind");
  await behind.show(taskOf("behind"), false);
  await behind.refuse(REFUSED);
  expect(behind.lines()).toEqual([SAID]);
  await behind.show(taskOf("behind"));
  expect(behind.shown()).not.toContain(SAID);
  expect(behind.select().props.disabled).toBe(false);
});

it("#1383: a change the engine took is said aloud only while its Details is in view", async () => {
  const open = await changing("said");
  await open.take();
  expect(open.announced).toEqual(["Model changed for this task"]);

  const closed = await changing("quiet");
  await closed.close();
  await closed.take();
  expect(closed.lines()).toEqual(["Model changed to clay · from the next turn"]);
  expect(closed.announced).toEqual([]);

  const behind = await changing("quiet-behind");
  await behind.show(taskOf("quiet-behind"), false);
  await behind.take();
  expect(behind.lines()).toEqual(["Model changed to clay · from the next turn"]);
  expect(behind.announced).toEqual([]);
});

it("#1383: a change whose answer never came says that it isn't known, not that it was refused", async () => {
  const d = await changing("unknown");
  await d.close();
  await d.refuse(Object.assign(new Error("No answer."), { name: "OutcomeUnknownError" }));
  expect(d.lines()).toEqual(["Couldn't confirm the change to the model"]);
});

it("#1383: a refused change is said in Details while that is in view, and not in the chat too", async () => {
  const d = await changing("open");
  await d.refuse(REFUSED);
  expect(d.shown()).toContain(SAID);
  expect(d.lines()).toEqual([]);
});

it("#1383: an answer that comes while Details shows another task goes to its own chat, and that task isn't left saving", async () => {
  const taken = await changing("taken");
  await taken.show(taken.other);
  await taken.take();
  expect(taken.lines()).toEqual(["Model changed to clay · from the next turn"]);
  expect(taken.lines(taken.other)).toEqual([]);
  expect(taken.announced).toEqual([]);
  await taken.show(taskOf("taken"));
  expect(taken.select().props.disabled).toBe(false);

  const refused = await changing("refused");
  await refused.show(refused.other);
  await refused.refuse(REFUSED);
  expect(refused.lines()).toEqual([SAID]);
  expect(refused.shown()).not.toContain(SAID);
  await refused.show(taskOf("refused"));
  expect(refused.select().props.disabled).toBe(false);
});

it("#1383: a refusal that comes while its task is in view again is said there, though another task's change was made meanwhile", async () => {
  const d = await changing("again");
  await d.show(d.other);
  await d.choose();
  await d.show(taskOf("again"));
  expect(d.select().props.disabled).toBe(true);
  await d.refuse(REFUSED);
  expect(d.shown()).toContain(SAID);
  expect(d.select().props.disabled).toBe(false);
  // The other's is still on its way.
  await d.show(d.other);
  expect(d.shown()).not.toContain(SAID);
  expect(d.select().props.disabled).toBe(true);
});

it("#1383: a change the engine took is said as made, though its row never shows it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const d = await changing("unseen");
  await d.take(false);
  await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
  expect(d.lines()).toEqual(["Model changed to clay · from the next turn"]);
  expect(d.shown()).not.toContain("Couldn't");
  expect(d.select().props.disabled).toBe(false);
});

it("#1383: a refused change stands after the last message, in the engine's time, and holds back none made after it", async () => {
  const d = await changing("placed");
  await d.close();
  await d.refuse(REFUSED);
  expect(changesOf(taskOf("placed"))[0]!.at).toBe(61);
  const waiting = [{ at: 90 }, { at: 61 }, { at: 70 }];
  expect(changesDue(waiting, 70)).toEqual([{ at: 61 }, { at: 70 }]);
  expect(changesDue(waiting, 80)).toEqual([]);
  expect(changesDue(waiting, Infinity)).toEqual([{ at: 90 }]);
});
