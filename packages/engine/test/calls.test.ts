import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngineServer, type EngineRecord } from "../src/index.ts";
import { CALLS, CALLS_OFF } from "../src/calls/on.ts";
import {
  CALL_FEEDBACK,
  CALL_NOT_YOURS,
  CALL_ON_HERE,
  CALL_ON_IN_TASK,
  CALL_OVER,
  CALL_PACE,
  CALL_SPEECH,
  CALL_VOICE,
  NO_CALL,
  NOT_SPOKEN,
} from "../src/calls/record.ts";
import { ARCHIVED } from "../src/turns/commands.ts";
import { CALL_DROP_MS, MAX_CALL_VOICE_CHARS, MAX_PAGE_CALLS } from "../src/wire/frames.ts";
import { COMMAND_SCOPES } from "../src/wire/scopes.ts";
import {
  BEFORE_CALLS,
  BEFORE_HEARD,
  createTask,
  recordPath,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { connect, markOwn, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

let n = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>, at = 3000) =>
  record.commit({ id: `run-${++n}`, kind, payload, at });

const refusal = (result: ReturnType<typeof run>) =>
  result.receipt.status === "refused" ? result.receipt.error : "accepted";

/** A call started on the task, and its id. */
function started(record: EngineRecord, taskId: string, more: Record<string, unknown> = {}) {
  const result = run(record, "call.start", { taskId, speech: "local", ...more }, 2500);
  expect(refusal(result)).toBe("accepted");
  return String(result.receipt.made[0]);
}

const said = (record: EngineRecord, taskId: string, callId: string, text = "Hello") =>
  run(record, "message.send", { taskId, text, call: { id: callId } });

describe("a call in the record", () => {
  it("#2112: a call and a message give the same missing folder reason during a queued write", () => {
    const record = testRecord(recordPath(), { botsRoot: tempDir("bots-") });
    const taskId = taskIdOf(createTask(record));
    const botId = "bot-1";
    run(record, "bot.update", { botId, model: "newer" });
    run(record, "bot.folder", { botId, missing: true });
    expect(record.view((state) => state.bot(botId))).toMatchObject({
      status: "ready",
      failure: "missing",
    });
    const reason = refusal(run(record, "message.send", { taskId, text: "Hello" }));
    expect(reason).toContain("folder is missing");
    expect(refusal(run(record, "call.start", { taskId, speech: "local" }))).toBe(reason);
    expect(record.view((state) => state.liveCall(taskId))).toBeUndefined();
  });

  it("#3340: keeps a task's call with its bot, where its speech ran, its voice and pace, and never a sound", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    const result = run(
      record,
      "call.start",
      { taskId, speech: "local", voice: "  Ava  ", pace: 1.25 },
      2500,
    );
    const callId = String(result.receipt.made[0]);
    expect(result.events).toMatchObject([
      { kind: "call.started", taskId, payload: { callId, botId: "bot-1", speech: "local" } },
    ]);
    const call = {
      id: callId,
      taskId,
      botId: "bot-1",
      startedAt: 2500,
      endedAt: null,
      ended: null,
      incomplete: false,
      subject: null,
      speech: "local",
      voice: "Ava",
      pace: 1.25,
      feedback: null,
    };
    expect(record.snapshot(taskId).calls).toEqual([call]);
    expect(record.view((state) => state.liveCall(taskId))).toEqual(call);

    // The device's own voice at its own pace, when none is chosen.
    const other = taskIdOf(createTask(record, "create-2"));
    const plain = run(record, "call.start", { taskId: other, speech: "local", startedBy: "phone" });
    expect(record.snapshot(other).calls[0]).toMatchObject({ voice: null, pace: 1 });
    expect(refusal(plain)).toBe("accepted");

    const db = new DatabaseSync(path, { readOnly: true });
    const columns = db.prepare("SELECT name FROM pragma_table_info('calls')").all();
    db.close();
    expect(columns.map((column) => column.name)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/audio|sound|recording|key/)]),
    );
  });

  it("#3340: ends by a person's hang-up, marked incomplete when it was cut mid-sentence; once", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const callId = started(record, taskId);
    const ended = run(record, "call.end", { callId, incomplete: true }, 9000);
    expect(ended.events).toMatchObject([
      { kind: "call.ended", taskId, payload: { callId, ended: "hung-up", incomplete: true } },
    ]);
    expect(record.snapshot(taskId).calls[0]).toMatchObject({
      endedAt: 9000,
      ended: "hung-up",
      incomplete: true,
    });
    // Again, from another window: nothing more is written.
    expect(run(record, "call.end", { callId }, 9500).events).toEqual([]);
    expect(record.snapshot(taskId).calls[0]).toMatchObject({ endedAt: 9000, incomplete: true });
    expect(refusal(run(record, "call.end", { callId: "nope" }))).toBe(NO_CALL);
    // A new call can start once it has ended.
    started(record, taskId);
  });

  it("#3340: takes Good call or Bad call, and takes it back", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const callId = started(record, taskId);
    run(record, "call.end", { callId });
    expect(run(record, "call.feedback", { callId, feedback: "good" }).events).toMatchObject([
      { kind: "call.rated", taskId, payload: { callId, feedback: "good" } },
    ]);
    expect(run(record, "call.feedback", { callId, feedback: "good" }).events).toEqual([]);
    run(record, "call.feedback", { callId, feedback: "bad" });
    expect(record.snapshot(taskId).calls[0]?.feedback).toBe("bad");
    run(record, "call.feedback", { callId, feedback: null });
    expect(record.snapshot(taskId).calls[0]?.feedback).toBeNull();
    for (const feedback of ["great", 1, undefined])
      expect(refusal(run(record, "call.feedback", { callId, feedback }))).toBe(CALL_FEEDBACK);
    expect(refusal(run(record, "call.feedback", { callId: "nope", feedback: "good" }))).toBe(
      NO_CALL,
    );
  });

  it("#3340: is refused for a task it can't be on, with speech off the device, and a voice or pace out of bounds", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    const start = (payload: Record<string, unknown>) =>
      refusal(run(record, "call.start", { taskId, speech: "local", ...payload }));
    expect(start({ taskId: "nope" })).toBe("That task does not exist.");
    for (const speech of [undefined, "api-key", "subscription"])
      expect(start({ speech })).toBe(CALL_SPEECH);
    for (const voice of ["", " ", "a\nb", 3, "v".repeat(MAX_CALL_VOICE_CHARS + 1)])
      expect(start({ voice })).toBe(CALL_VOICE);
    expect(start({ voice: "v".repeat(MAX_CALL_VOICE_CHARS) })).toBe("accepted");

    const other = taskIdOf(createTask(record, "create-2"));
    for (const pace of [0.49, 2.01, "1", Number.NaN])
      expect(refusal(run(record, "call.start", { taskId: other, speech: "local", pace }))).toBe(
        CALL_PACE,
      );

    run(record, "task.archive", { taskId: other });
    expect(refusal(run(record, "call.start", { taskId: other, speech: "local" }))).toBe(ARCHIVED);
    const third = taskIdOf(createTask(record, "create-3"));
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET status = 'removed'");
    db.close();
    expect(refusal(run(record, "call.start", { taskId: third, speech: "local" }))).toBe(
      "That bot is not ready.",
    );
  });

  it("#3340: is one call on a task at a time, and one for each device; the owner's own app is one", () => {
    const record = testRecord();
    const [a, b, c] = ["create-a", "create-b", "create-c"].map((id) =>
      taskIdOf(createTask(record, id)),
    ) as [string, string, string];
    const start = (taskId: string, startedBy?: string) =>
      refusal(
        run(record, "call.start", {
          taskId,
          speech: "local",
          ...(startedBy === undefined ? {} : { startedBy }),
        }),
      );
    expect(start(a)).toBe("accepted");
    expect(start(a, "phone")).toBe(CALL_ON_IN_TASK);
    expect(start(b)).toBe(CALL_ON_HERE);
    expect(start(b, "phone")).toBe("accepted");
    expect(start(c, "phone")).toBe(CALL_ON_HERE);
    expect(start(c, "laptop")).toBe("accepted");
    expect(record.view((state) => state.liveCalls()).map((call) => call.startedBy)).toEqual([
      null,
      "phone",
      "laptop",
    ]);
  });

  it("#3340: goes with its task when the task is deleted", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const callId = started(record, taskId);
    said(record, taskId, callId);
    run(record, "call.end", { callId });
    expect(refusal(run(record, "task.delete", { taskId }))).toBe("accepted");
    expect(record.view((state) => state.call(callId))).toBeUndefined();
  });
});

