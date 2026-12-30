// A bot's question cards on iPhone (#57), as pure rules: where a card goes among the chat's rows,
// what a folded one says and how VoiceOver reads it, which card opening a task brings into view,
// the access line for answering, what the rows on Home and in a bot's task list say while a task
// waits for an answer, and the chat's running line then.

import {
  askUserQuestionId,
  emptyActivity,
  initialState,
  newRun,
  type ClawtrateState,
  type ConnectionState,
  type OutgoingMessage,
  type QuestionCard,
  type Run,
  type Step,
  type Task,
  type Transcript,
  type TranscriptBlock,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { approvalCard } from "../../../packages/engine-client/src/fold/cards.ts";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { answerTarget, createQuestionDrafts, questionKey } from "../src/question-drafts.ts";
import { homeModel, homeWork, taskRows } from "../src/lists.ts";
import { accessWords, phoneAccess } from "../src/presentation/access.ts";
import { composerView } from "../src/presentation/composer.ts";
import { outgoingRow, spokenState, withOutgoing } from "../src/presentation/outbox.ts";
import {
  answersHere,
  cardToShow,
  CLOSED_UNKNOWN,
  optionSpoken,
  redactCard,
  settledLines,
  settledSpoken,
  withQuestions,
  type ChatShownRow,
} from "../src/presentation/questions.ts";
import { chatRows, runningWords } from "../src/transcript.ts";
import { said as message, stepText, toolStep } from "./fixtures/run-model.ts";
import { connected, plainClient } from "./fixtures/plain-chat.ts";
import { memoryStorage } from "./fixtures/waits.ts";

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

/** Your message `id`, the `at`th of the task's rows. */
const user = (id: string, text: string, at: number) =>
  message("user", `${id}:${at}`, text, { messageId: id });
/** The run's row `id` with `blocks`, the `at`th of the task's rows. */
const turn = (id: string, at: number, blocks: TranscriptBlock[]) => {
  const text = blocks.some((block) => block.kind === "text");
  return message("assistant", `${id}:${at}`, blocks, {
    runId: RUN,
    ...(text ? { messageId: id } : {}),
  });
};
const said = (id: string, text: string, at: number) =>
  turn(id, at, [{ kind: "text", text, messageId: id }]);
/** The run's call `id` of `name` in its row, with these arguments. */
const callBlock = (id: string, name: string, args: object): TranscriptBlock => ({
  kind: "tool-call",
  callId: id,
  name,
  argumentsText: JSON.stringify(args, null, 2),
  result: null,
});

/** Each row as its kind and, for a card, which. */
const shape = (rows: ChatShownRow[]) =>
  rows.map((row) => (row.kind === "question" ? `question:${row.id}` : row.kind));

/** A connection that is sent questions, and one that isn't (read-only, or without the scope). */
const ANSWERS = { canAnswer: true, gatewayId: "gw-1", target: 1 };
const NOT_SENT = { canAnswer: false, gatewayId: "gw-1", target: 1 };
/** The gateway the chat was opened on. */
const OPENED = { gatewayId: "gw-1", target: 1 };

const rowsOf = (t: Transcript, connection = ANSWERS) =>
  withQuestions(withOutgoing(chatRows(TASK, t, "Otto", 0, LINK), t, true, "Otto"), t, connection);

describe("where a question card goes among the chat's rows", () => {
  it("after the message that started its run, before the run's reply", () => {
    const items = [user("u1", "Plan Saturday", 0), said("a1", "Ridge trail it is.", 1)];
    const t = transcript({
      items,
      runs: [run("completed", { anchorItemId: items[0]!.id })],
      questions: [card({ status: "answered", answers: { route: ["Ridge trail"] } })],
    });
    expect(shape(rowsOf(t))).toEqual(["user", "question:ask_1", "bot"]);
  });

  it("in place of the ask-user call's line, so the question shows once; another call's line stays", () => {
    const asked = askUserQuestionId(RUN, "call_ask");
    const items = [
      user("u1", "Plan Saturday", 0),
      turn("a1", 1, [
        callBlock("call_ls", "exec", { command: "ls" }),
        callBlock("call_ask", "ask_user", { questions: [] }),
        { kind: "text", text: "Ridge trail it is.", messageId: "a1", afterCall: true },
      ]),
    ];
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
      items: [user("u1", "Earlier", 0)],
      runs: [run("waiting", { text: "Let me ask you first." })],
      questions: [card()],
      outbox: [held],
    });
    expect(shape(rowsOf(t))).toEqual(["user", "question:ask_1", "bot", "running", "outgoing"]);
    // With no run going, still before the messages that wait.
    const ended = transcript({
      items: [user("u1", "Earlier", 0)],
      runs: [run("stopped")],
      questions: [card({ status: "cancelled" })],
      outbox: [waiter("not-sent")],
    });
    // Before how the run ended, too.
    expect(shape(rowsOf(ended)).slice(-3)).toEqual(["question:ask_1", "ending", "outgoing"]);
  });

  it("with no run to place it by, at the very end; and a chat with no question is unchanged", () => {
    const items = [user("u1", "Earlier", 0)];
    expect(shape(rowsOf(transcript({ items, questions: [card({ runId: null })] })))).toEqual([
      "user",
      "question:ask_1",
    ]);
    const plain = chatRows(TASK, transcript({ items }), "Otto", 0, LINK);
    expect(withQuestions(plain, transcript({ items }), ANSWERS)).toEqual(plain);
  });
});

