// A step that ends at once keeps its running words for a second before its result or its error, in
// its card and in the live line, and only for one that starts in the open chat. The transcripts are
// the engine client's fold of the task's events. Every name and text is invented.

import { initialState, readingContextOf, type ClawtrateBridge, type Run } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { ActionScope } from "../src/actions/feed.tsx";
import { QuickSteps, READABLE_MS, useQuickSteps } from "../src/actions/quick-steps.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import { buildLive } from "../src/Conversation.tsx";
import { act, create, setUpRailWorld, type Instance, type Renderer } from "./rail-harness.ts";

const shown = vi.hoisted(() => ({ commands: true }));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [shown.commands, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => "this Mac",
}));

setUpRailWorld();
const trees: Renderer[] = [];
beforeEach(() => {
  shown.commands = true;
  vi.useFakeTimers();
});
afterEach(async () => {
  await act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  vi.useRealTimers();
});

const KEY = "t1";
type StoredEvent = Parameters<typeof applyEvents>[1][number];
type Said = [kind: string, payload: Record<string, unknown>];

const sent = (turnId = "u1"): Said[] => [
  [
    "message.sent",
    {
      ...{ messageId: `m-${turnId}`, role: "person", text: "Look around" },
      ...{ ordinal: Number(turnId.slice(1)) * 10, startsTurn: turnId },
    },
  ],
  ["turn.began", { turnId, canSteer: false }],
];
/** A call of the engine's own tool, as its record keeps it. */
const step = (itemId: string, status: string, more: Record<string, unknown> = {}): Said => [
  "item.changed",
  {
    ...{ turnId: "u1", itemId, kind: "tool_call", status, title: "clawtrate: a tool" },
    ...{ engineTool: "list_t3_threads", ...more },
  },
];
const ended = (status = "finished"): Said => ["turn.ended", { turnId: "u1", status }];
const PAGE = { engineTool: "render_page" };

const LISTING = "Listing the T3 Code threads";
const LISTED = "Listed the T3 Code threads";
const FAILED = "Couldn't list the T3 Code threads";

const textOf = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : ((node as unknown as { children: (Instance | string)[] }).children ?? [])
        .map(textOf)
        .join("");

/** The chat, open on `events`; `add` is what the engine says next. */
async function chat(events: Said[], open = true) {
  const said = [...events];
  let current = true;
  const transcript = () =>
    transcriptOf(
      KEY,
      applyEvents(
        fromSnapshot({
          ...{ t: "task.snapshot", taskId: KEY, sequence: 0, task: null, earlier: false },
          ...{ messages: [], turns: [], items: [], requests: [] },
        } as Parameters<typeof fromSnapshot>[0]),
        said.map(
          ([kind, payload], i) =>
            ({
              ...{ sequence: i + 1, eventId: `e${i}`, commandId: `c${i}`, taskId: KEY },
              ...{ kind, occurredAt: 100 + i, payload },
            }) as StoredEvent,
        ),
      ),
      5,
    );
  function Chat({ shows, current }: { shows: ReturnType<typeof transcript>; current: boolean }) {
    const quick = useQuickSteps(shows.runs, current);
    const parts = buildLive({ id: "ada", name: "Ada" } as never, { key: KEY } as never, shows, {
      ...{ connected: current, current, interactive: true, engine: true, quick },
      ...{ quiet: !shown.commands, may: { canApprove: true, canAnswer: true } },
      ...{ onShowAction: () => false, onReview: () => {}, leaving: null },
    });
    const nodes: ReactNode[] = [
      ...[...parts.endingsBefore.values()].flat(),
      ...(parts.foot as ReactNode[]),
    ];
    return createElement(CardScope, {
      ...{ taskKey: KEY, transcript: shows },
      children: createElement(ActionScope, {
        ...{ taskKey: KEY, transcript: shows, engineRuns: parts.engineRuns, quick },
        ...{ lost: !current, readOnly: false, ctx: readingContextOf(shows), children: nodes },
      }),
    });
  }
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: () => new Promise(() => {}),
    send: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const drawn = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Chat, { shows: transcript(), current }),
    });
  let tree!: Renderer;
  const draw = () => act(() => void (tree = create(drawn())));
  if (open) {
    await draw();
    trees.push(tree);
  }
  const all = (test: (props: Record<string, unknown>) => boolean) =>
    tree.root.findAll((node) => typeof node.type === "string" && test(node.props));
  return {
    add: (...events: Said[]) => {
      said.push(...events);
      return act(() => tree.update(drawn()));
    },
    connection: (is: boolean, ...events: Said[]) => {
      current = is;
      said.push(...events);
      return act(() => tree.update(drawn()));
    },
    wait: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
    reopen: async () => {
      await act(() => tree.unmount());
      trees.splice(trees.indexOf(tree), 1);
      await draw();
      trees.push(tree);
    },
    /** Each step's own card or row: its words, and the state its mark and colour go by. */
    cards: () =>
      all((props) => props["data-testid"] === "tool-call" || props.className === "action-now").map(
        (node) => [
          String(node.findAll(({ type }) => type === "summary")[0]!.props["aria-label"]).replace(
            " · Clawtrate",
            "",
          ),
          node.props["data-status"],
        ],
      ),
    line: () => all((props) => props["data-testid"] === "status-phrase").map(textOf)[0],
    count: () => all((props) => props["data-testid"] === "status-actions").map(textOf)[0],
    runLine: () =>
      all((props) => props["data-testid"] === "run-line").map(
        (node) => node.findAll(({ type }) => type === "summary")[0]!.props["aria-label"],
      )[0],
    folds: () =>
      all((props) => props["data-fold"] === 2).map(
        (node) => node.findAll(({ type }) => type === "summary")[0]!.props["aria-label"],
      ),
  };
}
const words = (cards: unknown[][]) => cards.map(([said]) => String(said).split(". ")[0]);

