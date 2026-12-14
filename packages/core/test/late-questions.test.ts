// A question past the gateway's wait (late-questions.ts) and the hint that marks its task waiting
// (open-questions.ts). A card's state comes only from the record's order; a call is late only on
// positive evidence that its wait ran out; one gateway record is one call's; a press is one
// message whose id the call fixes, on the gateway, session, run and call it was drawn from; the
// bot's text is scrubbed whole before it is cut; the hint is one entry a task, tied to its session.
import { describe, expect, it } from "vitest";
import {
  askUserQuestionId,
  gatewayStamp,
  lateAnswerId,
  lateQuestionAsked,
  lateQuestionLine,
  lateQuestionMessage,
  projectArgs,
  MAX_OPEN_QUESTIONS_BYTES,
  openQuestionOf,
  openQuestionsBytes,
  parseOpenQuestions,
  questionKind,
  reconcileOpenQuestion,
  selectLateQuestions,
  waitWords,
  withoutStale,
  type LateQuestion,
  type OpenQuestion,
  type OutgoingMessage,
  type QuestionCard,
  type Run,
  type Step,
  type TranscriptItem,
} from "../src/index.ts";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { sleep, until } from "./fake-gateway.ts";

const ROUTE = "Which route should I plan for Saturday?";
const HOUR = 3_600_000;

function step(
  over: {
    id?: string;
    status?: Step["status"];
    outcome?: string | null;
    questionId?: string;
    options?: string[];
    timeoutSeconds?: number;
    startedAt?: number;
    lasted?: number;
    questions?: number;
  } = {},
): Step {
  const outcome = over.outcome === undefined ? "no_answer" : over.outcome;
  const startedAt = over.startedAt ?? 1_000;
  const one = (n: number) => ({
    id: n === 0 ? (over.questionId ?? "needs_route") : `q${n}`,
    question: n === 0 ? ROUTE : `Question ${n}?`,
    options: over.options ?? ["Lake loop", "Ridge trail"],
  });
  return {
    id: `tool:${over.id ?? "call-1"}`,
    kind: "tool",
    toolName: "ask_user",
    toolCallId: over.id ?? "call-1",
    status: over.status ?? "done",
    startedAt,
    endedAt: startedAt + (over.lasted ?? (over.timeoutSeconds ?? 3600) * 1000),
    args: {
      questions: Array.from({ length: over.questions ?? 1 }, (_, n) => one(n)),
      timeoutSeconds: over.timeoutSeconds ?? 3600,
    },
    result:
      outcome === null
        ? null
        : { text: `No answer arrived.\n\n${JSON.stringify({ status: outcome }, null, 2)}` },
  } as unknown as Step;
}

const run = (steps: Step[], state: Run["state"] = "completed", id = "run-1") =>
  ({ id, state, steps, anchorItemId: "u0" }) as unknown as Run;
const person = (id: string, text = "anything"): TranscriptItem =>
  ({ id, role: "user", timestamp: null, blocks: [{ kind: "text", text }] }) as TranscriptItem;
const called = (id: string, callId = "call-1", runId = "run-1"): TranscriptItem =>
  ({
    id,
    role: "assistant",
    timestamp: null,
    runId,
    blocks: [{ kind: "tool-call", callId, name: "ask_user", argumentsText: "", result: null }],
  }) as TranscriptItem;
const record = (id: string, status: QuestionCard["status"]) =>
  ({ id, status, questions: [] }) as unknown as QuestionCard;
const cards = (
  runs: Run[],
  items: TranscriptItem[] = [person("u0"), called("a1")],
  outbox: OutgoingMessage[] = [],
  questions: QuestionCard[] = [],
) => selectLateQuestions({ sessionKey: KEY, runs, items, interSession: [], outbox, questions });