describe("an engine's question once it is settled (F-113, F-302)", () => {
  const ENGINE = { ...ANSWERS, engine: true } as const;
  const QUESTION = "Which route should I plan for Saturday?";
  /** The engine's card of a question, as the fold makes it. */
  const engineCard = (extra: Partial<QuestionCard>) =>
    card({ id: "turn-1:route", raw: { kind: "question" }, ...extra });

  it("answered, the card leaves and the answer is your row under the question; an older engine's stand-in reads the same", () => {
    const items = [
      user("u1", "Plan Saturday", 0),
      // What an engine that kept no message for the answer leaves: its stand-in, at the question.
      message("user", "answer:turn-1:route", "Ridge trail", {
        answers: { id: "turn-1:route", question: QUESTION },
      }),
      said("a1", "Ridge trail it is.", 2),
    ];
    const t = transcript({
      items,
      runs: [run("completed", { anchorItemId: items[0]!.id })],
      questions: [engineCard({ status: "answered", answers: { route: ["Ridge trail"] } })],
    });
    const rows = rowsOf(t, ENGINE);
    expect(shape(rows)).toEqual(["user", "user", "bot"]);
    expect(rows[1]).toMatchObject({
      kind: "user",
      id: "answer:turn-1:route",
      text: "Ridge trail",
      question: QUESTION,
    });
    // On a gateway the card stays, folded.
    expect(shape(rowsOf(t))).toEqual(["user", "question:turn-1:route", "user", "bot"]);
  });

  const secret = { ...card().questions[0]!, secret: true } as const;

  const place = draftKey(ENGINE, KEY);
  const asked = engineCard({});
  const key = questionKey(place, asked.id);
  const privateCard = engineCard({ questions: [secret] });
  const typed = { keepOwn: true, choices: { route: { picked: [], own: "After" } } };

  it("#8182: typing from a stale card never writes a known secret to the Keychain", async () => {
    const client = plainClient(connected({}, ENGINE));
    client.put(transcript({ questions: [asked] }));
    const storage = memoryStorage();
    // Another listener can write before the drafts hear that the question became secret.
    client.store.subscribe(() => drafts.set(place, "A message"));
    const drafts = createDrafts(storage, client.store);
    await drafts.ready;
    drafts.questions.update(key, (entry) => ({ ...entry, ...typed }));
    await drafts.saveBeforePairing();
    const writes = vi.spyOn(storage, "set");
    client.put(transcript({ questions: [privateCard] }));
    drafts.questions.update(key, (entry) => ({ ...entry, ...typed }));
    await drafts.saveBeforePairing();
    expect(writes.mock.calls.flat().join("")).not.toContain("After");
  });

  it("#8182: even a transcript behind the engine discards known secrets on restore and on a later update", () => {
    const client = plainClient(connected({}, ENGINE));
    const questions = createQuestionDrafts(client.store);
    const behind = transcript({ questions: [privateCard], behind: true });
    client.put(behind);
    questions.restore([[place, asked.id, { route: "Before" }]]);
    expect(questions.get(key).choices).toEqual({});
    client.put(transcript({ questions: [asked] }));
    questions.update(key, (entry) => ({ ...entry, ...typed }));
    client.put(behind);
    expect(questions.get(key).choices).toEqual({});
    expect(questions.kept()).toEqual([]);
  });

  it("#8182: naming the engine joins a question's words and drops secret or settled drafts", () => {
    for (const card of [asked, privateCard, engineCard({ status: "dismissed" })]) {
      const client = plainClient(connected({}, { ...ENGINE, gatewayId: null }));
      const questions = createQuestionDrafts(client.store);
      questions.restore([[place, asked.id, { route: "Before" }]]);
      const unnamed = questionKey(draftKey(client.state.connection, KEY), asked.id);
      questions.update(unnamed, (entry) => ({ ...entry, ...typed }));
      client.set(() =>
        connected({ transcripts: { [KEY]: transcript({ questions: [card] }) } }, ENGINE),
      );
      expect(questions.get(unnamed).choices).toEqual({});
      if (card === asked) expect(questions.get(key).choices.route?.own).toBe("Before\nAfter");
      else expect(questions.get(key).choices).toEqual({});
    }
  });

  it("#6952: an older engine's private answer is neither a message nor a claim about delivery", () => {
    const older = engineCard({
      questions: [secret],
      status: "answered",
      answers: { route: ["private"] },
    });
    const items = [
      message("user", "answer:turn-1:route", "private", {
        answers: { id: older.id, question: QUESTION },
      }),
    ];
    expect(rowsOf(transcript({ questions: [older], items }), ENGINE)).toEqual([]);
  });

  it("#6952: the private question names the person and reports only confirmed delivery, including in VoiceOver", () => {
    for (const [delivery, words] of [
      ["sending", "Sam is answering…"],
      ["unsure", "Sam’s answer may not have arrived."],
      ["given", "Sam answered."],
    ] as const) {
      const asked = engineCard({
        questions: [secret],
        status: "answered",
        delivery,
        answers: { route: ["private"] },
        raw: { kind: "question", answeredBy: { name: "Sam" } },
      });
      expect(shape(rowsOf(transcript({ questions: [asked] }), ENGINE))).toEqual([
        "question:turn-1:route",
      ]);
      const lines = settledLines(asked, undefined);
      expect(lines[0]!.answers).toEqual([]);
      expect(settledSpoken(lines)).toBe(`${QUESTION} ${words}`);
    }
  });

  it("#6952: among several questions only a live one can take a private answer", () => {
    const old = engineCard({ questions: [secret] });
    const next = engineCard({ id: "next", runId: "new", questions: [secret], createdAt: 20 });
    const waiting = run("waiting", {
      id: "new",
      pendingCards: [{ kind: "question", id: next.id, since: 20 }],
    });
    const t = transcript({ questions: [old, next], runs: [run("stopped"), waiting] });
    expect(cardToShow(t)).toBe(next.id);
    expect(answerTarget(t, undefined, old.id, null)).toEqual({ card: next, active: true });
    expect(answerTarget(t, old.id, null, null)).toEqual({ card: next, active: false });
    expect(answersHere({ ...t, questions: [old] }, ENGINE, OPENED)).toBe(false);
  });

  it("skipped or closed, it leaves nothing; still open, it waits at the end", () => {
    const items = [user("u1", "Plan Saturday", 0), said("a1", "I'll plan without it.", 1)];
    const runs = [run("completed", { anchorItemId: items[0]!.id })];
    for (const status of ["cancelled", "closed"] as const)
      expect(
        shape(rowsOf(transcript({ items, runs, questions: [engineCard({ status })] }), ENGINE)),
      ).toEqual(["user", "bot"]);
    expect(shape(rowsOf(transcript({ items, runs, questions: [engineCard({})] }), ENGINE))).toEqual(
      ["user", "bot", "question:turn-1:route"],
    );
  });
});