describe("turns from a call", () => {
  it("#3340: are the task's messages, each said in the call, and the bot's replies are the call's too", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const callId = started(record, taskId);
    const sent = said(record, taskId, callId, "What's on today?");
    expect(sent.events.find((event) => event.kind === "message.sent")?.payload).toMatchObject({
      role: "person",
      text: "What's on today?",
      call: { id: callId },
    });
    const turnId = String(
      sent.events.find((event) => event.kind === "message.sent")?.payload.startsTurn,
    );
    run(record, "turn.begin", { turnId, canSteer: true });
    run(record, "turn.message", { turnId, messageId: "reply-1", text: "Two" });
    const steer = said(record, taskId, callId, "And tomorrow?");
    expect(steer.events[0]?.payload).toMatchObject({ status: "steered", call: { id: callId } });
    const piece = run(record, "turn.message", {
      turnId,
      messageId: "reply-1",
      text: "Two meetings.",
      whole: true,
    });
    expect(piece.events.at(-1)).toMatchObject({
      kind: "bot.message",
      payload: { call: { id: callId } },
    });
    run(record, "turn.end", { turnId, status: "finished" });

    // A typed message in the same task, during the call: not the call's, nor its reply.
    const typed = run(record, "message.send", { taskId, text: "In writing" });
    const typedTurn = String(typed.events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: typedTurn });
    run(record, "turn.message", {
      turnId: typedTurn,
      messageId: "reply-2",
      text: "OK",
      whole: true,
    });

    const messages = record.snapshot(taskId).messages;
    expect(messages.map((message) => [message.role, message.text, message.call ?? null])).toEqual([
      ["person", "What's on today?", { id: callId }],
      ["bot", "Two meetings.", { id: callId }],
      ["person", "And tomorrow?", { id: callId }],
      ["person", "In writing", null],
      ["bot", "OK", null],
    ]);
    // No new role and no new line: a call reads as plain messages.
    expect(messages.every((message) => message.line === null)).toBe(true);
    expect(Object.hasOwn(messages[3]!, "call")).toBe(false);
  });

  it("#3340: a reply whose turn a call's words only steered, once handed to the agent, is the call's", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const typed = run(record, "message.send", { taskId, text: "Start the report" });
    const turnId = String(typed.events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: true });
    const callId = started(record, taskId);
    const steer = String(
      said(record, taskId, callId, "Make it short").events[0]?.payload.messageId,
    );
    // The agent is given the spoken steer, as the runner marks it before the steer goes.
    expect(run(record, "message.hand", { messageId: steer }).events).toMatchObject([
      { kind: "message.handed" },
    ]);
    const reply = run(record, "turn.message", {
      turnId,
      messageId: "reply-1",
      text: "Short it is",
      whole: true,
    });
    expect(reply.events.at(-1)).toMatchObject({
      kind: "bot.message",
      payload: { call: { id: callId } },
    });
    expect(record.snapshot(taskId).messages.at(-1)).toMatchObject({ call: { id: callId } });
  });

  it("#3340: a spoken steer the turn ended before taking tags no reply of that turn; requeued, its own turn's reply is the call's", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    // 1. A typed turn that can steer.
    const typed = run(record, "message.send", { taskId, text: "Start the report" });
    const turnId = String(typed.events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: true });
    // 2. A call, and a spoken steer.
    const callId = started(record, taskId);
    const steer = String(
      said(record, taskId, callId, "Make it short").events[0]?.payload.messageId,
    );
    // 3. The first turn replies to the typed words and ends before the steer is handed.
    const first = run(record, "turn.message", {
      turnId,
      messageId: "reply-1",
      text: "Here is the report",
      whole: true,
    });
    const live = first.events.find((event) => event.kind === "bot.message");
    expect(live?.payload).not.toHaveProperty("call");
    run(record, "turn.end", { turnId, status: "finished" });
    // 4. The steer the agent never took gets a turn of its own, as the runner requeues it.
    const requeued = run(record, "message.requeue", { messageId: steer });
    const second = requeued.events.find((event) => event.kind === "turn.queued")?.payload.turnId;
    expect(second).toBeTypeOf("string");
    run(record, "turn.begin", { turnId: second });
    run(record, "turn.message", {
      turnId: second,
      messageId: "reply-2",
      text: "Short it is",
      whole: true,
    });
    const messages = record.snapshot(taskId).messages;
    const byId = (id: string) => messages.find((message) => message.id === id)!;
    expect(Object.hasOwn(byId("reply-1"), "call")).toBe(false);
    expect(byId("reply-2")).toMatchObject({ call: { id: callId } });
    expect(byId(steer)).toMatchObject({ call: { id: callId } });
  });

  it("#3340: is refused for a call that has ended, of another task, or not named as one", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const other = taskIdOf(createTask(record, "create-2"));
    const elsewhere = started(record, other, { startedBy: "phone" });
    expect(refusal(said(record, taskId, elsewhere))).toBe(NO_CALL);
    for (const call of ["id", { id: 1 }, { id: elsewhere, more: 1 }, null])
      expect(refusal(run(record, "message.send", { taskId, text: "Hi", call }))).toBe(NO_CALL);
    const callId = started(record, taskId);
    run(record, "call.end", { callId });
    expect(refusal(said(record, taskId, callId))).toBe(CALL_OVER);
    expect(record.snapshot(taskId).messages).toEqual([]);
  });
});

