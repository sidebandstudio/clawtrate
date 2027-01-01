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
  spokenLine,
  type MessagedKey,
  type ReceivedState,
} from "../src/cards/model.ts";
import { HANDED_WORDS } from "../src/cards/handed-words.ts";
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
    // The reply keeps its own line: the card opens to where the conversation is, as before.
    expect(cards[1]!.reply).toBeNull();
    expect(cards[1]!.text).toBeNull();
  });

  it("F-119: a reply's words that name a task say nothing: only its record does", () => {
    const transcript = folded([{ text: "This answers task m3, and m2 and m4 too." }]);
    const cards = selectMessageCards(transcript, {}).botMessages;
    expect(cards.map(botMessageKey)).toEqual(["sent", "sent", "sent"]);
  });
});

describe("what became of a message to another bot (#3844)", () => {
  const ASKED = "Is the harbour gate shut?\nPlease look before six.";
  const STARTED = { startedTaskId: "m2", messagedBotId: "marlow", targetState: "open" };
  const NAMES = { sender: "Ada", recipient: "Marlow" };
  /** Ada's one call, `fields` its events in order, then her turn ended `status` when given. */
  function told(fields: Record<string, unknown>[], status?: string) {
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
      ...fields.map((each) =>
        event("item.changed", {
          turnId: "u1",
          itemId: "i1",
          kind: "tool_call",
          title: "clawtrate: message_bot",
          engineTool: "message_bot",
          asked: ASKED,
          ...each,
        }),
      ),
      ...(status === undefined ? [] : [event("turn.ended", { turnId: "u1", status })]),
    ]);
    return transcriptOf("t1", record, 5, undefined, bots, tasks);
  }
  const read = (fields: Record<string, unknown>[], status?: string) => {
    const [card, ...others] = selectMessageCards(told(fields, status), {}).botMessages;
    expect(others).toEqual([]);
    const key = botMessageKey(card!);
    const { verb, word } = botLine(key, false, false);
    return {
      text: card!.text,
      line: [verb, word],
      note: botMessageNote(key, card!, NAMES, [], undefined),
    };
  };

  it("#3844: while the call waits it says Messaging and shows what was asked", () => {
    expect(read([{ status: "running", ...STARTED }])).toEqual({
      text: ASKED,
      line: ["Messaging", null],
      note: "No answer from Marlow yet.",
    });
  });

  it("#3844: a retry that finds the earlier request draws no second line for it", () => {
    const found = { itemId: "i2", askedBot: "Marlow" };
    for (const status of ["running", "completed"]) {
      const transcript = told([
        { status: "completed", ...STARTED },
        { status, ...found },
      ]);
      const { botMessages } = selectMessageCards(transcript, {});
      expect(botMessages.map((card) => card.stepId)).toHaveLength(1);
    }
  });

  it("#3844: when the recipient's run failed the card never shows the asking call's own error", () => {
    const failed = { status: "failed", ...STARTED, detail: "Timed out." };
    const [card] = selectMessageCards(told([{ ...failed, targetEnd: "failed" }]), {}).botMessages;
    expect(botMessageKey(card!)).toBe("recipient-failed");
    expect(card!.error).toBeNull();
    // Its own words stay where they say why: a call that gave up on the reply.
    expect(selectMessageCards(told([failed]), {}).botMessages[0]!.error).toBe("Timed out.");
  });

  // The other bot's program may never have started, and the engine says only that its run failed.
  it("#1326: when the other bot's run failed, neither card says the bot received the message", () => {
    const words = "Marlow's run for this message failed.";
    expect(read([{ status: "completed", ...STARTED, targetEnd: "failed" }]).note).toBe(words);
    expect(HANDED_WORDS.failed("Marlow")).toBe(words);
  });

  it("#3844: a message the engine refused says it couldn't be sent and why; one the bot was given stays Messaged and says what happened", () => {
    const refused = { askedBot: "Marlow", engineRefused: true, detail: "Marlow was removed." };
    expect(read([{ status: "failed", ...refused }])).toEqual({
      text: ASKED,
      line: ["Couldn't message", null],
      note: "Marlow was removed.",
    });
    const running = { status: "running", ...STARTED };
    const given: [Record<string, unknown>[], string | undefined, string, string][] = [
      [
        [{ status: "completed", ...STARTED }],
        undefined,
        "Sent",
        "The conversation is in Marlow's task.",
      ],
      [
        [{ status: "completed", ...STARTED, targetEnd: "replied" }],
        undefined,
        "Replied",
        "The conversation is in Marlow's task.",
      ],
      [
        [{ status: "failed", ...STARTED, detail: "Timed out." }],
        undefined,
        "No reply yet",
        "The message was sent, and no reply came in time.",
      ],
      [[running], "stopped", "No reply yet", "No answer from Marlow yet."],
    ];
    for (const [fields, status, word, note] of given)
      expect(read(fields, status), word).toEqual({ text: ASKED, line: ["Messaged", word], note });
    for (const [targetEnd, word] of [
      ["failed", "Recipient failed"],
      ["stopped", "Recipient stopped"],
    ])
      expect(read([{ status: "completed", ...STARTED, targetEnd }]).line).toEqual([
        "Messaged",
        word,
      ]);
  });

  it("#6331: when the recipient's run finished with nothing said, the card says so in the words of a person's own message", () => {
    const finished = {
      text: ASKED,
      line: ["Messaged", "Finished"],
      note: HANDED_WORDS.noReply("Marlow"),
    };
    expect(finished.note).toBe("Marlow's run finished without a reply.");
    const none = { ...STARTED, targetEnd: "no-reply" };
    expect(read([{ status: "completed", ...none }])).toEqual(finished);
    // Also once the call gave up on the reply, or ended with its run: none is to come any more.
    const gaveUp = { status: "failed", ...none, detail: "Timed out." };
    expect(read([gaveUp])).toEqual(finished);
    expect(selectMessageCards(told([gaveUp]), {}).botMessages[0]!.error).toBeNull();
    expect(read([{ status: "running", ...STARTED }, none], "stopped")).toEqual(finished);
  });

  it("#3844: a bot that isn't allowed to message another says so to the person; every other reason stays as it is", () => {
    const note = (detail: string) =>
      read([{ status: "failed", askedBot: "Marlow", engineRefused: true, detail }]).note;
    const allow = "Marlow didn't allow messages from Ada.";
    expect(note("You can't message Marlow.")).toBe(allow);
    // Marlow had another name then.
    expect(note("You can't message Dr. Otto.")).toBe(allow);
    for (const other of ["Marlow was removed.", "You can't message Marlow. Try later"])
      expect(note(other)).toBe(other);
  });

  it("#3844: a failed call from a record that can't say whether it was sent keeps its ordinary failed line", () => {
    const old = { status: "failed", detail: "Marlow is not ready: it is removed." };
    const transcript = told([{ ...old, askedBot: "Marlow" }]);
    expect(selectMessageCards(transcript, {}).botMessages).toEqual([]);
    const [step] = transcript.runs[0]!.steps;
    expect(step).toMatchObject({ status: "failed", toolName: "clawtrate: message_bot" });
    expect(step).not.toHaveProperty("messaged");
    // Word for word the line of an engine that said nothing of what was asked.
    const run = { state: "completed", error: null, ending: null, origin: "gateway" } as const;
    const [before] = told([{ ...old, asked: undefined }]).runs[0]!.steps;
    expect(lineOf(callFromStep(step!, run))).toEqual(lineOf(callFromStep(before!, run)));
    expect(lineOf(callFromStep(step!, run)).outcome).toBe("failed");
  });
});

