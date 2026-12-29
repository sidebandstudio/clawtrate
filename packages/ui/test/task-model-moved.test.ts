// A task's Details on the engine, mounted, while its bot moves to another agent or subscription:
// the models it offers are read again for where the bot runs now, never left from before the move.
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
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { TaskModel } from "../src/TaskModel.tsx";

type Instance = {
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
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

const ADA = { id: "ada", name: "Ada", model: null } as Bot;
const model = (provider: string, id: string) => ({
  provider,
  id,
  name: id,
  available: true,
  levels: ["low", "high"],
  defaultLevel: "low",
});
/** What each subscription lists, by its id, as the engine answers for the bot on it. */
const LISTS: Record<string, ReturnType<typeof model>[]> = {
  claude: [model("claude", "opus"), model("claude", "sonnet")],
  work: [model("claude", "haiku")],
  codex: [model("codex", "gpt-a"), model("codex", "gpt-b")],
};

/** Ada's Details open on her task, on `agent`'s subscription `account`, and a move of her. */
async function detailsOpen(agent: string, account: string) {
  const connection: ConnectionState = {
    ...initialConnectionState,
    status: "connected",
    gatewayId: "gw",
    target: 2,
    engine: true,
  };
  const task = (on: string, first: string) =>
    ({
      key: "t1",
      botId: "ada",
      sessionId: "t1",
      title: "Notes",
      inheritedModel: `${on}/${first}`,
      effort: "low",
    }) as Task;
  const binding = (on: string, subscription: string) =>
    ({ botId: "ada", provider: on, account: subscription }) as BotBinding;
  let state: ClawtrateState = {
    ...initialState,
    connection,
    discovery: {
      ...initialState.discovery,
      tasksRead: { gatewayId: "gw", target: 2, connectedAt: connection.connectedAt },
    },
    accounts: { ...initialState.accounts, bindings: [binding(agent, account)] },
  };
  const listeners = new Set<() => void>();
  /** The subscription each read of the models was answered for, in order. */
  const reads: string[] = [];
  const bridge = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => Promise.resolve(),
    // As the engine answers: the models of the subscription the bot runs on now.
    invoke: (command: { type: string }) => {
      if (command.type !== "listTaskModels") return new Promise(() => {});
      const on = state.accounts.bindings[0]!.account!;
      reads.push(on);
      const models = state.accounts.models.length ? state.accounts.models : LISTS[on];
      return Promise.resolve({ status: "ready", models });
    },
  } as unknown as ClawtrateBridge;
  const details = (shown: Task) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(TaskModel, {
        bot: ADA,
        task: shown,
        transcript: undefined,
        connection,
        interactive: true,
        visible: true,
        announce: () => {},
      }),
    });
  let view!: Renderer;
  await act(async () => {
    view = create(details(task(agent, LISTS[account]![0]!.id)));
  });
  onTestFinished(() => act(() => view.unmount()));
  /** The models the select offers now. */
  const offered = (testId = "task-model-select") => {
    const [select] = view.root.findAllByProps({ testId });
    return (select!.props.choices as { value: string }[]).map((choice) => choice.value);
  };
  /** The bot moves to `on`'s subscription `to`, as the engine's shell says it. */
  const move = async (on: string, to: string) => {
    await act(async () => {
      state = { ...state, accounts: { ...state.accounts, bindings: [binding(on, to)] } };
      for (const listener of [...listeners]) listener();
      view.update(details(task(on, LISTS[to]![0]!.id)));
    });
  };
  const refresh = async (models: ReturnType<typeof model>[]) => {
    await act(async () => {
      state = { ...state, accounts: { ...state.accounts, models } };
      for (const listener of [...listeners]) listener();
    });
  };
  return { offered, move, reads, refresh };
}

it("#7555: open Details follows the same plan’s models and effort levels as they change", async () => {
  const d = await detailsOpen("codex", "codex");
  expect(d.offered()).toEqual(["gpt-a", "gpt-b"]);
  await d.refresh([model("codex", "gpt-a"), model("codex", "gpt-c")]);
  expect(d.offered()).toEqual(["gpt-a", "gpt-c"]);
  expect(d.offered("task-effort-select")).toEqual(["low", "high"]);
  const changed = [
    { ...model("codex", "gpt-a"), levels: ["low", "medium"] },
    model("codex", "gpt-c"),
  ];
  await d.refresh(changed);
  expect(d.offered("task-effort-select")).toEqual(["low", "medium"]);
  const count = d.reads.length;
  await d.refresh([...structuredClone(changed), model("claude", "opus")]);
  expect(d.reads).toHaveLength(count);
});

describe("#4093: a task's Details follows its bot's move", () => {
  it("#4093: a move to another agent while Details is open shows that agent's models", async () => {
    const d = await detailsOpen("claude", "claude");
    expect(d.offered()).toEqual(["opus", "sonnet"]);
    await d.move("codex", "codex");
    expect(d.offered()).toEqual(["gpt-a", "gpt-b"]);
    expect(d.reads).toEqual(["claude", "codex"]);
  });

  it("#4093: a move between two subscriptions of one agent shows the new one's list", async () => {
    const d = await detailsOpen("claude", "claude");
    expect(d.offered()).toEqual(["opus", "sonnet"]);
    await d.move("claude", "work");
    expect(d.offered()).toEqual(["haiku"]);
    expect(d.reads).toEqual(["claude", "work"]);
  });
});