describe("a call's calls on the wire", () => {
  it("#3340: a snapshot and a page of history carry the calls among their messages", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const first = started(record, taskId);
    run(record, "message.send", { taskId, text: "One", call: { id: first } }, 3000);
    run(record, "call.end", { callId: first }, 3100);
    const second = String(
      run(record, "call.start", { taskId, speech: "local" }, 4000).receipt.made[0],
    );
    run(record, "call.end", { callId: second }, 4100);
    const later = run(record, "message.send", { taskId, text: "Two" }, 5000);
    const third = String(
      run(record, "call.start", { taskId, speech: "local" }, 6000).receipt.made[0],
    );
    expect(record.snapshot(taskId).calls.map((call) => call.id)).toEqual([first, second, third]);
    // Its newest message only: the call on, and none from before it.
    expect(record.snapshot(taskId, 1).calls.map((call) => call.id)).toEqual([third]);
    const history = record.readers()["task.history"]?.({
      taskId,
      before: later.events[0]?.payload.messageId,
    }) as { value: { calls: { id: string }[] } };
    expect(history.value.calls.map((call) => call.id)).toEqual([first, second]);
  });

  it(`#3340: carries at most ${MAX_PAGE_CALLS} calls, the newest`, () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const made: string[] = [];
    for (let at = 0; at < MAX_PAGE_CALLS + 2; at += 1) {
      const id = String(
        run(record, "call.start", { taskId, speech: "local" }, 10_000 + at).receipt.made[0],
      );
      run(record, "call.end", { callId: id }, 10_000 + at);
      made.push(id);
    }
    expect(record.snapshot(taskId).calls.map((call) => call.id)).toEqual(
      made.slice(-MAX_PAGE_CALLS),
    );
  });

  it("#3340: each command is operate, as a message's is", () => {
    for (const kind of ["call.start", "call.end", "call.feedback"])
      expect(COMMAND_SCOPES[kind], kind).toBe("operate");
    // The engine's own end is no client's.
    expect(COMMAND_SCOPES["call.drop"]).toBeUndefined();
  });
});

