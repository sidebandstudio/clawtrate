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

/** A call the engine's record says its handler took: `engineTool` alone makes it the engine's. */
const own = (id: string, tool: string, name = `mcp__clawtrate__${tool}`): ActionCall => ({
  ...call(id, name, {}),
  engineTool: tool,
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
    ["list_tasks", "list tasks", "Listing tasks", "Listed tasks"],
    ["message_task", "message a task", "Messaging a task", "Messaged a task"],
    ["schedule_check_in", "schedule a routine", "Scheduling a routine", "Scheduled a routine"],
    ["make_bot", "create a bot", "Creating a bot", "Created a bot"],
    ["computer", "use the computer", "Using the computer", "Used the computer"],
    ["check_bot", "check a bot", "Checking a bot", "Checked a bot"],
    [
      "list_subscriptions",
      "list the subscriptions",
      "Listing the subscriptions",
      "Listed the subscriptions",
    ],
    ["set_bot_model", "change a bot's model", "Changing a bot's model", "Changed a bot's model"],
    [
      "refresh_models",
      "read the models again",
      "Reading the models again",
      "Read the models again",
    ],
    [
      "remove_subscription",
      "remove a subscription",
      "Removing a subscription",
      "Removed a subscription",
    ],
    [
      "rename_subscription",
      "rename a subscription",
      "Renaming a subscription",
      "Renamed a subscription",
    ],
    ["add_subscription", "add a subscription", "Adding a subscription", "Added a subscription"],
    ["install_agent", "install an agent", "Waiting for an agent to install", "Installed an agent"],
    ["sign_in_agent", "sign in to an agent", "Waiting for you to sign in", "Signed in to an agent"],
    ["check_for_update", "look for an update", "Looking for an update", "Looked for an update"],
    [
      "update_clawtrate",
      "set Clawtrate to update",
      "Setting Clawtrate to update",
      "Set Clawtrate to update",
    ],
    ["cancel_update", "call off the update", "Calling off the update", "Called off the update"],
    ["list_computers", "list your computers", "Listing your computers", "Listed your computers"],
    [
      "connect_computer_again",
      "connect a computer again",
      "Connecting a computer again",
      "Connected a computer again",
    ],
    ["remove_skill", "change its skills", "Changing its skills", "Changed its skills"],
    ["rename_computer", "rename a computer", "Renaming a computer", "Renamed a computer"],
    ["add_computer", "add a computer", "Adding a computer", "Added a computer"],
    ["remove_computer", "remove a computer", "Removing a computer", "Removed a computer"],
    [
      "read_app_settings",
      "read the app's settings",
      "Reading the app's settings",
      "Read the app's settings",
    ],
    [
      "change_app_setting",
      "change an app setting",
      "Changing an app setting",
      "Changed an app setting",
    ],
    [
      "check_app_update",
      "look for an app update",
      "Looking for an app update",
      "Looked for an app update",
    ],
    [
      "open_voice_settings",
      "wait for a speech key",
      "Waiting for a speech key",
      "Waited for a speech key",
    ],
    [
      "list_devices",
      "list your paired devices",
      "Listing your paired devices",
      "Listed your paired devices",
    ],
    ["rename_device", "rename a device", "Renaming a device", "Renamed a device"],
    ["remove_device", "remove a device", "Removing a device", "Removed a device"],
    ["turn_sharing_off", "turn off sharing", "Turning off sharing", "Turned off sharing"],
    ["save_gmail_draft", "save a draft", "Saving a draft", "Saved a draft"],
    ["future_tool", "use a tool", "Using a tool", "Used a tool"],
  ] as const;
  it.each(tools)(
    "#3190: names %s from its recorded code in each state",
    (name, base, running, done) => {
      // Whatever spelling the program gave the tool's name, the record names the tool.
      for (const [prefix, status, isError, label] of [
        ["clawtrate: ", "running", false, running],
        ["mcp__clawtrate__", "returned", false, done],
        [
          "clawtrate_",
          "returned",
          true,
          name === "computer" ? "Tried to use the computer" : `Couldn't ${base}`,
        ],
        [
          "@clawtrate/",
          "stopped",
          false,
          `Stopped ${running[0]!.toLowerCase()}${running.slice(1)}`,
        ],
      ] as const) {
        const row = drawn(
          {
            ...own(name, name, prefix + name),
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
    },
  );

  it("#7987: a Mac action card says whether the click was sent, even after the run stops", () => {
    for (const text of [
      "The click wasn't sent because the app wasn't in front.",
      "The click was sent, but Clawtrate couldn't tell where it landed.",
    ]) {
      const row = drawn(
        { ...own("click", "computer"), isError: true, text, runStopped: true },
        engine,
      );
      const summary = row.findAll((node) => node.type === "summary")[0]!;
      expect(summary.props["aria-label"]).toBe("Tried to use the computer · Clawtrate");
      expect(summary.props["aria-description"]).toBe(text);
    }
  });

  it.each(["failed", "stopped"] as const)(
    "only an ordinary tool repeats %s in a badge",
    (state) => {
      const row = (c: ActionCall) =>
        drawn(
          {
            ...c,
            status: state === "failed" ? "returned" : "stopped",
            isError: state === "failed",
            text: "Task not found.",
            runStopped: true,
          },
          engine,
        );
      const mine = row(own("step", "read_task"));
      const other = row(call("step", "other: read_task", {}));
      expect(classed(other, "glyph")[0]!.props["data-state"]).toBe(state);
      expect(classed(mine, "glyph")).toHaveLength(0);
      const label = state === "failed" ? "Couldn't read a task" : "Stopped reading a task";
      // The reason a call failed is said after the name, as its description (#3376).
      const summary = mine.findAll((node) => node.type === "summary")[0]!;
      expect(summary.props["aria-label"]).toBe(`${label} · Clawtrate`);
      expect(summary.props["aria-description"]).toBe(
        state === "failed" ? "Task not found." : undefined,
      );
    },
  );

  it("#3376: a row with no label of its own is named the same way, its words then Clawtrate", () => {
    const row = drawn({ ...own("read", "read_task"), details: { status: "blocked" } }, engine);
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
    const row = drawn({ ...own("read", "read_task"), status, details }, engine);
    expect(classed(row, "action-object")[0]!.children).toEqual([label]);
  });

  it("#3190: a tool with no row of its own says the title the engine's record kept for the call", () => {
    const label = (name: string, change: Partial<ActionCall>) =>
      classed(drawn({ ...own("t", name), ...change }, engine), "action-object")[0]!.children;
    const titled = { engineTitle: "Tide tables" };
    expect(label("render_page", { status: "running", text: null, ...titled })).toEqual([
      "Rendering “Tide tables”",
    ]);
    expect(label("render_page", titled)).toEqual(["Rendered “Tide tables”"]);
    expect(label("render_page", { isError: true, ...titled })).toEqual([
      "Couldn't render an HTML page",
    ]);
    expect(label("read_task", { engineTitle: "Harbour notes" })).toEqual([
      "Read task “Harbour notes”",
    ]);
    // Never from the call itself: its arguments, its result's JSON or words, a page preview, or a
    // tool with its own row.
    const result = JSON.stringify({ id: "t-1", title: "Harbour notes", status: "idle" });
    expect(label("read_task", { text: result })).toEqual(["Read a task"]);
    expect(label("render_page", { args: { title: "Tide tables" } })).toEqual([
      "Rendered an HTML page",
    ]);
    expect(label("render_page", { text: "Rendered “Tide tables”" })).toEqual([
      "Rendered an HTML page",
    ]);
    expect(label("preview_page", titled)).toEqual(["Previewed a page"]);
    expect(label("start_task", titled)).toEqual(["Started a task"]);
  });

  it("#4127: a sign-in's row names the agent in every state, and says the reason when it didn't finish", () => {
    const row = (change: Partial<ActionCall>) =>
      drawn({ ...own("t", "sign_in_agent"), engineTitle: "Codex", ...change }, engine);
    const label = (change: Partial<ActionCall>) =>
      classed(row(change), "action-object")[0]!.children;
    expect(label({ status: "running", text: null })).toEqual([
      "Waiting for you to sign in to Codex",
    ]);
    expect(label({})).toEqual(["Signed in to Codex"]);
    expect(label({ status: "stopped" })).toEqual(["Stopped waiting for you to sign in to Codex"]);
    const failed = { isError: true, text: "The Codex sign-in ran out of time." };
    expect(label(failed)).toEqual(["Couldn't sign in to Codex"]);
    const summary = row(failed).findAll((node) => node.type === "summary")[0]!;
    expect(summary.props["aria-description"]).toBe("The Codex sign-in ran out of time.");
    // The name is the engine's, never the call's own word for it.
    const unnamed = { ...own("t", "sign_in_agent"), args: { agent: "someone@example.com" } };
    const said = classed(drawn(unnamed, engine), "action-object")[0]!.children;
    expect(said).toEqual(["Signed in to an agent"]);
  });

  it("#3873: an install's row names the agent in every state, and a stopped run only stopped waiting for it", () => {
    const label = (change: Partial<ActionCall>) =>
      classed(
        drawn({ ...own("t", "install_agent"), engineTitle: "Codex", ...change }, engine),
        "action-object",
      )[0]!.children;
    expect(label({ status: "running", text: null })).toEqual(["Waiting for Codex to install"]);
    expect(label({ status: "stopped" })).toEqual(["Stopped waiting for Codex to install"]);
    expect(label({})).toEqual(["Installed Codex"]);
    expect(label({ existed: true })).toEqual(["Already installed Codex"]);
    // Its installer may still run after 15 minutes, or after a Stop: never "Couldn't".
    expect(label({ isError: true, text: "It may still finish by itself." })).toEqual([
      "Tried to install Codex",
    ]);
  });

  it("#4471: a saved draft's row says who the engine recorded it is to, never whom the call named", () => {
    const label = (change: Partial<ActionCall>) =>
      classed(drawn({ ...own("t", "save_gmail_draft"), ...change }, engine), "action-object")[0]!
        .children;
    expect(label({ engineTitle: "ferry@example.com" })).toEqual([
      "Saved a draft to ferry@example.com",
    ]);
    expect(label({ engineTitle: "ferry@example.com and 2 others" })).toEqual([
      "Saved a draft to ferry@example.com and 2 others",
    ]);
    const args = { to: ["ferry@example.com"] };
    expect(label({ args })).toEqual(["Saved a draft"]);
    expect(label({ args, isError: true })).toEqual(["Couldn't save a draft"]);
  });

  it("#4471: a draft whose answer was lost says the bot tried to save it, with the reason, and one Gmail refused that it couldn't", () => {
    const said = (change: Partial<ActionCall>) => {
      const row = drawn({ ...own("t", "save_gmail_draft"), isError: true, ...change }, engine);
      const summary = row.findAll((node) => node.type === "summary")[0]!;
      return [
        classed(row, "action-object")[0]!.children[0],
        summary.props["aria-description"] as unknown,
      ];
    };
    const reason = "Gmail didn't say whether it saved the draft, so check Drafts in Gmail.";
    const text = `${reason}\nDon't save it again unless the person asks.`;
    expect(said({ engineTitle: "ferry@example.com and 2 others", text })).toEqual([
      "Tried to save a draft to ferry@example.com and 2 others",
      reason,
    ]);
    const no = "Google refused the request on desk@example.com.";
    expect(said({ text: no })).toEqual(["Couldn't save a draft", no]);
  });

  it("#3617: someone else's draft that may be there says the bot tried to save it, and never to whom", () => {
    const said = (change: Partial<ActionCall>) =>
      classed(
        drawn({ ...own("t", "save_gmail_draft"), isError: true, ...change }, engine),
        "action-object",
      )[0]!.children;
    expect(said({ mayBeSaved: true })).toEqual(["Tried to save a draft"]);
    expect(said({})).toEqual(["Couldn't save a draft"]);
  });

  it("a failed call's words alone never mean a refusal", () => {
    const row = drawn(
      {
        ...own("read", "read_task"),
        isError: true,
        text: '{"status":"forbidden"}',
      },
      engine,
    );
    expect(classed(row, "action-object")[0]!.children).toEqual(["Couldn't read a task"]);
  });

  it("#3190: leaves calls outside the engine's record alone, whatever they are called", () => {
    for (const name of [
      // The engine's own spellings, from an import or another server under its name.
      "mcp__clawtrate__make_bot",
      "clawtrate: make_bot",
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
    // Even a recorded call is not marked on a connection that is not an engine's.
    const gateway = drawn(own("other", "make_bot"));
    expect(marks(gateway)).toHaveLength(0);
  });
});
