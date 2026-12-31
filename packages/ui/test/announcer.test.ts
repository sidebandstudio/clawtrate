import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  initialState,
  MAX_MARKDOWN_NESTING,
  quotedMessage,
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
const { restartingSaid } = await import("../src/engine-update.ts");
const { nestingOf } = await import("../src/work/artifact.ts");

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
  | "loading"
  | "failed"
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
  if (working === "failed")
    events.push(
      event(3, "turn.ended", {
        turnId: "a",
        status: "failed",
        handed: true,
        failureKind: "other",
        failureMessage: "It ended.",
      }),
    );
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
function view(
  bots: Bot[],
  bot: Bot | undefined,
  working: Run,
  connected = true,
  restarting = false,
) {
  const task = bot === undefined ? null : taskOf(bot);
  const tr = bot === undefined || working === "loading" ? undefined : transcript(bot, working);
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
      machine: "engine-a",
      restarting,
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
  it("#8425: only a run that ends in the open chat announces its result or raises an alert", async () => {
    const bots = [otto, juniper];
    const alerts = () => tree!.root.findAllByProps({ "data-testid": "turn-error", role: "alert" });
    await show(view(bots, otto, "loading"));
    await show(view(bots, otto, "failed"));
    expect(tree!.root.findAllByProps({ "data-testid": "turn-error" })).toHaveLength(1);
    expect(alerts()).toHaveLength(0);
    await show(view(bots, juniper, { reply: "Earlier." }));
    await show(view(bots, otto, "failed"));
    expect(alerts()).toHaveLength(0);
    expect(heard).toEqual([""]);

    await show(view(bots, juniper, true));
    expect(region()).toBe("");
    await show(view(bots, juniper, "loading", false));
    await show(view(bots, juniper, { reply: "Ready." }));
    expect(region()).toBe("Juniper: Ready.");
    await show(view(bots, otto, true));
    await show(view(bots, otto, "failed"));
    expect(alerts()).toHaveLength(1);
  });

  it("#8425: every new ending is heard once in order, even beside a running turn or after a reload", async () => {
    const run = (id: string, working: Run) => ({
      ...transcript(otto, working).runs[0]!,
      id,
      anchorItemId: null,
    });
    const read = (...runs: Transcript["runs"]) => {
      const next = view([otto], otto, false);
      state.transcripts["t-otto"]!.runs = runs;
      return show(next);
    };
    const first = run("one", { reply: "First." });
    const second = run("two", { reply: "Second." });
    const third = run("three", "stopped");
    await read(run("one", true));
    await read(first, run("two", true));
    expect(region()).toContain("Otto: First.");
    await show(view([otto], otto, "loading", false));
    await read(first, second, third);
    expect(region()).toBe("Otto: Second. Stopped");
    await show(view([otto], otto, "loading"));
    await press("Copied");
    await read(first, second, third);
    expect(region()).toBe("Copied");
    const later = run("four", { reply: "Fourth." });
    await read(first, second, third, { ...later, outcomeKnown: false });
    expect(region()).toBe("Copied");
    await read(first, second, third, later);
    expect(region()).toBe("Otto: Fourth.");
    // Runs without a reply say nothing beside the result that follows them.
    const quiet = [run("five", { reply: "" }), run("six", { reply: "" })];
    const seventh = run("seven", { reply: "Seventh." });
    await read(first, second, third, later, ...quiet, seventh);
    expect(region()).toBe("Otto: Seventh.");
    await read(first, second, third, later, ...quiet, seventh, run("eight", { reply: "" }));
    expect(region()).toBe("Otto finished");
    // More ended while away than one page holds.
    await show(view([otto], otto, "loading", false));
    await read(run("nine", { reply: "Ninth." }), run("ten", { reply: "Tenth." }));
    expect(region()).toBe("Otto: Tenth.");
    await read(first, second, third, later);
    // One that left the list is no news when it is back.
    await press("Copied");
    await read(first, second, third);
    await read(first, second, third, later);
    expect(region()).toBe("Copied");
    // Nor is what loads into a list that held none, unless nothing earlier was left to load.
    for (const hasMore of [true, false]) {
      await show(view([otto], juniper, "loading"));
      await show(view([otto], otto, "loading"));
      await press(`Copied ${hasMore}`);
      const empty = view([otto], otto, false);
      Object.assign(state.transcripts["t-otto"]!, { runs: [], hasMore });
      await show(empty);
      await read(first);
      expect(region()).toBe(hasMore ? "Copied true" : "Otto: First.");
    }
  });

  it("#8425: loading an older failure before a running turn never raises an alert", async () => {
    await show(view([otto], otto, true));
    const next = view([otto], otto, true);
    const old = transcript(otto, "failed").runs[0]!;
    state.transcripts["t-otto"]!.runs.unshift({ ...old, id: "old", anchorItemId: null });
    await show(next);
    expect(tree!.root.findAllByProps({ "data-testid": "turn-error", role: "group" })).toHaveLength(
      1,
    );
    expect(region()).toBe("");
    await show(view([otto], otto, { reply: "Done." }));
    expect(region()).toBe("Otto: Done.");
  });

  it.each([
    ["a short reply", "Done. The backups are safe.", "Done. The backups are safe."],
    ["a long reply", "All done! " + "More details. ".repeat(20), "All done!"],
    ["a long first sentence", "saved ".repeat(40), "saved ".repeat(33).trim()],
    [
      "Markdown",
      "## **Read** [the report](https://example.invalid)\n```js\nprocess.exit()\n```",
      "Read the report code",
    ],
    [
      "#8950: words that look like marks",
      "Founded in 2025. Set `my_file_name` in ~/x: 5 > 3 - 1 and 2 * 3, or a_b_c.",
      "Founded in 2025. Set my_file_name in ~/x: 5 > 3 - 1 and 2 * 3, or a_b_c.",
    ],
    ["#8950: a number alone", "2025.", "2025."],
    [
      "#8950: a table's cells apart",
      "| File | Size |\n| --- | --- |\n| my_file_a | 5 > 3 |",
      "File · Size · my_file_a · 5 > 3",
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

it("#8231: an engine that restarts on its update isn't read out as a lost connection", async () => {
  await show(view([otto], otto, false));
  await show(view([otto], otto, false, false, true));
  expect(heard).toEqual(["", restartingSaid(state.connection)]);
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

describe("#1408: a message that can't be drawn", () => {
  const drawn = (id: string) => tree!.root.findAllByProps({ "data-testid": id });
  /** The conversation with a reply whose brief can't be read, and `change` on the person's message. */
  const broken = (change: Record<string, unknown> = {}) => {
    const element = view([otto], otto, { reply: "Three *things* today." });
    for (const item of state.transcripts["t-otto"]!.items)
      Object.assign(item, item.role === "assistant" ? { routineBrief: {} } : change);
    return element;
  };
  const texts = () =>
    tree!.root
      .findAll((node) => typeof node.props.children === "string")
      .map((node) => node.props.children);

  it("#1408: shows as its plain text and says so, and the rest of the chat is drawn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await show(broken());
    expect(drawn("message-plain")).toHaveLength(1);
    expect(texts()).toContain("Three *things* today.");
    expect(texts()).toContain("Read it");
    // Whole again once it can be drawn.
    await show(view([otto], otto, { reply: "Three things tomorrow." }));
    expect(drawn("message-plain")).toHaveLength(0);
    expect(texts()).toContain("Three things tomorrow.");
  });

  it("#1408: quoted code and a draft's card are never Markdown, so however deep they nest the message is drawn", async () => {
    const code = "int copy(char **to, const char **from, char *last);\n".repeat(20).trim();
    const text = quotedMessage(
      [{ title: "copy.c", where: "lines 1–20", text: code, cut: false }],
      "Why?",
    );
    const draft = `Here it is.\n\nDraft message for WhatsApp\nTo: Sam\n${code}\nEnd draft`;
    for (const each of [text, draft]) expect(nestingOf(each)).toBeGreaterThan(MAX_MARKDOWN_NESTING);
    const element = view([otto], otto, { reply: draft });
    for (const item of state.transcripts["t-otto"]!.items)
      if (item.role === "user")
        item.blocks = item.blocks.map((block) =>
          block.kind === "text" ? { ...block, text } : block,
        );
    await show(element);
    expect(drawn("message-plain")).toHaveLength(0);
    expect(drawn("sent-quote")).toHaveLength(1);
    expect(drawn("draft-card")).toHaveLength(1);
    // The words around them still count.
    await show(view([otto], otto, { reply: `${"> ".repeat(500)}deep\n\n${draft}` }));
    expect(drawn("message-plain")).toHaveLength(1);
  });

  for (const [kind, words, field] of [
    ["approval", "Otto needs your approval", "expiresAt"],
    ["question", "Otto asked you a question", "error"],
  ] as const)
    it(`#1408: an ${kind} card that can't be drawn says who waits, and Try again draws it`, async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubGlobal("requestAnimationFrame", () => 0);
      const element = view([otto], otto, kind);
      const { approvals, questions } = state.transcripts["t-otto"]!;
      const card = kind === "approval" ? approvals[0]! : questions[0]!;
      let broken = true;
      // Read by the card alone.
      Object.defineProperty(card, field, {
        get: () => {
          if (broken) throw new Error("can't be read");
          return null;
        },
      });
      await show(element);
      expect(drawn("request-not-drawn")).toHaveLength(1);
      expect(tree!.root.findAllByProps({ role: "alert" })).toHaveLength(1);
      for (const line of [words, "Couldn't show this part"]) expect(texts()).toContain(line);
      const again = () => {
        const [button] = tree!.root.findAll(({ props }) => props.children === "Try again");
        return act(() => (button!.props.onClick as () => void)());
      };
      await again();
      expect(drawn("request-not-drawn")).toHaveLength(1);
      broken = false;
      await again();
      expect(drawn("request-not-drawn")).toHaveLength(0);
      expect(drawn(`${kind}-card`)).toHaveLength(1);
    });

  it("#1408: an approval whose title can't be read leaves the chat, which says who waits", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const element = view([otto], otto, "approval");
    Object.assign(state.transcripts["t-otto"]!.approvals[0]!, { allowedDecisions: null });
    await show(element);
    expect(drawn("request-not-drawn")).toHaveLength(1);
    expect(texts()).toContain("Read it");
    expect(drawn("needs-you")).toHaveLength(1);
    expect(texts()).toContain("Otto needs your approval");
  });

  it("#1408: a quote that can't be drawn leaves the message it is on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await show(broken({ quotes: [null] }));
    expect(drawn("part-not-drawn")).toHaveLength(1);
    expect(texts()).toContain("Read it");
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