/** A command on a connection, and its result. */
async function command(peer: Peer, kind: string, payload: Record<string, unknown>) {
  const id = `c-${++n}`;
  peer.send({ t: "command", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "result" && frame.id === id) return frame as Frame & { made: string[] };
  }
}

/** A call the connection starts in the task: whatever its payload says, the server names who. */
async function callFrom(peer: Peer, record: EngineRecord, taskId: string) {
  const result = await command(peer, "call.start", {
    taskId,
    speech: "local",
    startedBy: "someone-else",
  });
  expect(result).toMatchObject({ ok: true });
  const callId = result.made[0]!;
  return () => record.view((state) => state.call(callId));
}

/** A device paired through the owner's code, its socket open, and its id. */
async function paired(port: number, me: Peer) {
  me.send({ t: "call", id: `code-${++n}`, kind: "device.code.create", payload: {} });
  const made = await me.next();
  const { code } = (made as { value: { code: string } }).value;
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  const welcome = await peer.next();
  expect(welcome).toMatchObject({ t: "welcome", calls: true });
  return { peer, id: (welcome as { device: { id: string } }).device.id };
}

/**
 * A server clock that moves only when the test says, and shows what is set to run when. A call's
 * drop is told from the server's other timers by the time it is set for.
 */
function testClock() {
  let time = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => time,
    after(ms: number, fn: () => void) {
      const timer = { at: time + ms, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    /** Moves the time on without running anything, so what is set next is set for a time of its own. */
    jump(ms: number) {
      time += ms;
    },
    advance(ms: number) {
      time += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > time) continue;
        timers.delete(timer);
        timer.fn();
      }
    },
    /** The connection closes, and the server has set a call's drop going from now. */
    async closed(peer: Peer) {
      // What the server sets on its next turn (its ping, again) is set before the close.
      await new Promise((resolve) => setImmediate(resolve));
      const before = new Set(timers);
      const at = time + CALL_DROP_MS;
      peer.socket.close();
      await peer.closed;
      const set = () => [...timers].some((timer) => !before.has(timer) && timer.at === at);
      await vi.waitFor(() => expect(set()).toBe(true));
    },
  };
}

/** The owner says whether a device is theirs. */
const mark = (me: Peer, device: { peer: Peer; id: string }, ownerDevice: boolean) =>
  markOwn(me, device.peer, device.id, ownerDevice);

