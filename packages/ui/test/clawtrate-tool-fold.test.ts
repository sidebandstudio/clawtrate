// A run that called a recognized Clawtrate tool folds its actions: while it runs they are under
// its live row, which opens in place to the action it is on (two lines: what it acts on in bold,
// then one plain sentence) and the earlier ones; once it ends, under one line, "2 actions · 0:04",
// with a chevron. A call waiting for the person stays in view; so does a failed call the run ended
// on. Every name and text is invented.

import {
  emptyActivity,
  groupFeed,
  newRun,
  type ActionCall,
  type Bot,
  type FeedEntry,
  type Run,
  type RunLine,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ActionEnvContext,
  CurrentAction,
  RunLineView,
  type ActionEnv,
} from "../src/actions/ActionCards.tsx";
import { quietFeed, viewGroups, type FeedRef } from "../src/actions/feed.tsx";
import { callsClawtrateTool, statusLineFor } from "../src/live.ts";
import { StatusLine } from "../src/StatusLine.tsx";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll(test: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): { root: Node }; act(work: () => void): void };
const NOW = 1_800_000_000_000;

const env: ActionEnv = {
  taskKey: "agent:otto:tides",
  sessionKey: "agent:otto:tides",
  ctx: {},
  stepOf: () => undefined,
  rawState: () => {
    throw new Error("Nothing is opened.");
  },
  lost: false,
  readOnly: false,
  effort: null,
  arriving: () => "first",
  drew: () => {},
  on: "this Mac",
};

let n = 0;
function call(name: string, args: Record<string, unknown> = {}, more: Partial<ActionCall> = {}) {
  n += 1;
  return {
    id: `call_${n}`,
    name,
    args,
    status: "returned",
    isError: false,
    text: "",
    details: null,
    commandBearing: false,
    startedAt: 1_000,
    endedAt: 1_600,
    fromHistory: false,
    ...more,
  } satisfies ActionCall;
}

function step(name: string, change: Partial<Step> = {}): Step {
  return {
    id: `tool:${name}`,
    kind: "tool",
    title: name,
    toolName: name,
    toolCallId: name,
    status: "done",
    startedAt: NOW,
    endedAt: NOW,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    args: {},
    ...change,
  };
}

/** A call the engine's record says its handler took, with the title it kept, if any. */
const ownCall = (tool: string, engineTitle?: string, more: Partial<ActionCall> = {}) =>
  call(
    `mcp__clawtrate__${tool}`,
    {},
    {
      engineTool: tool,
      ...(engineTitle === undefined ? {} : { engineTitle }),
      ...more,
    },
  );
const ownStep = (tool: string, change: Partial<Step> = {}): Step =>
  step(`mcp__clawtrate__${tool}`, { engineTool: tool, ...change });

const run = (steps: Step[], change: Partial<Run> = {}): Run =>
  newRun(
    "run-1",
    {
      state: "running",
      origin: "local",
      bound: true,
      reportedStartAt: NOW - 4_000,
      steps,
      ...change,
    },
    NOW - 4_000,
  );

function transcript(runs: Run[]): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "agent:otto:tides",
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: NOW,
    runs,
  };
}

const drawn = (element: ReactNode) => {
  let drawing!: { root: Node };
  act(() => {
    drawing = create(createElement(ActionEnvContext.Provider, { value: env }, element));
  });
  return drawing.root;
};
const text = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

describe("which runs fold", () => {
  it("a run that called a recognized Clawtrate tool, on the engine, and no other", () => {
    const render = ownStep("render_page");
    expect(callsClawtrateTool(run([step("exec"), render]), {}, true)).toBe(true);
    for (const steps of [
      [step("exec", { args: { command: "ls" } })],
      [ownStep("computer")],
      [ownStep("message_bot")],
      [ownStep("future_tool")],
      [step("mcp__other__render_page")],
      // Named as the engine's, but not in its record: an import, or another server.
      [step("mcp__clawtrate__render_page")],
    ])
      expect(callsClawtrateTool(run(steps), {}, true), steps[0]!.toolName!).toBe(false);
    expect(callsClawtrateTool(run([render]), {}, false)).toBe(false);
  });
});

