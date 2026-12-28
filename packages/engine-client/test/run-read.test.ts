// A routine's run read under Routines (#5470): the chat it says is read, and the ones it doesn't,
// against a real engine in this process with the scripted agent.
import type { ScriptStep } from "@clawtrate/agents";
import type { Routine } from "@clawtrate/core";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const says = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/** A routine whose turns play `turns`; a turn's pause ends with `release`. */
async function routine(target: Routine["target"], turns: ScriptStep[][]) {
  const held = Promise.withResolvers<void>();
  const { address, clock } = await engine(turns, {
    agent: { clock: { sleep: () => held.promise } },
  });
  const me = await peer(address);
  const botId = await bot(me);
  await until(me.client, (state) => state.routines.status === "loaded");
  const schedule = { kind: "every" as const, everyMs: 3_600_000 };
  const made = await me.apply({
    type: "createRoutine",
    input: {
      ...{ botId, name: "Tide check", text: "Look at the tides.", target, delivery: "none" },
      schedule: { ...schedule, expr: null, tz: null, at: null, name: null },
    },
    key: "draft-1",
    stamp: stamp(me.client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id } = made.routine;
  const runs = async () => (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
  const chat = (key: string) => me.client.state.tasksByBot[botId]!.find((task) => task.key === key);
  const run = async () => {
    clock.advance(1_000);
    const { listedOn } = me.client.state.routines;
    await me.apply({ type: "runRoutineNow", id, listedOn, stamp: stamp(me.client) });
    return (await runs())[0]!;
  };
  const read = async ({ runId, runAt, sessionKey }: Awaited<ReturnType<typeof run>>) => {
    const read = { type: "readRunConversation", id, runId, runAt, sessionKey } as const;
    const conversation = await me.apply(read);
    if (conversation.status !== "kept") throw new Error("not kept");
    return conversation;
  };
  const ended = (key: string, words: string) =>
    until(me.client, () => chat(key)?.status === "done" && chat(key)?.preview?.includes(words));
  const release = () => held.resolve();
  return { address, me, botId, clock, chat, run, read, ended, release };
}

it("#5470: a run shown in full reads its chat on every device, with one write and none when it's read", async () => {
  const { address, me, botId, chat, run, read, ended } = await routine("isolated", [
    [says("High at noon.")],
  ]);
  const first = await run();
  const key = first.sessionKey!;
  await ended(key, "noon");
  const other = await peer(address);
  const there = () => other.client.state.tasksByBot[botId]?.find((task) => task.key === key);
  await until(other.client, () => there()?.unread);
  expect((await read(first)).readThrough).toEqual(expect.any(Number));
  // Reading it here is not what marks it: the screen does, once it shows it.
  expect(chat(key)!.unread).toBe(true);
  const mark = { type: "markTask", key, unread: false, opened: true } as const;
  await me.apply(mark);
  await until(me.client, () => chat(key)!.unread === false);
  await until(other.client, () => there()!.unread === false);
  await me.apply(mark);
  const marks = me.sockets.flatMap(({ sent }) => sent).filter(({ kind }) => kind === "task.mark");
  expect(marks).toHaveLength(1);
});

it("#6366: reading an earlier run cannot clear the next reply in the same chat", async () => {
  const { me, chat, run, read, ended } = await routine("other", [
    [says("High at noon.")],
    [says("High at one.")],
  ]);
  const first = await run();
  const key = first.sessionKey!;
  await ended(key, "noon");
  const shown = await read(first);
  const second = await run();
  await ended(key, "at one");
  expect(chat(key)?.unread).toBe(true);
  const mark = { type: "markTask", key, unread: false, opened: true } as const;
  await me.apply({ ...mark, readThrough: shown.readThrough! });
  expect(chat(key)?.unread).toBe(true);
  await me.apply({ ...mark, readThrough: (await read(second)).readThrough! });
  expect(chat(key)?.unread).toBe(false);
});

it("#5470: in a routine that keeps one chat, only its newest run says that the chat is read", async () => {
  const { me, chat, run, read, ended } = await routine("other", [
    [says("High at noon.")],
    [says("High at one.")],
    [says("Wear boots.")],
  ]);
  const older = await run();
  const key = older.sessionKey!;
  await ended(key, "noon");
  expect((await read(older)).readThrough).toEqual(expect.any(Number));
  const newer = await run();
  expect(newer.sessionKey).toBe(key);
  await ended(key, "at one");
  expect((await read(older)).readThrough).toBeUndefined();
  expect((await read(newer)).readThrough).toEqual(expect.any(Number));
  // What came in the chat after its last run is newer too.
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text: "And?", mode: "auto", attachmentIds: [] });
  await until(me.client, () => chat(key)?.preview?.includes("boots") && chat(key)?.status);
  expect((await read(newer)).readThrough).toBeUndefined();
});

it("#5470: a run still at work doesn't say that its chat is read; ended, a warning beside its reply changes nothing", async () => {
  const { run, read, ended, release, clock } = await routine("isolated", [
    [
      says("Looking."),
      { type: "pause", ms: 1 },
      { type: "notice", notice: { kind: "warning", text: "Slow today." } },
      says("High at noon."),
    ],
  ]);
  const only = await run();
  expect((await read(only)).readThrough).toBeUndefined();
  clock.advance(1_000);
  release();
  await ended(only.sessionKey!, "noon");
  const conversation = await read(only);
  expect(conversation.items.length).toBeGreaterThan(0);
  expect(conversation.readThrough).toEqual(expect.any(Number));
});
