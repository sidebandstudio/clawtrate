// The engine's `message_bot` call as its Messaged card, through the engine client's own fold: what the
// card claims, what its Raw shows, and how its action line names the bot.
import { callFromStep, lineOf, selectMessageCards, type Step } from "@clawtrate/core";
import type { StoredEvent, Task } from "../../engine/src/wire/frames.ts";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import {
  botLine,
  botMessageIds,
  botMessageKey,
  botMessageNote,
  callRaw,
  MESSAGED_STATES,
  RECEIVED_STATES,
  receivedLine,
  type MessagedKey,
  type ReceivedState,
} from "../src/cards/model.ts";
import { stepRawState } from "../src/cards/raw-reads.ts";

const task: Task = {
  id: "t1",
  botId: "ada",
  title: "Build server",
  status: "idle",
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
  createdAt: 1,
  updatedAt: 1,
  lastSequence: 0,
};
const bots = [
  { id: "ada", name: "Ada" },
  { id: "marlow", name: "Marlow" },
];
const tasks = { ada: [{ key: "t1" }], marlow: [{ key: "m2" }, { key: "m3" }, { key: "m4" }] };

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: sequence,
  payload,
});

/**
 * Ada's three `message_bot` calls, each recorded with the engine's own result: a wait whose
 * answer came back, a send with no wait, a wait whose recipient ended without a reply.
 */
const SENDS: Array<[string, string, string]> = [
  ["i1", "m2", "Marlow: Cleared 41 GB of old build caches."],
  ["i2", "m3", "Started a task of Marlow's."],
  ["i3", "m4", "Marlow's turn ended without a reply."],
];

/**
 * Ada's calls, then `replies`: Marlow's messages here, each with the task its record says it came
 * from, when it has one.
 */
function folded(replies: readonly { from?: string; text: string }[] = []) {
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const record = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Ask Marlow",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ...SENDS.map(([itemId, startedTaskId, detail]) =>
      event("item.changed", {
        turnId: "u1",
        itemId,
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: message_bot",
        detail,
        startedTaskId,
      }),
    ),
    event("turn.ended", { turnId: "u1", status: "finished" }),
    ...replies.map(({ from, text }, n) =>
      event("message.sent", {
        messageId: `r${n}`,
        role: "person",
        text,
        ordinal: n + 2,
        startsTurn: `ur${n}`,
        fromBot: "marlow",
        ...(from === undefined ? {} : { fromTask: from }),
      }),
    ),
  ]);
  return transcriptOf("t1", record, 5, undefined, bots, tasks);
}

const rawOf = (step: Step) =>
  callRaw(
    stepRawState(step, new Map(), () => {}),
    step,
    [],
    null,
    false,
    false,
  );

describe("the engine's message to another bot", () => {
  const transcript = folded();
  const steps = transcript.runs[0]!.steps;
  const cards = selectMessageCards(transcript, {}).botMessages;

  it("F-119: a waited answer, no wait, and no reply all read Sent, claiming no reply", () => {
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect([card.state, card.reply, card.resultStatus]).toEqual(["sent", null, null]);
      const key = botMessageKey(card);
      expect(MESSAGED_STATES[key][1]).toBe("Sent");
      const note = botMessageNote(key, card, { sender: "Ada", recipient: "Marlow" }, [], undefined);
      expect(note).toBe("The conversation is in Marlow's task.");
    }
  });

  it("F-119: Raw shows the engine's own tool, its recorded result and no made-up input", () => {
    expect(steps.map(rawOf)).toEqual(
      SENDS.map(([, startedTaskId, detail]) => ({
        state: "loaded",
        tool: "clawtrate: message_bot",
        missing: [{ label: "Arguments", text: "Arguments weren't kept." }],
        result: { detail, startedTaskId },
        error: null,
        running: false,
        truncated: false,
        timing: expect.any(Array),
        ids: [],
      })),
    );
    expect(JSON.stringify(steps.map((step) => step.raw))).not.toMatch(/sessions_send|status/);
  });

  it("F-119: Raw names the started task Recipient task on the engine, a session on the gateway", () => {
    for (const card of cards) {
      const engine = botMessageIds(card, true).find((id) => id.value === card.recipient.sessionKey);
      expect(engine?.label).toBe("Recipient task");
      const gateway = botMessageIds(card).find((id) => id.value === card.recipient.sessionKey);
      expect(gateway?.label).toBe("Recipient session");
    }
  });

  it("F-119: its action line names the bot", () => {
    const ended = { state: "completed", error: null, ending: null, origin: "gateway" } as const;
    const line = lineOf(callFromStep(steps[0]!, ended));
    expect([line.kind, line.object]).toEqual(["message", "Marlow"]);
  });
});

