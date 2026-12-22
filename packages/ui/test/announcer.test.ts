import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";

type Instance = {
  findAllByProps(props: Record<string, unknown>): { children: unknown[] }[];
  findAll(test: (node: { props: Record<string, unknown> }) => boolean): {
    props: Record<string, unknown>;
  }[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// No page here: the composer's portal is drawn in place, and the device switches take defaults.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/task-model.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useModelChanges: () => [],
  useRunEffortsVersion: () => 0,
}));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));
// No page here: what the conversation asks of one, answered as an empty page would.
const element = () => ({
  style: {},
  dataset: {},
  setAttribute() {},
  removeAttribute() {},
  append() {},
  appendChild() {},
  removeChild() {},
  remove() {},
  addEventListener() {},
  removeEventListener() {},
});
vi.stubGlobal("window", {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  setTimeout,
  clearTimeout,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
vi.stubGlobal("document", {
  documentElement: element(),
  body: element(),
  head: element(),
  activeElement: null,
  createElement: element,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
});
const { BridgeProvider } = await import("../src/bridge.tsx");
const { Conversation } = await import("../src/Conversation.tsx");

const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const juniper = { id: "juniper", name: "Juniper", role: "", status: "idle" } as unknown as Bot;
const otto = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const taskOf = (bot: Bot): Task =>
  ({
    key: `t-${bot.id}`,
    id: `t-${bot.id}`,
    botId: bot.id,
    title: "Notes",
    kind: "direct",
    status: "idle",
  }) as unknown as Task;

type Run =
  | boolean
  | "stopping"
  | "stopped"
  | "question"
  | "question-stopped"
  | "approval"
  | { reply: string; earlier?: string };

/** A transcript of the bot's task: idle, or with its run at `working`. */
function transcript(bot: Bot, working: Run): Transcript {
  const taskId = `t-${bot.id}`;
  const event = (sequence: number, kind: string, payload: Record<string, unknown>) => ({
    taskId,
    sequence,
    occurredAt: 1000 + sequence,
    kind,
    payload,
  });
  const empty = fromSnapshot({
    t: "task.snapshot",
    task: taskOf(bot),
    sequence: 0,
    messages: [],
    turns: [],
    requests: [],
    items: [],
    earlier: false,
  } as never);
  const events = [
    event(1, "message.sent", {
      messageId: "m",
      role: "person",
      text: "Read it",
      ordinal: 1,
      startsTurn: "a",
    }),
    ...(working ? [event(2, "turn.began", { turnId: "a", subscriptionId: "codex" })] : []),
    ...(working === "stopping" || working === "stopped"
      ? [event(3, "turn.stopping", { turnId: "a", handed: true })]
      : []),
    ...(working === "stopped"
      ? [event(4, "turn.ended", { turnId: "a", status: "stopped", handed: true })]
      : []),
  ];
  if (typeof working === "object") {
    for (const text of [working.earlier, working.reply]) {
      if (text === undefined) continue;
      const ordinal = events.length + 1;
      events.push(
        event(ordinal, "bot.message", {
          turnId: "a",
          messageId: `reply-${ordinal}`,
          ordinal,
          text,
          status: "whole",
        }),
      );
    }
    events.push(event(events.length + 1, "turn.ended", { turnId: "a", status: "finished" }));
  }
  if (working === "question" || working === "question-stopped" || working === "approval") {
    events.push(
      event(3, "request.changed", {
        requestId: "ask",
        turnId: "a",
        kind: working === "approval" ? "approval" : "question",
        prompt: "Should I delete them?",
        ...(working === "approval"
          ? {
              action: { kind: "file_change", paths: ["one.md", "two.md"] },
              options: [
                { id: "accept", label: "Allow" },
                { id: "decline", label: "Deny" },
              ],
            }
          : {}),
      }),
    );
  }
  if (working === "question-stopped") {
    events.push(
      event(4, "turn.stopping", { turnId: "a", handed: true }),
      event(5, "turn.ended", { turnId: "a", status: "stopped", handed: true }),
    );
  }
  return transcriptOf(taskId, applyEvents(empty, events as never), 1002);
}

let state: ClawtrateState;
const bridge = {
  info,
  getState: () => state,
  subscribe: () => () => {},
  send: async () => {},
  invoke: () => Promise.reject(new Error("not in this test")),
} as unknown as ClawtrateBridge;

/** The window's state with `bots`, and the conversation open on `bot`'s task. */
function view(bots: Bot[], bot: Bot | undefined, working: Run, connected = true) {
  const task = bot === undefined ? null : taskOf(bot);
  const tr = bot === undefined ? undefined : transcript(bot, working);
  const connection = {
    ...initialState.connection,
    status: connected ? "connected" : "reconnecting",
    engine: true,
    canOperate: true,
    canApprove: true,
    canAnswer: true,
  };
  state = {
    ...initialState,
    connection,
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots,
    tasksByBot: Object.fromEntries(bots.map((each) => [each.id, [taskOf(each)]])),
    transcripts: tr === undefined || task === null ? {} : { [task.key]: tr },
  } as ClawtrateState;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Conversation, {
      task,
      bot,
      taskCount: task === null ? 0 : 1,
      discovery: state.discovery,
      transcript: tr,
      openError: null,
      panelOpen: false,
      onTogglePanel: () => {},
      onOpenPanel: () => {},
      onBack: () => {},
      onReload: () => {},
      strip: null,
      refreshNote: false,
      interactive: true,
      connection: state.connection,
      online: true,
      current: true,
      granted: false,
      machine: "engine-a",
    }),
  });
}