describe("a question's kind is its id's prefix and nothing else", () => {
  it("needs_, default_, or neither", () => {
    expect(questionKind("needs_route")).toBe("needs");
    expect(questionKind("default_route")).toBe("default");
    expect(questionKind("route")).toBe("plain");
    expect(questionKind(null)).toBe("plain");
  });
});

describe("cut 1: a card is open until a message of the person's follows its call", () => {
  it("each kind as it ran out, with nothing after it", () => {
    expect(cards([run([step()])])[0]!.state).toBe("open");
    expect(cards([run([step({ questionId: "default_route" })])])[0]!.state).toBe("went-default");
    expect(cards([run([step({ questionId: "route" })])])[0]!.state).toBe("carried-on");
  });

  it("is closed for good by any message after its call, whatever it says; one before it doesn't", () => {
    for (const text of ["Lake loop", "What's the weather?", `About your question "${ROUTE}": x`])
      expect(
        cards([run([step()])], [person("u0"), called("a1"), person("u2", text)])[0]!.state,
      ).toBe("closed");
    // Before the call in the record: the run's own message, or a steer, closes nothing.
    expect(
      cards([run([step()])], [person("u0"), person("u1", "Lake loop"), called("a1")])[0]!.state,
    ).toBe("open");
  });

  it("a routine's or another bot's message after its call is not the person's, and closes nothing", () => {
    for (const sender of ["check-in", "bot"] as const) {
      const theirs = { ...person("u2", "Lake loop"), sender };
      expect(cards([run([step()])], [person("u0"), called("a1"), theirs])[0]!.state).toBe("open");
    }
  });

  it("another session's message after its call, on the gateway, is not the person's either", () => {
    const fromPip = {
      itemId: "u2",
      text: "Lake loop",
      sourceSessionKey: "agent:pip:main",
      sourceTool: "sessions_send",
      senderLabel: null,
      senderAgentId: "pip",
      timestamp: null,
    };
    const late = selectLateQuestions({
      sessionKey: KEY,
      runs: [run([step()])],
      items: [person("u0"), called("a1"), person("u2", "Lake loop")],
      interSession: [fromPip],
      outbox: [],
      questions: [],
    });
    expect(late[0]!.state).toBe("open");
  });

  it("a message on its way follows it; one that failed, was cancelled or not sent doesn't", () => {
    const out = (status: OutgoingMessage["status"]) => [{ id: "m", status } as OutgoingMessage];
    for (const status of ["sending", "queued", "sent", "checking", "held"] as const)
      expect(cards([run([step()])], undefined, out(status))[0]!.state).toBe("closed");
    for (const status of ["failed", "cancelled", "not-sent", "handled"] as const)
      expect(cards([run([step()])], undefined, out(status))[0]!.state).toBe("open");
  });

  it("a call history doesn't hold yet is placed by the message its run started from", () => {
    expect(cards([run([step()])], [person("u0")])[0]!.state).toBe("open");
    expect(cards([run([step()])], [person("u0"), person("u1")])[0]!.state).toBe("closed");
  });

  it("is one pass over the record, quick at the review's sizes", () => {
    const long = "x".repeat(20_000);
    const credentials = "[credential]".repeat(1_500);
    const runs = Array.from({ length: 500 }, (_, n) =>
      run([step({ id: `c${n}`, startedAt: n })], "completed", `r${n}`),
    );
    const items: TranscriptItem[] = [];
    for (let n = 0; n < 2_000; n += 1) {
      items.push(person(`u${n}`, n % 2 ? long : credentials));
      if (n < 500) items.push(called(`a${n}`, `c${n}`, `r${n}`));
    }
    cards(runs, items);
    // The fastest of a few, so a busy machine's pause isn't counted as the work.
    let took = Number.POSITIVE_INFINITY;
    let found: LateQuestion[] = [];
    for (let round = 0; round < 5; round += 1) {
      const started = Date.now();
      found = cards(runs, items);
      took = Math.min(took, Date.now() - started);
    }
    expect(found).toHaveLength(500);
    expect(found.every((card) => card.state === "closed")).toBe(true);
    expect(took).toBeLessThan(50);
  });
});

