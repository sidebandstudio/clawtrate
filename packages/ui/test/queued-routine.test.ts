// A routine's message, or another bot's, queued behind a turn still running: its received row says
// Queued, with no note, until its own turn starts; then Working, then Completed. Drawn from the
// engine client's fold of the task's events. Every name and text is invented.

import { initialConnectionState, initialState, type Bot, type Transcript } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { ReceivedCardView } from "../src/cards/MessagedCard.tsx";
import { routineMessage } from "../src/cards/model.ts";
import { clockTime } from "../src/format.ts";

// The "Show commands" switch reads the device's storage, which a markup render has none of.
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
}));

type StoredEvent = Parameters<typeof applyEvents>[1][number];
type Task = Parameters<typeof fromSnapshot>[0]["task"];

const TASK = "t1";
const INSTRUCTION = "Check the free space on every disk.";
const otto = { id: "otto", name: "Otto" } as Bot;
const pip = { id: "pip", name: "Pip" } as Bot;

const task = {
  id: TASK,
  botId: "otto",
  title: "Disks",
  status: "running",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 0,
  updatedAt: 0,
  lastSequence: 0,
} satisfies Task;

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: TASK,
  kind,
  occurredAt: sequence * 1000,
  payload,
});

/** The person's message running, then `from`'s message queued behind it. */
const queuedBehind = (from: Record<string, unknown>) => [
  event("message.sent", {
    messageId: "m1",
    role: "person",
    text: "Hi",
    ordinal: 1,
    startsTurn: "u1",
  }),
  event("turn.began", { turnId: "u1", canSteer: false }),
  event("message.sent", {
    messageId: "m2",
    role: "person",
    text: INSTRUCTION,
    ordinal: 2,
    startsTurn: "u2",
    ...from,
  }),
];
const started = () => [
  event("turn.ended", { turnId: "u1", status: "finished" }),
  event("turn.began", { turnId: "u2", canSteer: false }),
];
const finished = () => [
  event("bot.message", {
    messageId: "b2",
    turnId: "u2",
    text: "Done.",
    status: "whole",
    ordinal: 3,
  }),
  event("turn.ended", { turnId: "u2", status: "finished" }),
];

/** The task as the engine client folds `events`; each list numbered from 1. */
function folded(events: StoredEvent[]): Transcript {
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const numbered = events.map((each, i) => ({ ...each, sequence: i + 1, eventId: `e${i + 1}` }));
  return transcriptOf(TASK, applyEvents(empty, numbered), 0, undefined, [otto, pip]);
}

/** m2's received row as the conversation draws it, and its words. */
function row(transcript: Transcript, connected = true, dues = new Map<string, number>()) {
  const env: CardEnv = {
    taskKey: TASK,
    bot: otto,
    bots: [otto, pip],
    transcript,
    connection: { ...initialConnectionState, status: connected ? "connected" : "reconnecting" },
    connected,
    invoke: () => Promise.reject(new Error("not in this test")),
    send: () => Promise.reject(new Error("not in this test")),
    runOf: (id) => transcript.runs.find((run) => run.id === id),
    transcripts: {},
    openTask: null,
    dues,
  };
  const item = transcript.items.find((each) => each.id === "m2")!;
  const run = transcript.runs.find((each) => each.anchorItemId === "m2");
  const incoming = transcript.interSession.find((each) => each.itemId === "m2");
  const card =
    item.sender === "check-in"
      ? createElement(ReceivedCardView, { message: routineMessage(item), run, routine: true })
      : createElement(ReceivedCardView, { message: incoming!, run });
  const markup = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: { getState: () => initialState, subscribe: () => () => {} } as never,
      children: createElement(CardEnvContext.Provider, { value: env, children: card }),
    }),
  );
  const state = /data-state="([^"]+)"/.exec(markup)?.[1];
  const label = /aria-label="([^"]+)"/.exec(markup)?.[1]?.replace(/&#x27;/g, "'");
  const words = markup
    .split(/<[^>]*>/)
    .join(" ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return { state, label, words };
}

it("#1326: a waiting run points only to a question or approval shown for that run", () => {
  for (const from of [{ fromBot: "pip" }, { checkInId: "daily-disks" }]) {
    const begin = [...queuedBehind(from), ...started()];
    const waiting = (kind: string) =>
      folded([
        ...begin,
        event("request.changed", {
          turnId: "u2",
          requestId: kind,
          kind,
          prompt: "Go on?",
          options: [{ id: "decline", label: "Deny" }],
          status: "open",
        }),
      ]);
    const chat = waiting("question");
    expect(row(chat).words).toContain("Show the question");
    expect(row(waiting("approval")).words).toContain("Show the approval");

    for (const questions of [[], chat.questions.map((card) => ({ ...card, runId: "u1" }))]) {
      const missing = row({ ...chat, questions });
      expect(missing.state).toBe("waiting");
      expect(missing.label).toContain("Waiting.");
      expect(missing.words).not.toMatch(/question|approval|Waiting for you/);
    }
  }
});

