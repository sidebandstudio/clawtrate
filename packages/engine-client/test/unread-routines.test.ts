// A routine nobody opens, as the Routines screens ask of it (#5463): against a real engine in this
// process with the scripted agent, which itself leaves unread what nobody had open.
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const DAY = 86_400_000;
const LOOKS: ScriptStep = {
  ...{ type: "work", id: "look", kind: "command", title: "cat tides.md" },
  ...{ status: "completed", onlyReads: true },
};

it("#5463: a routine whose last five runs nobody opened in 14 days is named with their number, until it is kept", async () => {
  const turns: ScriptStep[][] = Array(5).fill([LOOKS, { type: "say", pieces: ["High at noon."] }]);
  const { address, clock } = await engine(turns);
  const me = await peer(address);
  const botId = await bot(me);
  await until(me.client, (state) => state.routines.status === "loaded");
  const schedule = { kind: "every" as const, everyMs: 3_600_000 };
  const made = await me.apply({
    type: "createRoutine",
    input: {
      ...{ botId, name: "Tide check", text: "Look.", target: "isolated", delivery: "none" },
      schedule: { ...schedule, expr: null, tz: null, at: null, name: null },
    },
    key: "draft-1",
    stamp: stamp(me.client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id, change } = made.routine;
  const on = () => ({ listedOn: me.client.state.routines.listedOn, stamp: stamp(me.client) });
  const chats = () => me.client.state.tasksByBot[botId]!.filter((task) => task.routine);
  const read = () => me.apply({ type: "readUnreadRoutines" });
  for (let n = 1; n <= 5; n += 1) {
    clock.advance(60_000);
    await me.apply({ type: "runRoutineNow", id, ...on() });
    await until(me.client, () => chats().filter((each) => each.unread).length === n);
    await until(me.client, () => chats().every((each) => each.status === "done"));
  }
  expect(await read()).toEqual([]);
  clock.step(14 * DAY);
  expect(await read()).toEqual([{ id, change, runs: 5 }]);
  // What the command is known to have done is the engine's own: no app is sent a word of it.
  const { key } = chats()[0]!;
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.items.length === 2);
  const [item] = me.client.record(key)!.items;
  expect(item).toMatchObject({ kind: "command", title: "cat tides.md" });
  expect(item).not.toHaveProperty("onlyReads");
  expect(item?.changes ?? null).toBeNull();
  expect(await me.apply({ type: "keepRoutine", id, ...on() })).toEqual({ status: "kept" });
  expect(await read()).toEqual([]);
  // For another engine's list nothing is sent.
  const { stamp: at, listedOn } = on();
  const other = { listedOn, stamp: { ...at, target: at.target + 1 } };
  expect(await me.apply({ type: "keepRoutine", id, ...other })).toMatchObject({
    status: "not-sent",
  });
  const sent = me.sockets.flatMap((socket) => socket.sent);
  expect(sent.filter(({ kind }) => kind === "checkin.keep")).toHaveLength(1);
});

it("#5463: what a program says of a command as it runs is sent to no app", async () => {
  const { address } = await engine([[LOOKS, { type: "say", pieces: ["High at noon."] }]]);
  const got: Record<string, unknown>[] = [];
  const me = await peer(address, { reshape: (frame) => void got.push({ ...frame }) });
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Tides" });
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text: "Tides?", mode: "auto", attachmentIds: [] });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  const looked = got
    .map((frame) => JSON.stringify(frame))
    .filter((frame) => frame.includes("cat tides.md"));
  expect(looked.some((frame) => frame.includes("item.changed"))).toBe(true);
  expect(looked.filter((frame) => frame.includes("onlyReads"))).toEqual([]);
});