describe("item 3: a call is late only on positive evidence that its wait ran out", () => {
  it("a no_answer as long as its wait is late; a sooner one was a dismissal and isn't", () => {
    expect(cards([run([step({ timeoutSeconds: 40, lasted: 40_000 })])])).toHaveLength(1);
    expect(cards([run([step({ timeoutSeconds: 40, lasted: 12_000 })])])).toHaveLength(0);
  });

  it("the gateway's own record for that call decides when this client saw how it ended", () => {
    const id = askUserQuestionId("run-1", "call-1");
    // Expired, even if the call's times say otherwise; dismissed or cancelled, never late.
    const short = [run([step({ lasted: 5_000 })])];
    expect(cards(short, undefined, [], [record(id, "expired")])).toHaveLength(1);
    expect(cards([run([step()])], undefined, [], [record(id, "dismissed")])).toHaveLength(0);
    expect(cards([run([step()])], undefined, [], [record(id, "cancelled")])).toHaveLength(0);
    // Closed without this client seeing how: the call's times decide.
    expect(cards([run([step()])], undefined, [], [record(id, "closed")])).toHaveLength(1);
  });

  it("fewer than two options was never a question; another outcome is not a late one", () => {
    expect(cards([run([step({ options: ["Only"] })])])).toHaveLength(0);
    expect(cards([run([step({ outcome: "answered" })])])).toHaveLength(0);
    expect(cards([run([step({ outcome: "delivery_failed" })])])).toHaveLength(0);
  });

  it("no result in a run that ended: late only for needs_, in a run the person didn't stop", () => {
    const open = (questionId: string, state: Run["state"]) =>
      cards([run([step({ status: "running", outcome: null, questionId })], state)]);
    expect(open("needs_route", "failed")).toHaveLength(1);
    expect(open("needs_route", "stopped")).toHaveLength(0);
    expect(open("default_route", "failed")).toHaveLength(0);
    expect(open("needs_route", "running")).toHaveLength(0);
  });
});

describe("item 4: one gateway record is one call's", () => {
  it("a pending record suppresses its call's late card, and only its own call's", () => {
    const both = [run([step({ id: "call-1" }), step({ id: "call-2" })])];
    const items = [person("u0"), called("a1", "call-1"), called("a2", "call-2")];
    const pending = record(askUserQuestionId("run-1", "call-1"), "pending");
    expect(cards(both, items, [], [pending]).map((card) => card.toolCallId)).toEqual(["call-2"]);
  });

  it("the same question id in two calls of a run: the answered one stays apart", () => {
    // Answered live on the first call, the second expired: only the second is late.
    const both = [run([step({ id: "call-1", outcome: "answered" }), step({ id: "call-2" })])];
    const items = [person("u0"), called("a1", "call-1"), called("a2", "call-2")];
    const answered = record(askUserQuestionId("run-1", "call-1"), "answered");
    const late = cards(both, items, [], [answered]);
    expect(late.map((card) => card.toolCallId)).toEqual(["call-2"]);
    expect(late[0]!.gatewayIds).not.toContain(answered.id);
  });
});