describe("#6442: on the engine an open card waits with the run going on", () => {
  const ENGINE = { ...ANSWERS, engine: true as const };
  const ASKED = "turn-q:route";
  const open = (id = ASKED, createdAt = 10) => card({ id, createdAt, raw: { kind: "question" } });
  const LONG = "Here is the whole plan for Sunday, stop by stop. ".repeat(40);
  /** `stopped` runs that each stopped after a message of yours, then your message that started the run going on. */
  function chat(stopped: number, going: Partial<Run> = {}, extra: Partial<Transcript> = {}) {
    const items = [];
    const runs: Run[] = [];
    for (let n = 1; n <= stopped; n++) {
      const prompt = user(`s${n}`, `Plan stop ${n}`, items.length);
      items.push(prompt);
      runs.push(run("stopped", { id: `run-${n}`, anchorItemId: prompt.id, messageId: `s${n}` }));
    }
    const prompt = user("u", "And Sunday?", items.length);
    items.push(prompt);
    runs.push(run("waiting", { anchorItemId: prompt.id, messageId: "u", ...going }));
    return transcript({ items, runs, questions: [open()], ...extra });
  }
  /** `chat` with the run's reply in history. */
  const replied = (stopped: number, going: Partial<Run> = {}, extra: Partial<Transcript> = {}) => {
    const t = chat(stopped, going, extra);
    return { ...t, items: [...t.items, said("a", "Sunday starts at the lake.", t.items.length)] };
  };
  const placed = (t: Transcript, link: typeof LINK = LINK) =>
    withQuestions(
      withOutgoing(chatRows(TASK, t, "Otto", 0, link), t, link.connected, "Otto"),
      t,
      ENGINE,
    ).map((row) =>
      row.kind === "question"
        ? `question:${row.id}`
        : row.kind === "approval-card"
          ? `approval:${row.card.status}`
          : row.id.startsWith("live:")
            ? "live"
            : row.kind,
    );

  it("an earlier stopped run's ending never takes the run's question above the message that asked", () => {
    expect(placed(replied(1))).toEqual([
      "user",
      "ending",
      "user",
      "bot",
      `question:${ASKED}`,
      "running",
    ]);
  });

  it("after several stopped runs, still after the run's own reply", () => {
    expect(placed(replied(3))).toEqual([
      "user",
      "ending",
      "user",
      "ending",
      "user",
      "ending",
      "user",
      "bot",
      `question:${ASKED}`,
      "running",
    ]);
  });

  it("a run stopped with its question still open keeps it before its own ending, below an earlier stop", () => {
    expect(placed(replied(1, { state: "stopped" }))).toEqual([
      "user",
      "ending",
      "user",
      "bot",
      `question:${ASKED}`,
      "ending",
    ]);
  });

  it("an earlier stopped run's open question stays before that run's ending; the run going on asks at the end", () => {
    const earlier = card({
      id: "turn-1:route",
      runId: "run-1",
      createdAt: 5,
      raw: { kind: "question" },
    });
    const t = { ...replied(1), questions: [earlier, open()] };
    expect(placed(t)).toEqual([
      "user",
      "question:turn-1:route",
      "ending",
      "user",
      "bot",
      `question:${ASKED}`,
      "running",
    ]);
  });

  it("a second question waits after the first, both with the run going on", () => {
    const t = { ...replied(1), questions: [open(), open("turn-q:time", 20)] };
    expect(placed(t).slice(-4)).toEqual([
      "bot",
      `question:${ASKED}`,
      "question:turn-q:time",
      "running",
    ]);
  });

  it("in an ordinary chat, after what the run writes live", () => {
    const items = [
      user("c", "Plan Saturday", 0),
      message("assistant", "c-reply:1", "Saturday is the lake.", { runId: "run-c" }),
      user("u", "And Sunday?", 2),
    ];
    const t = transcript({
      items,
      runs: [
        run("completed", { id: "run-c", anchorItemId: items[0]!.id, messageId: "c" }),
        run("waiting", { anchorItemId: items[2]!.id, messageId: "u", text: "Sunday starts" }),
      ],
      questions: [open()],
    });
    expect(placed(t)).toEqual(["user", "bot", "user", "live", `question:${ASKED}`, "running"]);
  });

  it("a long reply written live comes before the question, not after it", () => {
    const t = chat(0, { text: LONG });
    expect(placed(t)).toEqual(["user", "live", `question:${ASKED}`, "running"]);
    expect(placed(chat(2, { text: LONG })).slice(-3)).toEqual([
      "live",
      `question:${ASKED}`,
      "running",
    ]);
  });

  it("ahead of a message that waits on the shelf, below an earlier stop", () => {
    const t = replied(1, {}, { outbox: [waiter("held")] });
    expect(placed(t)).toEqual([
      "user",
      "ending",
      "user",
      "bot",
      `question:${ASKED}`,
      "running",
      "outgoing",
    ]);
  });

  it("while the link is down and once the chat is read again after the reconnect", () => {
    const down = { connected: false, closed: false };
    expect(placed(chat(1, { text: "Sunday starts at the lake." }), down)).toEqual([
      "user",
      "ending",
      "user",
      "live",
      `question:${ASKED}`,
      "running",
    ]);
    expect(placed(replied(1))).toEqual([
      "user",
      "ending",
      "user",
      "bot",
      `question:${ASKED}`,
      "running",
    ]);
  });

  it("an open approval waits with the question; a settled one keeps its place in its own stopped run", () => {
    const approval = (id: string, turnId: string, status: "open" | "skipped") =>
      approvalCard(
        {
          id,
          createdAt: 5,
          kind: "approval",
          turnId,
          taskId: KEY,
          prompt: "Delete the old drafts",
          options: [],
          status,
          answer: null,
        },
        "otto",
      );
    const t = replied(
      1,
      {},
      {
        approvals: [approval("ap-old", "run-1", "skipped"), approval("ap-now", RUN, "open")],
      },
    );
    expect(placed(t)).toEqual([
      "user",
      "approval:denied",
      "ending",
      "user",
      "bot",
      "approval:pending",
      `question:${ASKED}`,
      "running",
    ]);
  });
});

