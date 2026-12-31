// Turns from a call (#3340), through the engine's own runner and namer with a scripted agent: the
// words said on a call reach the bot with a note that they were spoken and will be read aloud, as a
// turn and as a steer mid-reply; what the person heard of a cut reply is kept and makes an ended
// call incomplete; and a call's subject is asked of its bot's agent once it ends, its first words
// standing in until then. A scripted agent and scripted words only: no speech is heard or made.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type NameTaskInput, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { HEARD_PART, NO_CALL, NOT_SPOKEN } from "../src/calls/record.ts";
import { DECIDERS } from "../src/commands.ts";
import {
  createNamer,
  createTurnRunner,
  Live,
  type BotSetup,
  type EngineRecord,
} from "../src/index.ts";
import { SPOKEN_NOTE } from "../src/situation.ts";
import { callSubjectFloor, MAX_CALL_SUBJECT_CHARS } from "../src/wire/frames.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };

/** A record with the engine's runner and namer at work on `turns`, on an agent that can steer. */
function engine(
  turns: ScriptStep[][],
  nameTask?: (input: NameTaskInput) => Promise<string | undefined>,
) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const agent = new ScriptedAgent({
    turns,
    capabilities: { canSteer: true },
    ...(nameTask === undefined ? {} : { nameTask }),
  });
  const agents = new Map([[BOT.agent, agent]]);
  const resolveBot = async () => BOT;
  const runner = createTurnRunner({ record, agents, resolveBot, live: new Live(), clock });
  const namer = createNamer({ record, agents, resolveBot, env: {}, now: clock.now });
  const worker = record.startWorker({
    handlers: { ...runner.handlers, ...namer.handlers },
    now: clock.now,
    pools: namer.pools,
  });
  onTestFinished(async () => {
    namer.close();
    await runner.close();
  });
  const taskId = taskIdOf(createTask(record));
  return { record, agent, worker, taskId };
}

let n = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `person-${++n}`, kind, payload, at: 5000 });
const refusal = (result: ReturnType<typeof run>) =>
  result.receipt.status === "refused" ? result.receipt.error : "accepted";

/** A call started in the task, and its id. */
const startCall = (record: EngineRecord, taskId: string) =>
  String(run(record, "call.start", { taskId, speech: "local" }).receipt.made[0]);