describe("whose a call is", () => {
  /** An engine with a task, the owner's app and two paired devices. */
  async function people() {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const { port } = await serve(record);
    const me = await owner(port);
    const [phone, tablet] = [await paired(port, me), await paired(port, me)];
    /** What the engine answers to each thing that can be done on a call. */
    const each = async (peer: Peer, callId: string) => {
      const answers: string[] = [];
      for (const [kind, payload] of [
        ["message.send", { taskId, text: "Hello", call: { id: callId } }],
        ["call.heard", { callId, messageId: "no-reply", upTo: 1 }],
        ["call.end", { callId }],
        ["call.feedback", { callId, feedback: "good" }],
      ] as const) {
        const result = await command(peer, kind, payload);
        answers.push(result.ok === true ? "done" : String(result.reason));
      }
      return answers;
    };
    return { record, port, taskId, me, phone, tablet, each };
  }
  const REFUSED = Array<string>(4).fill(CALL_NOT_YOURS);
  // No bot has replied on these calls, so there is nothing of one to have heard.
  const TAKEN = ["done", NOT_SPOKEN, "done", "done"];

  it("#3665: a call belongs to the person who started it, also once it is over", async () => {
    const { record, taskId, me, phone, tablet, each } = await people();
    const call = await callFrom(phone.peer, record, taskId);
    const { id } = call()!;
    const before = record.snapshot(taskId);
    expect(await each(tablet.peer, id)).toEqual(REFUSED);
    expect(await each(me, id)).toEqual(REFUSED);
    expect(record.snapshot(taskId)).toEqual(before);
    expect(await each(phone.peer, id)).toEqual(TAKEN);
    expect(call()).toMatchObject({ ended: "hung-up", feedback: "good" });
    // It stays theirs once it is over.
    expect(await each(tablet.peer, id)).toEqual(REFUSED);
    expect(call()?.feedback).toBe("good");
  });

  it("#3665: the owner's app and the devices marked as the owner's are one person, while they are marked", async () => {
    const { record, taskId, me, phone, tablet, each } = await people();
    await mark(me, phone, true);
    const owners = (await callFrom(me, record, taskId))()!.id;
    expect(await each(tablet.peer, owners)).toEqual(REFUSED);
    expect(await each(phone.peer, owners)).toEqual(TAKEN);

    const phones = (await callFrom(phone.peer, record, taskId))()!.id;
    expect(await each(tablet.peer, phones)).toEqual(REFUSED);
    expect(await each(me, phones)).toEqual(TAKEN);

    await mark(me, tablet, true);
    expect(
      (await command(tablet.peer, "call.feedback", { callId: phones, feedback: null })).ok,
    ).toBe(true);
    await mark(me, phone, false);
    for (const peer of [me, tablet.peer]) expect(await each(peer, phones)).toEqual(REFUSED);
    expect(await each(phone.peer, owners)).toEqual(REFUSED);
  });

  it("#3665: each device is told whether a call is its person's, as it starts, in the task and in older history", async () => {
    const { record, taskId, me, phone, tablet } = await people();
    await mark(me, tablet, true);
    const peers = [phone.peer, tablet.peer, me];
    /** The next frame of a kind each of them is sent. */
    const each = (t: string) =>
      Promise.all(
        peers.map(async (peer) => {
          for (;;) {
            const frame = await peer.next();
            if (frame.t === t) return frame as Frame & Record<string, unknown>;
          }
        }),
      );
    for (const peer of peers) peer.send({ t: "follow", stream: "task", taskId });
    await each("task.snapshot");
    // The owner's own app starts one, which the tablet marked as theirs shares.
    const callId = String(run(record, "call.start", { taskId, speech: "local" }).receipt.made[0]);
    const events = (await each("task.events")).map(
      (frame) => (frame.events as { payload: Record<string, unknown> }[])[0]!.payload,
    );
    expect(events.map(({ callId: id, yours }) => [id, yours])).toEqual([
      [callId, false],
      [callId, true],
      [callId, true],
    ]);
    run(record, "call.end", { callId });
    const { events: later } = run(record, "message.send", { taskId, text: "Typed" }, 9000);
    const yours = (calls: unknown) =>
      (calls as { id: string; yours?: boolean }[]).map((call) => [call.id, call.yours]);
    for (const peer of peers) peer.send({ t: "follow", stream: "task", taskId });
    expect((await each("task.snapshot")).map((frame) => yours(frame.calls))).toEqual([
      [[callId, false]],
      [[callId, true]],
      [[callId, true]],
    ]);
    const payload = { taskId, before: later[0]?.payload.messageId };
    for (const peer of peers) peer.send({ t: "read", id: "older", kind: "task.history", payload });
    expect(
      (await each("answer")).map((frame) => yours((frame.value as { calls: unknown }).calls)),
    ).toEqual([[[callId, false]], [[callId, true]], [[callId, true]]]);
  });

  /** The people of one task, the owner's app on a call in it and the phone marked as theirs. */
  async function onCall() {
    const all = await people();
    const { record, taskId, me, phone } = all;
    await mark(me, phone, true);
    const { id } = (await callFrom(me, record, taskId))()!;
    const send = async (peer: Peer, text: string, call?: string) => {
      const said = { taskId, text, ...(call && { call: { id: call } }) };
      expect(await command(peer, "message.send", said)).toMatchObject({ ok: true });
      return record.snapshot(taskId).messages.find((message) => message.text === text)!;
    };
    const turnOf = (messageId: string) => record.view((state) => state.turnOfMessage(messageId))!;
    /** The message's own turn, begun, able to take more. */
    const begun = (messageId: string) => {
      const turnId = turnOf(messageId).id;
      run(record, "turn.begin", { turnId, canSteer: true });
      return turnId;
    };
    /** The call the turn's reply is of. */
    const reply = (turnId: string) => {
      const messageId = `reply-${turnId}`;
      run(record, "turn.message", { turnId, messageId, text: "Done.", whole: true });
      run(record, "turn.end", { turnId, status: "finished" });
      return record.snapshot(taskId).messages.find((message) => message.id === messageId)?.call;
    };
    const sendNow = async (peer: Peer, messageId: string) =>
      (await command(peer, "queued.send-now", { messageId })).reason ?? "sent";
    return { ...all, id, send, turnOf, begun, reply, sendNow };
  }
  const WAITS = "The running turn can't take a message now. This one waits for it.";

  it("#3665: a call reads only replies to what was said in it: another person's message waits for its own turn", async () => {
    const { me, phone, tablet, id, send, turnOf, begun, reply, sendNow } = await onCall();
    const turnId = begun((await send(me, "What's on today?", id)).id);
    const typed = await send(tablet.peer, "Water the beans");
    // Nobody sends it on into that turn either, the person on the call included.
    for (const peer of [tablet.peer, me]) expect(await sendNow(peer, typed.id)).toBe(WAITS);
    expect(turnOf(typed.id)).toMatchObject({ status: "queued" });
    expect(turnOf(typed.id).id).not.toBe(turnId);
    // The person on the call still adds to it, from any device of theirs.
    expect(await send(me, "And tomorrow?")).toMatchObject({ status: "steered", turnId });
    expect(await send(phone.peer, "And Friday?")).toMatchObject({ status: "steered", turnId });
    expect(reply(turnId)).toEqual({ id });
    const own = begun(typed.id);
    // A turn with nothing said on a call takes anyone's message, as before.
    expect(await send(phone.peer, "And the peas")).toMatchObject({ status: "steered" });
    expect(reply(own)).toBeUndefined();
  });

  it("#3665: what is said on a call joins only a turn that is all that person's own, spoken or typed", async () => {
    const { record, taskId, me, phone, tablet, id, send, turnOf, begun, reply, sendNow } =
      await onCall();
    // Someone else's turn: the words wait, and its reply isn't the call's.
    const theirs = begun((await send(tablet.peer, "Water the beans")).id);
    const spoken = await send(me, "What's on today?", id);
    for (const peer of [me, tablet.peer]) expect(await sendNow(peer, spoken.id)).toBe(WAITS);
    expect(turnOf(spoken.id)).toMatchObject({ status: "queued" });
    expect(reply(theirs)).toBeUndefined();
    expect(reply(begun(spoken.id))).toEqual({ id });

    // Their own typed turn, from any device of theirs, takes the words: one reply to both.
    const typed = begun((await send(phone.peer, "Plan my week")).id);
    expect(await send(me, "Start on Monday", id)).toMatchObject({
      status: "steered",
      turnId: typed,
    });
    run(record, "message.hand", { messageId: (await send(me, "Keep it short", id)).id });
    expect(reply(typed)).toEqual({ id });

    // Not once someone else has written in it.
    const shared = begun((await send(me, "Sort the seeds")).id);
    expect(await send(tablet.peer, "By month")).toMatchObject({ status: "steered" });
    const late = await send(me, "Are they sorted?", id);
    expect(turnOf(late.id)).toMatchObject({ status: "queued" });
    expect(reply(shared)).toBeUndefined();
    expect(reply(begun(late.id))).toEqual({ id });
    await command(me, "call.end", { callId: id });

    // A person whose device isn't the owner's types, then speaks, in one turn too.
    const tablets = (await callFrom(tablet.peer, record, taskId))()!.id;
    const own = begun((await send(tablet.peer, "List the herbs")).id);
    expect(await send(tablet.peer, "Only the green ones", tablets)).toMatchObject({
      status: "steered",
      turnId: own,
    });
  });

  it("#6968: beside a run something was said in on a call, each device is told whether its own message waits", async () => {
    const { record, port, taskId, me, phone, tablet, id, send, turnOf, begun, reply } =
      await onCall();
    const other = await paired(port, me);
    const peers = [me, phone.peer, tablet.peer, other.peer];
    const last = new Map<Peer, Frame>();
    for (const peer of peers) peer.send({ t: "follow", stream: "shell" });
    const waits = async () => {
      const told: boolean[] = [];
      for (const peer of peers) {
        peer.send({ t: "ping" });
        for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next())
          if (frame.t === "shell") last.set(peer, frame);
        const [task] = last.get(peer)!.tasks as Frame[];
        told.push(task!.sendsApart === true);
      }
      return told;
    };
    // Typed alone, a run takes anyone's words, though a call is on.
    const typed = begun((await send(me, "Plan my week")).id);
    expect(await waits()).toEqual([false, false, false, false]);
    await send(me, "Start on Monday", id);
    expect(await waits()).toEqual([false, false, true, true]);
    expect(turnOf((await send(tablet.peer, "Water the beans")).id).status).toBe("queued");
    expect(await send(phone.peer, "And Friday?")).toMatchObject({ status: "steered" });
    reply(typed);
    await command(me, "call.end", { callId: id });
    // Of two devices that are nobody's, only the one the call is on goes on in its run.
    begun(record.view((state) => state.activeTurns(taskId))[0]!.messageId);
    const tablets = (await callFrom(tablet.peer, record, taskId))()!.id;
    await send(tablet.peer, "Only the green ones", tablets);
    expect(await waits()).toEqual([true, true, false, true]);
    expect(turnOf((await send(other.peer, "The red ones")).id).status).toBe("queued");
  });

  it("#3665: anyone who may answer a card answers one in a call's turn, whose reply stays the call's", async () => {
    const { record, taskId, me, tablet, id, send, begun, reply } = await onCall();
    const turnId = begun((await send(me, "Clear a shelf", id)).id);
    const options = [{ id: "top", label: "The top one" }];
    const asks = { kind: "question", prompt: "Which one?", options, status: "open" };
    run(record, "turn.request", { turnId, requestId: "which", ...asks });
    const answer = { turnId, requestId: "which", answer: { optionId: "top" } };
    expect(await command(tablet.peer, "request.answer", answer)).toMatchObject({ ok: true });
    expect(record.snapshot(taskId).requests[0]).toMatchObject({ status: "answered" });
    expect(reply(turnId)).toEqual({ id });
  });

  it("#3665: a call that isn't there is refused as one, whoever asks", async () => {
    const { phone, each } = await people();
    expect(await each(phone.peer, "no-call")).toEqual(Array<string>(4).fill(NO_CALL));
  });
});

