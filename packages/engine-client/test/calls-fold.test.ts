// Calls in the client's record of a task, and in the transcript it draws (#3340): from a snapshot,
// from each of a call's events, from a page of older history, through a snapshot taken again, a
// deleted task and a message still on its way; and none at all from an engine before calls.
import { HELD_MARK, MAX_TASK_CALLS } from "@clawtrate/core";
import type { Call, Message, ServerFrame, StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { welcomed } from "../src/fold/connection.ts";
import {
  applyEvents,
  applyLive,
  fromSnapshot,
  keptCalls,
  shownRecord,
  withEarlier,
  withoutOwn,
  type TaskRecord,
} from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { initialState } from "@clawtrate/core";

const task = {
  id: "t1",
  botId: "ada",
  title: "Garden",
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
  updatedAt: 2,
  lastSequence: 3,
};

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;

const snapshot = (more: Partial<Snapshot> = {}): Snapshot => ({
  t: "task.snapshot",
  taskId: "t1",
  sequence: 10,
  task,
  messages: [],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
  ...more,
});

const call = (id: string, startedAt: number, more: Partial<Call> = {}): Call => ({
  id,
  taskId: "t1",
  botId: "ada",
  startedAt,
  endedAt: null,
  ended: null,
  incomplete: false,
  subject: null,
  speech: "local",
  voice: null,
  pace: 1,
  feedback: null,
  ...more,
});

const message = (id: string, role: string, text: string, more: Partial<Message> = {}): Message => ({
  id,
  taskId: "t1",
  role,
  text,
  status: role === "bot" ? "whole" : "sent",
  turnId: null,
  fromBot: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  createdAt: 50,
  ordinal: 1,
  ...more,
});

let sequence = 10;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: 100 + sequence,
  payload,
});

const shown = (record: TaskRecord) => transcriptOf("t1", record, 0);
const item = (record: TaskRecord, id: string) => shown(record).items.find((each) => each.id === id);

