// Routines on the engine: its check-ins, through the session as the Routines screens send them,
// against a real engine in this process with the scripted agent.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScriptStep } from "@clawtrate/agents";
import {
  fieldsOf,
  parseBridgeCommand,
  type NewRoutine,
  type RoutineSchedule,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { openRecord } from "../../engine/src/record.ts";
import { createEngineSession, NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import { runOutcome } from "../../ui/src/routines/schedule.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

function withoutFileTurns(me: Peer, key: string) {
  const record = me.client.record(key)!;
  vi.spyOn(me.client, "record").mockReturnValue({
    ...record,
    messages: record.messages.map((message) =>
      message.file ? { ...message, turnId: null } : message,
    ),
  });
  return record;
}

const HOURLY: RoutineSchedule = {
  kind: "every",
  everyMs: 3_600_000,
  expr: null,
  tz: null,
  at: null,
  name: null,
};

const routine = (botId: string): NewRoutine => ({
  botId,
  name: "Morning check",
  text: "Look at the garden beds.",
  schedule: HOURLY,
  target: "isolated",
  delivery: "none",
});

const listed = (me: Peer) => me.client.state.routines.routines;
const listedOn = (me: Peer) => me.client.state.routines.listedOn;
const writes = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command" && String(frame.kind).startsWith("checkin."));

describe("routines on the engine", () => {
  it("#6513: saving the same interval as a second device preserves its anchor and skip", async () => {
    const { address, clock } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const anchorMs = clock.now() + 60_000;
    const schedule = { ...HOURLY, everyMs: 7_200_000, anchorMs };
    const made = await me.apply({
      type: "createRoutine",
      input: { ...routine(botId), schedule },
      key: "draft-2",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id, change, nextRunAt } = made.routine;
    const skipped = await me.apply({
      type: "setRoutineSkip",
      id,
      skip: true,
      ifChange: change ?? null,
      slot: nextRunAt!,
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    });
    if (skipped.status !== "saved" || !skipped.routine.change) throw new Error("not skipped");
    const current = fieldsOf(skipped.routine);
    const saved = await me.apply({
      type: "updateRoutine",
      id,
      original: { ...current, schedule: HOURLY },
      expected: { ...current, updatedAt: null },
      edit: { ...current, name: "Evening", schedule: { ...HOURLY, everyMs: schedule.everyMs } },
      ifChange: skipped.routine.change,
      stamp: stamp(me.client),
    });
    expect(saved).toMatchObject({
      status: "saved",
      routine: {
        name: "Evening",
        schedule,
        skipAt: nextRunAt,
        skipAction: "undo",
        nextRunAt: skipped.routine.nextRunAt,
      },
    });
    expect(writes(me).at(-1)?.payload).not.toHaveProperty("schedule");
  });

  it("skips only the run shown, reads the following local time across daylight saving and undoes that skip", async () => {
    const { address, clock } = await engine([]);
    const slot = Date.parse("2027-03-13T13:00:00Z");
    const following = Date.parse("2027-03-14T12:00:00Z");
    clock.step(slot - clock.now() - 60_000);
    const me = await peer(address);
    const botId = await bot(me);
    const schedule = {
      ...HOURLY,
      kind: "cron" as const,
      expr: "0 8 * * *",
      tz: "America/New_York",
      everyMs: null,
    };
    const made = await me.apply({
      type: "createRoutine",
      input: { ...routine(botId), schedule },
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id, change } = made.routine;
    expect(made.routine.nextRunAt).toBe(slot);
    const skip = {
      type: "setRoutineSkip" as const,
      id,
      slot,
      skip: true,
      ifChange: change ?? null,
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    };
    expect(parseBridgeCommand({ ...skip, extra: true })).toEqual(skip);
    for (const bad of [{ slot: null }, { skip: "false" }, { ifChange: undefined }])
      expect(() => parseBridgeCommand({ ...skip, ...bad })).toThrow();
    expect(await me.apply({ ...skip, listedOn: skip.listedOn + 1 })).toMatchObject({
      status: "not-sent",
    });
    const result = await me.apply(skip);
    expect(result).toMatchObject({
      status: "saved",
      routine: { skipAt: slot, nextRunAt: following },
    });
    expect(writes(me).filter((frame) => frame.kind === "checkin.skip")).toMatchObject([
      { payload: { checkInId: id, slot, skip: true, ifChange: change } },
    ]);
    const skipped = await until(me.client, () => listed(me).find((each) => each.skipAt === slot));
    expect(skipped.nextRunAt).toBe(following);
    const undo = { ...skip, skip: false, ifChange: skipped.change ?? null };
    expect((await me.apply({ ...undo, skip: true, slot: following })).status).toBe("refused");
    expect(await me.apply(undo)).toMatchObject({ status: "saved", routine: { nextRunAt: slot } });
    expect((await me.apply(skip)).status).toBe("refused");
    await until(me.client, () => listed(me)[0]?.nextRunAt === slot);
    expect(listed(me)[0]).not.toHaveProperty("skipAt");

    const old = await peer(address, {
      reshape(frame) {
        if (frame.t === "welcome") delete frame.routineSkip;
      },
    });
    await until(old.client, () => listed(old)[0]);
    await expect(
      old.apply({ ...skip, listedOn: listedOn(old), stamp: stamp(old.client) }),
    ).rejects.toBeInstanceOf(NotAvailable);
    expect(writes(old)).toEqual([]);
  });

  it.each([{ expr: "0 9 * * *" }, { tz: "America/Chicago" }])(
    "saves a schedule edit %j against the skip the person saw",
    async (change) => {
      const { address, clock } = await engine([]);
      clock.step(Date.UTC(2027, 2, 14, 7, 59) - clock.now());
      const me = await peer(address);
      const botId = await bot(me);
      const schedule = {
        ...HOURLY,
        kind: "cron" as const,
        expr: "0 8 * * *",
        tz: "UTC",
        everyMs: null,
      };
      const stampHere = stamp(me.client);
      const made = await me.apply({
        type: "createRoutine",
        input: { ...routine(botId), schedule },
        key: "draft",
        stamp: stampHere,
      });
      if (made.status !== "saved") throw new Error("not saved");
      const { id, nextRunAt, change: first } = made.routine;
      const skip = await me.apply({
        type: "setRoutineSkip",
        id,
        skip: true,
        slot: nextRunAt!,
        ifChange: first ?? null,
        listedOn: listedOn(me),
        stamp: stampHere,
      });
      if (skip.status !== "saved") throw new Error("not skipped");
      const original = fieldsOf(skip.routine);
      const edit = { ...original, schedule: { ...schedule, ...change } };
      const update = {
        type: "updateRoutine" as const,
        id,
        original,
        edit,
        expected: { ...original, updatedAt: null },
        stamp: stampHere,
      };
      expect(await me.apply(update)).toMatchObject({
        status: "refused",
        error: expect.stringContaining("Undo the skip"),
      });
      expect(await me.apply({ ...update, ifChange: id })).toMatchObject({
        status: "conflict",
        current: { skipAt: nextRunAt },
      });
      const parsed = parseBridgeCommand({ ...update, ifChange: skip.routine.change });
      if (parsed.type !== "updateRoutine") throw new Error("not an edit");
      const saved = await me.apply(parsed);
      const next = Date.UTC(2027, 2, 14, "tz" in change ? 13 : 9);
      expect(saved).toMatchObject({
        status: "saved",
        routine: { schedule: edit.schedule, nextRunAt: next },
      });
      expect(writes(me).at(-1)).toMatchObject({
        kind: "checkin.update",
        payload: { ifChange: skip.routine.change },
      });
      expect(listed(me)[0]).not.toHaveProperty("skipAt");
    },
  );

  it("#1691: retrying a paused routine after a lost reply and reconnect confirms its finished run once", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const phone = createEngineSession(me.client, { retryRoutineStarts: true });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await phone.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const target = () => ({ id, listedOn: listedOn(me), stamp: stamp(me.client) });
    const paused = await phone.apply({ type: "setRoutineEnabled", enabled: false, ...target() });
    expect(paused.status).toBe("saved");
    const start = () => phone.apply({ type: "runRoutineNow", ...target() });
    const starts = () => writes(me).filter((frame) => frame.kind === "checkin.run");
    const history = async () =>
      (await phone.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
    me.hold.when = (frame) => frame.t === "result" && frame.id === starts()[0]?.id;
    const first = start();
    await until(me.client, () => listed(me)[0]?.lastTurn === "done");
    expect(await history()).toHaveLength(1);
    me.client.disconnect();
    expect(await first).toMatchObject({ status: "unknown" });
    me.hold.when = null;
    await me.client.connect({ url: address });
    await connected(me.client);
    await until(me.client, () => listed(me)[0]?.lastTurn === "done");
    expect(starts()).toHaveLength(1);
    const firstId = starts()[0]!.id;
    const retry = await start();
    expect(starts().map((frame) => frame.id)).toEqual([firstId, firstId]);
    expect(await history()).toHaveLength(1);
    expect(retry).toMatchObject({ status: "started", retried: true });
    expect(await start()).toEqual({ status: "started", runId: null });
    expect(starts()[2]!.id).not.toBe(firstId);
    expect(await history()).toHaveLength(2);
    phone.dispose();
  });

  it("#1691: only a press for the same routine on the same engine retries an unanswered start, until a refusal", async () => {
    const first = await engine([]);
    const other = await engine([]);
    const me = await peer(first.address);
    const phone = createEngineSession(me.client, { retryRoutineStarts: true });
    const listedHere = () =>
      until(
        me.client,
        (state) =>
          state.routines.status === "loaded" && state.routines.listedOn === state.connection.hello,
      );
    await listedHere();
    const id = randomUUID();
    const start = (routineId = id) =>
      phone.apply({
        type: "runRoutineNow",
        id: routineId,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
    const starts = () => writes(me).filter((frame) => frame.kind === "checkin.run");
    // The routine is gone, but its refusal hasn't reached the phone.
    const lost = Promise.withResolvers<void>();
    me.hold.when = (frame) => frame.t === "result" && frame.id === starts()[0]?.id;
    me.hold.onHeld = lost.resolve;
    const pending = Promise.all([start(), start()]);
    await lost.promise;
    me.client.pause();
    expect((await pending).map((answer) => answer.status)).toEqual(["unknown", "unknown"]);
    me.hold.when = null;
    me.client.retry();
    await connected(me.client);
    await listedHere();
    expect(starts()).toHaveLength(1);
    const original = starts()[0]!.id;
    expect((await start(randomUUID())).status).toBe("refused");
    expect(starts().at(-1)!.id).not.toBe(original);
    const switchTo = async (address: string) => {
      me.client.disconnect();
      await me.client.connect({ url: address });
      await connected(me.client);
      await listedHere();
    };
    await switchTo(other.address);
    expect((await start()).status).toBe("refused");
    expect(starts().at(-1)!.id).not.toBe(original);
    await switchTo(first.address);
    expect((await start()).status).toBe("refused");
    expect(starts().at(-1)!.id).toBe(original);
    expect((await start()).status).toBe("refused");
    expect(starts().at(-1)!.id).not.toBe(original);
    phone.dispose();
  });

  it("#5276: a failed run's message names its routine, can't be sent again as the person's, and Run now starts a new run", async () => {
    const fails: ScriptStep[] = [
      { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
    ];
    const { address } = await engine([fails]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const runNow = () =>
      me.apply({
        type: "runRoutineNow",
        id,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
    await runNow();
    const key = (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs[0]!.sessionKey!;
    await me.apply({ type: "openSession", key });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    const message = me.client.state.transcripts[key]!.items.find(
      (each) => each.id === run.anchorItemId,
    )!;
    expect(message).toMatchObject({ sender: "check-in", routineId: id });
    await expect(me.apply({ type: "sendAgain", key, messageId: message.id })).rejects.toThrow(
      "That message is no longer available to retry.",
    );
    expect(await runNow()).toEqual({ status: "started", runId: null });
    const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
    expect(new Set(runs.map((each) => each.sessionKey)).size).toBe(2);
  });

  it("#5956: a routine's run names the turn it started, which its run in the chat goes by", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    await me.apply({ type: "runRoutineNow", id, listedOn: listedOn(me), stamp: stamp(me.client) });
    const [ran] = (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
    const key = ran!.sessionKey!;
    await me.apply({ type: "openSession", key });
    const run = await until(me.client, (state) => state.transcripts[key]?.runs[0]);
    expect(ran!.turnId).toBe(run.id);
  });

  it("makes, lists, reads, changes, pauses, runs and removes a routine", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["All", " watered."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");

    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    const { id } = made.routine;
    expect(made.routine).toMatchObject({
      name: "Morning check",
      enabled: true,
      target: "isolated",
    });
    expect(listed(me).map((each) => each.id)).toEqual([id]);
    expect(await me.apply({ type: "readRoutine", id })).toMatchObject({
      text: "Look at the garden beds.",
      schedule: { kind: "every", everyMs: 3_600_000 },
    });

    const original = fieldsOf(made.routine);
    const edit = { ...original, name: "Evening check" };
    const updated = await me.apply({
      type: "updateRoutine",
      id,
      original,
      edit,
      expected: { ...original, updatedAt: null },
      stamp: stamp(me.client),
    });
    expect(updated).toMatchObject({ status: "saved", routine: { name: "Evening check" } });
    expect(
      await me.apply({
        type: "checkRoutineUpdate",
        id,
        original,
        edit,
        expected: original,
        stamp: stamp(me.client),
      }),
    ).toMatchObject({ status: "matches" });

    const toggle = (enabled: boolean) =>
      me.apply({
        type: "setRoutineEnabled",
        id,
        enabled,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
    expect(await toggle(false)).toMatchObject({ status: "saved", routine: { enabled: false } });
    expect(listed(me)[0]).toMatchObject({ enabled: false, nextRunAt: null });
    expect(await toggle(true)).toMatchObject({ status: "saved", routine: { enabled: true } });

    // A pause names its change, and its Undo, naming it, puts it back.
    const undoOf = (enabled: boolean, ifChange: string | null) =>
      me.apply({
        type: "setRoutineEnabled",
        id,
        enabled,
        ifChange,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
    const paused = await toggle(false);
    if (paused.status !== "saved" || typeof paused.change !== "string")
      throw new Error("no change");
    expect(await undoOf(true, paused.change)).toMatchObject({
      status: "saved",
      routine: { enabled: true },
    });
    // Once another change came after it, its Undo does nothing, and says the routine changed.
    const again = await toggle(false);
    if (again.status !== "saved" || typeof again.change !== "string") throw new Error("no change");
    await toggle(true);
    await toggle(false);
    expect(await undoOf(true, again.change)).toMatchObject({
      status: "conflict",
      current: { enabled: false },
    });
    // A switch that changed nothing names no change, and its Undo sends nothing.
    expect(await toggle(false)).toMatchObject({ status: "saved", change: null });
    expect(await undoOf(true, null)).toMatchObject({ status: "conflict" });
    expect(await toggle(true)).toMatchObject({ status: "saved", routine: { enabled: true } });

    const ran = await me.apply({
      type: "runRoutineNow",
      id,
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    });
    expect(ran).toEqual({ status: "started", runId: null });
    const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ jobId: id, status: "ok" });
    expect(listed(me)[0]).toMatchObject({ lastStatus: "ok", lastRunAt: runs[0]!.runAt });
    const calendar = await me.apply({ type: "readCalendarRuns", from: 0, to: Date.now() + 1 });
    expect(calendar).toEqual({ runs, partial: false });

    // Its conversation: the routine's message, then the bot's answer once the turn is done.
    const { sessionKey, runId, runAt } = runs[0]!;
    await me.apply({ type: "openSession", key: sessionKey! });
    await until(me.client, (state) => state.transcripts[sessionKey!]?.items.length === 2);
    await me.apply({ type: "closeSession", key: sessionKey! });
    const read = { type: "readRunConversation", id, runId, runAt, sessionKey } as const;
    const conversation = await me.apply(read);
    expect(conversation).toMatchObject({ status: "kept", message: "Look at the garden beds." });
    if (conversation.status !== "kept") throw new Error("not kept");
    expect(conversation.items.map((item) => item.role)).toEqual(["assistant"]);
    expect(me.client.state.transcripts[sessionKey!]).toBeUndefined();

    const removed = await me.apply({
      type: "removeRoutine",
      id,
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    });
    // Kept for an hour, so Undo can put it back: the engine said so as it welcomed this connection.
    expect(me.client.state.connection.routineRestore).toBe(true);
    expect(removed).toEqual({ status: "removed", restorable: true, change: expect.any(String) });
    expect(listed(me)).toEqual([]);
    expect(await me.apply({ type: "readRoutine", id })).toBeNull();

    // Undo: put back as it was, with its run.
    const restore = { type: "restoreRoutine", id, stamp: stamp(me.client) } as const;
    expect(await me.apply({ ...restore, listedOn: listedOn(me) })).toEqual({ status: "restored" });
    await until(me.client, (state) => state.routines.routines.some((each) => each.id === id));
    expect(await me.apply({ type: "readRoutine", id })).toMatchObject({ id, enabled: true });
    expect((await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs).toHaveLength(1);
    // Nothing more to put back: it is no longer deleted.
    expect(await me.apply({ ...restore, listedOn: listedOn(me) })).toEqual({ status: "gone" });
    // Deleted again: the first delete's Undo can't put back this one.
    if (removed.status !== "removed" || removed.change === undefined) throw new Error("no change");
    await me.apply({ type: "removeRoutine", id, listedOn: listedOn(me), stamp: stamp(me.client) });
    expect(
      await me.apply({ ...restore, ifChange: removed.change, listedOn: listedOn(me) }),
    ).toEqual({ status: "conflict" });
    expect(await me.apply({ type: "readRoutine", id })).toBeNull();
  });

  it("lists a routine put back even when a list read from before its delete answers after", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "one",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not made");
    const id = made.routine.id;
    const origin = () => ({ id, listedOn: listedOn(me), stamp: stamp(me.client) });
    expect(
      (await me.apply({ type: "setRoutineEnabled", ...origin(), enabled: false })).status,
    ).toBe("saved");
    await until(me.client, (state) => state.routines.routines[0]?.enabled === false);
    const reload = () => me.apply({ type: "refreshRoutines" });
    await reload();
    // One list read, made before the delete, answers only after the Undo.
    const read = me.client.read.bind(me.client);
    const got = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let first = true;
    vi.spyOn(me.client, "read").mockImplementation(async (kind, payload) => {
      const data = await read(kind, payload);
      if (kind === "checkins.list" && first) {
        first = false;
        got.resolve();
        await release.promise;
      }
      return data;
    });
    const pending = reload();
    await got.promise;
    expect((await me.apply({ type: "removeRoutine", ...origin() })).status).toBe("removed");
    expect(listed(me)).toEqual([]);
    const restoring = me.apply({ type: "restoreRoutine", ...origin() });
    await vi.waitFor(async () =>
      expect(await me.apply({ type: "readRoutine", id })).toMatchObject({ id, enabled: false }),
    );
    release.resolve();
    await pending;
    expect((await restoring).status).toBe("restored");
    expect(listed(me).map((each) => each.id)).toEqual([id]);
    await reload();
    expect(listed(me).map((each) => each.id)).toEqual([id]);
  });

  it("lists a routine put back even when a read from before its delete could not read it whole", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const add = async (key: string) => {
      const made = await me.apply({
        type: "createRoutine",
        input: { ...routine(botId), name: key },
        key,
        stamp: stamp(me.client),
      });
      if (made.status !== "saved") throw new Error("not made");
      return made.routine.id;
    };
    const id = await add("First");
    const second = await add("Second");
    const origin = () => ({ id, listedOn: listedOn(me), stamp: stamp(me.client) });
    expect(
      (await me.apply({ type: "setRoutineEnabled", ...origin(), enabled: false })).status,
    ).toBe("saved");
    const reload = () => me.apply({ type: "refreshRoutines" });
    await reload();
    await reload();
    expect(listed(me)).toHaveLength(2);
    // A read lists both before the delete, finds the first gone, and reads the second only after
    // the Undo.
    const read = me.client.read.bind(me.client);
    const gotList = Promise.withResolvers<void>();
    const releaseList = Promise.withResolvers<void>();
    const gotMissing = Promise.withResolvers<void>();
    const gotSlow = Promise.withResolvers<void>();
    const releaseSlow = Promise.withResolvers<void>();
    let held = false;
    vi.spyOn(me.client, "read").mockImplementation(async (kind, payload) => {
      try {
        const data = await read(kind, payload);
        if (kind === "checkins.list" && !held && JSON.stringify(data).includes("Renamed")) {
          held = true;
          gotList.resolve();
          await releaseList.promise;
        }
        if (kind === "checkin.get" && payload?.checkInId === second && held) {
          gotSlow.resolve();
          await releaseSlow.promise;
        }
        return data;
      } catch (error) {
        if (kind === "checkin.get" && payload?.checkInId === id) gotMissing.resolve();
        throw error;
      }
    });
    await me.client.command("checkin.update", { checkInId: second, name: "Renamed" });
    const pending = reload();
    await gotList.promise;
    const removed = await me.apply({ type: "removeRoutine", ...origin() });
    if (removed.status !== "removed") throw new Error("not deleted");
    releaseList.resolve();
    await Promise.all([gotMissing.promise, gotSlow.promise]);
    const restoring = me.apply({
      type: "restoreRoutine",
      ...origin(),
      ...(removed.change === undefined ? {} : { ifChange: removed.change }),
    });
    await vi.waitFor(async () =>
      expect(await me.apply({ type: "readRoutine", id })).toMatchObject({ id, enabled: false }),
    );
    releaseSlow.resolve();
    await pending;
    expect((await restoring).status).toBe("restored");
    await reload();
    await reload();
    // Both listed, in whichever order the list gives them.
    expect(
      listed(me)
        .map((each) => each.name)
        .toSorted(),
    ).toEqual(["First", "Renamed"]);
  });

  it("shows a routine brought over as paused, and turns it on", async () => {
    const first = await engine([]);
    const maker = await peer(first.address);
    const botId = await bot(maker);
    maker.client.disconnect();
    await first.close();
    // As the import commits one, under the engine's own ids, which no client may send: it stays
    // off until a person turns it on, as one brought over from elsewhere does.
    const record = openRecord(join(first.home, "record.sqlite"), { newId: randomUUID });
    record.commit({
      id: "effect:import:1:schedule:post",
      kind: "checkin.create",
      payload: {
        botId,
        name: "Brought over",
        text: "Check the post.",
        schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
        source: "elsewhere-1",
      },
      at: Date.now(),
    });
    record.close();
    const { address } = await engine([], { home: first.home });
    const me = await peer(address);
    const paused = await until(me.client, (state) =>
      state.routines.routines.find((each) => each.name === "Brought over"),
    );
    expect(paused).toMatchObject({ enabled: false, nextRunAt: null });

    const on = await me.apply({
      type: "setRoutineEnabled",
      id: paused.id,
      enabled: true,
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    });
    expect(on).toMatchObject({ status: "saved", routine: { enabled: true } });
    expect(listed(me)[0]?.nextRunAt).toEqual(expect.any(Number));

    // Undo of the resume puts it back as it came over: paused because it was brought over.
    const back = await me.apply({
      type: "setRoutineEnabled",
      id: paused.id,
      enabled: false,
      pausedReason: "imported",
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    });
    expect(back).toMatchObject({
      status: "saved",
      routine: { enabled: false, pausedReason: "imported" },
    });
  });

  it("sends no write held to an earlier connection", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-2",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const earlier = stamp(me.client);
    const earlierList = listedOn(me);
    me.client.disconnect();
    await me.client.connect({ url: address });
    await connected(me.client);
    const before = writes(me).length;

    const id = made.routine.id;
    const held = { id, listedOn: earlierList, stamp: earlier };
    const original = fieldsOf(made.routine);
    const answers = [
      await me.apply({ type: "setRoutineEnabled", enabled: false, ...held }),
      await me.apply({ type: "runRoutineNow", ...held }),
      await me.apply({ type: "removeRoutine", ...held }),
      await me.apply({
        type: "updateRoutine",
        id,
        original,
        edit: { ...original, name: "Other" },
        expected: { ...original, updatedAt: null },
        stamp: earlier,
      }),
      await me.apply({
        type: "createRoutine",
        input: routine(botId),
        key: "draft-3",
        stamp: earlier,
      }),
    ];
    for (const answer of answers) expect(answer).toEqual({ status: "not-sent", reason: "gateway" });
    expect(writes(me)).toHaveLength(before);
  });

  it('finds an "every" routine with no anchor whose create answer was lost, so a retry makes none', async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");

    // The write goes; the connection drops as it is read back, and does not come back.
    me.cut.after = (frame) => frame.kind === "checkin.get";
    const creating = me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-4",
      stamp: stamp(me.client),
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.client.disconnect();
    expect(await creating).toMatchObject({ status: "unknown" });

    await me.client.connect({ url: address });
    await connected(me.client);
    const check = (input: NewRoutine) =>
      me.apply({ type: "checkRoutineCreate", input, key: "draft-4", stamp: stamp(me.client) });
    const checked = await check(routine(botId));
    expect(checked).toMatchObject({ status: "matches", routine: { name: "Morning check" } });
    // As the editor does: it makes the routine again only when the check finds none.
    if (checked.status === "missing")
      await me.apply({
        type: "createRoutine",
        input: routine(botId),
        key: "draft-5",
        stamp: stamp(me.client),
      });
    await until(me.client, (state) => state.routines.status === "loaded");
    expect(listed(me)).toHaveLength(1);
    // An anchor the draft names is held to.
    const anchored = { ...routine(botId), schedule: { ...HOURLY, anchorMs: 5 } };
    expect(await check(anchored)).toEqual({ status: "missing" });
  });

  it("F-190: older files and pictures at a shared tick need evidence of which run sent them", async () => {
    const send = (path: string) =>
      ({ type: "tool", id: path, tool: "send_file", input: { path } }) as const;
    const { address, home, clock } = await engine(
      [
        [{ type: "pause", ms: 100 }, send("AGENTS.md"), send("garden.png")],
        [send("SOUL.md"), send("garden.png")],
      ],
      { agent: { clock: { sleep: async (ms) => clock.advance(ms) } } },
    );
    const me = await peer(address);
    const botId = await bot(me);
    writeFileSync(join(home, "bots", botId, "garden.png"), PNG);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: { ...routine(botId), target: "other" },
      key: "draft-older",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const run = async () => {
      await me.apply({
        type: "runRoutineNow",
        id,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
      await until(me.client, () => listed(me)[0]?.lastTurn === "done");
      return (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs[0]!;
    };
    const first = await run();
    const key = first.sessionKey!;
    await me.apply({ type: "openSession", key });
    const second = await run();
    await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "completed");
    const record = withoutFileTurns(me, key);
    const files = record.messages.filter((message) => message.file);
    expect(record.turns[0]!.endedAt).toBe(second.runAt);
    expect(record.turns[1]!.startedAt).toBe(second.runAt);
    expect(files.map((file) => file.createdAt)).toEqual(Array(4).fill(second.runAt));
    const shown = async ({ runId, runAt }: typeof first) => {
      const reply = await me.apply({
        type: "readRunConversation",
        id,
        runId,
        runAt,
        sessionKey: key,
      });
      if (reply.status !== "kept") throw new Error("not kept");
      return reply.items.map((item) => item.id);
    };
    expect(await shown(first)).toEqual(files.slice(0, 2).map((file) => file.id));
    expect(await shown(second)).toEqual(files.slice(2).map((file) => file.id));
  });

  it("F-190: a run keeps its file and picture when the queued turn sends files on the same tick", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { address, home } = await engine(
      [
        [
          { type: "pause", ms: 1 },
          { type: "tool", id: "notes", tool: "send_file", input: { path: "AGENTS.md" } },
          { type: "say", pieces: ["[Garden](garden.png)"] },
        ],
        [{ type: "tool", id: "later", tool: "send_file", input: { path: "SOUL.md" } }],
      ],
      { agent: { clock: { sleep: () => held } } },
    );
    const me = await peer(address);
    const botId = await bot(me);
    writeFileSync(join(home, "bots", botId, "garden.png"), PNG);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-files",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    await me.apply({ type: "runRoutineNow", id, listedOn: listedOn(me), stamp: stamp(me.client) });
    const { sessionKey, runId, runAt } = (
      await me.apply({ type: "readRoutineRuns", id, offset: 0 })
    ).runs[0]!;
    const key = sessionKey!;
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "running");
    await me.apply({ type: "sendMessage", key, text: "More", mode: "auto", attachmentIds: [] });
    release();
    await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "completed");
    const chat = me.client.state.transcripts[key]!;
    expect(chat.items.flatMap((item) => item.files ?? []).map((file) => file.name)).toEqual([
      "AGENTS.md",
      "SOUL.md",
    ]);
    const read = { type: "readRunConversation", id, runId, runAt, sessionKey } as const;
    for (const viewer of [me, await peer(address)]) {
      await connected(viewer.client);
      const conversation = await viewer.apply(read);
      if (conversation.status !== "kept") throw new Error("not kept");
      expect(
        conversation.items.flatMap((item) => item.files ?? []).map((file) => file.name),
      ).toEqual(["AGENTS.md"]);
      expect(
        conversation.items.flatMap((item) => item.pictures ?? []).map((picture) => picture.alt),
      ).toEqual(["garden.png"]);
    }
    withoutFileTurns(me, key);
    const older = await me.apply(read);
    if (older.status !== "kept") throw new Error("not kept");
    expect(older.items.filter((item) => item.files || item.pictures)).toEqual([]);
  });

  it("leaves no task followed when a run's conversation is never read", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const key = "task-that-never-comes";
    const reading = me.apply({
      type: "readRunConversation",
      id: "routine-1",
      runId: "run-1",
      runAt: 0,
      sessionKey: key,
    });
    await until(me.client, (state) => state.transcripts[key] !== undefined);
    // The viewer goes before the task's record comes.
    me.session.dispose();
    await expect(reading).rejects.toThrow();
    expect(me.client.state.transcripts[key]).toBeUndefined();
    const sent = me.sockets.flatMap((socket) => socket.sent);
    expect(sent.filter((frame) => frame.taskId === key).map((frame) => frame.t)).toEqual([
      "follow",
      "unfollow",
    ]);
  });

  it("reads each run's turn: running then done, failed with its sentence, stopped, and none once its task is gone", async () => {
    // The first turn waits until it is let go; the next fails, and the one after is stopped.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { address, clock } = await engine(
      [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Watered."] },
        ],
        [{ type: "end", outcome: "failed", failure: { kind: "other", message: "It ran out." } }],
        [{ type: "end", outcome: "stopped" }],
      ],
      { agent: { clock: { sleep: () => held } } },
    );
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    // One task every time, so its runs are that task's first, second and third turns.
    const made = await me.apply({
      type: "createRoutine",
      input: { ...routine(botId), target: "other" },
      key: "draft-6",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    // Each run a minute after the one before, as the engine's clock says.
    const runNow = () => {
      clock.advance(60_000);
      return me.apply({
        type: "runRoutineNow",
        id,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
    };
    const latest = async () =>
      (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs[0]!;
    const shown = () => listed(me).find((each) => each.id === id);
    /** The latest run as the Routines page says it on the engine. */
    const said = async () => runOutcome(await latest(), true);

    await runNow();
    await until(me.client, () => shown()?.lastTurn === "running");
    expect(await latest()).toMatchObject({ status: "ok", turn: "running" });
    expect(await said()).toEqual({ text: "Running", mark: null });
    release();
    await until(me.client, () => shown()?.lastTurn === "done");
    expect(await latest()).toMatchObject({ status: "ok", turn: "done" });
    expect(await said()).toEqual({ text: "Done", mark: null });

    await runNow();
    await until(me.client, () => shown()?.lastStatus === "error");
    expect(shown()).toMatchObject({ lastError: "It ran out." });
    expect(shown()?.lastTurn).toBeUndefined();
    expect(await latest()).toMatchObject({ status: "error", error: "It ran out." });
    expect(await said()).toEqual({ text: "Failed: It ran out.", mark: "failed" });

    await runNow();
    await until(me.client, () => shown()?.lastTurn === "stopped");
    expect(await latest()).toMatchObject({ status: "ok", turn: "stopped" });
    expect(await said()).toEqual({ text: "Stopped", mark: null });

    // Its task deleted, a run keeps no turn: it only started.
    const { sessionKey } = await latest();
    await me.apply({ type: "deleteTask", key: sessionKey!, stamp: stamp(me.client) });
    const gone = await latest();
    expect(gone.status).toBe("ok");
    expect(gone.turn).toBeUndefined();
    expect(runOutcome(gone, true)).toEqual({ text: "Started", mark: null });
  });

  it("#5365: settles a routine's old runs at once, and Undo brings back exactly those", async () => {
    const say = [{ type: "say", pieces: ["Watered."] }] as const;
    const { address, clock } = await engine(Array(4).fill(say));
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      ...{ input: routine(botId), key: "draft-o1", stamp: stamp(me.client) },
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const chats = () => (me.client.state.tasksByBot[botId] ?? []).map((task) => task.key);
    const before = chats();
    /** The chat of a run now, answered and read. */
    const run = async () => {
      clock.advance(60_000);
      const known = new Set(chats());
      await me.apply({
        type: "runRoutineNow",
        ...{ id, listedOn: listedOn(me), stamp: stamp(me.client) },
      });
      await until(me.client, ({ tasksByBot }) =>
        (tasksByBot[botId] ?? []).some((task) => !known.has(task.key) && task.status === "done"),
      );
      const key = chats().find((each) => !known.has(each))!;
      await me.apply({
        type: "markTask",
        key,
        unread: false,
        opened: false,
        stamp: stamp(me.client),
      });
      return key;
    };
    const old = [await run(), await run(), await run()];
    expect(await me.apply({ type: "readOldRuns", id })).toEqual([]);
    // No run of its own as the days go by.
    await me.apply({
      type: "setRoutineEnabled",
      ...{ id, enabled: false, listedOn: listedOn(me), stamp: stamp(me.client) },
    });
    clock.step(31 * 86_400_000);
    const recent = await run();
    const counted = await me.apply({ type: "readOldRuns", id });
    expect(counted).toEqual(old);
    const on = { stamp: stamp(me.client) };
    // Both times the connection ends before the answer: it goes again under the same id.
    const cut = async () => {
      const cutOff = new Promise<void>((resolve) => {
        me.cut.after = (frame) => frame.kind === "tasks.archive" && (resolve(), true);
      });
      await cutOff;
      await until(me.client, ({ connection }) => connection.status !== "connected");
    };
    const first = cut();
    const settling = me.apply({ type: "archiveTasks", keys: counted, ...on });
    await first;
    const second = cut();
    me.clock.advance(RETRY_FIRST_MS);
    await second;
    me.clock.advance(RETRY_FIRST_MS * 10);
    const settled = await settling;
    expect(settled).toEqual({
      ...{ archived: [{ keys: old, at: clock.now() }], failed: false, left: false },
    });
    const { archived } = settled;
    const sent = me.sockets.flatMap((socket) => socket.sent);
    const presses = sent.filter(({ kind }) => kind === "tasks.archive");
    expect(presses).toHaveLength(3);
    expect(new Set(presses.map((press) => press.id)).size).toBe(1);
    await until(me.client, () => chats().length === before.length + 1);
    expect(chats()).toContain(recent);
    expect(await me.apply({ type: "readOldRuns", id })).toEqual([]);
    // Pressed on another device that counted them before: none is left, and nothing is wrong.
    const again = { type: "archiveTasks", keys: counted, ...on } as const;
    expect(await me.apply(again)).toEqual({ archived: [], failed: false, left: false });
    expect(await me.apply({ type: "restoreTasks", archived, ...on })).toEqual(old);
    await until(me.client, () => chats().length === before.length + 4);
    expect(chats()).toEqual(expect.arrayContaining(old));
    // One written in since it was counted stays in the list, which the answer says.
    const [used] = old;
    await me.apply({
      type: "markTask",
      ...{ key: used!, unread: true, opened: false, stamp: stamp(me.client) },
    });
    const one = [used!];
    expect(await me.apply({ type: "archiveTasks", keys: one, ...on })).toEqual({
      archived: [],
      failed: false,
      left: true,
    });
    // Counted on another engine, nothing goes to this one.
    const other = { stamp: { ...on.stamp, target: on.stamp.target + 1 } };
    await expect(me.apply({ type: "archiveTasks", keys: counted, ...other })).rejects.toThrow();
  });

  it("F-760: reads every routine's runs for History, newest first, a page at a time, with each reply's opening", async () => {
    const say = [{ type: "say", pieces: ["Beds watered; the tomatoes need stakes."] }] as const;
    const { address, clock } = await engine(Array(30).fill(say));
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const make = async (name: string, key: string) => {
      const made = await me.apply({
        type: "createRoutine",
        input: { ...routine(botId), name },
        key,
        stamp: stamp(me.client),
      });
      if (made.status !== "saved") throw new Error("not saved");
      return made.routine.id;
    };
    const garden = await make("Garden", "draft-h1");
    const quiet = await make("Quiet", "draft-h2");
    const history = (offset: number, only: string | null = null) =>
      me.apply({ type: "readRoutineHistory", botId: only, offset });
    expect(await history(0)).toEqual({ runs: [], nextOffset: null });

    // 21 runs of one routine, each a minute after the last, each turn done before the next.
    for (let n = 0; n < 21; n++) {
      clock.advance(60_000);
      await me.apply({
        type: "runRoutineNow",
        id: garden,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
      await until(me.client, (state) =>
        state.routines.routines.some((each) => each.id === garden && each.lastTurn === "done"),
      );
    }
    const first = await history(0);
    expect(first.runs).toHaveLength(20);
    expect(first.nextOffset).toBe(20);
    const times = first.runs.map((run) => run.runAt);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(first.runs[0]).toMatchObject({
      jobId: garden,
      name: "Garden",
      botId,
      status: "ok",
      turn: "done",
      summary: "Beds watered; the tomatoes need stakes.",
    });
    const rest = await history(20);
    expect(rest.runs).toHaveLength(1);
    expect(rest.nextOffset).toBeNull();
    expect(rest.runs[0]!.runAt).toBeLessThan(times.at(-1)!);
    // The same runs a routine's own page reads.
    const own = await me.apply({ type: "readRoutineRuns", id: garden, offset: 0 });
    expect(first.runs.map(({ name: _n, botId: _b, ...run }) => run)).toEqual(own.runs);
    // A routine with no runs has none in it, one bot's reads alone, and a page is read in order.
    expect([...first.runs, ...rest.runs].some((run) => run.jobId === quiet)).toBe(false);
    expect((await history(0, botId)).runs).toHaveLength(20);
    expect(await history(0, "no-such-bot")).toEqual({ runs: [], nextOffset: null });
    await expect(history(40)).rejects.toThrow("Read the newest runs first.");
  });

  it("says a routine its bot made was made by it, and a person's says nothing", async () => {
    const first = await engine([[{ type: "say", pieces: ["Hi."] }]]);
    const maker = await peer(first.address);
    const botId = await bot(maker);
    const { key } = await maker.apply({ type: "createTask", botId, text: "Hi", label: null });
    await maker.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-7",
      stamp: stamp(maker.client),
    });
    maker.client.disconnect();
    await first.close();
    // As the bot's own tool commits one from its task, under the engine's own ids.
    const record = openRecord(join(first.home, "record.sqlite"), { newId: randomUUID });
    record.commit({
      id: `effect:tool:${randomUUID()}`,
      kind: "checkin.schedule",
      payload: {
        botId,
        taskId: key,
        name: "Bed check",
        text: "Check the beds.",
        schedule: { kind: "every", ms: 3_600_000 },
        target: "new-task",
      },
      at: Date.now(),
    });
    record.close();
    const { address } = await engine([], { home: first.home });
    const me = await peer(address);
    const routines = await until(
      me.client,
      (state) => state.routines.routines.length === 2 && state.routines.routines,
    );
    expect(routines.find((each) => each.name === "Bed check")).toMatchObject({ madeBy: "bot" });
    expect(routines.find((each) => each.name === "Morning check")?.madeBy).toBeUndefined();
  });

  it("says which product a routine brought over came from, and a person's says nothing", async () => {
    const first = await engine([]);
    const maker = await peer(first.address);
    const botId = await bot(maker);
    await maker.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-8",
      stamp: stamp(maker.client),
    });
    maker.client.disconnect();
    await first.close();
    // As the import commits one, under the engine's own ids, with the source it gives.
    const record = openRecord(join(first.home, "record.sqlite"), { newId: randomUUID });
    record.commit({
      id: `effect:import:${randomUUID()}:schedule`,
      kind: "checkin.create",
      payload: {
        botId,
        name: "Brief",
        text: "Morning brief.",
        schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
        target: "new-task",
        source: "hermes:0123456789abcdef:schedule:default:j-cron",
      },
      at: Date.now(),
    });
    record.close();
    const { address } = await engine([], { home: first.home });
    const me = await peer(address);
    const routines = await until(
      me.client,
      (state) => state.routines.routines.length === 2 && state.routines.routines,
    );
    expect(routines.find((each) => each.name === "Brief")).toMatchObject({
      importedFrom: "hermes",
      enabled: false,
    });
    const own = routines.find((each) => each.name === "Morning check");
    expect(own && "importedFrom" in own).toBe(false);
  });
});