/** The turns of the task, in order, once none is queued or running. */
async function settled(record: EngineRecord, taskId: string, worker: { drain(): Promise<void> }) {
  for (let tries = 0; tries < 200; tries += 1) {
    await worker.drain();
    const turns = record.snapshot(taskId).turns;
    if (turns.every((turn) => turn.status !== "queued" && turn.status !== "running")) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("the task's turns never settled");
}

const bots = (record: EngineRecord, taskId: string) =>
  record.snapshot(taskId).messages.filter((message) => message.role === "bot");

describe("#3340: words said on a call", () => {
  it("#3340: reach the bot with the note that they were spoken and its reply will be read aloud; typed words don't", async () => {
    const say = (words: string): ScriptStep[] => [{ type: "say", pieces: [words] }];
    const { record, agent, worker, taskId } = engine([say("Two meetings."), say("Noted.")]);
    const callId = startCall(record, taskId);
    run(record, "message.send", { taskId, text: "What's on today?", call: { id: callId } });
    await settled(record, taskId, worker);
    run(record, "message.send", { taskId, text: "Thanks, in writing" });
    await settled(record, taskId, worker);

    expect(agent.started[0]?.context).toContain(SPOKEN_NOTE);
    // #4658: the call reads the first sentence while the rest is still being written.
    expect(SPOKEN_NOTE).toContain(
      "Put the answer in the first sentence, and keep to three sentences unless more is asked for.",
    );
    expect(agent.started[0]?.text).toBe("What's on today?");
    expect(agent.started[1]?.context ?? "").not.toContain(SPOKEN_NOTE);
    expect(bots(record, taskId).map((message) => [message.text, message.call?.id ?? null])).toEqual(
      [
        ["Two meetings.", callId],
        ["Noted.", null],
      ],
    );
  });

  it("#3340: steer a reply already under way, with the same note; what the bot says after taking them is the call's", async () => {
    const { record, agent, worker, taskId } = engine([
      [
        { type: "say", pieces: ["Starting the report."] },
        { type: "heed", saying: "Shortened, as you asked: " },
      ],
    ]);
    const typed = run(record, "message.send", { taskId, text: "Write the report" });
    const turnId = String(typed.events[0]?.payload.startsTurn);
    // The reply is under way before the person speaks.
    for (let tries = 0; bots(record, taskId).length === 0; tries += 1) {
      if (tries > 200) throw new Error("the first reply never came");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const callId = startCall(record, taskId);
    const steer = run(record, "message.send", {
      taskId,
      text: "make it short",
      call: { id: callId },
    }).events[0]?.payload;
    expect(steer).toMatchObject({ status: "steered", turnId });
    await settled(record, taskId, worker);

    // The agent was given the spoken words mid-turn, after the note.
    expect(agent.steered).toHaveLength(1);
    expect(agent.steered[0]!.startsWith(SPOKEN_NOTE)).toBe(true);
    expect(agent.steered[0]!.endsWith("make it short")).toBe(true);
    const replies = bots(record, taskId);
    // The reply begun before the steer answered typed words; the one after it, the call.
    expect(replies.map((message) => message.call?.id ?? null)).toEqual([null, callId]);
    expect(
      record.snapshot(taskId).messages.find((each) => each.id === steer?.messageId),
    ).toMatchObject({ call: { id: callId } });
  });
});

describe("#3340: what the person heard of a reply", () => {
  it("#3340: is kept on the reply, which stays whole, and a cut last reply makes the call incomplete", async () => {
    const { record, worker, taskId } = engine([
      [{ type: "say", pieces: ["You have two meetings today, at ten and at three."] }],
    ]);
    const callId = startCall(record, taskId);
    run(record, "message.send", { taskId, text: "What's on today?", call: { id: callId } });
    await settled(record, taskId, worker);
    const reply = bots(record, taskId)[0]!;
    // The person hung up partway through: they heard "You have two meetings today,".
    const heard = run(record, "call.heard", { callId, messageId: reply.id, upTo: 29 });
    expect(heard.events).toMatchObject([
      { kind: "call.heard", payload: { callId, messageId: reply.id, upTo: 29 } },
    ]);
    expect(run(record, "call.heard", { callId, messageId: reply.id, upTo: 29 }).events).toEqual([]);
    run(record, "call.end", { callId });
    const kept = bots(record, taskId)[0]!;
    expect(kept.text).toBe(reply.text);
    expect(kept.heardUpTo).toBe(29);
    expect(record.snapshot(taskId).calls[0]).toMatchObject({ ended: "hung-up", incomplete: true });
  });

  it("#3340: told after the call ended, still makes it incomplete; a reply heard whole, or not the last, doesn't", async () => {
    const { record, worker, taskId } = engine([
      [{ type: "say", pieces: ["First answer."] }],
      [{ type: "say", pieces: ["Second answer."] }],
    ]);
    const callId = startCall(record, taskId);
    run(record, "message.send", { taskId, text: "One", call: { id: callId } });
    await settled(record, taskId, worker);
    run(record, "message.send", { taskId, text: "Two", call: { id: callId } });
    await settled(record, taskId, worker);
    const [first, second] = bots(record, taskId);
    run(record, "call.end", { callId });
    expect(record.snapshot(taskId).calls[0]?.incomplete).toBe(false);
    // The earlier reply was cut when the person talked over it: not how the call ended.
    run(record, "call.heard", { callId, messageId: first!.id, upTo: 3 });
    expect(record.snapshot(taskId).calls[0]?.incomplete).toBe(false);
    // The last one heard whole: complete.
    run(record, "call.heard", { callId, messageId: second!.id, upTo: second!.text.length });
    expect(record.snapshot(taskId).calls[0]?.incomplete).toBe(false);
    // Then said to be cut: the call ended mid-sentence.
    const cut = run(record, "call.heard", { callId, messageId: second!.id, upTo: 6 });
    expect(cut.events[0]?.payload).toMatchObject({ incomplete: true });
    expect(record.snapshot(taskId).calls[0]?.incomplete).toBe(true);
  });

  it("#3340: is refused for a call that doesn't exist, a message not spoken on it, or a place outside its text", async () => {
    const { record, worker, taskId } = engine([
      [{ type: "say", pieces: ["Typed reply."] }],
      [{ type: "say", pieces: ["Spoken reply."] }],
    ]);
    run(record, "message.send", { taskId, text: "Typed" });
    await settled(record, taskId, worker);
    const callId = startCall(record, taskId);
    const said = run(record, "message.send", { taskId, text: "Spoken", call: { id: callId } });
    await settled(record, taskId, worker);
    const [typedReply, spokenReply] = bots(record, taskId);
    const heard = (payload: Record<string, unknown>) => refusal(run(record, "call.heard", payload));
    expect(heard({ callId: "nope", messageId: spokenReply!.id, upTo: 1 })).toBe(NO_CALL);
    expect(heard({ callId, messageId: typedReply!.id, upTo: 1 })).toBe(NOT_SPOKEN);
    // The person's own words are no reply.
    expect(heard({ callId, messageId: said.events[0]?.payload.messageId, upTo: 1 })).toBe(
      NOT_SPOKEN,
    );
    for (const upTo of [-1, 1.5, "3", spokenReply!.text.length + 1])
      expect(heard({ callId, messageId: spokenReply!.id, upTo })).toBe(HEARD_PART);
  });
});

describe("#3340: a call's subject", () => {
  it("#3340: is asked of its bot's agent once the call ends, from what was said and replied, and kept once", async () => {
    const asked: NameTaskInput[] = [];
    const { record, worker, taskId } = engine(
      [[{ type: "say", pieces: ["Monday is clear; Tuesday has the dentist."] }]],
      async (input) => {
        asked.push(input);
        return "Planning the week";
      },
    );
    const callId = startCall(record, taskId);
    run(record, "message.send", { taskId, text: "Help me plan the week", call: { id: callId } });
    await settled(record, taskId, worker);
    // Nothing is asked while the call is on.
    expect(asked).toEqual([]);
    run(record, "call.end", { callId });
    await worker.drain();
    expect(record.snapshot(taskId).calls[0]?.subject).toBe("Planning the week");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ maxChars: MAX_CALL_SUBJECT_CHARS, cwd: BOT.folder });
    expect(asked[0]!.text).toContain("Help me plan the week");
    expect(asked[0]!.text).toContain("Monday is clear; Tuesday has the dentist.");
    // Kept once: another answer for the same call writes nothing.
    const again = record.commit({
      id: `effect:again-${callId}`,
      kind: "call.subject",
      payload: { callId, subject: "Something else" },
      at: 6000,
    });
    expect(again.events).toEqual([]);
  });

  it("#3340: stays unset when no agent answers, and the call's first words stand in for it, cut at a word", async () => {
    const { record, worker, taskId } = engine(
      [[{ type: "say", pieces: ["Sure."] }]],
      async () => undefined,
    );
    const callId = startCall(record, taskId);
    const words =
      "\n  Could you book a table for four at the place by the harbour on Friday evening?";
    run(record, "message.send", { taskId, text: words, call: { id: callId } });
    await settled(record, taskId, worker);
    run(record, "call.end", { callId });
    await worker.drain();
    expect(record.snapshot(taskId).calls[0]?.subject).toBeNull();
    const floor = callSubjectFloor(words);
    expect(floor).toBe("Could you book a table for four at the place by the harbour…");
    expect([...floor!].length).toBeLessThanOrEqual(MAX_CALL_SUBJECT_CHARS);
    expect(callSubjectFloor("Plan the week")).toBe("Plan the week");
    expect(callSubjectFloor("  \n…\n")).toBeNull();
    expect(callSubjectFloor(undefined)).toBeNull();
  });

  it("#3340: is not asked for a call nothing was said on", async () => {
    const asked: NameTaskInput[] = [];
    const { record, worker, taskId } = engine([], async (input) => {
      asked.push(input);
      return "Never";
    });
    const callId = startCall(record, taskId);
    const ended = run(record, "call.end", { callId });
    await worker.drain();
    expect(ended.events).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(record.snapshot(taskId).calls[0]?.subject).toBeNull();
  });
});

