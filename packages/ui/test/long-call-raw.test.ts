// Two runs whose calls share an id, each with a payload too long to come with its step: each is
// read whole, and kept, for its own run. Every name is invented.

import {
  emptyActivity,
  initialState,
  newRun,
  readingContextOf,
  segmentFromStep,
  selectMessageCards,
  selectStartedTasks,
  type BridgeCommand,
  type ClawtrateBridge,
  type FileSource,
  type Step,
  type StepRaw,
  type StepRead,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ActionScope, ItemFeed } from "../src/actions/feed.tsx";
import { thoughtRaw } from "../src/actions/raw-content.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import { useCards } from "../src/cards/useCards.ts";
import { ChangesView } from "../src/work/Reader.tsx";

vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [true, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => undefined,
}));

type Renderer = { update(element: unknown): void; unmount(): void; toJSON(): unknown };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const KEY = "agent:otto:board";
const RUNS = ["r1", "r2"] as const;
const OPENED_FIRST = [
  ["r1", "r2"],
  ["r2", "r1"],
] as const;

const step = (fields: Partial<Step> = {}): Step => ({
  id: "tool:call_1",
  kind: "tool",
  title: "cat",
  toolName: "run_checks",
  toolCallId: "call_1",
  status: "done",
  startedAt: 1,
  endedAt: 2,
  args: {},
  argsText: null,
  output: null,
  result: null,
  error: null,
  approvalId: null,
  failureKind: null,
  truncated: true,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: null,
  rawSize: 90_000,
  ...fields,
});

/** A conversation of two runs, each with its own one step. */
const conversation = (of: (runId: string) => Step): Transcript => ({
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
  items: RUNS.flatMap((id) => [
    {
      ...{ id: `u-${id}`, role: "user" as const, timestamp: null, model: null },
      blocks: [{ kind: "text" as const, text: "Go" }],
    },
    {
      ...{ id: `a-${id}`, role: "assistant" as const, timestamp: null, model: null, runId: id },
      blocks: [
        {
          ...{ kind: "tool-call" as const, callId: "call_1", argumentsText: "{}", result: null },
          name: of(id).toolName ?? "",
        },
      ],
    },
  ]),
  runs: RUNS.map((id, at) => ({
    ...newRun(id, { state: "completed", origin: "gateway", bound: true }, at),
    anchorItemId: `u-${id}`,
    steps: [of(id)],
  })),
});

/** What the engine holds of the call of each run; one that isn't told a run answers with the first. */
const held = (runId: string = "r1"): StepRead => ({
  status: "available",
  raw: { source: "history", runId, call: { arguments: { of: runId } }, result: `${runId} result` },
});

/** The cards of a conversation as its chat holds them, and what they asked for. */
async function chat(transcript: Transcript, answers = true) {
  const asked: Extract<BridgeCommand, { type: "readStepRaw" }>[] = [];
  const invoke = ((command: (typeof asked)[number]) => {
    asked.push(command);
    return answers ? Promise.resolve(held(command.runId)) : new Promise(() => {});
  }) as ClawtrateBridge["invoke"];
  let cards!: ReturnType<typeof useCards>;
  const Chat = () => {
    cards = useCards(KEY, transcript, invoke);
    return null;
  };
  let view!: Renderer;
  await act(async () => {
    view = create(createElement(Chat));
  });
  return { asked, cards: () => cards, close: () => act(() => view.unmount()) };
}

const resultOf = (state: { state: string; raw?: StepRaw | null }) =>
  state.state === "available" ? state.raw?.result : state.state;

it.each(OPENED_FIRST)(
  "#5760: a long call's Raw shows its own run's result, when %s's is opened before %s's",
  async (first, second) => {
    const { asked, cards, close } = await chat(conversation(() => step()));
    const raw = (runId: string) => cards().rawState("tool:call_1", runId);
    await act(async () => raw(first).load());
    expect(resultOf(raw(first))).toBe(`${first} result`);
    // What was read for the one run is nothing of the other's.
    expect(raw(second)).toMatchObject({ state: "pending", content: { state: "loading" } });
    await act(async () => raw(second).load());
    expect(resultOf(raw(second))).toBe(`${second} result`);
    expect(resultOf(raw(first))).toBe(`${first} result`);
    expect(asked.map((each) => each.runId)).toEqual([first, second]);
    await close();
  },
);

it("#5760: a long thought's Raw shows its own run's, when two runs use one id", async () => {
  const thought = step({ id: "reasoning:r_1", kind: "reasoning", toolName: null });
  const { cards, close } = await chat(conversation(() => thought));
  const raw = (runId: string) => {
    const segment = segmentFromStep(thought, runId);
    return thoughtRaw(
      { id: segment.id, segments: [segment], ms: null },
      { rawState: cards().rawState, sessionKey: KEY, on: undefined },
    );
  };
  for (const runId of ["r2", "r1"]) await act(async () => raw(runId).load());
  for (const runId of RUNS)
    expect(raw(runId).content).toMatchObject({
      state: "loaded",
      events: [[expect.any(String), { arguments: { of: runId } }]],
    });
  await close();
});