describe("what stays in view in a folded run", () => {
  const action = (c: ActionCall): FeedEntry<FeedRef> => ({ type: "action", call: c });
  const read = ownCall("read_task");
  const failed = ownCall("render_page", undefined, { isError: true, text: "Script error." });
  const waiting = call("exec", { command: "rm -rf /srv/cache" }, { status: "waiting", text: null });
  const names = (groups: { type: string; call?: ActionCall }[]) =>
    groups.map((group) => (group.type === "action" ? group.call!.id : group.type));

  it("with commands shown, its actions fold like commands hidden, all but a waiting call", () => {
    const groups = groupFeed<FeedRef>([action(read), action(waiting)], {});
    const shown = viewGroups(groups, { commands: true, thinking: false, live: true }).shown;
    expect(names(shown)).toEqual([read.id, waiting.id]);
    const folded = viewGroups(groups, { commands: false, thinking: false, live: true });
    expect(names(folded.shown)).toEqual([waiting.id]);
    expect(names(folded.hidden)).toEqual([read.id]);
  });

  it("a failed call the run ended on stays in view with its error; an earlier one folds", () => {
    const earlier = ownCall("render_page", undefined, { isError: true, text: "Script error." });
    const groups = groupFeed<FeedRef>([action(earlier), action(read), action(failed)], {});
    const ended = quietFeed(groups, false, {}, (each) => each.id === failed.id);
    expect(names(ended.shown)).toEqual([failed.id]);
    expect(names(ended.hidden)).toEqual([earlier.id, read.id]);
    expect(names(quietFeed(groups, false, {}).shown)).toEqual([]);
  });
});

describe("the live row of a folded run", () => {
  const bot = { id: "otto", name: "Otto" } as Bot;
  const active = run([ownStep("render_page", { status: "running", engineTitle: "Tide tables" })]);
  const view = statusLineFor(active, transcript([active]), {
    connected: true,
    interactive: true,
    engine: true,
    quiet: false,
  });
  const line = (folded: boolean) =>
    renderToStaticMarkup(
      createElement(StatusLine, {
        bot,
        view,
        onShow: () => {},
        actions: 1,
        ...(folded
          ? {
              folded: {
                taskKey: env.taskKey,
                runId: active.id,
                body: createElement("p", null, "Actions"),
              },
            }
          : {}),
      }),
    );

  it("opens in place to the run's actions by its chevron, never bringing a card into view", () => {
    const html = line(true);
    expect(html).toMatch(/<button type="button" class="status-line"[^>]*aria-expanded="false"/);
    expect(html).toContain('aria-label="Otto, working: Rendering “Tide tables”."');
    expect(html).not.toContain("Show the action.");
    expect(html).toMatch(/<span class="status-meter">.*class="icon status-chevron".*<\/span>/);
    const panel = /aria-controls="([^"]+)"/.exec(html)![1]!;
    expect(html).toContain(`id="${panel}" class="status-panel" data-live-run="run-1"`);
    expect(html).toMatch(/class="status-panel"[^>]*hidden=""/);
    // With a single action: the time and the chevron, no count.
    expect(html).not.toContain("status-actions");
  });

  it("outside a folded run it stays the line that brings the card into view", () => {
    const html = line(false);
    expect(html).toContain("Show the action.");
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toContain("status-chevron");
    expect(html).not.toContain("status-panel");
  });
});