describe("the one message a press sends", () => {
  const card = (questions = 1): Pick<LateQuestion, "questions"> => ({
    questions: Array.from({ length: questions }, (_, n) => ({
      id: n ? `q${n}` : "needs_route",
      question: n ? `When on day ${n}?` : ROUTE,
      options: ["Lake loop", "Use tok-123 instead"],
    })),
  });
  const scrub = (text: string) => text.split("tok-123").join("[credential]");

  it("one question, the desk's words; the bot's text through the scrub, the person's as typed", () => {
    expect(lateQuestionMessage(card(), { answers: [{ option: 0 }] }, scrub)).toBe(
      `About your question "${ROUTE}": Lake loop`,
    );
    expect(lateQuestionMessage(card(), { answers: [{ option: 1 }] }, scrub)).toBe(
      `About your question "${ROUTE}": Use [credential] instead`,
    );
    expect(lateQuestionMessage(card(), { answers: [{ text: " Town walk " }] }, scrub)).toBe(
      `About your question "${ROUTE}": Town walk`,
    );
    expect(lateQuestionMessage(card(), "skip", scrub)).toBe(
      `About your question "${ROUTE}": skipped. Don't do anything that needed my answer.`,
    );
  });

  it("several questions: one message, a line each under one opening", () => {
    expect(
      lateQuestionMessage(card(2), { answers: [{ option: 0 }, { text: "Sunday" }] }, scrub),
    ).toBe(`About your questions:\n"${ROUTE}": Lake loop\n"When on day 1?": Sunday`);
    expect(lateQuestionMessage(card(2), "skip", scrub)).toBe(
      `About your questions:\n"${ROUTE}": skipped. Don't do anything that needed my answer.\n"When on day 1?": skipped. Don't do anything that needed my answer.`,
    );
    expect(() => lateQuestionMessage(card(2), { answers: [{ option: 0 }] }, scrub)).toThrow();
  });

  it("its id is fixed by the session, run and call, and bounded", () => {
    const id = lateAnswerId("s-1", "run-1", "call-1");
    expect(id).toBe(lateAnswerId("s-1", "run-1", "call-1"));
    expect(id).toMatch(/^late-[0-9a-f]{32}$/);
    for (const other of [
      lateAnswerId("s-2", "run-1", "call-1"),
      lateAnswerId("s-1", "run-2", "call-1"),
      lateAnswerId("s-1", "run-1", "call-2"),
    ])
      expect(other).not.toBe(id);
    expect(lateAnswerId("s".repeat(400), "r".repeat(400), "c".repeat(400))).toHaveLength(37);
  });
});

describe("item 2 and item 5: only ask_user is kept another way, scrubbed whole before any cut", () => {
  const secret = "held-credential-0123456789";
  const scrub = (text: string) => text.split(secret).join("[credential]");

  it("a credential across the bound, in a question and in an option, never leaves a prefix", () => {
    const question = `${"Please confirm ".repeat(15)}${secret} now?`;
    expect(question.indexOf(secret)).toBeLessThan(240);
    expect(question.indexOf(secret) + secret.length).toBeGreaterThan(240);
    const label = `${"a".repeat(70)}${secret}`;
    const kept = projectArgs(
      { questions: [{ id: "needs_x", question, options: [{ label }, { label: "No" }] }] },
      "ask_user",
      scrub,
    )!;
    const text = JSON.stringify(kept);
    for (let cut = 4; cut <= secret.length; cut += 1)
      expect(text).not.toContain(secret.slice(0, cut));
    const item = (kept.questions as Array<{ question: string; options: string[] }>)[0]!;
    expect(item.question.length).toBeLessThanOrEqual(240);
    expect(item.options[0]!.endsWith("…")).toBe(true);
  });

  it("at most three questions of four options, mapped after the bound", () => {
    const many = Array.from({ length: 50 }, (_, n) => ({
      id: `q${n}`,
      question: `Q${n}?`,
      options: Array.from({ length: 50 }, (_, m) => ({ label: `L${m}` })),
    }));
    const kept = projectArgs({ questions: many }, "ask_user")!;
    const questions = kept.questions as Array<{ options: string[] }>;
    expect(questions).toHaveLength(3);
    expect(questions.every((each) => each.options.length === 4)).toBe(true);
  });

  it("another tool with a questions argument keeps exactly what it kept", () => {
    const args = { questions: [{ options: [{ label: "A" }] }] };
    // As on main: the label object one level too deep is cut to `{}`.
    expect(projectArgs(args, "other_tool")).toEqual({ questions: [{ options: [{}] }] });
  });
});