it("#6494: only a routine's own finished turn can say No brief posted in chat", () => {
  const begin = [...queuedBehind({ checkInId: "daily-disks" }), ...started()];
  const end = (status: string) => event("turn.ended", { turnId: "u2", status, noBrief: true });
  const partial = finished()[0]!;
  const missing = row(folded([...begin, partial, end("finished")]), false);
  expect(missing.state).toBe("no-brief");
  expect(missing.label).toBe(`Routine: ${INSTRUCTION} No brief posted.`);
  expect(missing.words).toContain("No brief posted");
  expect(missing.words).toContain("This run finished without posting a brief.");
  expect(missing.words).not.toContain("Completed");

  // No reply in the loaded chat, and no flag from an older engine.
  const silent = event("turn.ended", { turnId: "u2", status: "finished" });
  expect(row(folded([...begin, silent])).state).toBe("completed");
  expect(row(folded([...begin, end("stopped")])).state).toBe("stopped");
  expect(row(folded([...begin, end("failed")])).state).toBe("failed");
  const other = [...queuedBehind({ fromBot: "pip" }), ...started(), end("finished")];
  expect(row(folded(other)).state).toBe("completed");
});

it("#6494: the opened card says why the last try was refused, without the source's id", () => {
  const publish = (itemId: string, detail: string) => [
    event("item.changed", {
      itemId,
      turnId: "u2",
      kind: "tool",
      status: "failed",
      title: "publish_brief",
      engineTool: "publish_brief",
      detail,
    }),
  ];
  const transcript = folded([
    ...queuedBehind({ checkInId: "daily-disks" }),
    ...started(),
    ...publish("i1", "A row of a brief needs words."),
    ...publish("i2", "The message task-37:message:84 was not handed to this run."),
    event("turn.ended", { turnId: "u2", status: "finished", noBrief: true }),
  ]);
  const { words } = row(transcript);
  expect(words).toContain(
    "This run finished without posting a brief. The bot used a message it wasn't given for this brief.",
  );
  expect(words).not.toContain("task-37");
  expect(words).not.toContain("needs words");
});

describe("a message queued behind a turn still running", () => {
  it("#6700: a routine's says what its run waits for: an answer, an approval, or only its turn", () => {
    const behind = queuedBehind({ checkInId: "daily-disks" });
    const asked = (kind: string) =>
      event("request.changed", {
        ...{ turnId: "u1", requestId: kind, kind, prompt: "Go on?" },
        ...{ options: [{ id: "decline", label: "Deny" }], status: "open" },
      });
    expect(row(folded([...behind, asked("question")])).words).toContain("Waiting for your answer");
    expect(row(folded([...behind, asked("approval")])).words).toContain(
      "Waiting for your approval",
    );
    // After when it was due, by its own run's id, and only until that run starts.
    const at = Date.now();
    const due = `Due at ${clockTime(at)}. Waiting for earlier work`;
    const dues = new Map([["u2", at]]);
    expect(row(folded(behind), true, dues).label).toBe(`Routine: ${INSTRUCTION} ${due}.`);
    expect(row(folded(behind), true, new Map([["u9", at]])).words).not.toContain("Due");
    expect(row(folded([...behind, ...started()]), true, dues).label).toBe(
      `Routine: ${INSTRUCTION} Working.`,
    );
    const over = event("turn.ended", { turnId: "u1", status: "finished" });
    expect(row(folded([...behind, over])).label).toBe(
      `Routine: ${INSTRUCTION} Waiting for its turn.`,
    );
  });

  for (const [name, from, lead, waits] of [
    ["a routine's", { checkInId: "daily-disks" }, "Routine", "Waiting for earlier work"],
    ["another bot's", { fromBot: "pip" }, "Message from Pip", "Queued"],
  ] as const) {
    it(`F-125: ${name} says ${waits} with no note until its turn starts, then Working, then Completed`, () => {
      const queued = row(folded(queuedBehind(from)));
      expect(queued.state).toBe("queued");
      expect(queued.label).toBe(`${lead}: ${INSTRUCTION} ${waits}.`);
      expect(queued.words).toContain(waits);
      expect(queued.words).not.toMatch(/Working|finished|ended|Otto/);
      // Not "Last seen working" when the connection is lost.
      expect(row(folded(queuedBehind(from)), false).words).not.toMatch(/Working|working/);

      const running = row(folded([...queuedBehind(from), ...started()]));
      expect(running.state).toBe("working");
      expect(running.label).toBe(`${lead}: ${INSTRUCTION} Working.`);

      const done = row(folded([...queuedBehind(from), ...started(), ...finished()]));
      expect(done.state).toBe("completed");
      expect(done.label).toBe(`${lead}: ${INSTRUCTION} Completed.`);
      expect(done.words).toContain("This run has finished.");
    });
  }
});