describe("a folded run's line", () => {
  const ended = (actions: number, worked: number | null): RunLine => ({
    label: "Worked for 4s",
    actions,
    shown: actions,
    failed: 0,
    problems: [],
    text: `Worked for 4s · ${actions} actions`,
    worked,
  });
  const summary = (root: Node) => root.findAll((node) => node.type === "summary")[0]!;

  it("is the actions and the time in a pill with the chevron, the count from the second", () => {
    const two = drawn(
      createElement(RunLineView, {
        runId: "run-1",
        line: ended(2, 4_500),
        model: null,
        fold: true,
      }),
    );
    expect(summary(two).props["aria-label"]).toBe("2 actions · 0:04");
    expect(summary(two).props.className).toBe("event-line tool-fold");
    expect(text(summary(two))).toBe("2 actions0:04");
    const one = drawn(
      createElement(RunLineView, {
        runId: "run-1",
        line: ended(1, 4_500),
        model: null,
        fold: true,
      }),
    );
    expect(summary(one).props["aria-label"]).toBe("1 action · 0:04");
    expect(text(summary(one))).toBe("0:04");
  });

  it("of one action is that action's finished row: the mark, its words, then the time", () => {
    const render = ownCall("render_page", "Tide tables");
    const one = drawn(
      createElement(RunLineView, {
        runId: "run-1",
        line: ended(1, 4_500),
        model: null,
        fold: true,
        single: render,
      }),
    );
    expect(summary(one).props["aria-label"]).toBe("Rendered “Tide tables” · Clawtrate · 0:04");
    expect(text(summary(one))).toBe("Rendered “Tide tables”0:04");
    // A call that failed keeps the pill: the call itself stays in view with its error, and the
    // line never counts it (#3888).
    const failed = drawn(
      createElement(RunLineView, {
        runId: "run-1",
        line: { ...ended(1, 4_500), failed: 1 },
        model: null,
        fold: true,
        single: { ...render, isError: true, text: "Script error." },
      }),
    );
    expect(summary(failed).props["aria-label"]).toBe("1 action · 0:04");
    expect(text(summary(failed))).toBe("0:04");
  });

  it("is the run line as it was for a run with no Clawtrate tool", () => {
    const plain = drawn(
      createElement(RunLineView, { runId: "run-1", line: ended(2, 4_500), model: null }),
    );
    expect(summary(plain).props["aria-label"]).toBe("Worked for 4s · 2 actions");
    expect(summary(plain).props.className).toBe("event-line");
  });

  it("#3888: never says how many of the run's actions failed, drawn or read", () => {
    const line = {
      ...ended(3, 4_500),
      label: "Couldn't finish after 4s",
      shown: 2,
      failed: 2,
      problems: ["1 unavailable"],
      text: "Couldn't finish after 4s · 3 actions · 2 shown · 2 failed · 1 unavailable",
    };
    const plain = drawn(createElement(RunLineView, { runId: "run-1", line, model: null }));
    expect(summary(plain).props["aria-label"]).toBe(
      "Couldn't finish after 4s · 3 actions · 2 shown · 1 unavailable",
    );
    expect(text(summary(plain))).not.toContain("failed");
    const fold = drawn(
      createElement(RunLineView, { runId: "run-1", line, model: null, fold: true }),
    );
    expect(summary(fold).props["aria-label"]).toBe("3 actions · 0:04 · 1 unavailable");
    expect(text(summary(fold))).not.toContain("failed");
  });
});

describe("the action an opened live row is on", () => {
  const facts = (c: ActionCall) => {
    const root = drawn(
      createElement(CurrentAction, { member: { call: c, thought: null }, revision: 0 }),
    );
    return root.findAll((node) => node.type === "summary")[0]!.props["aria-label"];
  };

  it("names what it acts on in bold, then one plain sentence", () => {
    const running = { status: "running" as const, text: null, endedAt: null };
    expect(facts(ownCall("render_page", "Tide tables", running))).toBe(
      "Tide tables. Still running.",
    );
    expect(facts(ownCall("render_page", undefined, running))).toBe("An HTML page. Still running.");
    expect(facts(ownCall("read_task"))).toBe("A task. Done.");
    expect(facts(ownCall("render_page", undefined, { isError: true, text: "Script error." }))).toBe(
      "An HTML page. Script error.",
    );
  });

  it("#4327: names the task a message went to, or a task, and the tasks it listed", () => {
    expect(facts(ownCall("message_task", "Garden plan"))).toBe("Garden plan. Done.");
    expect(facts(ownCall("message_task"))).toBe("A task. Done.");
    expect(facts(ownCall("list_tasks"))).toBe("Tasks. Done.");
  });

  it("keeps a command's whole line in bold", () => {
    const command = call(
      "exec",
      { command: "wc -l tides.csv" },
      { status: "running", text: null, endedAt: null, commandBearing: true },
    );
    expect(facts(command)).toBe("Running wc -l tides.csv. Still running.");
  });
});