describe("the desk's words", () => {
  const late = (kind: string, waitMs: number) =>
    cards([
      run([
        step({
          questionId: kind,
          options: ["A week", "A month"],
          timeoutSeconds: waitMs / 1000,
        }),
      ]),
    ])[0]!;

  it("a wait of one reads a or an; plurals stay numbers", () => {
    expect([1_000, 40_000, 60_000, 900_000, HOUR, 2 * HOUR].map(waitWords)).toEqual([
      "a second",
      "40 seconds",
      "a minute",
      "15 minutes",
      "an hour",
      "2 hours",
    ]);
  });

  it("default, unmarked, needs_ and closed", () => {
    expect(lateQuestionLine(late("default_keep", HOUR), "Otto")).toBe(
      'No answer in an hour. Otto said it would go with "A week".',
    );
    expect(lateQuestionLine(late("default_keep", 900_000), "Otto")).toBe(
      'No answer in 15 minutes. Otto said it would go with "A week".',
    );
    expect(lateQuestionLine(late("keep", 40_000), "Otto")).toBe(
      "No answer in 40 seconds, so Otto was free to carry on without one.",
    );
    expect(lateQuestionLine(late("needs_keep", HOUR), "Otto")).toBeNull();
    expect(lateQuestionAsked(late("needs_keep", HOUR), "Otto")).toEqual({
      who: "Otto asked",
      question: ROUTE,
    });
  });
});

describe("cut 2: the hint is one entry a task, tied to its session", () => {
  const key = "agent:otto:dashboard:1";

  it("is reconciled from the record: added while open, kept, removed once closed", () => {
    const added = reconcileOpenQuestion([], key, "s-1", true, 10)!;
    expect(added).toEqual([{ key, session: "s-1", since: 10 }]);
    expect(reconcileOpenQuestion(added, key, "s-1", true, 20)).toBeNull();
    expect(reconcileOpenQuestion(added, key, "s-1", false, 20)).toEqual([]);
    expect(reconcileOpenQuestion([], key, "s-1", false, 20)).toBeNull();
    // Another session of the task replaces it.
    expect(reconcileOpenQuestion(added, key, "s-2", true, 30)).toEqual([
      { key, session: "s-2", since: 30 },
    ]);
  });

  it("is believed only for the session its row shows, and goes at the next write when stale", () => {
    const hint: OpenQuestion[] = [{ key, session: "s-1", since: 10 }];
    expect(openQuestionOf(hint, key, "s-1")?.since).toBe(10);
    expect(openQuestionOf(hint, key, "s-2")).toBeNull();
    expect(openQuestionOf(hint, key, null)).toBeNull();
    expect(withoutStale(hint, () => "s-2")).toEqual([]);
    expect(withoutStale(hint, () => undefined)).toEqual(hint);
  });

  it("is bounded by bytes: full, a new entry isn't added and none is rotated out", () => {
    let hint: OpenQuestion[] = [];
    let writes = 0;
    for (let n = 0; n < 40; n += 1) {
      const next = reconcileOpenQuestion(
        hint,
        `agent:otto:${"k".repeat(300)}-${n}`,
        `s-${n}`,
        true,
        n,
      );
      if (next) {
        hint = next;
        writes += 1;
      }
    }
    expect(openQuestionsBytes(hint)).toBeLessThanOrEqual(MAX_OPEN_QUESTIONS_BYTES);
    expect(hint.length).toBe(writes);
    expect(hint.length).toBeLessThan(40);
    const full = hint;
    // Four reconciliations of the same records: nothing more is written.
    let again = 0;
    for (let round = 0; round < 4; round += 1)
      for (let n = 0; n < 40; n += 1)
        if (reconcileOpenQuestion(full, `agent:otto:${"k".repeat(300)}-${n}`, `s-${n}`, true, 99))
          again += 1;
    expect(again).toBe(0);
  });

  it("is read from own fields of plain records only, exact kinds, the rest dropped", () => {
    const good = { key, session: "s-1", since: 1 };
    const inherited = Object.create({ key, session: "s-2", since: 2 }) as object;
    const proto = JSON.parse(`{"__proto__":{"key":"${key}"},"session":"s-3","since":3}`) as object;
    const ctor = { constructor: key, key: "agent:otto:c", session: "s-4", since: 4 };
    const badKey = { key: "not a key", session: "s-unique", since: 5 };
    expect(
      parseOpenQuestions({
        open: [good, inherited, proto, ctor, badKey, { ...good, since: "1" }, "no"],
      }),
    ).toEqual([good, { key: "agent:otto:c", session: "s-4", since: 4 }]);
    expect(parseOpenQuestions(Object.create({ open: [good] }))).toEqual([]);
    // A field a plain record only inherits is not its own.
    Object.defineProperty(Object.prototype, "session", { value: "s-x", configurable: true });
    try {
      expect(parseOpenQuestions({ open: [{ key, since: 1 }] })).toEqual([]);
    } finally {
      delete (Object.prototype as { session?: unknown }).session;
    }
    expect(parseOpenQuestions({ open: [good, { ...good, session: "s-9" }] })).toEqual([good]);
  });
});

