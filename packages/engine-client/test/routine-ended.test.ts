// How a routine's last run ended, as a real engine's chats say it: by when the run ended, whatever
// lines the chat got before or since.
import type { ScriptStep } from "@clawtrate/agents";
import { badgeCount, routinesEnded } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const T0 = 1_000_000;
const HOUR = 3_600_000;
const FAILS: ScriptStep = {
  type: "end",
  outcome: "failed",
  failure: { kind: "other", message: "It broke." },
};
const SAYS: ScriptStep = { type: "say", pieces: ["Checked."] };

/** An hourly routine that has begun its first run by Run now; each of its chats plays `turns`. */
async function routine(turns: ScriptStep[][]) {
  const paused = Promise.withResolvers<void>();
  const { address, clock } = await engine(turns, {
    agent: { clock: { sleep: () => paused.promise } },
  });
  const me = await peer(address);
  const botId = await bot(me);
  await until(me.client, (state) => state.routines.status === "loaded");
  const schedule = { kind: "every" as const, everyMs: HOUR, anchorMs: T0 };
  const made = await me.apply({
    type: "createRoutine",
    input: {
      ...{ botId, name: "Backup check", text: "Look.", target: "isolated", delivery: "none" },
      schedule: { ...schedule, expr: null, tz: null, at: null, name: null },
    },
    key: "draft-1",
    stamp: stamp(me.client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id } = made.routine;
  const { listedOn } = me.client.state.routines;
  await me.apply({ type: "runRoutineNow", id, listedOn, stamp: stamp(me.client) });
  const chat = () => me.client.state.tasksByBot[botId]!.find((task) => task.routine)!;
  const said = (preview: string) => until(me.client, () => chat()?.preview?.includes(preview));
  const ended = (status: string) => until(me.client, () => chat()?.status === status);
  return { me, botId, id, clock, paused, chat, said, ended };
}

describe("#5276: how a routine's last run ended", () => {
  it.each([false, true])(
    "#8447: a routine that fails before replying is unread and in the morning summary unless its chat is open (open: %s)",
    async (open) => {
      const { me, paused, chat, ended } = await routine([[{ type: "pause", ms: 1 }, FAILS]]);
      await ended("running");
      const { key } = chat();
      if (open) {
        await me.apply({ type: "openSession", key });
        await until(me.client, (state) => state.transcripts[key]?.runs[0]);
      }
      paused.resolve();
      await until(me.client, (state) => state.routines.routines[0]?.lastStatus === "error");
      expect(chat().unread).toBe(!open);
      expect(badgeCount(me.client.state.tasksByBot, {}, null)).toBe(open ? 0 : 1);
      const summary = routinesEnded(me.client.state, [{ from: T0, to: T0 + HOUR }]);
      expect(summary.map(({ notice }) => notice.event)).toEqual(open ? [] : ["failed"]);
    },
  );

  it("#8447: a read from before a routine failed leaves the failure in the morning summary", async () => {
    const { me, paused, chat, ended } = await routine([[{ type: "pause", ms: 1 }, FAILS]]);
    await ended("running");
    const { key, readThrough } = chat();
    paused.resolve();
    await until(me.client, (state) => state.routines.routines[0]?.lastStatus === "error");
    const read = { type: "markTask", key, unread: false, opened: true } as const;
    await me.apply({ ...read, readThrough: readThrough! });
    expect(chat().unread).toBe(true);
    const summary = routinesEnded(me.client.state, [{ from: T0, to: T0 + HOUR }]);
    expect(summary.map(({ notice }) => notice.event)).toEqual(["failed"]);
    await me.apply(read);
    expect(chat().unread).toBe(false);
  });

  it("#5276: a skipped run's line in the last run's chat changes nothing of it", async () => {
    const resetsAt = new Date(T0 + 99 * HOUR).toISOString();
    const usedUp = { kind: "usage_limit" as const, message: "Used up.", resetsAt };
    const { me, botId, id, clock, chat, said, ended } = await routine([
      [SAYS],
      [{ type: "end", outcome: "failed", failure: usedUp }],
    ]);
    await ended("done");
    await until(me.client, () => chat().routineRun !== undefined);
    expect(chat()).toMatchObject({ unread: true, routineRun: { id, endedAt: T0 } });
    // Another chat uses the plan up; the routine's next run is then skipped.
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    const own = () => me.client.state.tasksByBot[botId]!.find((task) => task.key === key)!;
    for (const [text, status] of [
      ["One", "done"],
      ["Two", "failed"],
    ] as const) {
      await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
      await until(me.client, () => own().status === status);
    }
    clock.advance(HOUR);
    await said("didn't run");
    expect(chat()).toMatchObject({ updatedAt: T0 + HOUR, unread: true, status: "done" });
    expect(chat().routineRun).toEqual({ id, endedAt: T0 });
    await me.apply({ type: "markTask", key: chat().key, unread: false, opened: true });
    await until(me.client, () => chat().routineRun === undefined);
  });

  it("#5276: a run that fails minutes after its last words ended when it failed", async () => {
    const { id, clock, paused, chat, said, ended } = await routine([
      [SAYS, { type: "pause", ms: 1 }, FAILS],
    ]);
    await said("Checked.");
    clock.advance(7 * 60_000);
    paused.resolve();
    await ended("failed");
    expect(chat()).toMatchObject({
      updatedAt: T0,
      routineRun: { id, endedAt: T0 + 7 * 60_000, failed: true },
    });
  });

  it("#5276: a program's own notice as the last line hides no failure", async () => {
    const notice: ScriptStep = {
      type: "notice",
      notice: { kind: "warning", text: "Slow today." },
    };
    const { id, clock, paused, chat, said, ended } = await routine([
      [SAYS, { type: "pause", ms: 1 }, notice, FAILS],
    ]);
    await said("Checked.");
    clock.advance(60_000);
    paused.resolve();
    await ended("failed");
    // What the program said stands last, by its time, and it is nobody's in the list.
    expect(chat()).toMatchObject({
      updatedAt: T0 + 60_000,
      preview: "Checked.",
      routineRun: { id, endedAt: T0 + 60_000, failed: true },
    });
  });
});
