// F-045: a model change made while a turn runs, mounted. On a gateway the change waits for the turn
// to end and says so; on the engine it lands at once, the running turn keeping the model it started
// on, so nothing says it is held, on screen or to a screen reader.
import {
  initialConnectionState,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ConnectionState,
  type Task,
  type Transcript,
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
type Renderer = { root: Instance; toJSON(): unknown; unmount(): void };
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

const OTTO = { id: "otto", name: "Otto", model: "acme/dev-1" } as Bot;
const TASK = {
  key: "agent:otto:work",
  botId: "otto",
  sessionId: "s1",
  title: "Work",
  inheritedModel: "acme/dev-1",
  effort: "low",
} as Task;
const RUNNING = { runs: [{ id: "r1", state: "running" }] } as unknown as Transcript;
const model = (id: string) => ({
  provider: "acme",
  id,
  name: null,
  available: true,
  levels: ["low", "high"],
  defaultLevel: "low",
});

async function changeMidTurn(engine: boolean) {
  const connection: ConnectionState = {
    ...initialConnectionState,
    status: "connected",
    gatewayId: "gw",
    target: 2,
    ...(engine ? { engine: true as const } : {}),
  };
  const state = {
    ...initialState,
    connection,
    discovery: {
      ...initialState.discovery,
      tasksRead: { gatewayId: "gw", target: 2, connectedAt: connection.connectedAt },
    },
    tasksByBot: { otto: [TASK] },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: () => Promise.resolve(),
    // The models are listed; the change is sent and its answer never comes, so it stays saving.
    invoke: (command: { type: string }) =>
      command.type === "listTaskModels"
        ? Promise.resolve({ status: "ready", models: [model("dev-1"), model("dev-2")] })
        : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const announced: string[] = [];
  let view!: Renderer;
  await act(async () => {
    view = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(TaskModel, {
          bot: OTTO,
          task: TASK,
          transcript: RUNNING,
          connection,
          interactive: true,
          visible: true,
          announce: (text: string) => void announced.push(text),
        }),
      }),
    );
  });
  onTestFinished(() => act(() => view.unmount()));
  const [select] = view.root.findAllByProps({ testId: "task-model-select" });
  await act(() => (select!.props.onChoose as (value: string) => void)("dev-2"));
  const [line] = view.root.findAllByProps({ "data-testid": "task-model-line" });
  return { line: line!.props.children, shown: JSON.stringify(view.toJSON()), announced };
}

describe("F-045: a model change while a turn runs", () => {
  it("on the engine is saved at once: no Held until line and none announced", async () => {
    const { line, shown, announced } = await changeMidTurn(true);
    expect(line).toBe("Saving…");
    expect(shown).not.toContain("Held until");
    expect(announced).toEqual([]);
  });

  it("on a gateway waits for the turn to end and says so", async () => {
    const { line, announced } = await changeMidTurn(false);
    expect(line).toBe("Held until Otto's turn ends.");
    expect(announced).toEqual(["Held until Otto's turn ends"]);
  });
});