describe("#3340: a task's calls in the client's record", () => {
  it("#3340: come from the snapshot, with each message's call and a cut reply's place heard", () => {
    const record = fromSnapshot(
      snapshot({
        messages: [
          message("m1", "person", "What's on today?", { call: { id: "c1" }, ordinal: 1 }),
          message("m2", "bot", "Two meetings, at ten and at three.", {
            call: { id: "c1" },
            heardUpTo: 12,
            ordinal: 2,
          }),
          message("m3", "person", "Thanks, in writing", { ordinal: 3 }),
        ],
        calls: [call("c1", 40, { endedAt: 60, ended: "hung-up", incomplete: true })],
      }),
    );
    const transcript = shown(record);

    expect(transcript.calls).toEqual([
      {
        id: "c1",
        startedAt: 40,
        endedAt: 60,
        ended: "hung-up",
        incomplete: true,
        subject: null,
        speech: "local",
        voice: null,
        pace: 1,
        feedback: null,
      },
    ]);
    expect(item(record, "m1")).toMatchObject({ role: "user", callId: "c1" });
    expect(item(record, "m1")?.heardUpTo).toBeUndefined();
    expect(item(record, "m2")).toMatchObject({ role: "assistant", callId: "c1", heardUpTo: 12 });
    expect(item(record, "m3")?.callId).toBeUndefined();
  });

  it("#3340: are none at all from an engine before calls, which sends no calls and no welcome flag", () => {
    const record = fromSnapshot(snapshot({ messages: [message("m1", "person", "Hello")] }));
    expect(record.calls).toBeUndefined();
    expect(shown(record).calls).toBeUndefined();
    expect(Object.hasOwn(item(record, "m1")!, "callId")).toBe(false);

    const welcome = {
      t: "welcome" as const,
      protocol: 1,
      engineId: "e",
      startId: "s",
      version: "1",
      scopes: ["owner" as const, "manage" as const, "operate" as const, "read" as const],
    };
    expect(welcomed(initialState.connection, welcome, 0).calls).toBe(false);
    expect(welcomed(initialState.connection, { ...welcome, calls: true }, 0).calls).toBe(true);
  });

  it("#3340: follow each of a call's events: started, said in, replied to, heard, ended, incomplete, named and rated", () => {
    let record = fromSnapshot(snapshot({ calls: [] }));
    record = applyEvents(record, [
      event("call.started", {
        callId: "c1",
        botId: "ada",
        speech: "local",
        voice: "Ava",
        pace: 1.5,
        startedBy: "device-1",
      }),
    ]);
    const startedAt = record.calls![0]!.startedAt;
    expect(record.calls).toEqual([call("c1", startedAt, { voice: "Ava", pace: 1.5 })]);

    record = applyEvents(record, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Say hello",
        ordinal: 1,
        startsTurn: "turn-1",
        call: { id: "c1" },
      }),
      event("turn.began", { turnId: "turn-1", canSteer: true }),
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: "Hello",
        status: "streaming",
        ordinal: 2,
        call: { id: "c1" },
      }),
      event("call.heard", { callId: "c1", messageId: "m2", upTo: 5 }),
      // A later piece keeps the call its first piece had, and what was heard.
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: "Hello there, Ada.",
        status: "whole",
        ordinal: 2,
        call: { id: "c1" },
      }),
      event("turn.ended", { turnId: "turn-1", status: "finished" }),
    ]);
    expect(record.messages.map((each) => [each.id, each.call?.id, each.heardUpTo])).toEqual([
      ["m1", "c1", undefined],
      ["m2", "c1", 5],
    ]);
    expect(item(record, "m2")).toMatchObject({ callId: "c1", heardUpTo: 5 });

    record = applyEvents(record, [
      event("call.ended", { callId: "c1", ended: "hung-up", incomplete: false }),
    ]);
    expect(record.calls![0]).toMatchObject({ ended: "hung-up", incomplete: false });
    expect(record.calls![0]!.endedAt).toBeGreaterThan(startedAt);

    record = applyEvents(record, [event("call.incomplete", { callId: "c1" })]);
    expect(record.calls![0]!.incomplete).toBe(true);

    record = applyEvents(record, [
      event("call.named", { callId: "c1", subject: "Saying hello" }),
      event("call.rated", { callId: "c1", feedback: "good" }),
    ]);
    expect(record.calls![0]).toMatchObject({ subject: "Saying hello", feedback: "good" });
    record = applyEvents(record, [event("call.rated", { callId: "c1", feedback: null })]);
    expect(record.calls![0]!.feedback).toBeNull();
    expect(shown(record).calls?.[0]).toMatchObject({ subject: "Saying hello", feedback: null });
  });

  it("#3665: say whose they are as the engine does, and nothing of it from an engine that doesn't", () => {
    const started = (callId: string, more: Record<string, unknown>) =>
      event("call.started", { callId, botId: "ada", speech: "local", ...more });
    const record = applyEvents(
      fromSnapshot(snapshot({ calls: [call("c1", 40, { yours: false }), call("c2", 41)] })),
      [started("c3", { yours: false }), started("c4", { yours: true }), started("c5", {})],
    );
    expect(shown(record).calls?.map((each) => [each.id, each.yours])).toEqual([
      ["c1", false],
      ["c2", undefined],
      ["c3", false],
      ["c4", true],
      ["c5", undefined],
    ]);
  });

  // It passes without the change: it guards what `cutReplies` in the interface goes by.
  it("#3665: a reply its turn was stopped in the middle of is drawn only then, on a stopped run that names it as cut", () => {
    let record = applyEvents(fromSnapshot(snapshot({ calls: [call("c1", 40)] })), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Tell me all of it",
        ordinal: 1,
        startsTurn: "turn-1",
        call: { id: "c1" },
      }),
      event("turn.began", { turnId: "turn-1", canSteer: true }),
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: "It began wi",
        status: "streaming",
        ordinal: 2,
        call: { id: "c1" },
      }),
    ]);
    expect(item(record, "m2")).toBeUndefined();
    record = applyEvents(record, [event("turn.ended", { turnId: "turn-1", status: "stopped" })]);
    expect(item(record, "m2")).toMatchObject({ callId: "c1", runId: "turn-1" });
    expect(shown(record).runs.find((run) => run.id === "turn-1")?.state).toBe("stopped");
  });

  it("#3340: makes the call incomplete when what was heard is told after it ended, and drops in at the right reply", () => {
    let record = fromSnapshot(
      snapshot({
        messages: [message("m2", "bot", "A long answer.", { call: { id: "c1" } })],
        calls: [call("c1", 40, { endedAt: 60, ended: "disconnected" })],
      }),
    );
    record = applyEvents(record, [
      event("call.heard", { callId: "c1", messageId: "m2", upTo: 2, incomplete: true }),
    ]);
    expect(record.calls![0]).toMatchObject({ ended: "disconnected", incomplete: true });
    expect(record.messages[0]!.heardUpTo).toBe(2);
  });

  it("#3340: leave the record as it was for a call it doesn't hold", () => {
    const record = fromSnapshot(snapshot({ calls: [call("c1", 40)] }));
    const next = applyEvents(record, [event("call.named", { callId: "other", subject: "Other" })]);
    expect(next.calls).toBe(record.calls);
  });

  it("#3340: are the snapshot's when it is taken again, as on a reconnect or a reload", () => {
    const held = fromSnapshot(snapshot({ calls: [call("c1", 40)] }));
    const again = fromSnapshot(
      snapshot({ sequence: 20, calls: [call("c1", 40, { ended: "hung-up", endedAt: 60 })] }),
      held,
    );
    expect(again.calls).toEqual([call("c1", 40, { ended: "hung-up", endedAt: 60 })]);
  });

  it("#3340: join those of a page of older history, the record's own as its events left them", () => {
    const held = applyEvents(
      fromSnapshot(
        snapshot({
          messages: [message("m5", "person", "Now", { ordinal: 5, call: { id: "c2" } })],
          calls: [call("c2", 80)],
          earlier: true,
        }),
      ),
      [event("call.named", { callId: "c2", subject: "Kept" })],
    );
    const page = {
      messages: [message("m1", "person", "Before", { ordinal: 1, call: { id: "c1" } })],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
      // An older read of the held call, and the page's own.
      calls: [call("c1", 40, { ended: "hung-up", endedAt: 45 }), call("c2", 80)],
    };
    const joined = withEarlier(held, page);
    expect(joined.calls?.map((each) => [each.id, each.subject])).toEqual([
      ["c1", null],
      ["c2", "Kept"],
    ]);
    expect(item(joined, "m1")?.callId).toBe("c1");
    // A page from an engine before calls changes none.
    const { calls: _, ...before } = page;
    const plain = withEarlier(held, before);
    expect(plain.calls).toBe(held.calls);
  });

  it("#3340: go with a deleted task", () => {
    const held = fromSnapshot(snapshot({ calls: [call("c1", 40)] }));
    const gone = applyEvents(held, [event("task.deleted", {})]);
    expect(gone.calls).toEqual([]);
    expect(shown(gone).calls).toBeUndefined();
  });

  it(`#3340: keep the newest ${MAX_TASK_CALLS}, oldest first`, () => {
    // Newest first, all started before any event of this test.
    const many = Array.from({ length: MAX_TASK_CALLS + 5 }, (_, i) => call(`c${i}`, -i));
    const kept = keptCalls(many);
    expect(kept).toHaveLength(MAX_TASK_CALLS);
    expect(kept[0]!.startedAt).toBe(-(MAX_TASK_CALLS - 1));
    expect(kept.at(-1)!.id).toBe("c0");
    let record = fromSnapshot(snapshot({ calls: [...kept] }));
    record = applyEvents(record, [
      event("call.started", {
        callId: "newest",
        botId: "ada",
        speech: "local",
        voice: null,
        pace: 1,
      }),
    ]);
    expect(record.calls).toHaveLength(MAX_TASK_CALLS);
    expect(record.calls!.at(-1)!.id).toBe("newest");
  });

  it("#3340: show a subject with this device's own credential hidden, as the bot's words are", () => {
    const own = "own-credential-1234567890";
    const record = fromSnapshot(
      snapshot({ calls: [call("c1", 40, { subject: `Key ${own}` }), call("c2", 50)] }),
    );
    const hide = (text: string) => withoutOwn(text, own);
    const hidden = shownRecord(record, hide);
    expect(hidden.calls?.[0]?.subject).toBe(`Key ${HELD_MARK}`);
    expect(hidden.calls?.[1]).toBe(record.calls?.[1]);
    const clean = fromSnapshot(snapshot({ calls: [call("c1", 40, { subject: "Plain" })] }));
    expect(shownRecord(clean, hide)).toBe(clean);
  });

  it("#3340: mark a spoken message waiting behind a running turn with its call", () => {
    const record = applyEvents(
      fromSnapshot(
        snapshot({
          calls: [call("c1", 40)],
          messages: [message("m1", "person", "Start", { ordinal: 1, turnId: "turn-1" })],
          turns: [
            {
              id: "turn-1",
              taskId: "t1",
              messageId: "m1",
              status: "running",
              canSteer: false,
              stopRequested: false,
              createdAt: 1,
              startedAt: 2,
              endedAt: null,
              failureKind: null,
              failureMessage: null,
              resetsAt: null,
              stopReason: null,
              handed: true,
            },
          ],
        }),
      ),
      [
        event("message.sent", {
          messageId: "m2",
          role: "person",
          text: "And then this",
          ordinal: 2,
          startsTurn: "turn-2",
          call: { id: "c1" },
        }),
      ],
    );
    expect(shown(record).outbox).toMatchObject([{ id: "m2", status: "queued", callId: "c1" }]);
  });
});