// The press, through the client and a fake gateway: history holds the run, its call, and the
// gateway's `no_answer` an hour later, in session `s-1`.
const T0 = 1_700_000_000_000;
function history(sessionId = "s-1") {
  const meta = (id: string, seq: number) => ({ runId: "run-1", id, seq });
  return {
    sessionId,
    hasMore: false,
    messages: [
      {
        role: "user",
        content: "Plan Saturday",
        timestamp: T0,
        __openclaw: { id: "u1", seq: 1, idempotencyKey: "run-1:user" },
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-1",
            name: "ask_user",
            arguments: {
              questions: [
                {
                  id: "needs_route",
                  header: "Route",
                  question: ROUTE,
                  options: [{ label: "Lake loop" }, { label: "Ridge trail" }],
                },
              ],
              timeoutSeconds: 3600,
            },
          },
        ],
        timestamp: T0 + 1_000,
        __openclaw: meta("a1", 2),
      },
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "ask_user",
        content: [{ type: "text", text: 'No answer arrived.\n\n{\n  "status": "no_answer"\n}' }],
        details: { status: "no_answer" },
        isError: false,
        timestamp: T0 + 1_000 + HOUR,
        __openclaw: meta("r1", 3),
      },
    ],
  };
}

async function late(sessionId = "s-1") {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => history(sessionId);
  const opened = await openTask({ gateway });
  await until(() => opened.client.state.connection.gatewayId === "gateway-test");
  await until(() => selectLateQuestions(opened.transcript()).some((card) => card.state === "open"));
  const stamp = gatewayStamp(opened.client.state.connection);
  const at = { sessionId: "s-1", runId: "run-1", toolCallId: "call-1" };
  const sent = () =>
    opened.gateway
      .calls("chat.send")
      .map((params) => params as { message: string; idempotencyKey: string });
  return { ...opened, stamp, at, sent };
}