describe("a call whose device drops", () => {
  it("#3340: the welcome offers calls", async () => {
    const { port } = await serve(testRecord());
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", calls: true });
  });

  it(`#3340: ends as disconnected ${CALL_DROP_MS / 1000} s after the owner's app's last connection closes`, async () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    const clock = testClock();
    const { port } = await serve(record, { clock });
    const peer = await owner(port);
    const call = await callFrom(peer, record, taskId);
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT started_by FROM calls").get()).toEqual({ started_by: null });
    db.close();
    clock.jump(1000);
    await clock.closed(peer);
    clock.advance(CALL_DROP_MS - 1);
    expect(call()?.ended).toBeNull();
    clock.advance(1);
    expect(call()).toMatchObject({
      ended: "disconnected",
      endedAt: 1000 + CALL_DROP_MS,
      incomplete: false,
    });
  });

  it("#3340: stays on while another window is open or the app is back in time, and is held to the time from its next drop", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const clock = testClock();
    const { port } = await serve(record, { clock });
    const first = await owner(port);
    const call = await callFrom(first, record, taskId);
    // Two windows: the second's close is the last.
    const second = await owner(port);
    clock.jump(1000);
    first.socket.close();
    await first.closed;
    clock.jump(1000);
    await clock.closed(second);
    clock.advance(CALL_DROP_MS - 5);
    const back = await owner(port);
    clock.advance(CALL_DROP_MS * 2);
    expect(call()?.ended).toBeNull();
    clock.jump(1000);
    await clock.closed(back);
    clock.advance(CALL_DROP_MS - 1);
    expect(call()?.ended).toBeNull();
    clock.advance(1);
    expect(call()?.ended).toBe("disconnected");
  });

  it("#3340: a device's call is its own: it ends when that device drops, and the owner's goes on", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const [mine, theirs] = ["create-1", "create-2"].map((id) =>
      taskIdOf(createTask(record, id)),
    ) as [string, string];
    const clock = testClock();
    const { port } = await serve(record, { clock });
    const me = await owner(port);
    const phone = await paired(port, me);
    const phones = await callFrom(phone.peer, record, theirs);
    const owners = await callFrom(me, record, mine);
    // One call a device: a second on the phone, in another task, is refused.
    const other = taskIdOf(createTask(record, "create-3"));
    expect(
      await command(phone.peer, "call.start", { taskId: other, speech: "local" }),
    ).toMatchObject({ ok: false, reason: CALL_ON_HERE });
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT started_by FROM calls ORDER BY rowid").all()).toEqual([
      { started_by: phone.id },
      { started_by: null },
    ]);
    db.close();
    clock.jump(1000);
    await clock.closed(phone.peer);
    clock.advance(CALL_DROP_MS);
    expect(phones()?.ended).toBe("disconnected");
    expect(owners()?.ended).toBeNull();
  });

  it("#3340: a call on when the engine stopped ends unless its device comes back", async () => {
    const record = testRecord();
    const [kept, dropped] = ["create-1", "create-2"].map((id) =>
      taskIdOf(createTask(record, id)),
    ) as [string, string];
    const owners = started(record, kept);
    const phones = started(record, dropped, { startedBy: "phone" });
    const clock = testClock();
    const { port } = await serve(record, { clock });
    await owner(port);
    clock.advance(CALL_DROP_MS);
    expect(record.view((state) => state.call(owners))?.ended).toBeNull();
    expect(record.view((state) => state.call(phones))?.ended).toBe("disconnected");
  });
});