for (const commands of [true, false])
  it(`#5390: a step that ends at once says what it does for a second, then its result, with commands ${commands ? "shown" : "hidden"}`, async () => {
    shown.commands = commands;
    const open = await chat(sent());
    await open.add(step("a", "running"));
    expect(open.line()).toBe(LISTING);
    await open.wait(100);
    await open.add(step("a", "completed"));
    const during = open.cards();
    expect(open.line()).toBe(LISTING);
    await open.wait(READABLE_MS - 101);
    expect(open.line()).toBe(LISTING);
    expect(open.cards()).toEqual(during);
    await open.wait(1);
    expect(open.line()).toBe("Thinking");
    expect(open.cards()).not.toEqual(during);
  });

it("#5390: a step that fails at once says what it did before its error, also when its turn has ended and in one update", async () => {
  shown.commands = false;
  const open = await chat(sent());
  // Its start, its end and its turn's end in one update.
  await open.add(step("a", "running"), step("a", "failed"), ended("failed"));
  expect(open.cards()).toEqual([[LISTING, "running"]]);
  await open.wait(READABLE_MS);
  expect(open.cards()).toEqual([[FAILED, "failed"]]);
});

it("#5390: a slow step shows its result at once", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"));
  await open.wait(READABLE_MS);
  await open.add(step("a", "completed"), step("b", "running", PAGE));
  expect(words(open.cards())).toContain(LISTED);
  expect(open.line()).toBe("Rendering an HTML page");
});

it("#5390: three quick steps in a row don't add up: each has its own second, the live line goes on to the next, and the counts say what is so", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"));
  await open.add(step("a", "completed"));
  await open.wait(400);
  await open.add(step("b", "running", PAGE));
  expect(open.line()).toBe("Rendering an HTML page");
  await open.add(step("b", "failed", PAGE));
  await open.wait(400);
  await open.add(step("c", "running"), step("c", "completed"));
  expect(open.line()).toBe(LISTING);
  expect(open.count()).toBe("3 actions");
  await open.wait(200);
  // The first one's second is over, the others' not.
  expect(words(open.cards())).toEqual(expect.arrayContaining([LISTED, "Rendering an HTML page"]));
  await open.wait(400);
  expect(words(open.cards())).toEqual(
    expect.arrayContaining([LISTED, "Couldn't render an HTML page"]),
  );
  expect(open.line()).toBe(LISTING);
  await open.wait(400);
  expect(open.line()).toBe("Thinking");
  expect(words(open.cards()).join()).not.toMatch(/Listing|Rendering/);
});

