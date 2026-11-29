// A bot's question cards on iPhone (#57), as pure rules: where a card goes among the chat's rows,
// what a folded one says and how VoiceOver reads it, which card opening a task brings into view,
// the access line for answering, what the rows on Home and in a bot's task list say while a task
// waits for an answer, and the chat's running line then.

import {
  askUserQuestionId,
  emptyActivity,
  initialState,
  mapHistory,
  newRun,
  type ClawtrateState,
  type ConnectionState,
  type OutgoingMessage,
  type QuestionCard,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { homeModel, taskRows } from "../src/lists.ts";
import { accessWords, phoneAccess, shownCommand } from "../src/presentation/access.ts";
import { withOutgoing } from "../src/presentation/outbox.ts";
import {
  cardToShow,
  optionSpoken,
  redactCard,
  settledLines,
  settledSpoken,
  withQuestions,
  type ChatShownRow,
} from "../src/presentation/questions.ts";
import { chatRows, runningWords } from "../src/transcript.ts";

const KEY = "agent:otto:saturday";
const RUN = "run-q";
const LINK = { connected: true, closed: false };
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Saturday",
  preview: null,
  updatedAt: 1,
  status: "idle",
  unread: false,
};

function transcript(extra: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 1,
    ...extra,
  };
}

const run = (state: Run["state"], extra: Partial<Run> = {}): Run => ({
  ...newRun(RUN, { state, origin: "local", bound: true }, 1),
  ...extra,
});

function card(extra: Partial<QuestionCard> = {}): QuestionCard {
  return {
    id: "ask_1",
    runId: RUN,
    status: "pending",
    questions: [
      {
        id: "route",
        header: "Route",
        question: "Which route should I plan for Saturday?",
        options: [
          { index: 0, label: "Lake loop", description: "3 miles, mostly flat", value: null },
          { index: 1, label: "Ridge trail", description: null, value: null },
        ],
        optionsOmitted: 0,
        multiSelect: false,
        allowsOther: true,
      },
    ],
    createdAt: 10,
    expiresAt: null,
    answers: null,
    submitting: false,
    error: null,
    raw: null,
    ordinary: true,
    sent: null,
    settledBy: [],
    ...extra,
  };
}

/** A message of yours that waits on the shelf. */
const waiter = (status: OutgoingMessage["status"]): OutgoingMessage => ({
  id: `m-${status}`,
  text: "Pick the shortest",
  mode: "steer",
  status,
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error: null,
  attachments: [],
});

const user = (id: string, text: string, seq: number) => ({
  role: "user",
  content: text,
  __openclaw: { id, seq },
});
const said = (id: string, text: string, seq: number) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  __openclaw: { id, seq, runId: RUN },
});

/** Each row as its kind and, for a card, which. */
const shape = (rows: ChatShownRow[]) =>
  rows.map((row) => (row.kind === "question" ? `question:${row.id}` : row.kind));

const rowsOf = (t: Transcript) =>
  withQuestions(withOutgoing(chatRows(TASK, t, "Otto", 0, LINK), t, true, "Otto"), t);

describe("where a question card goes among the chat's rows", () => {
  it("after the message that started its run, before the run's reply", () => {
    const items = mapHistory([user("u1", "Plan Saturday", 1), said("a1", "Ridge trail it is.", 2)]);
    const t = transcript({
      items,
      runs: [run("completed", { anchorItemId: items[0]!.id })],
      questions: [card({ status: "answered", answers: { route: ["Ridge trail"] } })],
    });
    expect(shape(rowsOf(t))).toEqual(["user", "question:ask_1", "bot"]);
  });

  it("in place of the ask-user call's line, so the question shows once; another call's line stays", () => {
    const asked = askUserQuestionId(RUN, "call_ask");
    const items = mapHistory([
      user("u1", "Plan Saturday", 1),
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "call_ls", name: "exec", arguments: { command: "ls" } },
          { type: "toolCall", id: "call_ask", name: "ask_user", arguments: { questions: [] } },
          { type: "text", text: "Ridge trail it is." },
        ],
        __openclaw: { id: "a1", seq: 2, runId: RUN },
      },
    ]);
    const t = transcript({
      items,
      runs: [run("completed", { anchorItemId: items[0]!.id })],
      questions: [card({ id: asked, status: "answered", answers: { route: ["Ridge trail"] } })],
    });
    const rows = rowsOf(t);
    expect(shape(rows)).toEqual(["user", "action", `question:${asked}`, "bot"]);
    expect(rows[1]).toMatchObject({ kind: "action", id: "call_ls" });
  });

  it("a card whose run isn't placed goes at the end: before what the run writes, the running line and the messages that wait", () => {
    const held = waiter("held");
    const t = transcript({
      items: mapHistory([user("u1", "Earlier", 1)]),
      runs: [run("waiting", { text: "Let me ask you first." })],
      questions: [card()],
      outbox: [held],
    });
    expect(shape(rowsOf(t))).toEqual(["user", "question:ask_1", "bot", "running", "outgoing"]);
    // With no run going, still before the messages that wait.
    const ended = transcript({
      items: mapHistory([user("u1", "Earlier", 1)]),
      runs: [run("stopped")],
      questions: [card({ status: "cancelled" })],
      outbox: [waiter("not-sent")],
    });
    expect(shape(rowsOf(ended)).slice(-2)).toEqual(["question:ask_1", "outgoing"]);
  });

  it("with no run to place it by, at the very end; and a chat with no question is unchanged", () => {
    const items = mapHistory([user("u1", "Earlier", 1)]);
    expect(shape(rowsOf(transcript({ items, questions: [card({ runId: null })] })))).toEqual([
      "user",
      "question:ask_1",
    ]);
    const plain = chatRows(TASK, transcript({ items }), "Otto", 0, LINK);
    expect(withQuestions(plain, transcript({ items }))).toEqual(plain);
  });
});