describe("#3340: a reply still being written when the call ends", () => {
  /**
   * A call whose reply streams "Hello" when the person stops hearing it at 5 and the call ends (by
   * `end`), the reply then finishing as `whole`. Each step committed as the engine commits it.
   */
  function streamed(
    end: "call.end" | "call.drop",
    whole: string,
    before?: (callId: string) => void,
  ) {
    const path = recordPath();
    let record = testRecord(path, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const callId = startCall(record, taskId);
    before?.(callId);
    const sent = run(record, "message.send", { taskId, text: "Say hello", call: { id: callId } });
    const turnId = String(
      sent.events.find((each) => each.kind === "message.sent")?.payload.startsTurn,
    );
    run(record, "turn.begin", { turnId });
    run(record, "turn.message", { turnId, messageId: "reply-streamed", text: "Hello" });
    expect(
      refusal(run(record, "call.heard", { callId, messageId: "reply-streamed", upTo: 5 })),
    ).toBe("accepted");
    record.commit({
      id: end === "call.drop" ? `effect:call.drop:${callId}` : `person-${++n}`,
      kind: end,
      payload: { callId },
      at: 6000,
    });
    run(record, "turn.message", { turnId, messageId: "reply-streamed", text: whole, whole: true });
    run(record, "turn.end", { turnId, status: "finished" });
    const live = record.snapshot(taskId);
    record.close();
    record = testRecord(path, { newId: randomUUID });
    const restarted = record.snapshot(taskId);
    return { live, restarted, record, taskId, callId };
  }
  const callOf = (snapshot: ReturnType<EngineRecord["snapshot"]>) => snapshot.calls[0]!;
  const replyOf = (snapshot: ReturnType<EngineRecord["snapshot"]>) =>
    snapshot.messages.find((message) => message.id === "reply-streamed")!;

  for (const end of ["call.end", "call.drop"] as const)
    it(`#3340: makes the call incomplete once it finishes longer than what was heard, after ${end}, live and after a restart`, () => {
      const { live, restarted } = streamed(end, "Hello world.");
      for (const snapshot of [live, restarted]) {
        expect(replyOf(snapshot)).toMatchObject({ text: "Hello world.", heardUpTo: 5 });
        expect(callOf(snapshot)).toMatchObject({
          ended: end === "call.end" ? "hung-up" : "disconnected",
          incomplete: true,
        });
      }
    });

  it("#3340: leaves the call complete when the reply finishes as it was heard, live and after a restart", () => {
    const { live, restarted } = streamed("call.end", "Hello");
    for (const snapshot of [live, restarted]) {
      expect(replyOf(snapshot)).toMatchObject({ text: "Hello", heardUpTo: 5 });
      expect(callOf(snapshot).incomplete).toBe(false);
    }
  });

  it("#3340: leaves the call complete when an earlier reply was cut and the last was heard whole, live and after a restart", () => {
    const path = recordPath();
    let record = testRecord(path, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const callId = startCall(record, taskId);
    const reply = (words: string, id: string, text: string) => {
      const sent = run(record, "message.send", { taskId, text: words, call: { id: callId } });
      const turnId = String(
        sent.events.find((each) => each.kind === "message.sent")?.payload.startsTurn,
      );
      run(record, "turn.begin", { turnId });
      run(record, "turn.message", { turnId, messageId: id, text, whole: true });
      run(record, "turn.end", { turnId, status: "finished" });
    };
    reply("One", "reply-early", "A long first answer.");
    run(record, "call.heard", { callId, messageId: "reply-early", upTo: 4 });
    reply("Two", "reply-last", "Done.");
    run(record, "call.heard", { callId, messageId: "reply-last", upTo: 5 });
    run(record, "call.end", { callId });
    const live = record.snapshot(taskId).calls[0];
    record.close();
    record = testRecord(path, { newId: randomUUID });
    const restarted = record.snapshot(taskId).calls[0];
    expect(live?.incomplete).toBe(false);
    expect(restarted?.incomplete).toBe(false);
  });
});

describe("#3340: a reply still being written is not yet cut", () => {
  /**
   * A call whose reply has streamed "Hello world." when the person stops hearing it at 5, told
   * before or after the call ends (by `end`); the reply then finishes as `whole` and its turn ends.
   * Whether the call was incomplete before the reply was whole, the `call.incomplete` events the
   * whole message and the turn's end wrote, and the record then and after a restart.
   */
  function heardEarly(end: "call.end" | "call.drop", told: "before" | "after", whole: string) {
    const path = recordPath();
    let record = testRecord(path, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const callId = startCall(record, taskId);
    const sent = run(record, "message.send", { taskId, text: "Say hello", call: { id: callId } });
    const turnId = String(
      sent.events.find((each) => each.kind === "message.sent")?.payload.startsTurn,
    );
    run(record, "turn.begin", { turnId });
    run(record, "turn.hand", { turnId, told: [] });
    run(record, "turn.message", { turnId, messageId: "reply-early", text: "Hello world." });
    const heard = () =>
      expect(
        refusal(run(record, "call.heard", { callId, messageId: "reply-early", upTo: 5 })),
      ).toBe("accepted");
    if (told === "before") heard();
    record.commit({
      id: end === "call.drop" ? `effect:call.drop:${callId}` : `person-${++n}`,
      kind: end,
      payload: { callId },
      at: 6000,
    });
    if (told === "after") heard();
    const early = record.snapshot(taskId).calls[0]?.incomplete;
    const finished = [
      run(record, "turn.message", { turnId, messageId: "reply-early", text: whole, whole: true }),
      run(record, "turn.end", { turnId, status: "finished" }),
    ].flatMap((result) => result.events.filter((event) => event.kind === "call.incomplete"));
    const live = record.snapshot(taskId);
    record.close();
    record = testRecord(path, { newId: randomUUID });
    const restarted = record.snapshot(taskId);
    return { early, finished, live, restarted };
  }

  for (const end of ["call.end", "call.drop"] as const)
    for (const told of ["before", "after"] as const) {
      it(`#3340: leaves the call complete when what was heard, told ${told} ${end}, turns out to be the whole reply, live and after a restart`, () => {
        const { early, finished, live, restarted } = heardEarly(end, told, "Hello");
        expect(early).toBe(false);
        expect(finished).toEqual([]);
        for (const snapshot of [live, restarted]) {
          expect(snapshot.messages.find((message) => message.id === "reply-early")).toMatchObject({
            text: "Hello",
            status: "whole",
            heardUpTo: 5,
          });
          expect(snapshot.calls[0]?.incomplete).toBe(false);
        }
      });

      it(`#3340: makes the call incomplete only once the reply, heard less than it is ${told} ${end}, is whole, live and after a restart`, () => {
        const { early, finished, live, restarted } = heardEarly(end, told, "Hello world.");
        expect(early).toBe(false);
        expect(finished).toHaveLength(1);
        for (const snapshot of [live, restarted]) {
          expect(snapshot.messages.find((message) => message.id === "reply-early")).toMatchObject({
            text: "Hello world.",
            status: "whole",
            heardUpTo: 5,
          });
          expect(snapshot.calls[0]?.incomplete).toBe(true);
        }
      });
    }
});

describe("#3340: a call's subject counted as its cut counts it", () => {
  /** `count` whole characters, each an "e" with a combining acute accent: two code points apiece. */
  const accented = (count: number) => "é".repeat(count);

  it("#3340: keeps a subject of exactly 60 characters with combining accents from the agent, and refuses 61", async () => {
    const answer = accented(MAX_CALL_SUBJECT_CHARS);
    expect([...answer]).toHaveLength(MAX_CALL_SUBJECT_CHARS * 2);
    const { record, worker, taskId } = engine(
      [[{ type: "say", pieces: ["Sure."] }]],
      async () => answer,
    );
    const callId = startCall(record, taskId);
    run(record, "message.send", { taskId, text: "Name this", call: { id: callId } });
    await settled(record, taskId, worker);
    run(record, "call.end", { callId });
    await worker.drain();
    expect(record.snapshot(taskId).calls[0]?.subject).toBe(answer);

    // 61 such characters are past the bound: refused, as anything longer than the cut allows is.
    const other = taskIdOf(createTask(record, "create-other"));
    const second = startCall(record, other);
    run(record, "call.end", { callId: second });
    const longer = record.commit({
      id: `effect:call-subject:${second}`,
      kind: "call.subject",
      payload: { callId: second, subject: accented(MAX_CALL_SUBJECT_CHARS + 1) },
      at: 7000,
    });
    expect(longer.events).toEqual([]);
    expect(record.snapshot(other).calls[0]?.subject).toBeNull();
  });
});

describe("#3340: a reply made whole by its turn's end, after its call ended", () => {
  type Finish = "stopped" | "failed" | "finished" | "stop" | "recover";
  /**
   * A call whose reply streams "Hello", is heard to 5, the call ends (`end`), and the reply streams
   * on to "Hello world." with no whole message; then its turn ends as `finish` says: `turn.end`
   * with that status, a person's Stop and the program's stopped end, or `turns.recover` when the
   * engine opens again after the process ended mid-turn. The record after that end, and again
   * after a restart.
   */
  function madeWhole(end: "call.end" | "call.drop", finish: Finish) {
    const path = recordPath();
    let record = testRecord(path, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const callId = startCall(record, taskId);
    const sent = run(record, "message.send", { taskId, text: "Say hello", call: { id: callId } });
    const turnId = String(
      sent.events.find((each) => each.kind === "message.sent")?.payload.startsTurn,
    );
    run(record, "turn.begin", { turnId });
    run(record, "turn.hand", { turnId, told: [] });
    run(record, "turn.message", { turnId, messageId: "reply-partial", text: "Hello" });
    expect(
      refusal(run(record, "call.heard", { callId, messageId: "reply-partial", upTo: 5 })),
    ).toBe("accepted");
    record.commit({
      id: end === "call.drop" ? `effect:call.drop:${callId}` : `person-${++n}`,
      kind: end,
      payload: { callId },
      at: 6000,
    });
    run(record, "turn.message", { turnId, messageId: "reply-partial", text: "Hello world." });
    let ending: string[];
    if (finish === "recover") {
      // The process ended mid-turn: the engine opens again and settles the turn it left running.
      record.close();
      record = testRecord(path, { newId: randomUUID });
      ending = record
        .commit({ id: `recover-${++n}`, kind: "turns.recover", payload: {}, at: 9000 })
        .events.map((event) => event.kind);
    } else if (finish === "stop") {
      run(record, "turn.stop", { turnId });
      ending = run(record, "turn.end", { turnId, status: "stopped" }).events.map(
        (event) => event.kind,
      );
    } else {
      const failure =
        finish === "failed" ? { failureKind: "process-ended", failureMessage: "It ended." } : {};
      ending = run(record, "turn.end", { turnId, status: finish, ...failure }).events.map(
        (event) => event.kind,
      );
    }
    const live = record.snapshot(taskId);
    record.close();
    record = testRecord(path, { newId: randomUUID });
    const restarted = record.snapshot(taskId);
    return { live, restarted, ending };
  }

  for (const end of ["call.end", "call.drop"] as const)
    for (const finish of ["stopped", "failed", "finished", "stop", "recover"] as const)
      it(`#3340: makes the call incomplete, once, when the turn's end (${finish}) makes its last reply whole longer than heard, after ${end}, live and after a restart`, () => {
        const { live, restarted, ending } = madeWhole(end, finish);
        expect(ending).toContain("turn.ended");
        expect(ending.filter((kind) => kind === "call.incomplete")).toHaveLength(1);
        for (const snapshot of [live, restarted]) {
          const reply = snapshot.messages.find((message) => message.id === "reply-partial");
          expect(reply).toMatchObject({ text: "Hello world.", status: "whole", heardUpTo: 5 });
          expect(snapshot.calls[0]).toMatchObject({
            ended: end === "call.end" ? "hung-up" : "disconnected",
            incomplete: true,
          });
        }
      });
});

it("#8579: a reply's first words look for their call in their own chat, never in every message", () => {
  const path = recordPath();
  const record = testRecord(path);
  const taskId = taskIdOf(createTask(record));
  const sent = run(record, "message.send", { taskId, text: "Hi" }).events[0]?.payload;
  const turnId = String(sent?.startsTurn);
  const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
  onTestFinished(() => prepare.mockRestore());
  expect(record.view((state) => state.turnCall(turnId))).toBeUndefined();
  const [sql] = prepare.mock.calls[0]!;
  prepare.mockRestore();
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(turnId);
  const steps = plan.map((step) => String(step.detail));
  expect(steps.filter((step) => /^(SCAN|SEARCH) messages\b/.test(step))).toEqual([
    expect.stringMatching(/^SEARCH messages USING INDEX \S+ \(task_id=\?\)$/),
  ]);
});

describe("#3340: a turn's end, and the replies spoken on a call", () => {
  /** A typed turn that can steer, begun and handed to the agent. */
  function typedTurn(record: EngineRecord, taskId: string) {
    const typed = run(record, "message.send", { taskId, text: "Write the report" });
    const turnId = String(typed.events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: true });
    run(record, "turn.hand", { turnId, told: [] });
    return turnId;
  }

  it("#3340: makes the call incomplete for a typed start that took a spoken steer, its reply cut and made whole by the turn's end", () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const turnId = typedTurn(record, taskId);
    run(record, "turn.message", { turnId, messageId: "reply-typed", text: "On it.", whole: true });
    const callId = startCall(record, taskId);
    const steer = run(record, "message.send", { taskId, text: "Short", call: { id: callId } })
      .events[0]?.payload;
    expect(steer).toMatchObject({ status: "steered", turnId });
    run(record, "message.hand", { messageId: String(steer?.messageId) });
    run(record, "turn.message", { turnId, messageId: "reply-spoken", text: "Short it" });
    run(record, "call.heard", { callId, messageId: "reply-spoken", upTo: 5 });
    run(record, "call.end", { callId });
    run(record, "turn.message", { turnId, messageId: "reply-spoken", text: "Short it is." });
    // The turn's words came from the call through the steer alone.
    expect(record.view((state) => state.turnCall(turnId))).toBe(callId);

    const ended = run(record, "turn.end", { turnId, status: "finished" }).events;

    expect(ended.filter((event) => event.kind === "call.incomplete")).toHaveLength(1);
    const snapshot = record.snapshot(taskId);
    expect(snapshot.calls[0]).toMatchObject({ id: callId, incomplete: true });
    expect(snapshot.messages.find((message) => message.id === "reply-typed")?.call).toBe(undefined);
    expect(snapshot.messages.find((message) => message.id === "reply-spoken")).toMatchObject({
      call: { id: callId },
      status: "whole",
      heardUpTo: 5,
    });
  });

  it("#3340: keeps a cut reply when the spoken steer gets its own turn after the reply starts", () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const turnId = typedTurn(record, taskId);
    const callId = startCall(record, taskId);
    const steer = run(record, "message.send", { taskId, text: "Short", call: { id: callId } })
      .events[0]?.payload;
    expect(steer).toMatchObject({ status: "steered", turnId });
    const messageId = String(steer?.messageId);
    run(record, "message.hand", { messageId });
    run(record, "turn.message", { turnId, messageId: "on-call", text: "Short it is." });
    expect(record.snapshot(taskId).messages.find((m) => m.id === "on-call")?.call?.id).toBe(callId);
    // While the program was deciding whether to take the steer, the reply began on the call.
    // The program declined the steer, so the runner queued it separately.
    expect(run(record, "message.requeue", { messageId }).events[0]?.kind).toBe("turn.queued");
    expect(record.view((state) => state.turnCall(turnId))).toBeUndefined();
    run(record, "call.heard", { callId, messageId: "on-call", upTo: 5 });
    run(record, "call.end", { callId });
    const ended = run(record, "turn.end", { turnId, status: "finished" }).events;
    expect(record.snapshot(taskId).messages.find((m) => m.id === "on-call")).toMatchObject({
      call: { id: callId },
      status: "whole",
      heardUpTo: 5,
    });
    expect(ended.filter((e) => e.kind === "call.incomplete")).toHaveLength(1);
    expect(record.snapshot(taskId).calls[0]?.incomplete).toBe(true);
  });

  it("#3340: ends a plain typed turn with no call work at all", () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    // A call on in the task, which the typed turn's words never came from.
    startCall(record, taskId);
    const turnId = typedTurn(record, taskId);
    run(record, "turn.message", { turnId, messageId: "reply-typed", text: "Writing" });

    const ended = run(record, "turn.end", { turnId, status: "finished" }).events;

    expect(ended.map((event) => event.kind)).not.toContain("call.incomplete");
    expect(ended.some((event) => event.kind.startsWith("call."))).toBe(false);
    expect(record.snapshot(taskId).calls[0]).toMatchObject({ ended: null, incomplete: false });
  });

  it("#3340: reads the task history at turn end only for a streaming call reply", () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    // Ask the actual decider before the end makes the reply whole.
    const historyReads = (turnId: string) =>
      record.view((state) => {
        let reads = 0;
        const decision = DECIDERS["turn.end"]!(
          {
            ...state,
            messages(id) {
              reads += 1;
              return state.messages(id);
            },
          },
          { id: randomUUID(), kind: "turn.end", payload: { turnId, status: "finished" }, at: 5000 },
          randomUUID,
        );
        expect(decision).toMatchObject({ events: [{ kind: "turn.ended" }] });
        return reads;
      });
    const typed = typedTurn(record, taskId);
    run(record, "turn.message", { turnId: typed, messageId: "reply-typed", text: "Writing" });
    expect(historyReads(typed)).toBe(0);
    const callId = startCall(record, taskId);
    expect(historyReads(typed)).toBe(0);
    run(record, "turn.end", { turnId: typed, status: "finished" });
    const sent = run(record, "message.send", { taskId, text: "Hello", call: { id: callId } });
    const spoken = String(
      sent.events.find((each) => each.kind === "message.sent")?.payload.startsTurn,
    );
    run(record, "turn.begin", { turnId: spoken });
    const reply = { turnId: spoken, messageId: "reply-spoken", text: "Hi" };
    run(record, "turn.message", reply);
    expect(historyReads(spoken)).toBe(1);
    run(record, "turn.message", { ...reply, whole: true });
    expect(historyReads(spoken)).toBe(0);
  });
});