describe("#3637: a call's running reply", () => {
  const running = () =>
    applyEvents(fromSnapshot(snapshot({ calls: [call("c1", 40)] })), [
      event("message.sent", {
        messageId: "m",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u",
      }),
      event("turn.began", { turnId: "u", canSteer: true }),
    ]);
  const live = (record: TaskRecord, messageId: string, text: string) =>
    applyLive(record, { taskId: "t1", turnId: "u", messageId, text });
  const saved = (messageId: string, text: string, id?: string, status = "streaming") =>
    event("bot.message", {
      messageId,
      turnId: "u",
      text,
      status,
      ordinal: sequence + 1,
      ...(id && { call: { id } }),
    });
  const reply = (record: TaskRecord) => shown(record).runs[0]!;

  it("#3637: only the matching stored reply counts after a spoken steer and a second reply", () => {
    const first = applyEvents(running(), [
      saved("u/a", "Typed"),
      event("message.sent", {
        messageId: "s",
        turnId: "u",
        role: "person",
        status: "steered",
        text: "Shorter",
        ordinal: sequence + 1,
        call: { id: "c1" },
      }),
      // Even a later piece carrying the steer's call cannot tag an existing typed reply.
      saved("u/a", "Typed reply", "c1", "whole"),
    ]);
    expect(item(first, "u/a")?.callId).toBeUndefined();
    const ahead = live(first, "u/b", "Hi 🌻 there");
    expect(reply(ahead).textCall).toBeUndefined();
    const second = applyEvents(ahead, [saved("u/b", "Hi 🌻", "c1")]);
    expect(reply(second)).toMatchObject({
      textItemId: "u/b",
      text: "Hi 🌻 there",
      textCall: { id: "c1", storedUpTo: 5 },
    });
    // A different message can start before the first one finishes.
    const overlapping = applyEvents(second, [saved("u/c", "Hi")]);
    expect(reply(overlapping)).toMatchObject({
      textItemId: "u/b",
      textCall: { id: "c1", storedUpTo: 5 },
    });
    const next = live(second, "u/c", "Hi 🌻 too");
    expect(reply(next).textItemId).toBe("u/c");
    expect(reply(next).textCall).toBeUndefined();
    const typed = applyEvents(next, [saved("u/c", "Hi")]);
    expect(reply(typed).textCall).toBeUndefined();
  });

  it("#3637: a missing live piece, replay and a changed live suffix count only matching UTF-16 text", () => {
    const start = running();
    const stored = saved("u/a", "A 🌻", "c1");
    const held = applyEvents(start, [stored]);
    expect(reply(held).textCall).toEqual({ id: "c1", storedUpTo: 4 });
    const changed = live(held, "u/a", "A 🌱 grows");
    expect(reply(changed)).toMatchObject({
      text: "A 🌱 grows",
      textCall: { id: "c1", storedUpTo: 2 },
    });
    const caughtUp = applyEvents(changed, [saved("u/a", "A 🌱 g"), stored]);
    expect(reply(caughtUp).textCall).toEqual({ id: "c1", storedUpTo: 6 });
    const ended = applyEvents(caughtUp, [saved("u/a", "Changed.", "c1", "whole")]);
    expect(item(ended, "u/a")).toMatchObject({ callId: "c1" });
    expect(ended.live).toEqual({});
  });

  it("#3637: a snapshot supplies its own stored prefix and an older engine's plain record supplies none", () => {
    const turn = running().turns[0]!;
    const plain = message("u/a", "bot", "One", { status: "streaming", turnId: turn.id });
    const frame = snapshot({ turns: [turn], messages: [plain] });
    const held = live(fromSnapshot(frame), "u/a", "One two");
    expect(reply(held).textCall).toBeUndefined();
    const tagged = fromSnapshot(
      {
        ...frame,
        sequence: 20,
        calls: [call("c1", 40)],
        messages: [{ ...plain, call: { id: "c1" } }],
      },
      held,
    );
    expect(reply(tagged)).toMatchObject({ text: "One two", textCall: { id: "c1", storedUpTo: 3 } });
    expect(reply(fromSnapshot(frame, tagged)).textCall).toBeUndefined();
    const wrongTask = fromSnapshot({
      ...frame,
      messages: [{ ...plain, taskId: "other", call: { id: "c1" } }],
    });
    expect(reply(wrongTask).textCall).toBeUndefined();
  });

  it("#3637: a resumed attempt cannot borrow the last attempt's saved words or call", () => {
    const before = live(running(), "u/a", "Earlier");
    const resumed = applyEvents(before, [event("turn.resumed", { turnId: "u", generation: 2 })]);
    const writing = live(resumed, "u~2/a", "Another answer");
    expect(reply(writing).textCall).toBeUndefined();
    const current = applyEvents(writing, [
      event("turn.recovery", {
        turnId: "u",
        recovery: { generation: 2, outcome: "resumed", at: 45 },
      }),
      saved("u~2/a", "Another", "c1"),
    ]);
    expect(reply(current)).toMatchObject({
      textItemId: "u~2/a",
      textCall: { id: "c1", storedUpTo: 7 },
    });
    expect(reply(live(current, "u/a", "Late piece"))).toEqual(reply(current));
    const old = message("u/a", "bot", "Earlier", {
      status: "streaming",
      turnId: "u",
      call: { id: "c1" },
    });
    const reloaded = fromSnapshot(snapshot({ turns: [...current.turns], messages: [old] }));
    expect(reply(reloaded).textCall).toBeUndefined();
    expect(
      reply(
        applyLive(current, {
          taskId: "other",
          turnId: "u",
          messageId: "u~2/a",
          text: "Wrong task",
        }),
      ),
    ).toEqual(reply(current));
  });

  it("#3637: the reply keeps its own call id when the newest 200 calls no longer include it", () => {
    const held = applyEvents(running(), [saved("u/a", "Earlier", "c1")]);
    const full = applyEvents(
      held,
      Array.from({ length: MAX_TASK_CALLS }, (_, i) =>
        event("call.started", {
          callId: `new-${i}`,
          botId: "ada",
          speech: "local",
          voice: null,
          pace: 1,
        }),
      ),
    );
    const transcript = shown(full);
    expect(transcript.calls).toHaveLength(MAX_TASK_CALLS);
    expect(transcript.calls?.some((c) => c.id === "c1")).toBe(false);
    expect(transcript.runs[0]?.textCall).toEqual({ id: "c1", storedUpTo: 7 });
  });

  it("#3637: a hidden credential cannot move the stored boundary into different words", () => {
    const own = "own-credential-1234567890";
    const held = applyEvents(running(), [saved("u/a", `Here ${own} and more`, "c1")]);
    const hidden = shownRecord(held, (text) => withoutOwn(text, own));
    expect(reply(hidden).text).not.toContain(own);
    expect(reply(hidden).textCall).toEqual({ id: "c1", storedUpTo: 5 });
  });
});
