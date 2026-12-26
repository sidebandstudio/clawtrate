// Two runs whose calls share an id: what is open of an action, its tab, its files and the way to it
// in the chat are its own run's. Every name is invented.

import {
  callSteps,
  emptyActivity,
  initialState,
  newRun,
  readingContextOf,
  type ClawtrateBridge,
  type FileSource,
  type Step,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionScope, ItemFeed, showAction } from "../src/actions/feed.tsx";
import { actionKey, readView, viewKeys, writeView } from "../src/actions/view-state.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import {
  revealStep,
  StepFileLinks,
  stepFiles,
  WorkLinksContext,
  type StepRef,
  type WorkLinks,
} from "../src/work/links.tsx";
import { ChangesView } from "../src/work/Reader.tsx";

vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [true, () => {}],
  useShowThinking: () => [true, () => {}],
}));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => undefined,
}));
vi.mock("../src/reading-line.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  scrollToMessage: () => {},
}));

type Node = {
  type: unknown;
  // oxlint-disable-next-line typescript/no-explicit-any -- a drawn element's props are whatever its component took.
  props: Record<string, any>;
  findAll(test: (node: Node) => boolean): Node[];
};
type Renderer = { root: Node; update(element: unknown): void; unmount(): void };
const require = createRequire(import.meta.url);
const { create, act } = require("../../../apps/mobile/node_modules/react-test-renderer") as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const { parseHTML } = require("../../engine/node_modules/linkedom") as {
  parseHTML(html: string): { document: Document };
};