describe("the card opening a task brings into view", () => {
  it("is the oldest pending card it can be answered from", () => {
    expect(cardToShow(transcript())).toBeNull();
    expect(
      cardToShow(
        transcript({
          questions: [
            card({ id: "answered", status: "answered", createdAt: 1 }),
            card({ id: "form", ordinary: false, createdAt: 2 }),
            card({ id: "newer", createdAt: 20 }),
            card({ id: "older", createdAt: 5 }),
          ],
        }),
      ),
    ).toBe("older");
  });
});

describe("a folded card (F-113, F-302)", () => {
  it("says each answer with its letter, a typed one as typed, and reads as one sentence for each question", () => {
    const answered = card({
      status: "answered",
      questions: [
        card().questions[0]!,
        { ...card().questions[0]!, id: "time", question: "When should we leave" },
      ],
      answers: { route: ["Lake loop", "Ridge trail"], time: ["Noon"] },
    });
    const lines = settledLines(answered, undefined);
    expect(lines.map((line) => [line.title, line.answers, line.note])).toEqual([
      [
        "Which route should I plan for Saturday?",
        [
          { letter: "A", text: "Lake loop" },
          { letter: "B", text: "Ridge trail" },
        ],
        null,
      ],
      ["When should we leave", [{ letter: null, text: "Noon" }], null],
    ]);
    expect(settledSpoken(lines)).toBe(
      "Which route should I plan for Saturday? Answered A, Lake loop; B, Ridge trail. When should we leave. Answered Noon.",
    );
  });

  it("says how it ended when nothing was answered, in the desktop's words", () => {
    const note = (status: QuestionCard["status"], state?: Run["state"]) =>
      settledSpoken(settledLines(card({ status }), state ? { state } : undefined));
    expect(note("dismissed")).toBe("Which route should I plan for Saturday? Dismissed.");
    expect(note("expired")).toBe(
      "Which route should I plan for Saturday? Expired without an answer.",
    );
    expect(note("cancelled")).toBe(
      "Which route should I plan for Saturday? Cancelled: you stopped the run.",
    );
    expect(note("closed", "completed")).toBe(
      "Which route should I plan for Saturday? Closed: the run ended.",
    );
    expect(note("closed", "failed")).toBe(
      "Which route should I plan for Saturday? Closed: the run failed.",
    );
  });
});

describe("what VoiceOver hears and what is scrubbed", () => {
  it("an option is its letter, its words and its second line", () => {
    expect(optionSpoken("A", { label: "Lake loop", description: "3 miles, mostly flat" })).toBe(
      "A, Lake loop, 3 miles, mostly flat",
    );
    expect(optionSpoken("B", { label: "Ridge trail", description: null })).toBe("B, Ridge trail");
    expect(optionSpoken("C", { label: "Town walk", description: "" })).toBe("C, Town walk");
  });

  it("every word the gateway sent is scrubbed; ids and places stay, and an answer still matches its option", () => {
    const secret = "tok-123";
    const redact = (text: string) => text.replaceAll(secret, "•••");
    const leaky = card({
      status: "answered",
      questions: [
        {
          ...card().questions[0]!,
          header: `H ${secret}`,
          question: `Q ${secret}`,
          options: [
            { index: 0, label: `L ${secret}`, description: `D ${secret}`, value: `V ${secret}` },
          ],
        },
      ],
      answers: { route: [`L ${secret}`] },
      error: `E ${secret}`,
    });
    const shown = redactCard(leaky, redact);
    expect(JSON.stringify(shown)).not.toContain(secret);
    expect(shown.id).toBe(leaky.id);
    expect(shown.questions[0]!.id).toBe("route");
    expect(shown.questions[0]!.options[0]!.index).toBe(0);
    expect(settledLines(shown, undefined)[0]!.answers).toEqual([{ letter: "A", text: "L •••" }]);
  });
});

