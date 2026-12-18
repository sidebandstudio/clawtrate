// In a narrow column a command card's line is one run of text in one typeface, "Ran cat
// AGENTS.md", not its program beside the icon and the rest on the next line (#2811). A long one
// wraps over two lines and ends with an ellipsis; opened, it is whole. Every text is invented.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ActionCall } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { ActionEnvContext, ActionGroup, type ActionEnv } from "../src/actions/ActionCards.tsx";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll(test: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Node };
  act(work: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync(new URL("../src/actions/actions.css", import.meta.url), "utf8");
const narrow = css.slice(css.indexOf("@container cards (max-width: 560px)"));

const env: ActionEnv = {
  taskKey: "agent:otto:notes",
  sessionKey: "agent:otto:notes",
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
};

const call = (id: string, name: string, args: Record<string, unknown>): ActionCall => ({
  id,
  name,
  args,
  status: "returned",
  isError: false,
  text: "ok",
  details: name === "exec" ? { exitCode: 0 } : {},
  commandBearing: name === "exec",
  startedAt: 1_000,
  endedAt: 1_600,
  fromHistory: true,
});

const drawn = (c: ActionCall, context = env) => {
  let drawing!: ReturnType<typeof create>;
  act(() => {
    drawing = create(
      createElement(
        ActionEnvContext.Provider,
        { value: context },
        createElement(ActionGroup, { members: [{ call: c, thought: null }], revision: 0 }),
      ),
    );
  });
  return drawing.root;
};
const classed = (node: Node, name: string) => node.findAll((each) => each.props.className === name);
/** The Clawtrate marks drawn, by their element and their name. */
const marks = (node: Node) =>
  node.findAll(
    (each) =>
      each.type === "span" &&
      each.props.className === "clawtrate-mark" &&
      each.props["aria-label"] === "Clawtrate",
  );

/** The CSS block of one selector inside the narrow container query. */
const rule = (selector: string) => {
  const at = narrow.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return narrow.slice(at, narrow.indexOf("}", at));
};

describe("#2811 F-430: a narrow command card keeps its command on one line", () => {
  it("marks a command card, and holds its sentence and detail in one line", () => {
    const card = drawn(call("c1", "exec", { command: "cat AGENTS.md" }));
    const [details] = card.findAll((each) => each.type === "details");
    expect(details!.props["data-command"]).toBe("");
    const [line] = card.findAll((each) => each.props.className === "action-line");
    expect(classed(line!, "action-object").map((each) => each.children)).toEqual([["cat"]]);
    expect(classed(line!, "mono").map((each) => each.children)).toEqual([["AGENTS.md"]]);
    const [read] = drawn(call("c2", "read", { path: "notes/space.md" })).findAll(
      (each) => each.type === "details",
    );
    expect(read!.props["data-command"]).toBeUndefined();
  });

  it("draws the line as one clamped run, the program and the rest in the mono face", () => {
    expect(rule(".action[data-command] .action-line")).toContain("-webkit-line-clamp: 2");
    expect(rule(".action[data-command] :is(.action-sentence, .action-detail)")).toContain(
      "display: inline",
    );
    expect(rule(".action[data-command] :is(.action-object, .action-detail .mono)")).toContain(
      "font-family: var(--font-mono)",
    );
    const open = rule(".action[open][data-command] .action-line");
    expect(open).toContain("display: block");
    expect(open).toContain("user-select: text");
  });
});

describe("the engine's own tool rows", () => {
  const engine = { ...env, on: "this Mac" };
  const tools = [
    ["rename_bot", "rename the bot", "Renaming the bot", "Renamed the bot"],
    [
      "set_bot_picture",
      "change the bot's picture",
      "Changing the bot's picture",
      "Changed the bot's picture",
    ],
    ["send_file", "send a file", "Sending a file", "Sent a file"],
    ["preview_page", "preview a page", "Previewing a page", "Previewed a page"],
    ["render_page", "render an HTML page", "Rendering an HTML page", "Rendered an HTML page"],
    ["ask_question", "ask a question", "Asking a question", "Asked a question"],
    ["start_task", "start a task", "Starting a task", "Started a task"],
    ["message_bot", "message a bot", "Messaging a bot", "Messaged a bot"],
    ["read_task", "read a task", "Reading a task", "Read a task"],
    ["schedule_check_in", "schedule a routine", "Scheduling a routine", "Scheduled a routine"],
    ["make_bot", "create a bot", "Creating a bot", "Created a bot"],
    ["computer", "use the computer", "Using the computer", "Used the computer"],
    ["future_tool", "use a tool", "Using a tool", "Used a tool"],
  ] as const;
  it.each(tools)("names %s from its code in each state", (name, base, running, done) => {
    for (const [prefix, status, isError, label] of [
      ["clawtrate: ", "running", false, running],
      ["mcp__clawtrate__", "returned", false, done],
      ["clawtrate: ", "returned", true, `Couldn't ${base}`],
      [
        "mcp__clawtrate__",
        "stopped",
        false,
        `Stopped ${running[0]!.toLowerCase()}${running.slice(1)}`,
      ],
    ] as const) {
      const row = drawn(
        {
          ...call(name, prefix + name, {}),
          status,
          isError,
          text: "Creating a different bot",
          startedAt: null,
        },
        engine,
      );
      expect(marks(row)).toHaveLength(1);
      expect(classed(row, "action-object")[0]!.children).toEqual([label]);
      // Its name is its status alone; what it acted on and its state are its description (#3376).
      const summary = row.findAll((node) => node.type === "summary")[0]!;
      expect(summary.props["aria-label"]).toBe(`${label} · Clawtrate`);
      expect(summary.props["aria-description"]).toBe(
        isError
          ? "Creating a different bot"
          : status === "stopped"
            ? undefined
            : status === "running"
              ? "running"
              : "done",
      );
    }
  });

  it.each(["failed", "stopped"] as const)(
    "only an ordinary tool repeats %s in a badge",
    (state) => {
      const row = (name: string) =>
        drawn(
          {
            ...call("step", name, {}),
            status: state === "failed" ? "returned" : "stopped",
            isError: state === "failed",
            text: "Task not found.",
            runStopped: true,
          },
          engine,
        );
      const own = row("clawtrate: read_task");
      const other = row("other: read_task");
      expect(classed(other, "glyph")[0]!.props["data-state"]).toBe(state);
      expect(classed(own, "glyph")).toHaveLength(0);
      const label = state === "failed" ? "Couldn't read a task" : "Stopped reading a task";
      // The reason a call failed is said after the name, as its description (#3376).
      const summary = own.findAll((node) => node.type === "summary")[0]!;
      expect(summary.props["aria-label"]).toBe(`${label} · Clawtrate`);
      expect(summary.props["aria-description"]).toBe(
        state === "failed" ? "Task not found." : undefined,
      );
    },
  );

  it("#3376: a row with no label of its own is named the same way, its words then Clawtrate", () => {
    const row = drawn(
      { ...call("read", "clawtrate: read_task", {}), details: { status: "blocked" } },
      engine,
    );
    const summary = row.findAll((node) => node.type === "summary")[0]!;
    expect(summary.props["aria-label"]).toBe("Blocked by policy · Clawtrate");
    expect(summary.props["aria-description"]).toBe("not run");
  });

  it.each([
    ["waiting", null, "Waiting to read a task"],
    ["returned", { status: "approval-pending" }, "Waiting to read a task"],
    ["returned", { status: "forbidden" }, "Declined to read a task"],
    ["returned", { code: "confirmation_required" }, "Declined to read a task"],
  ] as const)("uses the row's code for %s with %j", (status, details, label) => {
    const row = drawn({ ...call("read", "clawtrate: read_task", {}), status, details }, engine);
    expect(classed(row, "action-object")[0]!.children).toEqual([label]);
  });

  it("a tool with no row of its own says the title its own arguments or result name", () => {
    const label = (name: string, change: Partial<ActionCall>, args: Record<string, unknown> = {}) =>
      classed(
        drawn({ ...call("t", `mcp__clawtrate__${name}`, args), ...change }, engine),
        "action-object",
      )[0]!.children;
    const title = { title: "Tide tables" };
    expect(label("render_page", { status: "running", text: null }, title)).toEqual([
      "Rendering “Tide tables”",
    ]);
    expect(label("render_page", {}, title)).toEqual(["Rendered “Tide tables”"]);
    expect(label("render_page", { isError: true }, title)).toEqual([
      "Couldn't render an HTML page",
    ]);
    const result = JSON.stringify({ id: "t-1", title: "Harbour notes", status: "idle" });
    expect(label("read_task", { text: result })).toEqual(["Read task “Harbour notes”"]);
    // Never from words: the result's text, a page preview's argument, or a tool with its own row.
    expect(label("render_page", { text: "Rendered “Tide tables”" })).toEqual([
      "Rendered an HTML page",
    ]);
    expect(label("preview_page", {}, title)).toEqual(["Previewed a page"]);
    expect(label("start_task", {}, title)).toEqual(["Started a task"]);
  });

  it("a failed call's words alone never mean a refusal", () => {
    const row = drawn(
      {
        ...call("read", "clawtrate: read_task", {}),
        isError: true,
        text: '{"status":"forbidden"}',
      },
      engine,
    );
    expect(classed(row, "action-object")[0]!.children).toEqual(["Couldn't read a task"]);
  });

  it("leaves other servers, ordinary calls, prose and app commands alone", () => {
    for (const name of [
      "make_bot",
      "mcp__other__make_bot",
      "mcp__clawtrate_extra__make_bot",
      "mcp__clawtrate__other__make_bot",
      "clawtrate_extra: make_bot",
      "CLAWTRATE: make_bot",
      "clawtrate: make_bot!",
      "clawtrate: make_bot now",
      "clawtrate: ",
      "clawtrate:  make_bot",
      `mcp__clawtrate__${"a".repeat(74)}`,
      "clawtrate_make_bot",
      "read",
      "I called mcp__clawtrate__make_bot",
      "/theme",
      "Designing…",
    ]) {
      const row = drawn(
        {
          ...call("other", name, { description: "clawtrate: make_bot" }),
          text: "mcp__clawtrate__make_bot",
          gatewayTitle: "clawtrate: make_bot",
        },
        engine,
      );
      expect(marks(row), name).toHaveLength(0);
    }
    const gateway = drawn(call("other", "clawtrate: make_bot", {}));
    expect(marks(gateway)).toHaveLength(0);
  });
});