describe("a message to another bot whose reply came back", () => {
  it("F-119: reads Replied by the reply's record of its task; the others stay Sent, and none holds the reply", () => {
    const reply = { from: "m3", text: "Cleared 41 GB of old build caches." };
    const cards = selectMessageCards(folded([reply]), {}).botMessages;
    expect(cards.map((card) => [card.recipient.sessionKey, botMessageKey(card)])).toEqual([
      ["m2", "sent"],
      ["m3", "replied"],
      ["m4", "sent"],
    ]);
    expect(MESSAGED_STATES.replied[1]).toBe("Replied");
    // A record from before an engine kept a call's words: the reply keeps its own line alone, and
    // the card opens to where the conversation is, as before.
    expect(cards[1]!.reply).toBeNull();
    expect(cards[1]!.text).toBeNull();
  });

  it("F-119: a reply's words that name a task say nothing: only its record does", () => {
    const transcript = folded([{ text: "This answers task m3, and m2 and m4 too." }]);
    const cards = selectMessageCards(transcript, {}).botMessages;
    expect(cards.map(botMessageKey)).toEqual(["sent", "sent", "sent"]);
  });
});

describe("the short line a message to another bot folds to", () => {
  const KEYS = Object.keys(MESSAGED_STATES) as MessagedKey[];

  it("F-122: only a started call or a working recipient is in flight, and never while the connection is lost", () => {
    const live = KEYS.filter((key) => botLine(key, false, false).live);
    expect(live).toEqual(["call-started", "working"]);
    expect(KEYS.filter((key) => botLine(key, true, false).live)).toEqual([]);
  });

  it("F-122: a started call says Messaging and claims nothing more; every other state shows its word", () => {
    expect(botLine("call-started", false, false)).toEqual({
      verb: "Messaging",
      live: true,
      word: null,
      name: "Call started",
    });
    expect(botLine("call-started", false, true).verb).toBe("Sending to");
    for (const key of KEYS.filter((each) => each !== "call-started")) {
      const line = botLine(key, false, false);
      expect([line.verb, line.word], key).toEqual(["Messaged", MESSAGED_STATES[key][1]]);
      expect(botLine(key, false, true).verb, key).toBe("Sent to");
    }
  });

  it("F-122: needing the person, or going wrong, reads on the folded line", () => {
    expect(botLine("approval", false, false).word).toBe("Waiting for approval");
    expect(botLine("recipient-waiting", false, false).word).toBe("Recipient waiting");
    for (const key of ["failed", "recipient-failed", "blocked"] as const)
      expect(MESSAGED_STATES[key][2], key).toBe("danger");
  });

  it("F-122: while the connection is lost, live states read Last seen", () => {
    expect(botLine("working", true, false)).toMatchObject({ word: "Last seen working" });
    expect(botLine("call-started", true, false)).toMatchObject({
      verb: "Messaging",
      word: "Last seen call started",
    });
    expect(botLine("replied", true, false).word).toBe("Replied");
  });
});

describe("the short line a message from another bot folds to", () => {
  const STATES = Object.keys(RECEIVED_STATES) as ReceivedState[];

  it("F-125: every state of the message's run reads its own word on the line", () => {
    expect(STATES.map((state) => receivedLine(state, false).word)).toEqual([
      "Queued",
      "Working",
      "Waiting for you",
      "Completed",
      "Failed",
      "Stopped",
      "Unknown",
    ]);
  });

  it("F-125: only a run waiting its turn or working is in flight, and nothing moves while the connection is lost", () => {
    expect(STATES.filter((state) => receivedLine(state, false).live)).toEqual([
      "queued",
      "working",
    ]);
    expect(STATES.filter((state) => receivedLine(state, true).live)).toEqual([]);
    expect(STATES.filter((state) => receivedLine(state, true).inFlight)).toEqual([
      "queued",
      "working",
    ]);
    expect(receivedLine("working", true).word).toBe("Last seen working");
  });

  it("F-125 F-469: waiting for the person reads amber, a failure red, on the folded line", () => {
    expect(RECEIVED_STATES.waiting[2]).toBe("warn");
    expect(RECEIVED_STATES.failed[2]).toBe("danger");
  });
});

