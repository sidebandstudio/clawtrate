// The Keychain reopen check (e2e-packaged/engine-first-launch-keychain.spec.ts) counts the question
// and the reply in the message bodies it selects (`MESSAGE_BODIES`), never in the whole transcript:
// a task made without a title is named after its first message, and the title sits in the
// transcript too. Checked here without launching the app: a real engine record, read back as the
// client folds it and as the host keeps it in a saved view, drawn by the real Conversation.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  chatItems,
  savedTranscript,
  visibleItems,
} from "../../../apps/desktop/src/host/saved-view.ts";
import { MESSAGE_BODIES, timesAcross } from "../../../e2e-packaged/message-bodies.ts";
import { fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { recordPath, testRecord } from "../../engine/test/helpers.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";

// The server renderer can't draw Conversation's composer portal (#2011): draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

// Markup renders have no browser storage or external-store subscriptions: defaults for device switches.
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

const info: HostInfo = { kind: "desktop", version: "0.1.0", devGateway: null };
const bot = { id: "bot-1", name: "Bot", role: "", status: "idle" } as unknown as Bot;
const question = "Remote question 5f0c9a2e";
const reply = "Remote reply 5f0c9a2e";

/** The real Conversation, as HTML, with `transcript` open in it. */
function drawn(task: Task, transcript: Transcript): string {
  const state: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, status: "connected", engine: true, canWrite: true },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [bot],
    tasksByBot: { [bot.id]: [task] },
    transcripts: { [task.key]: transcript },
  };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  // Conversation makes its composer host element on first render (#2011).
  vi.stubGlobal("document", { documentElement: { dataset: {} }, createElement: () => ({}) });
  try {
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Conversation, {
          task,
          bot,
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
          info,
          online: true,
          current: true,
          granted: false,
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

/** Each of `MESSAGE_BODIES`' parts: a body's class and its role. */
const bodyParts = MESSAGE_BODIES.split(", ").map((part) => {
  const match = /^\.([\w-]+)\[data-role="([^"]+)"\]$/.exec(part);
  if (match === null) throw new Error(`not a part this walk reads: ${part}`);
  return { body: match[1]!, role: match[2]! };
});

const VOID = new Set([
  "area",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "wbr",
]);

/**
 * The texts of the markup as the check reads them: each body `MESSAGE_BODIES` selects inside the
 * transcript, the whole transcript, and the task's title; and how many message units it holds.
 */
function textsOf(html: string) {
  type Open = {
    tag: string;
    testId: string | undefined;
    classes: string[];
    role: string | undefined;
    text: string[];
  };
  const stack: Open[] = [];
  const out = {
    bodies: [] as string[],
    transcript: [] as string[],
    title: [] as string[],
    units: 0,
  };
  for (const [, close, tag, attrs, text] of html.matchAll(
    /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g,
  )) {
    if (text !== undefined) {
      for (const open of stack) open.text.push(text);
      continue;
    }
    const name = tag!.toLowerCase();
    if (close) {
      const open = stack.pop();
      if (open?.tag !== name) throw new Error(`markup this walk can't read at </${name}>`);
      const inTranscript = stack.some((each) => each.testId === "transcript");
      const words = open.text.join("");
      if (open.testId === "transcript") out.transcript.push(words);
      if (inTranscript && name === "h1" && open.classes.includes("task-line"))
        out.title.push(words);
      if (inTranscript && open.testId === "message") out.units++;
      const selected = bodyParts.some(
        (part) => open.classes.includes(part.body) && open.role === part.role,
      );
      if (selected && inTranscript) out.bodies.push(words);
      continue;
    }
    if (VOID.has(name) || attrs!.endsWith("/")) continue;
    const attr = (key: string) => new RegExp(`\\s${key}="([^"]*)"`).exec(attrs!)?.[1];
    stack.push({
      tag: name,
      testId: attr("data-testid"),
      classes: (attr("class") ?? "").split(/\s+/),
      role: attr("data-role"),
      text: [],
    });
  }
  return out;
}

const counts = (texts: readonly string[]) => [
  timesAcross(texts, question),
  timesAcross(texts, reply),
];

/**
 * A task made with no title, then `copies` turns that each send the question, the first one
 * answered with the reply: the engine's own record of it, and its task as the sidebar lists it.
 */
function recorded(copies: number): { task: Task; live: Transcript } {
  const record = testRecord(recordPath());
  let at = 20_000;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: `c-${at}`, kind, payload, at: ++at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const key = String(commit("task.create", { botId: bot.id, title: "" }).events[0]!.taskId);
  for (let copy = 0; copy < copies; copy++) {
    commit("message.send", { taskId: key, text: question });
    const turnId = record.snapshot(key).turns.at(-1)!.id;
    commit("turn.begin", { turnId });
    commit("turn.hand", { turnId, told: [] });
    if (copy === 0)
      commit("turn.message", { turnId, messageId: `m-${at}`, text: reply, whole: true });
    commit("turn.end", { turnId, status: "finished" });
  }
  const snapshot = record.snapshot(key);
  // Named after its first message: the title the check must not count.
  expect(snapshot.task?.title).toBe(question);
  expect(snapshot.messages.filter((m) => m.role === "person" && m.text === question)).toHaveLength(
    copies,
  );
  const task = {
    key,
    botId: bot.id,
    title: question,
    status: "done",
    updatedAt: at,
  } as unknown as Task;
  return {
    task,
    live: transcriptOf(
      key,
      fromSnapshot({
        t: "task.snapshot",
        taskId: key,
        ...snapshot,
        task: snapshot.task ?? null,
      }),
      at,
    ),
  };
}

describe("the Keychain reopen check counts message bodies, not the chat's title", () => {
  it.each([
    { copies: 1, bodies: [1, 1], transcript: [2, 1] },
    { copies: 2, bodies: [2, 1], transcript: [3, 1] },
  ])(
    "the question as the title and $copies real message(s) count $bodies, live and from a saved view",
    ({ copies, bodies, transcript }) => {
      const { task, live } = recorded(copies);
      // As a window draws it live (A1), and from the view the host keeps of it (A2, A3): the
      // saved chat is what `visibleItems` and `chatItems` keep, drawn as `savedTranscript` gives it.
      const saved = savedTranscript(task.key, chatItems(visibleItems(live), undefined));
      // Live, each message has its unit; the saved view keeps no message ids, so it has none.
      for (const [how, chat, units] of [
        ["live", live, copies + 1],
        ["saved", saved, 0],
      ] as const) {
        const texts = textsOf(drawn(task, chat));
        expect(texts.units, `${how}: its message units`).toBe(units);
        expect(counts(texts.title), `${how}: the title is the question`).toEqual([1, 0]);
        expect(
          counts(texts.transcript),
          `${how}: the whole transcript counts the title too`,
        ).toEqual(transcript);
        // Every body is counted: a second real copy is a second match, never only the first.
        expect(counts(texts.bodies), `${how}: the message bodies`).toEqual(bodies);
        expect(texts.bodies, `${how}: one body for each message`).toHaveLength(copies + 1);
      }
    },
  );

  it("counts every match in every body", () => {
    expect(timesAcross([], question)).toBe(0);
    expect(timesAcross([question, `${question} and ${question}`], question)).toBe(3);
    expect(timesAcross(["Remote question 5f0c9a2"], question)).toBe(0);
  });
});
