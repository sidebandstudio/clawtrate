// Turns from a call (#3340), through the engine's own runner and namer with a scripted agent: the
// words said on a call reach the bot with a note that they were spoken and will be read aloud, as a
// turn and as a steer mid-reply; what the person heard of a cut reply is kept and makes an ended
// call incomplete; and a call's subject is asked of its bot's agent once it ends, its first words
// standing in until then. A scripted agent and scripted words only: no speech is heard or made.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type NameTaskInput, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { HEARD_PART, NO_CALL, NOT_SPOKEN } from "../src/calls/record.ts";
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