it("#3637: each reply keeps the call of its first piece across steers and a retry, without taking another message's place", () => {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  const first = { id: startCall(record, taskId) };
  const send = (text: string, call?: { id: string }) =>
    run(record, "message.send", { taskId, text, ...(call && { call }) }).events[0]!.payload;
  const start = send("Plan the day", first);
  const turnId = String(start.startsTurn);
  const subscriptionId = record.view((state) => state.bot(state.task(taskId)!.botId)!.subscription);
  const begin = (id: string) => {
    run(record, "turn.begin", { turnId: id, canSteer: true, subscriptionId });
    run(record, "turn.hand", { turnId: id, told: [] });
  };
  const piece = (id: string, messageId: string, text: string) =>
    run(record, "turn.message", { turnId: id, messageId, text }).events;
  begin(turnId);
  const typed = send("Start at ten");
  expect(typed).toMatchObject({ status: "steered", turnId });
  expect(run(record, "message.hand", { messageId: typed.messageId }).events[0]?.kind).toBe(
    "message.handed",
  );
  run(record, "call.end", { callId: first.id });
  const next = { id: startCall(record, taskId) };
  const steer = send("Include lunch", next);
  expect(steer).toMatchObject({ status: "steered", turnId });
  const a = `${turnId}/a`;
  const b = `${turnId}/b`;
  expect(piece(turnId, a, "Ten")).toMatchObject([
    { kind: "bot.message", payload: { messageId: a, status: "streaming", call: first } },
  ]);
  run(record, "message.hand", { messageId: steer.messageId });
  expect(piece(turnId, a, "Ten sharp.")[0]?.payload.call).toEqual(first);
  expect(piece(turnId, b, "Lunch")[0]?.payload.call).toEqual(next);
  expect(bots(record, taskId).map((m) => [m.id, m.call])).toEqual([
    [a, first],
    [b, next],
  ]);

  run(record, "turn.end", {
    turnId,
    status: "failed",
    failureKind: "usage-limit",
    failureMessage: "Try later.",
    resetsAt: 6000,
  });
  expect(refusal(run(record, "turn.retry.schedule", { turnId }))).toBe("accepted");
  const queued = run(record, "turn.retry", { turnId });
  const retry = String(queued.events.find((e) => e.kind === "turn.queued")?.payload.turnId);
  begin(retry);
  const reply = `${retry}/a`;
  expect(piece(retry, reply, "Ten again")).toMatchObject([
    {
      kind: "bot.message",
      payload: { turnId: retry, messageId: reply, status: "streaming", call: first },
    },
  ]);
  // An id already held by the person's steer cannot become a reply on the retry.
  expect(piece(retry, String(steer.messageId), "Another reply")).toEqual([]);
  expect(bots(record, taskId).at(-1)).toMatchObject({ id: reply, call: first });
});
