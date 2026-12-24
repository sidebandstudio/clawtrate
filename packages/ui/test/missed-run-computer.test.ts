// The line of a routine's run that its computer was away for, in its chat and quoted in a brief: the
// computer stands inside the sentence, so "this Mac" is small there.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type RoutineBrief,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BriefReply } from "../src/brief/BriefReply.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, OpenTaskContext, type CardEnv } from "../src/cards/context.tsx";
import { MissedRunLine } from "../src/EngineLine.tsx";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const bot = { id: "ada", name: "Ada", role: "", status: "idle" } as unknown as Bot;
const line = { name: "Backups", dueAt: Date.UTC(2026, 11, 12, 7, 30), timeZone: "UTC" };
const task = { key: "t1", botId: "ada", title: "Backups", missedRun: line } as unknown as Task;
const brief = {
  ...{ routineId: null, title: "Monday brief", today: [], overnight: [] },
  needsYou: [
    {
      text: "Backups didn't run.",
      sources: [{ kind: "task", taskId: "t1", botId: "ada" }],
      answers: [],
    },
  ],
  read: { since: 0, bots: 1 },
} as unknown as RoutineBrief;

it.each([
  ["this Mac", "this Mac"],
  // As a person called it.
  ["This Mac", "This Mac"],
  ["this computer", "this computer"],
  ["This old Mac", "This old Mac"],
])(
  "#5163: on %s, a missed run says %s was away, in its chat and in a brief",
  async (computer, said) => {
    const connection = {
      ...initialState.connection,
      ...{ status: "connected" as const, engine: true as const, computer },
    };
    const state = { ...initialState, connection, bots: [bot], tasksByBot: { ada: [task] } };
    const bridge = {
      info: { kind: "desktop", version: "0.1.0" },
      getState: () => state,
      subscribe: () => () => {},
    } as unknown as ClawtrateBridge;
    const env = {
      bot,
      connection,
      connected: true,
      taskKey: "home",
      transcript: { items: [] },
    } as unknown as CardEnv;
    let tree!: Renderer;
    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(CardEnvContext.Provider, {
            value: env,
            children: createElement(OpenTaskContext.Provider, {
              value: () => {},
              children: [
                createElement(MissedRunLine, { key: "line", line, announce: () => {} } as never),
                createElement(BriefReply, { key: "brief", brief, sentAt: null }),
              ],
            }),
          }),
        }),
      );
    });
    const words = (testId: string) =>
      tree.root.findAllByProps({ "data-testid": testId }).map((node) => textOf(node));
    const press = (which: (node: Instance) => boolean) =>
      act(async () => {
        const [button] = tree.root.findAll((node) => node.type === "button" && which(node));
        (button!.props.onClick as () => void)();
      });
    await press((node) => textOf(node) === "1 source");
    await press((node) => node.props["data-source"] === 0);
    const away = `: ${said} was away at 7:30 AM.`;
    expect(words("engine-line")[0]).toContain(away);
    expect(words("brief-quote")[0]).toContain(away);
  },
);