let tree: Renderer | undefined;
/** Every line the region held, in order, a change at a time. */
let heard: string[] = [];
const region = () => {
  const [found] = tree!.root.findAllByProps({ "data-testid": "announcer" });
  return (found?.children ?? []).join("");
};
const show = async (element: unknown) => {
  await act(() => {
    if (tree === undefined) tree = create(element);
    else tree.update(element);
  });
  const now = region();
  if (now !== heard.at(-1)) heard.push(now);
};
/** A press's result, said by the conversation's own `onAnnounce`, as a control under it says one. */
const press = async (text: string) => {
  const [control] = tree!.root.findAll((node) => typeof node.props.onAnnounce === "function");
  await act(() => (control!.props.onAnnounce as (text: string) => void)(text));
  const now = region();
  if (now !== heard.at(-1)) heard.push(now);
};
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
  heard = [];
});

describe("the conversation's polite live region", () => {
  it.each([
    ["a short reply", "Done. The backups are safe.", "Done. The backups are safe."],
    ["a long reply", "All done! " + "More details. ".repeat(20), "All done!"],
    ["a long first sentence", "saved ".repeat(40), "saved ".repeat(33).trim()],
    [
      "Markdown",
      "## **Read** [the report](https://example.invalid)\n```js\nprocess.exit()\n```",
      "Read the report code",
    ],
  ])("F-740: speaks %s once, when the run finishes", async (_, reply, words) => {
    await show(view([otto], otto, false));
    await show(view([otto], otto, true));
    await show(view([otto], otto, { reply }));
    expect(heard).toEqual(["", "Otto is working", `Otto: ${words}`]);
    await press("Copied");
    await show(view([otto], otto, { reply }));
    expect(region()).toBe("Copied");
  });

  it("F-740: reads the final message when only history holds the reply", async () => {
    await show(view([otto], otto, true));
    await show(view([otto], otto, { earlier: "Checking.", reply: "Ready." }));
    expect(region()).toBe("Otto: Ready.");
  });

  for (const [kind, words] of [
    ["question", "Otto asks: Should I delete them?"],
    ["approval", "Otto wants to change 2 files"],
  ] as const) {
    it(`F-740: speaks the open ${kind} card's title once`, async () => {
      await show(view([otto], otto, true));
      const next = view([otto], otto, kind);
      state.tasksByBot.otto![0]!.status = "waiting";
      await show(next);
      expect(heard).toEqual(["", words]);
    });
  }

  it("F-740: announces Stopped even while the question stays open", async () => {
    await show(view([otto], otto, true));
    await show(view([otto], otto, "question"));
    await show(view([otto], otto, "question-stopped"));
    expect(tree!.root.findAllByProps({ "data-testid": "question-card" })).toHaveLength(1);
    expect(heard).toEqual(["", "Otto asks: Should I delete them?", "Stopped"]);
  });

  it("F-740: another bot needs you once each time it starts waiting", async () => {
    const showTasks = async (waiting: boolean) => {
      const next = view([otto, juniper], juniper, true);
      if (waiting) {
        state.tasksByBot.otto![0]!.status = "waiting";
        state.tasksByBot.otto![0]!.waitingFor = "approval";
      }
      await show(next);
    };
    await showTasks(false);
    await showTasks(true);
    expect(region()).toBe("Otto needs you");
    await press("Copied");
    await showTasks(true);
    await showTasks(false);
    await showTasks(true);
    expect(heard).toEqual(["", "Otto needs you", "Copied", "Otto needs you"]);
  });
});