it("#5760: a long message to a bot is read once for each run, and each card has its own", async () => {
  const transcript = conversation(() => step({ toolName: "sessions_send" }));
  const { asked, cards, close } = await chat(transcript);
  expect(asked.map((each) => each.runId)).toEqual(["r1", "r2"]);
  const drawn = cards().selected.botMessages;
  expect(new Set(drawn.map((card) => card.id)).size).toBe(2);
  for (const [at, runId] of RUNS.entries()) {
    expect(drawn[at]!.runId).toBe(runId);
    expect(cards().settledRaw("tool:call_1", runId)).toBe(true);
    expect(resultOf(cards().rawState(drawn[at]!.stepId, drawn[at]!.runId))).toBe(`${runId} result`);
  }
  await close();
});

it("#5760: a message still being read waits, though another run's of that id came with its step", async () => {
  const raw: StepRaw = { source: "history", runId: "r1", call: null, result: "ok" };
  const { cards, close } = await chat(
    conversation((runId) => step({ toolName: "sessions_send", raw: runId === "r1" ? raw : null })),
    false,
  );
  expect(RUNS.map((runId) => cards().settledRaw("tool:call_1", runId))).toEqual([true, false]);
  await close();
});

it("#5760: each run's message to a bot, or started task, is its own card on the engine", () => {
  const messages = conversation((runId) =>
    step({ toolName: "sessions_send", messaged: { asked: `Hello from ${runId}` } }),
  );
  const { botMessages } = selectMessageCards(messages, {});
  expect(botMessages.map((card) => card.text)).toEqual(["Hello from r1", "Hello from r2"]);
  const tasks = conversation((runId) => step({ startedTask: `task-of-${runId}` }));
  const started = selectStartedTasks({ ...tasks, taskKey: KEY, tasks: {} });
  expect(started.map((card) => card.taskKey)).toEqual(["task-of-r1", "task-of-r2"]);
  for (const cards of [botMessages, started])
    expect(new Set(cards.map((card) => card.id)).size).toBe(2);
});

it("#5760: each run's message to a bot, or started task, is its own card in the chat", () => {
  const said = (runId: string): StepRaw => ({
    source: "history",
    runId,
    call: { arguments: { agentId: "marlow", message: `Hello from ${runId}` } },
    result: null,
  });
  const started = (runId: string): StepRaw => ({
    source: "history",
    runId,
    call: { arguments: { label: `Task of ${runId}`, task: "Look" } },
    result: null,
  });
  const draw = (transcript: Transcript, itemId: string) => {
    const refuse = () => Promise.reject(new Error("not in this test"));
    const scope = createElement(ActionScope, {
      ...{ taskKey: KEY, transcript, engineRuns: [], lost: false, readOnly: true },
      ctx: readingContextOf(transcript),
      children: createElement(ItemFeed, { itemId }),
    });
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { invoke: refuse, send: refuse } as unknown as ClawtrateBridge,
        children: createElement(CardScope, { taskKey: KEY, transcript, children: scope }),
      }),
    );
  };
  const messages = conversation((runId) => step({ toolName: "sessions_send", raw: said(runId) }));
  const tasks = conversation((runId) => step({ toolName: "sessions_create", raw: started(runId) }));
  expect(selectMessageCards(messages, {}).botMessages).toHaveLength(2);
  expect(selectStartedTasks({ ...tasks, taskKey: KEY, tasks: {} })).toHaveLength(2);
  for (const [runId, other] of OPENED_FIRST) {
    const message = draw(messages, `a-${runId}`);
    expect(message).toContain(`Hello from ${runId}`);
    expect(message).not.toContain(`Hello from ${other}`);
    const task = draw(tasks, `a-${runId}`);
    expect(task).toContain(`Task of ${runId}`);
    expect(task).not.toContain(`Task of ${other}`);
  }
});

it("#5760: a file's changes are each its own run's, when two runs use one id", async () => {
  const change = (runId: string, at: number): FileSource => ({
    ...{ stepId: "tool:call_1", toolCallId: "call_1", runId, action: "edit", at },
    ...{ status: "done", created: null },
  });
  const invoke = ({ runId = "r1" }: { runId?: string }) =>
    Promise.resolve({
      status: "available",
      raw: {
        source: "history",
        runId,
        call: null,
        result: { details: { diff: `+1 by ${runId}` } },
      },
    });
  let view!: Renderer;
  await act(async () => {
    view = create(
      createElement(ChangesView, {
        bridge: { invoke } as unknown as ClawtrateBridge,
        ...{ engine: false, taskKey: KEY, path: "plan.md", name: "plan.md", checkout: false },
        ...{ changes: [change("r2", 2), change("r1", 1)], focusStep: null, onShowInChat: null },
        now: 3,
      }),
    );
  });
  expect(JSON.stringify(view.toJSON()).match(/by r\d/g)).toEqual(["by r2", "by r1"]);
  await act(() => view.unmount());
});