describe("the press, through the client", () => {
  it("sends one message with the call's id; a second press sends nothing more", async () => {
    const { client, stamp, at, sent } = await late();
    const id = await client.answerLateQuestion(KEY, at, { answers: [{ option: 1 }] }, stamp);
    expect(id).toBe(lateAnswerId("s-1", "run-1", "call-1"));
    expect(await client.answerLateQuestion(KEY, at, "skip", stamp)).toBe(id);
    await until(() => sent().length === 1);
    await sleep(30);
    expect(sent()).toEqual([
      expect.objectContaining({
        message: `About your question "${ROUTE}": Ridge trail`,
        idempotencyKey: id,
      }),
    ]);
    client.stop();
  });

  it("a first press that failed, then the same choice: it goes again once, with the same id", async () => {
    const { client, gateway, stamp, at, sent, transcript } = await late();
    const accept = gateway.handlers["chat.send"];
    gateway.handlers["chat.send"] = () => {
      throw new Error("The gateway refused the message.");
    };
    const id = await client.answerLateQuestion(KEY, at, { answers: [{ option: 1 }] }, stamp);
    await until(() =>
      transcript().outbox.some((each) => each.id === id && each.status === "failed"),
    );
    expect(sent()).toHaveLength(1);
    gateway.handlers["chat.send"] = accept!;
    expect(await client.answerLateQuestion(KEY, at, { answers: [{ option: 1 }] }, stamp)).toBe(id);
    await until(() => sent().length === 2);
    await sleep(30);
    expect(sent().map((each) => each.idempotencyKey)).toEqual([id, id]);
    // The same choice again: the failed message goes again through its own retry.
    expect(sent()[1]).toMatchObject({ message: `About your question "${ROUTE}": Ridge trail` });
    client.stop();
  });

  it("a first press that failed, then another choice: the message that goes carries the new one", async () => {
    const { client, gateway, stamp, at, sent, transcript } = await late();
    const accept = gateway.handlers["chat.send"];
    gateway.handlers["chat.send"] = () => {
      throw new Error("The gateway refused the message.");
    };
    const id = await client.answerLateQuestion(KEY, at, { answers: [{ option: 0 }] }, stamp);
    await until(() =>
      transcript().outbox.some((each) => each.id === id && each.status === "failed"),
    );
    const before = sent().length;
    gateway.handlers["chat.send"] = accept!;
    expect(await client.answerLateQuestion(KEY, at, { answers: [{ option: 1 }] }, stamp)).toBe(id);
    await until(() => sent().length === before + 1);
    await sleep(30);
    expect(sent().slice(before)).toEqual([
      expect.objectContaining({
        message: `About your question "${ROUTE}": Ridge trail`,
        idempotencyKey: id,
      }),
    ]);
    expect(transcript().outbox.filter((each) => each.id === id)).toHaveLength(1);
    client.stop();
  });

  it("two windows pressing the same card send the same id, which the gateway takes once", async () => {
    const one = await late();
    const two = await openTask({ gateway: one.gateway });
    await until(() => two.client.state.connection.gatewayId === "gateway-test");
    await until(() => selectLateQuestions(two.transcript()).some((card) => card.state === "open"));
    const stampTwo = gatewayStamp(two.client.state.connection);
    await one.client.answerLateQuestion(KEY, one.at, { answers: [{ option: 0 }] }, one.stamp);
    await two.client.answerLateQuestion(KEY, one.at, { answers: [{ option: 1 }] }, stampTwo);
    await until(() => one.sent().length === 2);
    const keys = new Set(one.sent().map((each) => each.idempotencyKey));
    expect([...keys]).toEqual([lateAnswerId("s-1", "run-1", "call-1")]);
    one.client.stop();
    two.client.stop();
  });

  it("item 1: refused for another session, run or call, and on another gateway", async () => {
    const { client, gateway, stamp, at, sent } = await late();
    const choice = { answers: [{ option: 0 }] };
    await expect(
      client.answerLateQuestion(KEY, { ...at, sessionId: "s-2" }, choice, stamp),
    ).rejects.toThrow("This chat has changed");
    await expect(
      client.answerLateQuestion(KEY, { ...at, runId: "run-2" }, choice, stamp),
    ).rejects.toThrow("no longer open");
    await expect(
      client.answerLateQuestion(KEY, { ...at, toolCallId: "call-2" }, choice, stamp),
    ).rejects.toThrow("no longer open");
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-b" });
    gateway.dropAll();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-b",
    );
    await expect(client.answerLateQuestion(KEY, at, choice, stamp)).rejects.toThrow(
      "another gateway",
    );
    await sleep(30);
    expect(sent()).toEqual([]);
    client.stop();
  });
});