describe("what one bot asked another, and the answer (#3844)", () => {
  const WORDS = "Which disks on the build server are nearly full?";
  const ANSWER = "Disk 2 is at 94%.";
  /** Ada's one call, as its item's events say it, then `replies` as in `folded`. */
  function asked(
    items: readonly Record<string, unknown>[],
    replies: readonly { from: string; text: string }[] = [],
  ) {
    const empty = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 0,
      task,
      messages: [],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    const call = (payload: Record<string, unknown>) =>
      event("item.changed", {
        turnId: "u1",
        itemId: "i1",
        kind: "tool_call",
        title: "clawtrate: message_bot",
        engineTool: "message_bot",
        detail: null,
        ...payload,
      });
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Ask Marlow",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      ...items.map(call),
      ...replies.map(({ from, text }, n) =>
        event("message.sent", {
          messageId: `r${n}`,
          role: "person",
          text,
          ordinal: n + 2,
          fromBot: "marlow",
          fromTask: from,
        }),
      ),
    ]);
    const transcript = transcriptOf("t1", record, 5, undefined, bots, tasks);
    const [card] = selectMessageCards(transcript, {}).botMessages;
    return { card: card!, transcript };
  }
  const note = (card: ReturnType<typeof asked>["card"]) =>
    botMessageNote(
      botMessageKey(card),
      card,
      { sender: "Ada", recipient: "Marlow" },
      [],
      undefined,
    );

  it("a call whose record kept its words shows them, and a receipt until a reply comes back", () => {
    const { card } = asked([{ status: "completed", startedTaskId: "m2", asked: WORDS }]);
    expect([botMessageKey(card), card.text, card.reply]).toEqual(["sent", WORDS, null]);
    expect(note(card)).toBe("Received. No reply yet.");
  });

  it("a reply that came back from another task is never this call's answer", () => {
    const { card } = asked(
      [{ status: "completed", startedTaskId: "m2", asked: WORDS }],
      [{ from: "m3", text: ANSWER }],
    );
    expect([botMessageKey(card), card.reply]).toEqual(["sent", null]);
  });

  it("the reply that came back from its own task is its answer, the message it came back as named", () => {
    const { card, transcript } = asked(
      [{ status: "completed", startedTaskId: "m2", asked: WORDS }],
      [{ from: "m2", text: ANSWER }],
    );
    expect([botMessageKey(card), card.text, card.reply]).toEqual([
      "replied",
      WORDS,
      { text: ANSWER },
    ]);
    expect(card.replyItemId).toBe(transcript.interSession[0]?.itemId);
  });

  it("a call that waited and was given the answer shows that answer, not the call's own result", () => {
    const { card } = asked([
      {
        status: "completed",
        startedTaskId: "m2",
        asked: WORDS,
        answer: ANSWER,
        detail: "Some other words of the program's.",
      },
    ]);
    expect([botMessageKey(card), card.reply, card.replyItemId]).toEqual([
      "replied",
      { text: ANSWER },
      undefined,
    ]);
  });

  it("while it runs, only begun, named as the call named the bot; a later event that says less drops it", () => {
    const running = asked([{ status: "running", asked: WORDS, askedBot: "marlow" }]).card;
    expect([botMessageKey(running), running.text, running.recipient.agentId]).toEqual([
      "call-started",
      WORDS,
      "marlow",
    ]);
    expect(botLine(botMessageKey(running), false, false).verb).toBe("Messaging");
    expect(
      asked([{ status: "running", asked: WORDS, askedBot: "marlow" }, { status: "running" }])
        .transcript.runs[0]!.steps[0]!.asking,
    ).toBeUndefined();
  });

  it("refused: not sent, nothing reached the bot, with the engine's words, and nothing to open", () => {
    const { card } = asked([
      { status: "running", asked: WORDS, askedBot: "Marlow" },
      { status: "failed", asked: WORDS, askedBot: "Marlow", detail: "You can't message Marlow." },
    ]);
    expect([botMessageKey(card), card.refused, card.error]).toEqual([
      "not-sent",
      true,
      "You can't message Marlow.",
    ]);
    expect(note(card)).toBe("Nothing reached Marlow.");
    expect(card.recipient.sessionKey).toBeNull();
    // A bot no list names is named as the call named it.
    const unknown = asked([
      { status: "failed", asked: WORDS, askedBot: "Nobody", detail: "No bot is named Nobody." },
    ]).card;
    expect([unknown.recipient.agentId, unknown.recipient.label]).toEqual([null, "Nobody"]);
  });
});
