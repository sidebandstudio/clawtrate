// The engine's `message_bot` call as its Messaged card, through the engine client's own fold: what the
// card claims, what its Raw shows, and how its action line names the bot.
import { callFromStep, lineOf, selectMessageCards, type Step } from "@clawtrate/core";
import type { StoredEvent, Task } from "../../engine/src/wire/frames.ts";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import {
  botMessageIds,
  botMessageKey,
  botMessageNote,
  callRaw,
  MESSAGED_STATES,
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

function folded() {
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