describe("the spoken name of that line (#3844)", () => {
  it("#3844: the request ends as a sentence before the state, once", () => {
    expect(spokenLine("Couldn't message June", "the harbour gate", "Not sent")).toBe(
      "Couldn't message June: the harbour gate. Not sent.",
    );
    for (const whole of ["Is it shut?", "Shut it.", "Shut it!", 'He said "shut it."', "门关了吗？"])
      expect(spokenLine("Messaged June", whole, "Replied")).toBe(
        `Messaged June: ${whole} Replied.`,
      );
    expect(spokenLine("Messaged June", "", "Sent")).toBe("Messaged June. Sent.");
  });

  it("#3844: a long request is read out only at its start, up to a whole word", () => {
    const name = spokenLine("Messaged June", "gate ".repeat(400).trim(), "Replied");
    expect(name).toMatch(/^Messaged June: (gate )+gate… Replied\.$/);
    expect(name.length).toBeLessThan(200);
  });
});

describe("the short line a message to another bot folds to", () => {
  const KEYS = Object.keys(MESSAGED_STATES) as MessagedKey[];

  it("F-122: only a started call or a working recipient is in flight, and never while the connection is lost", () => {
    const live = KEYS.filter((key) => botLine(key, false, false).live);
    // "Sending" is a T3 Code card's alone.
    expect(live).toEqual(["call-started", "working", "sending"]);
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
    for (const key of KEYS.filter((each) => each !== "call-started" && each !== "refused")) {
      const line = botLine(key, false, false);
      expect([line.verb, line.word], key).toEqual(["Messaged", MESSAGED_STATES[key][1]]);
      expect(botLine(key, false, true).verb, key).toBe("Sent to");
    }
  });

  it("#3844: a message no bot was given says so in its verb, with no word beside it", () => {
    expect(botLine("refused", false, false)).toEqual({
      verb: "Couldn't message",
      live: false,
      word: null,
      name: "Not sent",
    });
    expect(MESSAGED_STATES.refused[2]).toBe("danger");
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