describe("with calls off", () => {
  const welcomed = async (port: number) => {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    const welcome = await peer.next();
    expect(welcome).toMatchObject({ t: "welcome" });
    return { peer, welcome };
  };

  it("#4658: the welcome doesn't name them and a start is refused, and a call from before can still be ended and rated", async () => {
    const record = testRecord();
    const [taskId, other] = ["create-1", "create-2"].map((id) =>
      taskIdOf(createTask(record, id)),
    ) as [string, string];
    const callId = started(record, taskId);
    const { port } = await serve(record, { calls: false });
    const { peer, welcome } = await welcomed(port);
    expect(welcome).not.toHaveProperty("calls");
    expect(await command(peer, "call.start", { taskId: other, speech: "local" })).toMatchObject({
      ok: false,
      reason: CALLS_OFF,
    });
    expect(record.view((state) => state.liveCalls()).map((call) => call.id)).toEqual([callId]);
    expect(
      await command(peer, "call.heard", { callId, messageId: "no-reply", upTo: 1 }),
    ).toMatchObject({ ok: false, reason: NOT_SPOKEN });
    expect(await command(peer, "call.end", { callId })).toMatchObject({ ok: true });
    expect(await command(peer, "call.feedback", { callId, feedback: "good" })).toMatchObject({
      ok: true,
    });
    expect(record.snapshot(taskId).calls).toMatchObject([
      { id: callId, ended: "hung-up", feedback: "good" },
    ]);
  });

  it("#4658: a call from before ends by itself when its app comes back and doesn't end it", async () => {
    const record = testRecord();
    const callId = started(record, taskIdOf(createTask(record)));
    const clock = testClock();
    const { port } = await serve(record, { clock, calls: false });
    await owner(port);
    clock.advance(CALL_DROP_MS - 1);
    expect(record.view((state) => state.call(callId))?.ended).toBeNull();
    clock.advance(1);
    expect(record.view((state) => state.call(callId))?.ended).toBe("disconnected");
  });

  it("#4658: a person's engine has calls only as the build says", async () => {
    const server = await startEngineServer({ record: testRecord(), ownerSecret: SECRET });
    onTestFinished(() => server.close());
    const { welcome } = await welcomed(server.port);
    expect("calls" in welcome).toBe(CALLS);
  });
});