describe("the access line for answering", () => {
  const connection = (extra: Partial<ConnectionState> = {}): ConnectionState => ({
    ...initialState.connection,
    status: "connected",
    canWrite: true,
    canAnswer: false,
    ...extra,
  });

  it("while the connection writes but can't answer, says so in the desktop card's words with Request access", () => {
    const writes = connection();
    expect(phoneAccess(writes)).toBe("writes");
    expect(accessWords(writes)).toBeNull();
    expect(phoneAccess(writes, "answer")).toBe("reads");
    expect(accessWords(writes, "Otto", "answer")).toEqual({
      lead: "You can read this question but not answer it from this device.",
      rest: "",
      action: "Request access",
    });
    // A full pairing asks for nothing more.
    expect(accessWords(connection({ fullPairing: true }), undefined, "answer")).toEqual({
      lead: "You can read this question but not answer it from this device.",
      rest: "",
      action: null,
    });
  });

  it("then follows the request as the composer's line does, and goes once it answers", () => {
    const waiting = connection({
      upgrade: {
        ...initialState.connection.upgrade,
        status: "pending",
        approveCommand: "openclaw devices approve 1",
      },
    });
    expect(accessWords(waiting, undefined, "answer")).toMatchObject({
      lead: "Waiting for the gateway's owner.",
    });
    expect(shownCommand(waiting, (text) => text, "answer")).toBe("openclaw devices approve 1");
    expect(shownCommand(waiting, (text) => text)).toBeNull();
    expect(accessWords(connection({ canAnswer: true }), undefined, "answer")).toBeNull();
  });
});

describe("rows while a task waits for an answer (F-292)", () => {
  const otto = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const state = (
    tasks: Task[],
    status: ConnectionState["status"] = "connected",
  ): ClawtrateState => ({
    ...initialState,
    connection: { ...initialState.connection, status },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [otto],
    tasksByBot: { otto: tasks },
  });
  const asking: Task = { ...TASK, status: "waiting", waitingFor: "question", waitingSince: 50 };

  it("the bot's row and the task's row say it waits for you, as the desktop's do", () => {
    const row = homeModel(state([asking]), {}, 100).rows[0]!;
    expect(row).toMatchObject({
      preview: "Waiting for you: a question",
      waiting: true,
      state: "waiting",
    });
    expect(row.spoken).toBe("Otto, waiting for you, 1 task");
    const [task] = taskRows([asking], {}, 100);
    expect([task!.state, task!.spoken]).toEqual(["waiting", "Saturday, needs you"]);
  });

  it("not while the connection is down, nor for an approval this phone shows no card for", () => {
    const offline = homeModel(state([asking], "disconnected"), {}, 100).rows[0]!;
    expect([offline.waiting, offline.state]).toEqual([false, null]);
    expect(taskRows([asking], {}, 100, false)[0]!.state).toBeNull();
    const approval = { ...asking, waitingFor: "approval" as const };
    expect(homeModel(state([approval]), {}, 100).rows[0]!.waiting).toBe(false);
  });
});

describe("the chat's running line while a question waits (F-292)", () => {
  it("says Waiting for you in the warning colour for a question; an approval this phone doesn't show isn't said to wait for you", () => {
    const waiting = run("waiting", {
      pendingCards: [{ kind: "question", id: "ask_1", since: 10 }],
    });
    const asked = transcript({ runs: [waiting], questions: [card()] });
    expect(runningWords(TASK, asked, "Otto", LINK)).toEqual({
      text: "Waiting for you",
      tone: "live",
      warn: true,
    });
    const approving = transcript({
      runs: [run("waiting", { pendingCards: [{ kind: "approval", id: "ap-1", since: 10 }] })],
    });
    const line = runningWords(TASK, approving, "Otto", LINK);
    expect(line?.text).not.toBe("Waiting for you");
    expect(line?.warn).toBeUndefined();
  });
});