let KEY: string;
let count = 0;
beforeEach(() => {
  KEY = `agent:otto:board-${(count += 1)}`;
  vi.stubGlobal("CSS", { escape: (text: string) => text.replace(/["\\]/g, "\\$&") });
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => (work(), 0));
  const quiet = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal("window", { ...quiet, matchMedia: () => ({ matches: false, ...quiet }) });
  page("");
});
afterEach(() => vi.unstubAllGlobals());

/** The page the chat stands in. */
function page(html: string): Document {
  const { document } = parseHTML(`<html><body><div class="transcript">${html}</div></body></html>`);
  vi.stubGlobal("document", document);
  return document;
}

const step = (id: string, fields: Partial<Step> = {}): Step => ({
  id: `tool:${id}`,
  kind: "tool",
  title: "read",
  toolName: "read",
  toolCallId: id,
  status: "done",
  startedAt: 1,
  endedAt: 2,
  args: { path: `${id}.md` },
  argsText: null,
  output: null,
  result: { text: "ok", totalChars: 2 },
  error: null,
  approvalId: null,
  failureKind: null,
  truncated: false,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: null,
  rawSize: null,
  ...fields,
});
const thought = step("think", {
  ...{ id: "reasoning:r_1", kind: "reasoning", toolName: null, toolCallId: null },
  output: { text: "Hm.", totalChars: 3 },
} as Partial<Step>);

const said = (id: string, role: TranscriptItem["role"], blocks: TranscriptItem["blocks"]) => ({
  ...{ id, role, timestamp: null, model: null, blocks },
  ...(role === "assistant" ? { runId: id.slice(2) } : {}),
});

/** A conversation whose runs made these steps, each run with a row that names its calls. */
function conversation(
  of: Record<string, Step[]>,
  live?: string,
  rows: Record<string, Step[]> = of,
): Transcript {
  return {
    ...emptyActivity,
    ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: KEY },
    ...{ status: "ready", error: null, hasMore: false, live: null, loadedAt: 1 },
    items: Object.entries(rows).flatMap(([id, steps]) => [
      said(`u-${id}`, "user", [{ kind: "text", text: "Go" }]),
      said(
        `a-${id}`,
        "assistant",
        steps.map((each) =>
          each.kind === "reasoning"
            ? { kind: "reasoning", text: "Hm." }
            : {
                ...{ kind: "tool-call", callId: each.toolCallId!, name: each.toolName! },
                ...{ argumentsText: "{}", result: null },
              },
        ) as TranscriptItem["blocks"],
      ),
    ]),
    runs: Object.entries(of).map(([id, steps], at) => ({
      ...newRun(
        id,
        { state: id === live ? "running" : "completed", origin: "gateway", bound: true },
        at,
      ),
      anchorItemId: `u-${id}`,
      steps,
    })),
  };
}

const refuse = () => Promise.reject(new Error("not in this test"));
const bridge = {
  ...{ invoke: refuse, send: refuse, getState: () => initialState, subscribe: () => () => {} },
} as unknown as ClawtrateBridge;
const feeds = (transcript: Transcript) =>
  createElement(BridgeProvider, {
    bridge,
    children: createElement(CardScope, {
      ...{ taskKey: KEY, transcript },
      children: createElement(ActionScope, {
        ...{ taskKey: KEY, transcript, engineRuns: [], lost: false, readOnly: true },
        ctx: readingContextOf(transcript),
        children: transcript.items
          .filter((item) => item.role === "assistant")
          .map((item) => createElement(ItemFeed, { key: item.id, itemId: item.id })),
      }),
    }),
  });

/** The chat drawn, with each run's folds, cards and rows as a person has them. */
async function chat(transcript: Transcript) {
  let view!: Renderer;
  await act(async () => {
    view = create(feeds(transcript));
  });
  const details = (test: (props: Node["props"]) => boolean) =>
    view.root.findAll((node) => node.type === "details" && test(node.props));
  const of = (run: string, by: "data-call" | "data-first", id: string) => {
    const found = details((props) => props[by] === id && props["data-call-run"] === run);
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  return {
    details,
    of,
    open: (node: Node) =>
      act(() => {
        const element = { open: true, contains: () => false };
        node.props.onToggle({ currentTarget: element });
      }),
    draw: (next: Transcript) => act(() => view.update(feeds(next))),
    close: () => act(() => view.unmount()),
  };
}
const RUNS = [
  ["r1", "r2"],
  ["r2", "r1"],
] as const;

describe("an action open in the chat", () => {
  it.each(RUNS)("#5783: opening %s's action leaves %s's closed", async (mine, other) => {
    const view = await chat(conversation({ r1: [step("call_1")], r2: [step("call_1")] }));
    const card = (run: string) => view.of(run, "data-call", "call_1");
    await view.open(card(mine));
    expect([card(mine).props.open, card(other).props.open]).toEqual([true, false]);
    // Each has names of its own on the page, its tabs' too.
    await view.open(card(other));
    const ids = (run: string) =>
      card(run)
        .findAll((node) => typeof node.type === "string" && node.props.id !== undefined)
        .map((node) => node.props.id as string);
    expect(ids(mine).length).toBeGreaterThan(4);
    expect(ids(mine).filter((id) => ids(other).includes(id))).toEqual([]);
    await view.close();
  });

  it.each(RUNS)("#5783: Raw chosen on %s's action leaves %s's on Readable", async (mine, other) => {
    const view = await chat(conversation({ r1: [step("call_1")], r2: [step("call_1")] }));
    const card = (run: string) => view.of(run, "data-call", "call_1");
    await view.open(card(mine));
    await view.open(card(other));
    const tab = (run: string) =>
      card(run)
        .findAll((node) => node.props.role === "tab")
        .find((node) => node.props["aria-selected"] === true)!.props.id as string;
    const raw = card(mine).findAll((node) => /-tab-raw$/.test(node.props.id ?? ""))[0]!;
    await act(() => raw.props.onClick());
    expect(tab(mine)).toMatch(/-tab-raw$/);
    expect(tab(other)).toMatch(/-tab-readable$/);
    await view.close();
  });

  it("#5783: opening one run's group of actions leaves the other's closed", async () => {
    const both = [step("call_1"), step("call_2")];
    const view = await chat(conversation({ r1: both, r2: both }));
    const fold = (run: string) => view.of(run, "data-first", "call_1").props.open as boolean;
    await view.open(view.of("r2", "data-first", "call_1"));
    expect([fold("r1"), fold("r2")]).toEqual([false, true]);
    // Each call is known to be in its own run's group.
    const key = (id: string, runId: string) => actionKey({ id, runId });
    for (const run of ["r1", "r2"])
      expect(readView(KEY, viewKeys.member(key("call_2", run)))).toBe(key("call_1", run));
    await view.close();
  });

  it("#5783: opening one run's thought leaves the other's closed", async () => {
    const view = await chat(conversation({ r1: [thought], r2: [thought] }));
    const lines = () => view.details((props) => props["data-thought"] === "reasoning:r_1");
    expect(lines()).toHaveLength(2);
    await view.open(lines()[1]!);
    expect(lines().map((node) => node.props.open)).toEqual([false, true]);
    await view.close();
  });

  it.each(RUNS)(
    "#5783: a T3 Code card opens as its own step was left, after %s's was opened",
    async (opened) => {
      const both = { r1: [step("call_1")], r2: [step("call_1")] };
      const view = await chat(conversation(both));
      await view.open(view.of(opened, "data-call", "call_1"));
      const looked = vi.spyOn(document, "getElementById");
      vi.stubGlobal("HTMLDetailsElement", class {});
      const t3 = { tool: "send", threadId: "t", sent: "Go", outcome: "sent" };
      await view.draw(
        conversation({ ...both, r2: [step("call_1", { t3 } as unknown as Partial<Step>)] }),
      );
      expect(view.of("r2", "data-call", "call_1").props["data-testid"]).toBe("t3-card");
      // Only the card that was left open looks for its element, to open it.
      const ids = looked.mock.calls.map(([id]) => id);
      expect(ids.some((id) => id.startsWith("card-t3-code"))).toBe(opened === "r2");
      await view.close();
    },
  );

  it("#5783: focus stays with its own run's action when its element is drawn again", async () => {
    const row = (run: string) =>
      `<details data-call="call_1" data-call-run="${run}"><summary id="${run}">Read</summary></details>`;
    const document = page(row("r1") + row("r2"));
    const transcript = conversation({ r1: [step("call_1")], r2: [step("call_1")] });
    const view = await chat(transcript);
    const held = document.getElementById("r2")!;
    const dom = document.defaultView as unknown as { Event: typeof Event };
    held.dispatchEvent(new dom.Event("focusin", { bubbles: true }));
    document.querySelector(".transcript")!.innerHTML = row("r1") + row("r2");
    const focused = vi.fn();
    for (const run of ["r1", "r2"]) document.getElementById(run)!.focus = () => void focused(run);
    await view.draw({ ...transcript });
    expect(focused.mock.calls).toEqual([["r2"]]);
    await view.close();
  });

  it("#5783: an open action stays open while its run goes on", async () => {
    const r1 = [step("call_1")];
    const works = step("call_1", { status: "running", endedAt: null, result: null });
    const view = await chat(conversation({ r1, r2: [works] }, "r2"));
    await view.open(view.of("r2", "data-call", "call_1"));
    const isOpen = () => view.of("r2", "data-call", "call_1").props.open as boolean;
    // Its call ends, another like it comes and the two are one group, a third has no step kept.
    await view.draw(conversation({ r1, r2: [step("call_1")] }, "r2"));
    expect(isOpen()).toBe(true);
    const both = [step("call_1"), step("call_2")];
    await view.draw(conversation({ r1, r2: both }, "r2"));
    expect(view.of("r2", "data-first", "call_1").props.open).toBe(true);
    expect(isOpen()).toBe(true);
    // The run ends, and later its steps are no longer kept: its rows still name the calls.
    await view.draw(conversation({ r1, r2: both }));
    expect(isOpen()).toBe(true);
    await view.draw(conversation({ r1, r2: [] }, undefined, { r1, r2: both }));
    expect(isOpen()).toBe(true);
    expect(view.of("r1", "data-call", "call_1").props.open).toBe(false);
    await view.close();
  });
});

describe("a step's file and its place in the chat", () => {
  const wrote = (path: string) =>
    step("call_1", {
      toolName: "write",
      files: { paths: [path], changed: true, created: null },
    } as Partial<Step>);
  const calls = () =>
    callSteps(conversation({ r1: [wrote("plan.md")], r2: [wrote("notes.md")], r3: [step("c9")] }));

  it("#5783: Open file opens its own run's file at its step, and only that step leads back", async () => {
    const asked: Array<[string, { step: StepRef; change: boolean }]> = [];
    const own = { runId: "r2", stepId: "tool:call_1" };
    const links = {
      filesOf: (call) => stepFiles(calls(), call),
      openFile: (path, from) => void asked.push([path, from]),
      back: { path: "notes.md", step: own },
      goBack: () => {},
    } as WorkLinks;
    const words = async (runId: string) => {
      let view!: Renderer;
      await act(() => {
        view = create(
          createElement(WorkLinksContext.Provider, {
            value: links,
            children: createElement(StepFileLinks, { call: { id: "call_1", runId } }),
          }),
        );
      });
      const buttons = view.root.findAll((node) => node.type === "button");
      buttons[0]!.props.onClick();
      return buttons.length;
    };
    expect(await words("r2")).toBe(2);
    expect(await words("r1")).toBe(1);
    expect(asked).toEqual([
      ["notes.md", { step: own, change: true }],
      ["plan.md", { step: { ...own, runId: "r1" }, change: true }],
    ]);
    // Of a run not known there are none while two runs use the id, nor of a step without files.
    expect(stepFiles(calls(), { id: "call_1" })).toBeNull();
    expect(stepFiles(calls(), { id: "c9", runId: "r3" })).toBeNull();
    // One file two runs wrote: only the step it was left from leads back.
    links.filesOf = (call) =>
      stepFiles(
        callSteps(conversation({ r1: [wrote("notes.md")], r2: [wrote("notes.md")] })),
        call,
      );
    expect([await words("r1"), await words("r2")]).toEqual([1, 2]);
  });

  const row = (run: string, by = "data-call") =>
    `<details class="run-line" data-run="${run}"><summary>Line</summary>
      <details class="action" ${by}="call_1" data-call-run="${run}" id="${run}-row"><summary id="${run}">Read</summary></details>
    </details>`;

  it.each(RUNS)("#5783: Show in chat goes to %s's step and leaves %s's closed", (mine, other) => {
    const document = page(row("r1") + row("r2"));
    const focused = vi.fn();
    for (const run of ["r1", "r2"]) document.getElementById(run)!.focus = () => void focused(run);
    expect(revealStep(KEY, { id: "call_1", runId: mine })).toBe(true);
    const open = (run: string) => {
      const key = actionKey({ id: "call_1", runId: run });
      return [viewKeys.run(run), viewKeys.call(key)].map((each) => readView(KEY, each));
    };
    expect(open(mine)).toEqual([true, true]);
    expect(open(other)).toEqual([undefined, undefined]);
    expect(readView(KEY, viewKeys.view(actionKey({ id: "call_1", runId: mine })))).toBe("readable");
    expect(focused.mock.calls).toEqual([[mine]]);
    expect(revealStep(KEY, { id: "call_1", runId: "gone" })).toBe(false);
  });

  it("#5783: Show in chat on a file's change names its own run's step, and Open file goes to it", async () => {
    const change = (runId: string, at: number): FileSource => ({
      ...{ stepId: "tool:call_1", toolCallId: "call_1", runId, action: "edit", at },
      ...{ status: "done", created: null },
    });
    const shown: StepRef[] = [];
    let view!: Renderer;
    await act(async () => {
      view = create(
        createElement(ChangesView, {
          ...{ bridge, engine: true, taskKey: KEY, path: "plan.md", name: "plan.md" },
          ...{ checkout: false, changes: [change("r2", 2), change("r1", 1)], now: 3 },
          focusStep: null,
          onShowInChat: (step: StepRef) => void shown.push(step),
        }),
      );
    });
    for (const button of view.root.findAll((node) => node.type === "button"))
      button.props.onClick();
    expect(shown.map((step) => [step.runId, step.stepId])).toEqual([
      ["r2", "tool:call_1"],
      ["r1", "tool:call_1"],
    ]);
    const blocks = view.root.findAll((node) => node.type === "section");
    expect(new Set(blocks.map((node) => node.props["data-step"])).size).toBe(2);
  });

  it("#5783: Show in chat opens the group its own run's step is in", () => {
    page(row("r1", "data-first") + row("r2", "data-first"));
    const key = (id: string, runId: string) => actionKey({ id, runId });
    for (const run of ["r1", "r2"])
      writeView(KEY, viewKeys.member(key("call_2", run)), key("call_1", run));
    expect(revealStep(KEY, { id: "call_2", runId: "r2" })).toBe(true);
    const fold = (run: string) => readView(KEY, viewKeys.fold(key("call_1", run)));
    expect([fold("r1"), fold("r2")]).toEqual([undefined, true]);
    expect(readView(KEY, viewKeys.run("r2"))).toBe(true);
  });

  it("#5783: the status line's way to a message's card goes to its own run's", () => {
    const card = (run: string) =>
      `<details class="peer-line" data-call="call_1" data-call-run="${run}"><summary id="${run}">Sent</summary></details>`;
    const document = page(card("r1") + card("r2"));
    const focused = vi.fn();
    for (const run of ["r1", "r2"]) document.getElementById(run)!.focus = () => void focused(run);
    expect(showAction({ id: "call_1", runId: "r2" })).toBe(true);
    expect(focused.mock.calls).toEqual([["r2"]]);
    expect(showAction({ id: "call_1", runId: "gone" })).toBe(false);
  });
});