/** A run of Otto's that has called ask_user, its question not sent to this connection. */
function asking(status: "start" | "result" = "start") {
  const asked = { questions: [{ questionId: "route", question: "Which route should I plan?" }] };
  const call = toolStep("call_ask", "ask_user", {
    title: "Ask User",
    argsText: stepText(JSON.stringify(asked, null, 2)),
    // What the reading keeps of the call's arguments.
    args: { questions: [{ id: "", question: "Which route should I plan?", options: [] }] },
    ...(status === "result"
      ? {
          status: "done" as const,
          result: stepText("Route: Lake loop"),
          details: { status: "answered" },
        }
      : {}),
  });
  return transcript({
    runs: [run("running", { origin: "gateway", startedAt: 5_000, steps: [call] })],
  });
}

describe("a question the gateway doesn't send this connection (conversation.md 7.10)", () => {
  it("while the call is open, its line takes the card's place, with the question from the call's arguments", () => {
    const t = asking();
    const rows = rowsOf(t, NOT_SENT);
    expect(shape(rows)).toEqual(["asked", "running"]);
    expect(rows[0]).toEqual({
      kind: "asked",
      id: "call_ask",
      title: "Asking you a question",
      question: "Which route should I plan?",
    });
  });

  it("in place of the call's line where history already shows it", () => {
    const t = {
      ...asking(),
      items: [
        user("u1", "Plan Saturday", 0),
        turn("a1", 1, [callBlock("call_ask", "ask_user", { questions: [] })]),
      ],
    };
    expect(shape(rowsOf(t, ANSWERS))).toEqual(["user", "action", "running"]);
    expect(shape(rowsOf(t, NOT_SENT))).toEqual(["user", "asked", "running"]);
  });

  it("not on a connection that is sent questions, nor once a card answers the call, nor once the call returned", () => {
    expect(shape(rowsOf(asking(), ANSWERS))).toEqual(["running"]);
    const carded = { ...asking(), questions: [card({ id: askUserQuestionId(RUN, "call_ask") })] };
    expect(shape(rowsOf(carded, NOT_SENT))).toEqual([
      `question:${carded.questions[0]!.id}`,
      "running",
    ]);
    expect(shape(rowsOf(asking("result"), NOT_SENT))).not.toContain("asked");
  });
});