it("#5390: a fold over several steps says what is so, and its rows their own words", async () => {
  const open = await chat(sent());
  const command = (id: string, status: string) =>
    step(id, status, { kind: "command", title: `ls ${id}`, engineTool: undefined });
  await open.add(command("a", "running"), command("a", "completed"));
  await open.add(command("b", "running"), command("b", "completed"));
  expect(open.folds()).toEqual([expect.stringMatching(/2 calls, ls b, done$/)]);
  expect(open.cards().map(([, status]) => status)).toContain("running");
  await open.wait(READABLE_MS);
  expect(open.cards().map(([, status]) => status)).not.toContain("running");
});

it("#5390: a step that asks first says so at once, and then at once what came of it", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"));
  const asks = { turnId: "u1", requestId: "r1", itemId: "a", kind: "approval" };
  const options = [
    { id: "approved", label: "Allow" },
    { id: "denied", label: "Decline" },
  ];
  await open.add(["request.changed", { ...asks, prompt: "List them?", options, status: "open" }]);
  expect(open.line()).toBe("Waiting for you");
  expect(words(open.cards()).join()).not.toContain(LISTING);
  await open.add(["request.closed", { turnId: "u1", requestId: "r1" }], step("a", "completed"));
  expect(open.line()).toBe("Thinking");
  expect(words(open.cards())).toEqual([LISTED]);
});

it("#5390: a reply being written shows as such, also while a step's words stay", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"), step("a", "completed"));
  const text = { ...{ messageId: "b1", turnId: "u1", text: "There" }, ordinal: 11 };
  await open.add(["bot.message", { ...text, status: "streaming" }]);
  expect(open.line()).toBe("Writing");
});

it("#5390: an old chat opened, or closed and opened again within the second, shows results at once", async () => {
  const old = await chat([...sent(), step("a", "running"), step("a", "completed")]);
  expect(words(old.cards())).toEqual([LISTED]);
  expect(old.line()).toBe("Thinking");
  await old.add(step("b", "running", PAGE), step("b", "completed", PAGE));
  expect(old.line()).toBe("Rendering an HTML page");
  // The step that was over when the chat opened stays so.
  expect(words(old.cards())).toEqual(expect.arrayContaining([LISTED]));
  await old.reopen();
  expect(old.line()).toBe("Thinking");
  expect(words(old.cards()).join()).not.toContain("Rendering an");
});

it("#5390: a lost connection and what came meanwhile show at once; a step that starts after it has its second again", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"), step("a", "completed"));
  await open.connection(false);
  expect(open.line()).not.toContain("listing");
  expect(words(open.cards())).toEqual([LISTED]);
  await open.connection(true, step("b", "running", PAGE), step("b", "completed", PAGE));
  expect(open.line()).toBe("Thinking");
  expect(words(open.cards()).join()).not.toMatch(/Listing|Rendering an/);
  await open.add(step("c", "running"), step("c", "completed"));
  expect(open.line()).toBe(LISTING);
});

it("#5390: a turn that is over as it shows, as an earlier page brings one, shows its results at once", async () => {
  const open = await chat([]);
  await open.add(...sent(), step("a", "running"), step("a", "completed"), ended());
  expect(open.runLine()).toContain(LISTED);
});

it("#5390: a step that seemed over and then asks stops saying it runs, also as another one ends", () => {
  const watch = new QuickSteps(() => {});
  const run = (...steps: Record<string, unknown>[]) => [
    {
      ...{ id: "u1", state: "running" },
      steps: steps.map((step) => ({ kind: "tool", approvalId: null, ...step })),
    } as unknown as Run,
  ];
  const a = { toolCallId: "a", status: "running" };
  watch.look(run(), true);
  watch.look(run(a), true);
  watch.time();
  expect([...watch.look(run({ ...a, status: "done" }), true)]).toEqual(["a"]);
  const asks = { ...a, status: "waiting", approvalId: "r1" };
  const b = { toolCallId: "b", status: "done" };
  expect([...watch.look(run(asks, b), true)]).toEqual(["b"]);
  expect([...watch.look(run(asks, { ...b, approvalId: "r2" }), true)]).toEqual([]);
  watch.stop();
});