describe("a record from before calls", () => {
  it("#3340: opens with its messages as they were, none of a call, and takes calls from then on", () => {
    const path = recordPath();
    const before = testRecord(path);
    const taskId = taskIdOf(createTask(before));
    run(before, "message.send", { taskId, text: "Kept" });
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_CALLS} UPDATE meta SET value = '55' WHERE key = 'schema_version';`);
    db.close();
    const record = testRecord(path, { newId: randomUUID });
    const snapshot = record.snapshot(taskId);
    expect(snapshot.messages.map((message) => [message.text, message.call ?? null])).toEqual([
      ["Kept", null],
    ]);
    expect(snapshot.calls).toEqual([]);
    const callId = started(record, taskId);
    expect(refusal(said(record, taskId, callId))).toBe("accepted");
  });

  it("#3340: from before what was heard was kept (57), opens with its call's messages as they were, and keeps what is heard from then on", () => {
    const path = recordPath();
    const before = testRecord(path);
    const taskId = taskIdOf(createTask(before));
    const callId = started(before, taskId);
    const sent = said(before, taskId, callId, "What's on today?").events[0]?.payload;
    const turnId = String(sent?.startsTurn);
    run(before, "turn.begin", { turnId });
    run(before, "turn.message", {
      turnId,
      messageId: "reply-old",
      text: "Two meetings.",
      whole: true,
    });
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_HEARD} UPDATE meta SET value = '57' WHERE key = 'schema_version';`);
    db.close();
    const record = testRecord(path, { newId: randomUUID });
    const reply = record.snapshot(taskId).messages.find((message) => message.id === "reply-old")!;
    expect(reply).toMatchObject({ text: "Two meetings.", call: { id: callId } });
    expect(Object.hasOwn(reply, "heardUpTo")).toBe(false);
    expect(refusal(run(record, "call.heard", { callId, messageId: "reply-old", upTo: 3 }))).toBe(
      "accepted",
    );
    expect(
      record.snapshot(taskId).messages.find((each) => each.id === "reply-old")?.heardUpTo,
    ).toBe(3);
  });
});