describe("#4109: words the live region quotes before another bot's wait", () => {
  it.each([
    ["a reply that ends in a period", { reply: "Ready." }, "Otto: Ready. Juniper needs you"],
    ["a reply with no final mark", { reply: "Ready" }, "Otto: Ready. Juniper needs you"],
    ["a question", "question", "Otto asks: Should I delete them? Juniper needs you"],
  ] as const)("#4109: ends %s in one mark", async (_, then, words) => {
    await show(view([otto, juniper], otto, true));
    const next = view([otto, juniper], otto, then);
    if (then === "question") state.tasksByBot.otto![0]!.status = "waiting";
    state.tasksByBot.juniper![0]!.status = "waiting";
    state.tasksByBot.juniper![0]!.waitingFor = "approval";
    await show(next);
    expect(heard).toEqual(["", words]);
  });
});

describe("the conversation's live region when a bot is deleted", () => {
  it("empties the removed bot's status when it is still the line, saying nothing of the delete", async () => {
    await show(view([juniper, otto], juniper, false));
    await show(view([juniper, otto], juniper, true));
    expect(region()).toBe("Juniper is working");
    // Deleted: the list no longer has it, and the app shows another bot.
    await show(view([otto], otto, false));
    expect(region()).toBe("");
    expect(heard).toEqual(["", "Juniper is working", ""]);
  });

  it("keeps a line said after the removed bot's status", async () => {
    await show(view([juniper, otto], juniper, false));
    await show(view([juniper, otto], juniper, true));
    await show(view([juniper, otto], juniper, true, false));
    expect(region()).toBe("Reconnecting");
    await show(view([otto], otto, false, false));
    expect(region()).toBe("Reconnecting");
  });

  it("leaves another bot's status as it is", async () => {
    await show(view([juniper, otto], otto, false));
    await show(view([juniper, otto], otto, true));
    expect(region()).toBe("Otto is working");
    await show(view([otto], otto, true));
    expect(region()).toBe("Otto is working");
  });

  it("keeps the status while the bot is still listed, on another bot's conversation", async () => {
    await show(view([juniper, otto], juniper, false));
    await show(view([juniper, otto], juniper, true));
    await show(view([juniper, otto], otto, false));
    expect(region()).toBe("Juniper is working");
  });
});

describe("two bots with the same status", () => {
  for (const status of ["stopping", "stopped"] as const) {
    const words = status === "stopping" ? "Stopping" : "Stopped";
    it(`the line moves to the bot shown with it, saying nothing, and stays when the first is removed (${words})`, async () => {
      await show(view([juniper, otto], juniper, true));
      await show(view([juniper, otto], juniper, status));
      expect(region()).toBe(words);
      const before = [...heard];
      // Otto shown, with the same status: no news, and nothing said.
      await show(view([juniper, otto], otto, status));
      expect(heard).toEqual(before);
      await show(view([otto], otto, status));
      expect(region()).toBe(words);
      expect(heard).toEqual(before);
    });
  }

  it("the line is the shown bot's: removing it and returning to an idle first bot empties it", async () => {
    await show(view([juniper, otto], juniper, true));
    await show(view([juniper, otto], juniper, "stopping"));
    await show(view([juniper, otto], otto, "stopping"));
    expect(region()).toBe("Stopping");
    await show(view([juniper], juniper, false));
    expect(region()).toBe("");
  });

  it("a press that says the same words is not a status: it is never moved to a bot, nor emptied", async () => {
    await show(view([juniper, otto], juniper, true));
    await show(view([juniper, otto], juniper, "stopping"));
    await press("Stopping");
    expect(region()).toBe("Stopping\u00a0");
    await show(view([juniper, otto], otto, "stopping"));
    await show(view([otto], otto, "stopping"));
    expect(region()).toBe("Stopping\u00a0");
    await show(view([juniper], juniper, false));
    expect(region()).toBe("Stopping\u00a0");
  });
});
