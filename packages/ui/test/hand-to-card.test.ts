// The card of a person's message sent straight to another bot (#4324), in the real conversation: the
// transcript is the engine client's own fold of Otto's task, the other bot's task a row of the list.
import {
  initialState,
  threadLinkMarkdown,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type TaskStatus,
} from "@clawtrate/core";
import type { StoredEvent, Task as EngineTask } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";

// As turn-error-row.test.ts draws it: the composer's portal in place, and no browser stores.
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

const ENGINE = "0c8f6f0e-3b1d-4c55-9a53-6a2f1f3f7a10";
const HERE = "otto-task";
const THEIRS = "marlow-task";
const T0 = 1_795_000_000_000;
const BOTS = ["otto", "marlow"].map(
  (id) => ({ id, name: id === "otto" ? "Otto" : "Marlow", role: "", status: "idle" }) as never,
) as Bot[];
const listed = (key: string, botId: string, status: TaskStatus) =>
  ({ key, botId, title: key, status, updatedAt: T0 }) as unknown as Task;

/** Otto's conversation with `text` sent to Marlow, `answer` come back, and Marlow's task `status`. */
function drawn(given: {
  text?: string;
  answer?: string;
  status?: TaskStatus;
  links?: unknown[];
  via?: string;
}) {
  let sequence = 0;
  const sent = (payload: Record<string, unknown>): StoredEvent => ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: HERE,
    kind: "message.sent",
    occurredAt: T0 + sequence * 1000,
    payload: { role: "person", ordinal: sequence, ...payload },
  });
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: HERE,
    sequence: 0,
    task: { id: HERE, botId: "otto", title: "Backup", status: "idle" } as unknown as EngineTask,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const events = [
    sent({
      messageId: "m1",
      text: given.text ?? "Check the disk.",
      byClient: true,
      links: given.links ?? [],
      ...(given.via && { via: given.via }),
      handedTo: { botId: "marlow", taskId: THEIRS, state: "open" },
    }),
    ...(given.answer
      ? [sent({ messageId: "a1", text: given.answer, fromBot: "marlow", fromTask: THEIRS })]
      : []),
  ];
  const transcript = transcriptOf(HERE, applyEvents(empty, events), T0 + 60_000, undefined, BOTS);
  const task = listed(HERE, "otto", "idle");
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canOperate: true,
      engine: true,
      gatewayId: ENGINE,
    },
    bots: BOTS,
    tasksByBot: { otto: [task], marlow: [listed(THEIRS, "marlow", given.status ?? "running")] },
    transcripts: { [HERE]: transcript },
  };
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  vi.stubGlobal("document", { documentElement: { dataset: {} }, createElement: () => ({}) });
  try {
    const conversation = createElement(Conversation, {
      task,
      bot: BOTS[0]!,
      taskCount: 1,
      discovery: state.discovery,
      transcript,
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
    });
    const links = {
      gatewayId: ENGINE,
      tasks: [{ key: "disk-task", botId: "otto", title: "Data disk", updatedAt: T0 }],
      open: () => {},
      bot: () => null,
      engine: true,
    };
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ThreadLinksContext.Provider, { value: links }, conversation),
      }),
    );
    const card = /<details[^>]*data-testid="handed-card".*?<\/details>/s.exec(html)?.[0] ?? "";
    return { html, card, summary: /<summary.*?<\/summary>/s.exec(card)?.[0] ?? "" };
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("the card of a message sent straight to another bot (#4324)", () => {
  it("#4324: the answer, an item of its own, is drawn in the card and in no row of its own", () => {
    const { html, card } = drawn({ answer: "18 GB is left." });
    expect(card).toContain("18 GB is left.");
    expect(html.split("18 GB is left.")).toHaveLength(2);
    expect(html).not.toContain("Message from");
    expect(card).toContain('data-state="replied"');
  });

  it("#4324: a run stopped at a plan's limit, which may be tried again, isn't shown as working", () => {
    const { card, summary } = drawn({ status: "failed" });
    expect(summary).toContain("Sent");
    expect(card).not.toContain("Working");
    expect(card).not.toContain("data-live");
    expect(card).toContain("The conversation is in Marlow&#x27;s task.");
    expect(drawn({ status: "running" }).summary).toContain("Working");
  });

  it("#4324: when the person went on in that bot's task after the limit, the card says Sent, not Working", () => {
    for (const status of ["done", "idle", "stopped"] as const) {
      const { card, summary } = drawn({ status });
      expect(summary, status).toContain("Sent");
      expect(card, status).not.toContain("Working");
      expect(card, status).not.toContain("data-live");
    }
    for (const status of ["queued", "waiting"] as const)
      expect(drawn({ status }).summary, status).toContain("Working");
  });

  it("#4187: the card of a message from Slack names the account it came from", () => {
    const { card, summary } = drawn({ via: "slack" });
    expect(summary).toContain("Your Slack account messaged");
    expect(card).toContain("<b>Your Slack account</b>");
    expect(drawn({}).card).toContain("<b>You</b>");
  });

  it("#4324: a linked task is a chip in the card, never its address, and the closed row shows the words", () => {
    const written = threadLinkMarkdown({ gateway: ENGINE, key: "disk-task" }, "Data disk")!;
    const links = [{ taskId: "disk-task", name: "Data disk", state: "open" }];
    const { card, summary } = drawn({ text: `Check this.\n\n${written}`, links });
    expect(card).toContain("thread-link");
    expect(card).toContain("Data disk");
    expect(card).not.toContain("](");
    expect(summary).toContain("Check this.");
    const alone = drawn({ text: written, links });
    expect(alone.summary).toContain("Data disk");
    expect(alone.card).not.toContain("](");
  });
});
