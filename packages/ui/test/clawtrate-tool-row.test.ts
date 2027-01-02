// The live line of a recognized Clawtrate tool with no row of its own: drawn as its tool row, the
// Clawtrate mark in the bot's place, the verb and the title the engine's record kept for the call,
// and a pill whose count starts at the second action. Every other call keeps its line: an
// unknown tool, a command that names a product, a message to another bot, the computer. With
// "Show commands" off a shell run says "Using the computer"; on, "Running commands". Every text
// is invented.

import {
  emptyActivity,
  type ActionCall,
  newRun,
  type Bot,
  type Run,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusLine } from "../src/StatusLine.tsx";
import {
  appToRetry,
  clawtrateToolName,
  clawtrateToolRow,
  engineToolOf,
  statusLineFor,
  type StatusLineView,
} from "../src/live.ts";

const NOW = 1_800_000_000_000;

// Each run here started 4 seconds before NOW, and the line shows how long it has gone on: 1:05.
beforeEach(() => void vi.useFakeTimers({ now: NOW + 61_000, toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

function transcript(runs: Run[]): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "agent:otto:a",
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: NOW,
    runs,
  };
}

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

function step(name: string, args: Record<string, unknown> = {}, change: Partial<Step> = {}): Step {
  return {
    id: `tool:${name}`,
    kind: "tool",
    title: name,
    toolName: name,
    toolCallId: name,
    status: "running",
    startedAt: NOW,
    endedAt: null,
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
    args,
    ...change,
  };
}

/**
 * A call the engine's record says its own handler took (`Step.engineTool`), with the title it kept
 * once known. Its name is as Claude Code gives it; the record alone makes it the engine's.
 */
const own = (tool: string, engineTitle?: string, change: Partial<Step> = {}): Step =>
  step(
    `mcp__clawtrate__${tool}`,
    {},
    {
      engineTool: tool,
      ...(engineTitle === undefined ? {} : { engineTitle }),
      ...change,
    },
  );

const engine = { connected: true, interactive: true, engine: true };
const viewOf = (steps: Step[], options: Partial<Parameters<typeof statusLineFor>[2]> = {}) => {
  const active = run(steps);
  return statusLineFor(active, transcript([active]), { ...engine, ...options });
};

const bot = { id: "otto", name: "Otto" } as Bot;
const drawn = (view: StatusLineView, actions: number) =>
  renderToStaticMarkup(createElement(StatusLine, { bot, view, onShow: null, actions }));

describe("which calls the live line draws as a Clawtrate tool row", () => {
  it("a recognized Clawtrate tool with no row of its own gets the row and the mark", () => {
    for (const quiet of [true, false]) {
      const view = viewOf([own("render_page", "Tide tables")], { quiet });
      expect(view).toMatchObject({
        tool: "clawtrate",
        phrase: "Rendering “Tide tables”",
        state: "working",
      });
      const html = drawn(view, 1);
      expect(html).toContain('class="clawtrate-mark"');
      expect(html).toContain('data-tool="clawtrate"');
      // The mark stands where the bot was; the bot stays named in the line's name.
      expect(html).not.toContain('class="presence"');
      expect(html).toContain('aria-label="Otto, working: Rendering “Tide tables”."');
      // The light is a copy of the words that nothing reads out.
      expect(html).toContain('<span class="status-sweep" aria-hidden="true">');
    }
  });

  it.each([
    ["an unknown tool of the engine's", own("future_tool"), "Using a tool"],
    [
      "a shell command that names a product",
      step("exec", { command: "clawtrate render_page --title 'Tide tables'" }),
      "Using the computer",
    ],
    ["a message to another bot", own("message_bot"), "Messaging a bot"],
    ["a computer action", own("computer"), "Using the computer"],
    ["a question", own("ask_question"), "Asking a question"],
    ["a started task", own("start_task"), "Starting a task"],
    [
      "another server's tool",
      step("mcp__other__render_page", { title: "Tide tables" }),
      "Using tools",
    ],
  ])(
    "%s keeps its own line, with the bot at its desk, where a Clawtrate tool gets its row",
    (_, each, phrase) => {
      const view = viewOf([each], { quiet: true });
      expect(view.tool).toBeUndefined();
      expect(view.phrase).toBe(phrase);
      const html = drawn(view, 1);
      expect(html).toContain('class="presence"');
      expect(html).not.toContain("clawtrate-mark");
      // The same place, the same run, a page rendering instead: the row.
      const tool = viewOf([{ ...each, ...own("render_page"), id: each.id }], { quiet: true });
      expect(tool.tool).toBe("clawtrate");
      expect(drawn(tool, 1)).toContain('class="clawtrate-mark"');
    },
  );

  it("#8736: the checking line follows the engine's turn, also before a tool receipt, and gives way to Stop", () => {
    const waiting = step("clawtrate: make_app");
    const checkingApp = "run-1";
    expect(viewOf([waiting], { checkingApp, quiet: true })).toMatchObject({
      phrase: "Still checking the app",
      tool: "clawtrate",
    });
    expect(viewOf([waiting], { checkingApp: "earlier" }).tool).toBeUndefined();
    expect(viewOf([waiting], { checkingApp, engine: false }).tool).toBeUndefined();
    const stopping = run([waiting], { state: "stopping" });
    expect(statusLineFor(stopping, transcript([stopping]), { ...engine, checkingApp }).phrase).toBe(
      "Stopping…",
    );
  });

  it("#8736: only an unpublished app the bot has not since fixed offers another try", () => {
    const text = "The app isn't published yet.";
    const result = { text, totalChars: text.length };
    const failed = own("make_app", undefined, { status: "failed", result });
    const ended = (...steps: Step[]) => run(steps, { state: "completed" });
    expect(appToRetry(ended(failed, own("read_task", undefined, { status: "done" })))).toEqual({
      runId: "run-1",
      callId: failed.toolCallId,
    });
    expect(appToRetry(run([failed]))).toBeUndefined();
    expect(appToRetry(ended(failed, own("make_app", "Lifts", { status: "done" })))).toBeUndefined();
    expect(appToRetry(ended(step("make_app", {}, { status: "failed", result })))).toBeUndefined();
    expect(
      appToRetry(
        ended({
          ...failed,
          result: { ...result, text: "The app's code has a mistake for the bot to put right." },
        }),
      ),
    ).toBeUndefined();
  });

  it("#6984: the app guide says an app is being worked on until the next call", () => {
    const guide = own("list_apps", "App guide", { status: "done" });
    expect(viewOf([guide]).phrase).toBe("Working on an app");
    expect(viewOf([guide, own("make_app")], { quiet: true }).phrase).toBe("Making an app");
    expect(viewOf([guide, own("list_apps", undefined, { status: "done" })]).phrase).toBe(
      "Thinking",
    );
    expect(viewOf([{ ...guide, status: "failed" }]).phrase).toBe("Thinking");
    expect(viewOf([guide], { engine: false }).phrase).toBe("Thinking");
  });

  it("#49: a look at whether T3 Code is on says so, and a list of a project's threads says that", () => {
    const row = (title?: string) => {
      const { engineTitle, ...call } = own("list_t3_threads", title);
      return clawtrateToolRow({ ...call, name: "", engineTitle } as never, {}, true);
    };
    expect(row("T3 Code")).toMatchObject({
      action: "check whether T3 Code is on",
      running: "Checking whether T3 Code is on",
      done: "Checked whether T3 Code is on",
    });
    expect(row()).toMatchObject({ done: "Listed the T3 Code threads", title: null });
  });

  it("#9096: the row of a bot turning T3 Code on or off says which, and when it was so already", () => {
    const row = (title: string, more: object = {}) => {
      const { engineTitle, ...call } = own("set_t3_code", title);
      return clawtrateToolRow({ ...call, ...more, name: "", engineTitle } as never, {}, true);
    };
    expect(row("on")).toMatchObject({
      action: "turn T3 Code on",
      running: "Turning T3 Code on",
      done: "Turned T3 Code on",
    });
    expect(row("off")).toMatchObject({ done: "Turned T3 Code off" });
    expect(row("on", { existed: true })).toMatchObject({ done: "T3 Code was already on" });
  });

  it("#3190: a call named as the engine's tool that its record does not hold keeps its own line", () => {
    const named = step("mcp__clawtrate__render_page", { title: "Tide tables" });
    const view = viewOf([named], { quiet: true });
    expect(view.tool).toBeUndefined();
    expect(view.phrase).toBe("Using tools");
    expect(drawn(view, 1)).toContain('class="presence"');
    expect(drawn(view, 1)).not.toContain("clawtrate-mark");
    // The same call, recorded as the engine's: the row.
    const recorded = viewOf([{ ...named, engineTool: "render_page" }], { quiet: true });
    expect(recorded.tool).toBe("clawtrate");
    expect(drawn(recorded, 1)).toContain('class="clawtrate-mark"');
  });

  it("the same tool on a gateway connection keeps its own line", () => {
    const render = [own("render_page", "Tide tables")];
    expect(viewOf(render, { engine: false }).tool).toBeUndefined();
    expect(viewOf(render).tool).toBe("clawtrate");
  });

  it("#3190: the mark follows the engine's record alone, never a name or words that name it", () => {
    // Whatever the program called it, the record says which tool the engine took.
    for (const name of ["mcp__clawtrate__render_page", "clawtrate_render_page", "render_page"])
      expect(engineToolOf({ name, engineTool: "render_page" } as never), name).toBe("render_page");
    // Without the record, no name makes it the engine's: not its own spelling of the tool, and not
    // one an import or another server under the same name left.
    for (const name of [
      "mcp__clawtrate__render_page",
      "clawtrate: render_page",
      "exec",
      "I called mcp__clawtrate__render_page",
    ])
      expect(engineToolOf({ name } as never), name).toBeNull();
    // A reply that says it is rendering, while a command runs, is no tool row.
    const view = viewOf([step("exec", { command: "ls" })], { quiet: true });
    const said = { ...run([]), text: "Rendering “Tide tables”" };
    expect(view.tool).toBeUndefined();
    expect(statusLineFor(said, transcript([said]), engine).tool).toBeUndefined();
  });
});

describe("#3571: a brief's two calls", () => {
  it.each([
    ["start_brief", "gather your brief", "Gathering your brief", "Gathered your brief"],
    ["publish_brief", "write your brief", "Writing your brief", "Wrote your brief"],
    ["propose_brief", "propose a brief", "Proposing a brief", "Proposed a brief"],
  ])("%s gets its words on its row and on the live line", (tool, action, running, done) => {
    const call = { name: `mcp__clawtrate__${tool}`, args: {}, engineTool: tool } as ActionCall;
    expect(clawtrateToolRow(call, {}, true)).toEqual({ action, running, done, title: null });
    const view = viewOf([own(tool)], { quiet: true });
    expect(view).toMatchObject({ tool: "clawtrate", phrase: running });
    expect(drawn(view, 1)).toContain('class="clawtrate-mark"');
  });

  it.each(["start_brief", "publish_brief"])(
    "%s's opened row names what it acts on: Your brief, running and done",
    (tool) => {
      for (const status of ["running", "completed"] as const) {
        const call = {
          name: `mcp__clawtrate__${tool}`,
          args: {},
          status,
          engineTool: tool,
        } as unknown as ActionCall;
        const row = clawtrateToolRow(call, {}, true)!;
        expect(clawtrateToolName(row, call), status).toBe("Your brief");
      }
    },
  );

  it("names no title, whatever the record kept", () => {
    const call = {
      name: "mcp__clawtrate__publish_brief",
      args: {},
      engineTool: "publish_brief",
      engineTitle: "Your brief",
    } as ActionCall;
    expect(clawtrateToolRow(call, {}, true)).toMatchObject({
      running: "Writing your brief",
      done: "Wrote your brief",
      title: null,
    });
  });

  it("another server's tool of the same name, and a gateway connection, keep their own line", () => {
    for (const tool of ["start_brief", "publish_brief"]) {
      const other = viewOf([step(`mcp__other__${tool}`)], { quiet: true });
      expect(other.tool).toBeUndefined();
      expect(other.phrase).not.toMatch(/brief/);
      expect(viewOf([own(tool)], { engine: false }).tool).toBeUndefined();
    }
  });
});

describe("a Clawtrate tool row's title", () => {
  const row = (tool: string, engineTitle?: string, change: Partial<ActionCall> = {}) =>
    clawtrateToolRow(
      {
        id: tool,
        name: `mcp__clawtrate__${tool}`,
        args: {},
        status: "returned",
        isError: false,
        text: "",
        details: null,
        commandBearing: false,
        startedAt: NOW,
        endedAt: null,
        fromHistory: false,
        engineTool: tool,
        ...(engineTitle === undefined ? {} : { engineTitle }),
        ...change,
      },
      {},
      true,
    );

  it("#3190: comes from the engine's record of the call", () => {
    expect(row("render_page", "Tide tables")).toMatchObject({
      running: "Rendering “Tide tables”",
      done: "Rendered “Tide tables”",
      title: "Tide tables",
    });
    expect(row("send_file", "ferry-times.pdf")).toMatchObject({
      running: "Sending “ferry-times.pdf”",
      done: "Sent “ferry-times.pdf”",
    });
    expect(row("schedule_check_in", "Morning tide check")?.running).toBe(
      "Scheduling “Morning tide check”",
    );
    expect(row("make_bot", "Wren")?.running).toBe("Creating “Wren”");
    expect(row("read_task", "Harbour notes")).toMatchObject({
      done: "Read task “Harbour notes”",
      title: "Harbour notes",
    });
  });

  it("#4327: says a message to a task with the task's title, or without one that it is a task, and that tasks were listed", () => {
    expect(row("message_task", "Garden plan")).toEqual({
      action: "message a task",
      running: "Messaging task “Garden plan”",
      done: "Messaged task “Garden plan”",
      title: "Garden plan",
    });
    expect(row("message_task")).toEqual({
      action: "message a task",
      running: "Messaging a task",
      done: "Messaged a task",
      title: null,
    });
    // The list acts on no one task, so it says no title.
    for (const title of [undefined, "Garden plan"])
      expect(row("list_tasks", title)).toEqual({
        action: "list tasks",
        running: "Listing tasks",
        done: "Listed tasks",
        title: null,
      });
  });

  it("#3546: says a remember that found its item already there made nothing", () => {
    expect(row("remember", "Keeps a weekly plan.")?.done).toBe("Remembered “Keeps a weekly plan.”");
    expect(row("remember", "Keeps a weekly plan.", { existed: true })).toMatchObject({
      done: "Already remembered “Keeps a weekly plan.”",
      title: "Keeps a weekly plan.",
    });
  });

  it("#7457: a widget action names the widget the engine confirmed", () => {
    expect(row("make_widget", "Next up")?.done).toBe("Made the widget Next up");
    expect(row("update_widget", "Next up")?.done).toBe("Updated the widget Next up");
    expect(row("widget_guide")?.done).toBe("Read the widget guide");
  });

  it("#6634: says what a call did in an app as the engine worded it, and names one made or changed", () => {
    const said = "Added Bench press, 185 lb, to Workout tracker";
    expect(row("change_app_records", said)).toMatchObject({
      ...{ running: "Changing an app's entries", done: said, title: said },
    });
    expect(row("make_app", "Workout tracker")?.done).toBe("Made “Workout tracker”");
    expect(row("revise_app", "Workout tracker")?.done).toBe("New design for Workout tracker");
    expect(row("revise_app", "Workout tracker", { existed: true })?.done).toBe(
      "Already changed an app's design",
    );
  });

  it("#5686: says a make_bot that made nothing suggested a bot", () => {
    expect(row("make_bot")?.done).toBe("Created a bot");
    expect(row("make_bot", undefined, { existed: true })?.done).toBe("Suggested a bot");
  });

  it.each([
    ["schedule_check_in", "Scheduled a routine", "Already scheduled a routine"],
    ["send_file", "Sent a file", "Already sent a file"],
    ["render_page", "Rendered an HTML page", "Already rendered an HTML page"],
    ["start_brief", "Gathered your brief", "Already gathered your brief"],
    ["publish_brief", "Wrote your brief", "Already wrote your brief"],
    ["propose_brief", "Proposed a brief", "Already proposed a brief"],
    ["propose_bot_team", "Proposed a bot team", "Already proposed a bot team"],
  ])(
    "#4233: a retry's %s that found what the first run made says it was there",
    (tool, made, found) => {
      expect(row(tool)?.done).toBe(made);
      // Only what the finished row says changes.
      expect(row(tool, undefined, { existed: true })).toMatchObject({
        running: row(tool)!.running,
        done: found,
        title: null,
      });
    },
  );

  it("#3190: is never read from the call's arguments or result", () => {
    const args = { title: "Tide tables" };
    expect(row("render_page", undefined, { args })?.running).toBe("Rendering an HTML page");
    const text = JSON.stringify({ id: "t-1", title: "Harbour notes", status: "idle" });
    expect(row("read_task", undefined, { text })).toMatchObject({
      done: "Read a task",
      title: null,
    });
  });

  it("#9603: a file that couldn't be sent is named", () => {
    const failed = { isError: true, text: "No such file." };
    expect(row("send_file", "ferry.csv", failed)?.failed).toBe("Couldn't send “ferry.csv”");
    expect(row("send_file", undefined, failed)).not.toHaveProperty("failed");
  });

  it("#3190: is left out when the record has none, keeping the verb and object", () => {
    expect(row("render_page")).toMatchObject({
      running: "Rendering an HTML page",
      done: "Rendered an HTML page",
      title: null,
    });
    // A page preview carries no title of its own; a blank one is none.
    expect(row("preview_page", "Tide tables")?.running).toBe("Previewing a page");
    expect(row("render_page", "   ")?.running).toBe("Rendering an HTML page");
    expect(row("rename_bot", "Pip")?.running).toBe("Renaming the bot");
  });

  it("is one line, cut at 60 characters", () => {
    const long = `${"Harbour ".repeat(12)}\ntides`;
    const title = row("render_page", long)!.title!;
    expect(title).not.toContain("\n");
    expect(title).toHaveLength(60);
    expect(title.endsWith("…")).toBe(true);
  });

  it("is never read from the bot's reply", () => {
    const active = {
      ...run([own("render_page")]),
      text: "Rendering “Tide tables” now.",
    };
    const view = statusLineFor(active, transcript([active]), engine);
    expect(view).toMatchObject({ tool: "clawtrate", phrase: "Rendering an HTML page" });
  });
});

describe("the count", () => {
  const tool = viewOf([own("render_page", "Tide tables")]);
  const desk = viewOf([step("exec", { command: "ls" })], { quiet: true });

  it("appears on a tool row from the second action, in its pill with the time", () => {
    const first = drawn(tool, 1);
    expect(first).not.toContain("status-actions");
    expect(first).toContain('<span class="status-meter">');
    expect(first).toContain('<span class="status-elapsed" aria-hidden="true">1:05</span>');
    const second = drawn(tool, 2);
    expect(second).toContain(
      '<span class="status-actions" data-testid="status-actions">2 actions</span>',
    );
    expect(second).toContain('<i aria-hidden="true"></i>');
  });

  it("appears on the bot's status line from the first, where a tool row has none yet", () => {
    expect(drawn(desk, 1)).toContain(
      '<span class="status-actions" data-testid="status-actions">· 1 action</span>',
    );
    expect(drawn(desk, 1)).not.toContain("status-meter");
    expect(drawn(tool, 1)).not.toContain("status-actions");
  });
});

describe("a shell run's words by the Show commands setting", () => {
  const command = step("exec", { command: "/bin/zsh -lc 'du -sh /srv/media/*'" });

  it("says Using the computer with commands hidden, Running commands with them shown", () => {
    expect(viewOf([command], { quiet: true }).phrase).toBe("Using the computer");
    expect(viewOf([command], { quiet: false })).toMatchObject({
      phrase: "Running commands",
      callId: "exec",
    });
  });

  it("keeps each other call's own words with commands shown", () => {
    expect(viewOf([step("read", { path: "a.log" })], { quiet: false }).phrase).toBe(
      "Reading a.log",
    );
    expect(viewOf([command], { quiet: false }).phrase).toBe("Running commands");
  });

  it("keeps the command's own words where the client does not say whether commands are shown", () => {
    expect(viewOf([command]).phrase).toBe("Running zsh");
    expect(viewOf([command], { quiet: false }).phrase).toBe("Running commands");
  });
});