it("#5781 #5802: two runs that both ask on call_1 each show their own question in their own place", () => {
  // Run A asked first and waited past the gateway's wait; run B, going on now, asks on the same id.
  const asked = {
    questions: [
      { id: "route", question: "Which route should I plan?", options: ["Lake loop", "Ridge"] },
    ],
    timeoutSeconds: 30,
  };
  const ask = (id: string, fields: Partial<Step>) =>
    toolStep("call_1", "ask_user", {
      id,
      args: asked,
      argsText: stepText(JSON.stringify(asked)),
      ...fields,
    });
  const items = [
    user("u1", "Plan Saturday", 0),
    message("assistant", "a1:1", [callBlock("call_1", "ask_user", asked)], { runId: "run-a" }),
    user("u2", "And Sunday?", 2),
    message("assistant", "b1:3", [callBlock("call_1", "ask_user", asked)], { runId: "run-b" }),
  ];
  const runs = [
    run("completed", {
      id: "run-a",
      anchorItemId: items[0]!.id,
      steps: [
        ask("tool:a", {
          status: "done",
          startedAt: 1_000,
          endedAt: 31_000,
          result: stepText("No answer"),
          details: { status: "no_answer" },
        }),
      ],
    }),
    run("waiting", {
      id: "run-b",
      origin: "gateway",
      anchorItemId: items[2]!.id,
      steps: [ask("tool:b", { startedAt: 40_000 })],
    }),
  ];
  const sunday = card({ id: askUserQuestionId("run-b", "call_1"), runId: "run-b" });
  const late = "late:run-a:call_1";
  const placed = (rows: ChatShownRow[]) =>
    rows.map((row) =>
      row.kind === "late-question" ? row.id : row.kind === "question" ? row.card.runId : row.kind,
    );
  // A connection that is sent questions: run B's card at its call, run A's late card at its own.
  expect(placed(rowsOf(transcript({ items, runs, questions: [sunday] })))).toEqual([
    "user",
    late,
    "run-line",
    "user",
    "run-b",
    "running",
  ]);
  // One that isn't: run B's call takes the place of its card, beside run A's late card.
  expect(placed(rowsOf(transcript({ items, runs }), NOT_SENT))).toEqual([
    "user",
    late,
    "run-line",
    "user",
    "asked",
    "running",
  ]);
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
      settledSpoken(
        settledLines(card({ status }), state ? { state, outcomeKnown: true } : undefined),
      );
    expect(note("dismissed")).toBe("Which route should I plan for Saturday? Dismissed.");
    expect(note("expired")).toBe(`Which route should I plan for Saturday? ${CLOSED_UNKNOWN}.`);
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

  it("closed without an end the gateway established, says how it ended isn't known", () => {
    const closed = card({ status: "closed" });
    const noteOf = (run?: { state: Run["state"]; outcomeKnown: boolean }) =>
      settledLines(closed, run)[0]!.note;
    // A lost reply or an answer elsewhere while offline: the run goes on, or nothing shows it.
    expect(noteOf(undefined)).toBe(CLOSED_UNKNOWN);
    expect(noteOf({ state: "running", outcomeKnown: false })).toBe(CLOSED_UNKNOWN);
    // An end this client inferred isn't one the gateway established.
    expect(noteOf({ state: "completed", outcomeKnown: false })).toBe(CLOSED_UNKNOWN);
    expect(noteOf({ state: "completed", outcomeKnown: true })).toBe("Closed: the run ended");
    expect(CLOSED_UNKNOWN).toBe("Closed: how it ended isn't known");
  });

  it("#4187: closed with the person's accounts, says that the chat can't use them any more", () => {
    const closed = card({ status: "closed", raw: { kind: "approval", accountsClosed: true } });
    for (const state of ["running", "completed"] as const)
      expect(settledLines(closed, { state, outcomeKnown: true })[0]!.note).toBe(
        "This chat can't use your accounts any more.",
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
    const lines = settledLines(leaky, undefined, redact);
    expect(JSON.stringify(lines)).not.toContain(secret);
    expect(lines[0]!.answers).toEqual([{ letter: "A", text: "L •••" }]);
  });

  it("an answer is matched to its option before anything is scrubbed, so the letter is the one chosen", () => {
    const secret = "tok-123";
    const redact = (text: string) => text.replaceAll(secret, "•••");
    // Option A holds the credential; option B is its scrubbed spelling. B was chosen.
    const twins = card({
      status: "answered",
      questions: [
        {
          ...card().questions[0]!,
          options: [
            { index: 0, label: `L ${secret}`, description: null, value: null },
            { index: 1, label: "L •••", description: null, value: null },
          ],
        },
      ],
      answers: { route: ["L •••"] },
    });
    expect(settledLines(twins, undefined, redact)[0]!.answers).toEqual([
      { letter: "B", text: "L •••" },
    ]);
  });
});

describe("what a message held by the question says (F-292)", () => {
  it("to answer the question above while this phone can answer it, else on the computer", () => {
    const asked = transcript({ runs: [run("waiting")], questions: [card()] });
    expect(answersHere(asked, ANSWERS, OPENED)).toBe(true);
    expect(answersHere(asked, NOT_SENT, OPENED)).toBe(false);
    expect(
      answersHere(transcript({ questions: [card({ ordinary: false })] }), ANSWERS, OPENED),
    ).toBe(false);
    expect(
      answersHere(transcript({ questions: [card({ status: "answered" })] }), ANSWERS, OPENED),
    ).toBe(false);
    expect(answersHere(undefined, ANSWERS, OPENED)).toBe(false);
    // Another gateway named now than the chat's, whose card isn't drawn: not above. One still
    // saying who it is is the same.
    expect(answersHere(asked, { ...ANSWERS, gatewayId: "gw-2" }, OPENED)).toBe(false);
    expect(answersHere(asked, { ...ANSWERS, gatewayId: null }, OPENED)).toBe(true);
    const held = waiter("held");
    expect(outgoingRow(held, true, true, true)).toMatchObject({
      reason: "Answer the question above.",
      status: "Held until you answer. Answer the question above.",
    });
    expect(spokenState(held, true, null, false, true)).toBe(
      "Held until you answer. Answer the question above.",
    );
    expect(outgoingRow(held, true)).toMatchObject({
      reason: "Answer it in Clawtrate on your computer.",
    });
    expect(composerView(asked, "Otto", true, true).placeholder).toBe("Answer above, or ask Otto");
    expect(composerView(asked, "Otto", true).placeholder).toBe(
      "Answer on your computer, or ask Otto",
    );
  });
});

describe("the access line for answering", () => {
  const connection = (extra: Partial<ConnectionState> = {}): ConnectionState => ({
    ...initialState.connection,
    status: "connected",
    canOperate: true,
    canAnswer: false,
    ...extra,
  });

  it("while the connection writes but can't answer, says so in the desktop card's words", () => {
    const writes = connection();
    expect(phoneAccess(writes)).toBe("writes");
    expect(accessWords(writes)).toBeNull();
    expect(phoneAccess(writes, "answer")).toBe("reads");
    expect(accessWords(writes, "Otto", "answer")).toEqual({
      lead: "You can read this question but not answer it from this device.",
      rest: "",
    });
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

  it("#6952: Home directs you only to the open question when a previous run left a private one", () => {
    const old = card({ questions: [{ ...card().questions[0]!, secret: true }] });
    const next = card({ id: "next", runId: "new" });
    const chat = transcript({
      questions: [old, next],
      runs: [run("stopped"), run("waiting", { id: "new" })],
    });
    const work = homeWork({ ...state([asking]), transcripts: { [KEY]: chat } }, {}, new Map());
    expect(work.needs.map((row) => row.question)).toEqual([next.id]);
  });

  it("the bot's row and the task's row say it waits for you, as the desktop's do", () => {
    const row = homeModel(state([asking]), {}, 100).rows[0]!;
    expect(row).toMatchObject({
      preview: "Waiting for you: a question",
      state: "waiting",
    });
    expect(row.spoken).toBe(`Otto, waiting for you, 1 task, ${row.time}`);
    const [task] = taskRows([asking], {}, 100);
    expect([task!.state, task!.spoken]).toEqual(["waiting", `Saturday, needs you, ${task!.time}`]);
  });

  it("not while the connection is down, nor for an approval this phone shows no card for", () => {
    const offline = homeModel(state([asking], "disconnected"), {}, 100).rows[0]!;
    expect(offline.state).toBeNull();
    expect(offline.preview).not.toMatch(/waiting for you/i);
    expect(taskRows([asking], {}, 100, false)[0]!.state).toBeNull();
    const approval = { ...asking, waitingFor: "approval" as const };
    expect(homeModel(state([approval]), {}, 100).rows[0]!.preview).not.toMatch(/waiting for you/i);
  });
});

describe("the chat's running line while a question waits (F-292)", () => {
  it("says Waiting for you in the warning colour for a question; an approval this connection cannot decide does not wait for you", () => {
    const waiting = run("waiting", {
      pendingCards: [{ kind: "question", id: "ask_1", since: 10 }],
    });
    const asked = transcript({ runs: [waiting], questions: [card()] });
    expect(runningWords(TASK, asked, "Otto", LINK)).toEqual({
      text: "Waiting for you",
      name: "Otto",
      tone: "live",
      warn: true,
      state: "waiting",
      badge: "waiting",
      shimmer: false,
      callId: null,
    });
    const approving = transcript({
      runs: [run("waiting", { pendingCards: [{ kind: "approval", id: "ap-1", since: 10 }] })],
    });
    const line = runningWords(TASK, approving, "Otto", LINK);
    expect(line?.text).not.toBe("Waiting for you");
    expect(line?.warn).toBeUndefined();
  });
});

it("F-704: the oldest question comes first and another question never takes a draft", () => {
  const first = card({ id: "first", createdAt: 1 });
  const second = card({ id: "second", createdAt: 2 });
  const waiting = run("waiting", {
    pendingCards: [first, second].map(({ id }) => ({ kind: "question", id, since: 1 })),
  });
  const both = { questions: [second, first], runs: [waiting] };
  expect(answerTarget(both, undefined, null, null)).toEqual({ card: first, active: true });
  expect(answerTarget(both, "second", null, null)).toEqual({ card: second, active: true });
  expect(answerTarget(both, null, null, null)?.active).toBe(false);
  expect(answerTarget(both, undefined, null, "first")?.active).toBe(false);
  const remaining = { ...both, questions: [second, { ...first, status: "answered" as const }] };
  expect(answerTarget(remaining, undefined, null, "first")).toEqual({ card: second, active: true });
  expect(answerTarget(remaining, "first", null, null)).toEqual({ card: second, active: false });
});

it.each(["stopping", "stopped", "completed", "failed"] as const)(
  "F-704: a %s run's open question needs an explicit answer",
  (state) => {
    const old = card();
    const ended = run(state, { pendingCards: [{ kind: "question", id: old.id, since: 1 }] });
    const before = { questions: [old], runs: [ended] };
    expect(answerTarget(before, undefined, null, null)).toEqual({ card: old, active: false });
    expect(answerTarget(before, undefined, old.id, null)).toEqual({ card: old, active: true });
    const next = card({ id: "next", runId: "new", createdAt: 20 });
    const waiting = run("waiting", {
      id: "new",
      pendingCards: [{ kind: "question", id: next.id, since: 20 }],
    });
    expect(
      answerTarget({ questions: [old, next], runs: [ended, waiting] }, undefined, null, old.id),
    ).toEqual({ card: next, active: true });
  },
);
