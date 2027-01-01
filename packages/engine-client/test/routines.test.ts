// Routines on the engine: its check-ins, through the session as the Routines screens send them,
// against a real engine in this process with the scripted agent.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScriptStep } from "@clawtrate/agents";
import {
  AttachmentStore,
  ENGINE_AWAY,
  fieldsOf,
  MAX_ROUTINE_RUNS,
  parseBridgeCommand,
  reviewOf,
  type BridgeCommand,
  type NewRoutine,
  type Routine,
  type RoutineFields,
  type RoutineFile,
  type RoutineSchedule,
  validateAttachmentMeta,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { openRecord } from "../../engine/src/record.ts";
import { createEngineSession, EngineRefusal, NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import type { EngineClient } from "../src/client.ts";
import { ROUTINE_COMMANDS } from "../src/commands/routines.ts";
import { canRepeat, createRequests } from "../src/requests.ts";
import { runOutcome } from "../../ui/src/routines/schedule.ts";
import { deleteGuard } from "../../ui/src/routines/words.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

function withoutFileTurns(me: Peer, key: string, places: Record<string, number> = {}) {
  const record = me.client.record(key)!;
  vi.spyOn(me.client, "record").mockReturnValue({
    ...record,
    messages: record.messages
      .map((message) => ({
        ...message,
        ...(message.file && { turnId: null }),
        ordinal: places[message.text] ?? message.ordinal,
      }))
      .sort((a, b) => a.ordinal - b.ordinal),
  });
  return record;
}

/** The host's store, with ids of its own. */
class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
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

const PLAN = "Plan for the garden.pdf";

/** A read as it goes to the engine. */
type Asked = { kind: string; payload: Record<string, unknown> };

const listed = (me: Peer) => me.client.state.routines.routines;
const listedOn = (me: Peer) => me.client.state.routines.listedOn;
const writes = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command" && String(frame.kind).startsWith("checkin."));

describe("routines on the engine", () => {
  it("#6513: a second device changes the schedule before Skip and the new time comes back for review", async () => {
    const { address, clock } = await engine([]);
    const here = await peer(address);
    const botId = await bot(here);
    const schedule = { ...HOURLY, anchorMs: clock.now() };
    const made = await here.apply({
      type: "createRoutine",
      input: { ...routine(botId), schedule },
      key: "before-edit",
      stamp: stamp(here.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id, change, nextRunAt } = made.routine;
    const old = {
      type: "setRoutineSkip" as const,
      id,
      slot: nextRunAt!,
      skip: true,
      ifChange: change ?? null,
      listedOn: listedOn(here),
      stamp: stamp(here.client),
    };
    const there = await peer(address);
    await until(there.client, () => listed(there).find((each) => each.id === id));
    const original = fieldsOf(made.routine);
    const edited = await there.apply({
      type: "updateRoutine",
      id,
      original,
      expected: { ...original, updatedAt: null },
      edit: { ...original, schedule: { ...schedule, everyMs: 7_200_000 } },
      stamp: stamp(there.client),
    });
    if (edited.status !== "saved") throw new Error(JSON.stringify(edited));
    const current = edited.routine;
    expect(current.nextRunAt).not.toBe(nextRunAt);
    expect(await here.apply(old)).toMatchObject({
      status: "conflict",
      current: { nextRunAt: current.nextRunAt, change: current.change },
    });
    expect(listed(here)[0]?.nextRunAt).toBe(current.nextRunAt);
    expect(listed(here)[0]?.skipAt).toBeUndefined();
    expect(writes(here).filter((frame) => frame.kind === "checkin.skip")).toHaveLength(1);
  });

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

  it("#6513: skips only the run shown, reads the following local time across daylight saving and undoes that skip", async () => {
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
    expect(result).toMatchObject({ change: skipped.change });
    const undo = { ...skip, skip: false, ifChange: skipped.change ?? null };
    expect((await me.apply({ ...undo, skip: true, slot: following })).status).toBe("refused");
    expect(await me.apply(undo)).toMatchObject({ status: "saved", routine: { nextRunAt: slot } });
    expect((await me.apply(skip)).status).toBe("conflict");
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
    "#6513: saves a schedule edit %j against the skip the person saw",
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
      const stale = { ...update, expected: { ...update.expected, change: id } };
      expect(await me.apply(stale)).toMatchObject({
        status: "conflict",
        current: { skipAt: nextRunAt },
      });
      const parsed = parseBridgeCommand({ ...update, clearSkipAt: nextRunAt });
      if (parsed.type !== "updateRoutine") throw new Error("not an edit");
      const saved = await me.apply(parsed);
      const next = Date.UTC(2027, 2, 14, "tz" in change ? 13 : 9);
      expect(saved).toMatchObject({
        status: "saved",
        routine: { schedule: edit.schedule, nextRunAt: next },
      });
      expect(writes(me).at(-1)).toMatchObject({
        kind: "checkin.update",
        payload: { ifChange: skip.routine.change, clearSkipAt: nextRunAt },
      });
      expect(listed(me)[0]).not.toHaveProperty("skipAt");
    },
  );

  it("#7206: a changed routine and a running one refresh alone, while Undo and a new connection read all details", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await until(me.client, (state) => state.routines.status === "loaded");
    const refresh = () => me.apply({ type: "refreshRoutines" });
    const row = (id: string) => ({
      id,
      changeId: id,
      name: id,
      botId: "bot",
      preview: "Look at…",
      enabled: true,
      pausedReason: null,
      target: "new-task",
      taskId: null,
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      lastStatus: "sent",
      lastRunAt: 100,
      nextRunAt: 200,
      lastError: null,
      madeBy: "person",
    });
    const rows = [row("kept"), row("edited"), row("busy")];
    let missing = false;
    let running = true;
    const details: string[] = [];
    const runs: string[] = [];
    const read = me.client.read.bind(me.client);
    vi.spyOn(me.client, "read").mockImplementation(async (kind, payload) => {
      if (kind === "checkins.list") return { checkIns: rows, next: null };
      const id = String(payload?.checkInId);
      if (kind === "checkin.get") {
        details.push(id);
        if (missing && id === "edited") throw new EngineRefusal("That routine does not exist.");
        const item = rows.find((each) => each.id === id)!;
        return { ...item, text: "Look at " + item.changeId };
      }
      if (kind === "checkin.runs") {
        runs.push(id);
        const state = id === "busy" && running ? "running" : "done";
        return { runs: [{ turn: { state }, taskId: id }], next: null };
      }
      return read(kind, payload);
    });
    const checked = (...ids: string[]) => {
      expect(details.splice(0)).toEqual(ids);
      expect(runs.splice(0)).toEqual(ids);
    };
    await refresh();
    checked("kept", "edited", "busy");
    expect(listed(me)[2]?.lastTurn).toBe("running");
    rows[1]!.changeId = "new words";
    running = false;
    await refresh();
    checked("edited", "busy");
    expect(listed(me)[1]?.text).toBe("Look at new words");
    expect(listed(me)[2]?.lastTurn).toBe("done");
    await refresh();
    checked();

    // The schedule can run again without changing the routine's instructions.
    rows[0]!.lastRunAt++;
    await refresh();
    checked("kept");

    // Gone when its details were asked for, then put back before the next list.
    rows[1]!.changeId = "put back";
    missing = true;
    await refresh();
    expect(details.splice(0)).toEqual(["edited"]);
    expect(runs).toHaveLength(0);
    missing = false;
    await refresh();
    checked("edited");
    expect(listed(me)[1]?.text).toBe("Look at put back");

    vi.spyOn(me.client, "command").mockResolvedValueOnce({ made: ["restored"], sequence: 1 });
    await me.apply({
      type: "restoreRoutine",
      id: "edited",
      listedOn: listedOn(me),
      stamp: stamp(me.client),
    });
    checked("kept", "edited", "busy");
    me.client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, hello: state.connection.hello + 1 },
    }));
    await refresh();
    checked("kept", "edited", "busy");
  });

  it("#7206: a routine with earlier runs to come is read again while another one changes", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await until(me.client, (state) => state.routines.status === "loaded");
    const row = (id: string) => ({
      ...{ id, changeId: id, name: id, botId: "bot", preview: "Look", enabled: true },
      ...{ pausedReason: null, target: "new-task", taskId: null, madeBy: "person" },
      ...{ schedule: { kind: "every", ms: 3_600_000, anchor: 0 }, lastStatus: "sent" },
      ...{ lastRunAt: 100, nextRunAt: 200, lastError: null },
    });
    const rows = [row("queued"), row("edited")];
    let toCome: number | undefined = 2;
    const read = me.client.read.bind(me.client);
    vi.spyOn(me.client, "read").mockImplementation(async (kind, payload) => {
      if (kind === "checkins.list") return { checkIns: rows, next: null };
      const id = String(payload?.checkInId);
      if (kind === "checkin.get") return { ...rows.find((each) => each.id === id)!, text: "Look" };
      if (kind === "checkin.runs")
        return {
          runs: [{ turn: { state: "done" }, taskId: id }],
          next: null,
          ...(id === "queued" && toCome !== undefined && { toCome }),
        };
      return read(kind, payload);
    });
    const refresh = () => me.apply({ type: "refreshRoutines" });
    await refresh();
    expect(listed(me)[0]).toMatchObject({ lastTurn: "done", runsToCome: 2 });
    for (const left of [1, undefined]) {
      toCome = left;
      rows[1]!.changeId += " again";
      await refresh();
      expect(listed(me)[0]?.runsToCome).toBe(left);
    }
  });

  it("#6708: a delete is told the bot's reports that stop and when each is due, and Undo after that leaves the missed run past", async () => {
    // One turn: the other bot's report, which goes on running.
    const { address, clock } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const [moss, lark] = [await bot(me, "Moss"), await bot(me, "Lark")];
    await until(me.client, (state) => state.routines.status === "loaded");
    const DAILY: RoutineSchedule = {
      ...HOURLY,
      ...{ kind: "cron", everyMs: null, expr: "15 8 * * *", tz: "UTC" },
    };
    const soon = new Date(clock.now() + 3_600_000).toISOString();
    const ONCE: RoutineSchedule = { ...HOURLY, kind: "at", everyMs: null, at: soon };
    const add = async (botId: string, name: string, schedule = DAILY) => {
      const input = { ...routine(botId), name, schedule };
      const made = await me.apply({
        ...{ type: "createRoutine", input, key: `${botId}:${name}`, stamp: stamp(me.client) },
      });
      if (made.status !== "saved") throw new Error("not saved");
      return made.routine;
    };
    const on = await add(moss, "Morning report");
    const once = await add(moss, "Call the vet", ONCE);
    const off = await add(moss, "Evening report");
    // Another bot's, with the same name.
    const other = await add(lark, "Morning report");
    await me.apply({
      ...{ type: "setRoutineEnabled", id: off.id, enabled: false },
      ...{ listedOn: listedOn(me), stamp: stamp(me.client) },
    });
    const facts = (botId: string) => me.apply({ type: "readBotDelete", botId });
    const shown = await facts(moss);
    const due = on.nextRunAt!;
    expect(new Date(due).toISOString()).toMatch(/T08:15:00/);
    expect(shown.routines).toEqual({
      on: [once, on].map(({ id, name, schedule, nextRunAt }) => ({
        ...{ id, name, schedule, nextRunAt },
      })),
      paused: 1,
    });
    await me.apply({
      type: "deleteBot",
      ...{ botId: moss, stamp: shown.stamp, deleteFiles: false, typed: "Moss" },
      reviewed: reviewOf(shown),
    });
    // The planned times go by while the bot is gone. The other bot's report runs at its own.
    clock.advance(due - clock.now() + 60_000);
    const runs = async (id: string) =>
      (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
    await vi.waitFor(async () => expect(await runs(other.id)).toHaveLength(1), { timeout: 5_000 });
    expect(await me.apply({ type: "restoreBot", botId: moss, stamp: shown.stamp })).toEqual({
      kind: "restored",
    });

    // The daily one is due tomorrow, with no run made up for today; the others don't start.
    const DAY = 86_400_000;
    const { name, schedule } = on;
    expect((await facts(moss)).routines).toEqual({
      on: [{ id: on.id, name, schedule, nextRunAt: due + DAY }],
      paused: 1,
    });
    for (const { id } of [on, once, off]) expect(await runs(id)).toEqual([]);
    expect((await facts(lark)).routines).toEqual({
      on: [{ id: other.id, name, schedule, nextRunAt: due + DAY }],
      paused: 0,
    });
    expect(await runs(other.id)).toHaveLength(1);
  });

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
    const again = await runNow();
    const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
    const { runId, sessionKey } = runs.find((each) => each.sessionKey !== key)!;
    expect(again).toEqual({ status: "started", runId, sessionKey });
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
    const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
    expect(runs).toHaveLength(1);
    expect(ran).toEqual({
      status: "started",
      runId: runs[0]!.runId,
      sessionKey: runs[0]!.sessionKey,
    });
    expect(runs[0]).toMatchObject({ jobId: id, status: "ok" });
    expect(listed(me)[0]).toMatchObject({ lastStatus: "ok", lastRunAt: runs[0]!.runAt });
    const calendar = await me.apply({ type: "readCalendarRuns", from: 0, to: Date.now() + 1 });
    expect(calendar).toEqual({ runs, partial: false, ids: [id] });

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

  it("#6346: says the list couldn't be read when only the look at a running routine fails, until the next read, and nothing once the connection changed", async () => {
    const { address } = await engine([[{ type: "pause", ms: 1 }]], {
      agent: { clock: { sleep: () => new Promise(() => {}) } },
    });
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
    const running = () => listed(me)[0]?.lastTurn === "running";
    await until(me.client, running);
    const reload = () => me.apply({ type: "refreshRoutines" });
    const read = me.client.read.bind(me.client);
    const kinds: string[] = [];
    let look: (() => Promise<never>) | null = null;
    vi.spyOn(me.client, "read").mockImplementation((kind, payload) => {
      kinds.push(kind);
      return kind === "checkin.get" && look ? look() : read(kind, payload);
    });
    // Once a read of its own is all that goes on, the list reads the same from then on: only the
    // running routine is looked at again.
    await vi.waitFor(async () => {
      kinds.length = 0;
      await reload();
      expect(kinds).toEqual(["checkins.list", "checkin.get", "checkin.runs"]);
    });
    kinds.length = 0;
    look = () => Promise.reject(new Error("The connection failed."));
    await reload();
    expect(kinds).toEqual(["checkins.list", "checkin.get"]);
    expect(me.client.state.routines).toMatchObject({
      ...{ status: "error", error: "The connection failed." },
      routines: [{ id, lastTurn: "running" }],
    });
    look = null;
    await reload();
    expect(me.client.state.routines).toMatchObject({ status: "loaded", error: null });
    expect(running()).toBe(true);

    // One that fails only once the app is connected anew says nothing of the new connection.
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<never>();
    look = () => {
      asked.resolve();
      return answer.promise;
    };
    const late = reload();
    await asked.promise;
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status !== "connected");
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    const said: unknown[] = [];
    me.client.store.subscribe(() => said.push(me.client.state.routines.error));
    look = null;
    answer.reject(new Error("The connection failed."));
    await late;
    await until(
      me.client,
      ({ routines }) => routines.listedOn === me.client.state.connection.hello,
    );
    expect(said.filter(Boolean)).toEqual([]);
    expect(running()).toBe(true);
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

  for (const [client, reuseKey] of [
    ["a client sending reuseKey", true],
    ["a client omitting reuseKey", undefined],
  ] as const)
    it(`#7172: the bridge checks the right receipt after two presses and a rename for ${client}`, async () => {
      const { address } = await engine([]);
      const me = await peer(address);
      const input = { ...routine(await bot(me)), schedule: { ...HOURLY, anchorMs: Date.now() } };
      const key = randomUUID();
      const form = { key, input, stamp: stamp(me.client), ...(reuseKey && { reuseKey }) };
      const create = parseBridgeCommand({ type: "createRoutine", ...form });
      const check = parseBridgeCommand({ type: "checkRoutineCreate", ...form });
      if (create.type !== "createRoutine" || check.type !== "checkRoutineCreate")
        throw new Error("Unexpected routine command");
      expect(create.reuseKey).toBe(reuseKey);
      expect(check.reuseKey).toBe(reuseKey);
      const first = await me.apply(create);
      const second = await me.apply(create);
      if (first.status !== "saved" || second.status !== "saved") throw new Error("Not saved");
      const id = second.routine.id;
      const ids = writes(me).map((frame) => frame.id);
      if (reuseKey) {
        expect(ids).toEqual([key, key]);
        expect(id).toBe(first.routine.id);
      } else {
        expect(ids).not.toContain(key);
        expect(new Set(ids).size).toBe(2);
        expect(id).not.toBe(first.routine.id);
      }
      expect(await me.apply(check)).toMatchObject({ status: "matches", routine: { id } });
      await me.client.command("checkin.update", { checkInId: id, name: "Renamed" });
      expect(await me.apply(check)).toMatchObject({
        status: "changed",
        routine: { id, name: "Renamed" },
      });
    });

  it("#7172: a lost create finds only its own routine after another device renames it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    const second = await bot(me, "Other");
    await until(me.client, (state) => state.routines.status === "loaded");
    const input = routine(botId);
    const key = randomUUID();
    me.cut.after = (frame) => frame.kind === "checkin.get";
    const creating = me.apply({
      type: "createRoutine",
      input,
      key,
      reuseKey: true,
      stamp: stamp(me.client),
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.client.disconnect();
    expect(await creating).toMatchObject({ status: "unknown" });
    await until(other.client, (state) => state.routines.routines.length === 1);
    const id = listed(other)[0]!.id;
    await other.client.command("checkin.update", { checkInId: id, name: "Renamed" });
    await other.apply({
      type: "createRoutine",
      input: routine(second),
      key: randomUUID(),
      stamp: stamp(other.client),
    });

    await me.client.connect({ url: address });
    await connected(me.client);
    const check = { type: "checkRoutineCreate" as const, input, key, stamp: stamp(me.client) };
    expect(await me.apply({ ...check, reuseKey: true })).toMatchObject({
      status: "changed",
      routine: { id, botId, name: "Renamed" },
    });
    expect(
      await me.apply({ type: "readRoutineCreate", commandId: key, stamp: stamp(me.client) }),
    ).toBe(id);
    expect(writes(me)).toHaveLength(1);
  });

  it("#7172: reconnecting after a lost create answer sends nothing again by itself", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const key = randomUUID();
    me.cut.after = (frame) => frame.kind === "checkin.create";
    const saving = me.apply({
      type: "createRoutine",
      input: routine(botId),
      reuseKey: true,
      key,
      stamp: stamp(me.client),
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    expect(await saving).toMatchObject({ status: "unknown" });
    expect(writes(me).map((frame) => frame.id)).toEqual([key]);
  });

  it("#7172: a late create and a second press make one routine and keep a later edit", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const key = randomUUID();
    const input = { ...routine(botId), schedule: { ...HOURLY, anchorMs: Date.now() } };
    const create = () =>
      me.apply({ type: "createRoutine", input, key, reuseKey: true, stamp: stamp(me.client) });
    const first = await create();
    if (first.status !== "saved") throw new Error("not saved");
    const id = first.routine.id;
    await me.client.command("checkin.update", { checkInId: id, name: "Renamed" });
    expect(await create()).toMatchObject({ status: "saved", routine: { id, name: "Renamed" } });
    expect(listed(me)).toHaveLength(1);
    const sent = writes(me).filter((frame) => frame.kind === "checkin.create");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("#7172: no receipt never matches identical fields and only a stable key can be retried", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const input = routine(botId);
    const stampHere = stamp(me.client);
    await me.apply({ type: "createRoutine", input, key: randomUUID(), stamp: stampHere });
    const check = {
      type: "checkRoutineCreate" as const,
      input,
      key: randomUUID(),
      stamp: stampHere,
    };
    expect(await me.apply({ ...check, reuseKey: true })).toEqual({ status: "missing" });
    await expect(me.apply(check)).rejects.toThrow(/couldn’t confirm this save/);
    const old = await peer(address, {
      reshape(frame) {
        if (frame.t === "welcome") delete frame.routineGuards;
      },
    });
    await connected(old.client);
    await expect(old.apply({ ...check, reuseKey: true, stamp: stamp(old.client) })).rejects.toThrow(
      /couldn’t confirm this save/,
    );
    expect(writes(old)).toEqual([]);
  });

  it("#6571: a routine is saved with the files confirmed for it, and a lost answer is settled by those alone", async () => {
    const { address } = await engine([]);
    const store = new HostStore();
    const me = await peer(address, { policy: { attachments: store } });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Stock" });
    const hold = (text: string) =>
      store.add({ fileName: "Delivery.xlsx", mimeType: "text/plain" }, text.length, () =>
        Buffer.from(text).toString("base64"),
      ).id;
    const room = store.available();
    const add = (text: string) =>
      me.apply({
        type: "addRoutineFile",
        ...{ key, attachmentId: hold(text), stamp: stamp(me.client) },
      });
    const first = await add("first");
    const second = await add("other");
    expect(first).toMatchObject({ name: "Delivery.xlsx", size: 5 });
    expect(store.available()).toBe(room);

    // The write goes; the connection drops as it is read back.
    const input = { ...routine(botId), files: [first] };
    me.cut.after = (frame) => frame.kind === "checkin.get";
    const saving = me.apply({
      type: "createRoutine",
      ...{ input, key: "draft-files", stamp: stamp(me.client) },
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.client.disconnect();
    expect(await saving).toMatchObject({ status: "unknown" });
    me.cut.after = null;
    await me.client.connect({ url: address });
    await connected(me.client);
    const check = (files: RoutineFile[]) =>
      me.apply({
        type: "checkRoutineCreate",
        ...{ input: { ...input, files }, key: "draft-files", stamp: stamp(me.client) },
      });
    // Its namesake of the same size is not what was saved.
    expect(await check([second])).toMatchObject({ status: "changed" });
    const found = await check([first]);
    if (found.status !== "matches") throw new Error("not found");
    const made = found.routine;
    expect(made.files).toMatchObject([{ from: first.id, name: "Delivery.xlsx" }]);

    const save = async (current: Routine, edit: Partial<RoutineFields>) => {
      const original = fieldsOf(current);
      const { files: _, ...said } = original;
      const saved = await me.apply({
        type: "updateRoutine",
        ...{ id: made.id, original, edit: { ...said, ...edit }, stamp: stamp(me.client) },
        expected: { ...original, updatedAt: null },
      });
      if (saved.status !== "saved") throw new Error(saved.status);
      return saved.routine;
    };
    // An editor that says nothing of the files leaves them; another choice replaces them.
    const named = await save(made, { name: "Stock" });
    expect(named.files).toEqual(made.files);
    const swapped = await save(named, { files: [second] });
    expect(swapped.files).toMatchObject([{ from: second.id }]);
    expect(await save(swapped, { files: [] })).not.toHaveProperty("files");
  });

  it("#6698: a routine's files are read one routine at a time, by id, also after a restart", async () => {
    const first = await engine([]);
    const store = new HostStore();
    const me = await peer(first.address, { policy: { attachments: store } });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Stock" });
    const add = (text: string) =>
      me.apply({
        type: "addRoutineFile",
        ...{ key, stamp: stamp(me.client) },
        attachmentId: store.add({ fileName: PLAN, mimeType: "text/plain" }, text.length, () =>
          Buffer.from(text).toString("base64"),
        ).id,
      });
    const files = [await add("first"), await add("other")];
    const create = (input: NewRoutine, draft: string) =>
      me.apply({ type: "createRoutine", input, key: draft, stamp: stamp(me.client) });
    const made = await create({ ...routine(botId), files }, "draft-two");
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;

    // The state, which every window's snapshot carries, has their ids and no name.
    expect(listed(me)[0]?.fileIds).toHaveLength(2);
    expect(listed(me)[0]).not.toHaveProperty("files");
    const shared = JSON.stringify(me.client.state);
    for (const said of [PLAN, ...files.map((file) => file.id)]) expect(shared).not.toContain(said);
    const read = (from: Peer) => from.apply({ type: "readRoutine", id, stamp: stamp(from.client) });
    const rows = (await read(me))?.files ?? [];
    expect(rows).toMatchObject(files.map((file) => ({ from: file.id, name: PLAN, size: 5 })));
    expect(new Set(rows.map((file) => file.id)).size).toBe(2);
    expect(listed(me)).toMatchObject([{ id, fileIds: rows.map((file) => file.id) }]);
    const bots = await me.apply({ type: "readBotRoutines", botId });
    expect(JSON.stringify(bots)).not.toContain(PLAN);

    // One of the two is taken out, by its id: opening it again shows what it has now.
    const { files: _, ...said } = fieldsOf(made.routine);
    const saved = await me.apply({
      type: "updateRoutine",
      ...{ id, original: { ...said, files: rows }, edit: { ...said, files: [rows[1]!] } },
      ...{ expected: { ...said, files: rows, updatedAt: null }, stamp: stamp(me.client) },
    });
    expect(saved.status).toBe("saved");
    expect((await read(me))?.files).toEqual([rows[1]]);
    expect(listed(me)).toMatchObject([{ id, fileIds: [rows[1]!.id] }]);

    // Another start of the same engine names the same file.
    await first.close();
    const again = await engine([], { home: first.home });
    const after = await peer(again.address);
    await until(after.client, (state) => state.routines.status === "loaded");
    expect(listed(after)).toMatchObject([{ id, fileIds: [rows[1]!.id] }]);
    expect((await read(after))?.files).toEqual([rows[1]]);
  });

  it("#6698: a routine that couldn't be read is said so as a read, never as a change to check", async () => {
    const reading = () => {
      const requests = createRequests("app");
      const read = vi.fn((kind: string, payload: Record<string, unknown>) =>
        requests.add("read", kind, payload, () => true),
      );
      const client = { read } as unknown as EngineClient;
      const command = { type: "readRoutine", id: "stock" } as const;
      const said = ROUTINE_COMMANDS.readRoutine(command, { client } as never).then(
        () => null,
        (error: Error) => error.message,
      );
      return { requests, read, said };
    };
    // Its connection ends before the routine comes, or before its last run does.
    const first = reading();
    first.requests.fail();
    expect(await first.said).toBe(ENGINE_AWAY);
    const second = reading();
    const value = { id: "stock", lastStatus: "sent" };
    second.requests.settle({ t: "answer", id: "app:1", ok: true, value } as never);
    await vi.waitFor(() => expect(second.read).toHaveBeenCalledTimes(2));
    second.requests.fail();
    expect(await second.said).toBe(ENGINE_AWAY);
    // The engine's own fault keeps its words.
    const third = reading();
    third.requests.settle({ t: "answer", id: "app:1", ok: false, reason: "failed" } as never);
    expect(await third.said).toBe("Clawtrate couldn't do this. Try again.");
  });

  it("#9080: a routine's runs, History, one bot's routines and a held one's team that couldn't be read never ask to check for a change", async () => {
    const { address } = await engine([]);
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
    // Its connection ends twice before the answer comes: a read is asked again once.
    const lost = async (command: BridgeCommand, asks: (frame: Asked) => boolean) => {
      const cut = () => {
        me.cut.after = (frame) => frame.t === "read" && asks(frame as Asked);
      };
      const dialAgain = async () => {
        const at = await until(me.client, ({ connection }) => connection.retryAt);
        me.clock.advance(at - me.clock.now());
      };
      cut();
      const said = me.apply(command).then(
        () => "It was read.",
        (error: Error) => error.message,
      );
      await until(me.client, (state) => state.connection.status !== "connected");
      cut();
      await dialAgain();
      const words = await said;
      await dialAgain();
      await connected(me.client);
      return words;
    };
    const said = {
      runs: await lost(
        { type: "readRoutineRuns", id, offset: 0 },
        ({ kind, payload }) => kind === "checkin.runs" && payload.limit === MAX_ROUTINE_RUNS,
      ),
      history: await lost(
        { type: "readRoutineHistory", botId: null, offset: 0 },
        ({ kind }) => kind === "checkins.runs",
      ),
      bot: await lost(
        { type: "readBotRoutines", botId },
        ({ kind, payload }) => kind === "checkins.list" && payload.botId === botId,
      ),
      team: await lost(
        { type: "readRoutineTeam", id },
        ({ kind }) => kind === "checkin.teamRecovery",
      ),
    };
    const away = ENGINE_AWAY;
    expect(said).toEqual({ runs: away, history: away, bot: away, team: away });
  });

  it("#9080: the list of routines cut off for good never asks to check for a change", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await until(me.client, (state) => state.routines.status === "loaded");
    me.hold.when = (frame) => frame.t === "answer";
    const held = new Promise<void>((resolve) => (me.hold.onHeld = resolve));
    const reading = me.apply({ type: "refreshRoutines" });
    await held;
    me.client.stop();
    await reading;
    expect(me.client.state.routines).toMatchObject({ status: "error", error: ENGINE_AWAY });
  });

  it("#6698: an app that read only the ids of a routine's files never drops or doubts them", async () => {
    const { address } = await engine([]);
    const store = new HostStore();
    const me = await peer(address, { policy: { attachments: store } });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Stock" });
    const file = await me.apply({
      type: "addRoutineFile",
      ...{ key, stamp: stamp(me.client) },
      attachmentId: store.add({ fileName: PLAN, mimeType: "text/plain" }, 5, () =>
        Buffer.from("first").toString("base64"),
      ).id,
    });
    const send = (input: NewRoutine) =>
      me.apply({ type: "createRoutine", input, key: randomUUID(), stamp: stamp(me.client) });
    const made = await send({ ...routine(botId), files: [file] });
    if (made.status !== "saved") throw new Error("not saved");
    // As an editor that opens from the list and shows no files saves it.
    const original = fieldsOf(listed(me)[0]!);
    const edit = { ...original, name: "Stock" };
    const expected = { ...original, updatedAt: null };
    const about = { id: made.routine.id, original, edit, expected, stamp: stamp(me.client) };
    const saved = await me.apply({ type: "updateRoutine", ...about });
    if (saved.status !== "saved") throw new Error(saved.status);
    expect(saved.routine).toMatchObject({ name: "Stock", files: made.routine.files });
    // Its answer lost, the same save is found as it was sent.
    expect(await me.apply({ type: "checkRoutineUpdate", ...about })).toMatchObject({
      status: "matches",
    });
  });

  it("#6698: an app that doesn't read a routine's files as it opens has them in its list, and no ids beside them", async () => {
    const { address } = await engine([]);
    const store = new HostStore();
    const me = await peer(address, { policy: { attachments: store }, readsRoutineFiles: false });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Stock" });
    const file = await me.apply({
      type: "addRoutineFile",
      ...{ key, stamp: stamp(me.client) },
      attachmentId: store.add({ fileName: PLAN, mimeType: "text/plain" }, 5, () =>
        Buffer.from("first").toString("base64"),
      ).id,
    });
    const send = { key: randomUUID(), stamp: stamp(me.client) };
    const input = { ...routine(botId), files: [file] };
    const made = await me.apply({ type: "createRoutine", input, ...send });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const files = [expect.objectContaining({ from: file.id, name: PLAN, size: 5 })];
    const read = await me.apply({ type: "readRoutine", id, stamp: stamp(me.client) });
    const { routines } = await me.apply({ type: "readBotRoutines", botId });
    // An editor that takes `files` out of any of these is left with nothing of them.
    for (const each of [listed(me)[0], made.routine, read, routines[0]]) {
      expect(each).toMatchObject({ id, files });
      expect(each).not.toHaveProperty("fileIds");
      expect(each).not.toHaveProperty("lostFiles");
    }
    // A deleted one is made again from what the list had.
    const { change: _, ...fields } = fieldsOf(listed(me)[0]!);
    expect(fields).toMatchObject({ files });
    const listedNow = { listedOn: listedOn(me), stamp: stamp(me.client) };
    await me.apply({ type: "removeRoutine", id, ...listedNow });
    const again = { input: { ...fields, botId }, key: randomUUID(), stamp: stamp(me.client) };
    expect(await me.apply({ type: "createRoutine", ...again })).toMatchObject({
      ...{
        status: "saved",
        routine: { files: [{ from: made.routine.files![0]!.id, name: PLAN }] },
      },
    });
  });

  async function deletedWithFiles() {
    const { address } = await engine([]);
    const store = new HostStore();
    const me = await peer(address, { policy: { attachments: store } });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Stock" });
    const add = (text: string) =>
      me.apply({
        type: "addRoutineFile",
        ...{ key, stamp: stamp(me.client) },
        attachmentId: store.add({ fileName: PLAN, mimeType: "text/plain" }, text.length, () =>
          Buffer.from(text).toString("base64"),
        ).id,
      });
    const files = [await add("first"), await add("other")];
    const create = (input: NewRoutine, draft: string) =>
      me.apply({ type: "createRoutine", input, key: draft, stamp: stamp(me.client) });
    const made = await create({ ...routine(botId), files }, "draft-first");
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    // What an editor that read no files opened with, before the routine was deleted elsewhere.
    const { fileIds } = listed(me)[0]!;
    const { change: _, ...fields } = fieldsOf(listed(me)[0]!);
    expect(fileIds).toHaveLength(2);
    expect(fields).toMatchObject({ fileIds });
    expect(fields).not.toHaveProperty("files");
    const listedNow = { listedOn: listedOn(me), stamp: stamp(me.client) };
    await me.apply({ type: "removeRoutine", id, ...listedNow });
    expect(listed(me)).toEqual([]);
    return { me, id, create, fields, botId, fileIds };
  }

  it("#6698: an editor that shows no files saves a deleted routine as a new one with its files, by their ids", async () => {
    const { me, id, create, fields, botId, fileIds } = await deletedWithFiles();
    const input = { ...fields, botId };
    const again = await create(input, "draft-again");
    if (again.status !== "saved") throw new Error(again.status);
    expect(again.routine.id).not.toBe(id);
    expect(again.routine.files).toMatchObject(
      fileIds!.map((from) => ({ from, name: PLAN, size: 5 })),
    );
    // Its answer lost, that save is found, though its copies have ids of their own.
    const check = (asked: NewRoutine) =>
      me.apply({
        type: "checkRoutineCreate",
        ...{ input: asked, key: "draft-again", stamp: stamp(me.client) },
      });
    expect(await check(input)).toMatchObject({
      ...{ status: "matches", routine: { id: again.routine.id } },
    });
    // The receipt identifies the replacement even when the two same-name files are in another order.
    const other = { ...input, fileIds: fileIds!.toReversed() };
    expect(await check(other)).toMatchObject({
      status: "changed",
      routine: { id: again.routine.id, files: again.routine.files },
    });
    // An edit of the deleted original still finds it missing, even with an identical copy.
    expect(
      await me.apply({
        type: "checkRoutineUpdate",
        id,
        original: fields,
        edit: { ...fields, name: "Stock" },
        expected: fields,
        stamp: stamp(me.client),
      }),
    ).toEqual({ status: "missing" });

    // One the engine no longer has is refused, and nothing is made without it.
    const gone = await create({ ...input, fileIds: [fileIds![0]!, randomUUID()] }, "draft-gone");
    expect(gone).toMatchObject({ status: "refused" });
    expect(listed(me)).toHaveLength(1);
  });

  it("#6698 #7172: retrying a deleted routine's replacement keeps one copy and a later change to its files", async () => {
    const { me, fields, botId, fileIds } = await deletedWithFiles();
    const form = {
      input: { ...fields, botId },
      key: randomUUID(),
      reuseKey: true as const,
      stamp: stamp(me.client),
    };
    const check = () => me.apply({ type: "checkRoutineCreate", ...form });
    const create = () => me.apply({ type: "createRoutine", ...form });
    // Check now ran before the first save reached the engine.
    expect(await check()).toEqual({ status: "missing" });
    const first = await create();
    if (first.status !== "saved") throw new Error(first.status);
    const { id, files = [] } = first.routine;
    expect(files.map((file) => file.from)).toEqual(fileIds);
    // Another editor reverses the two same-name files before Save again arrives.
    const reversed = files.toReversed();
    await me.client.command("checkin.update", {
      checkInId: id,
      files: reversed.map((file) => file.id),
    });
    expect(await create()).toMatchObject({ status: "saved", routine: { id, files: reversed } });
    expect(listed(me).map((each) => each.id)).toEqual([id]);
    expect(await check()).toMatchObject({ status: "changed", routine: { id, files: reversed } });
  });

  it("#6571: an engine that keeps no files is sent none, and no routine is made without them", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      reshape: (frame) => {
        if (frame.t === "welcome") delete frame.routineFiles;
      },
    });
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    expect(me.client.state.connection.routineFiles).toBe(false);
    const file: RoutineFile = { id: "f-1", name: "Delivery.xlsx", type: "", size: 5 };
    const create = (files?: RoutineFile[]) =>
      me.apply({
        type: "createRoutine",
        ...{ input: { ...routine(botId), ...(files && { files }) }, key: "draft-old" },
        stamp: stamp(me.client),
      });
    const before = writes(me).length;
    expect(await create([file])).toEqual({ status: "not-sent", reason: "changed" });
    expect(writes(me)).toHaveLength(before);
    const made = await create();
    if (made.status !== "saved") throw new Error("not saved");
    const original = fieldsOf(made.routine);
    expect(
      await me.apply({
        type: "updateRoutine",
        ...{ id: made.routine.id, original, edit: { ...original, files: [file] } },
        ...{ expected: { ...original, updatedAt: null }, stamp: stamp(me.client) },
      }),
    ).toEqual({ status: "not-sent", reason: "changed" });
    expect(canRepeat({ frame: { kind: "checkin.create", payload: { files: ["f-1"] } } }, {})).toBe(
      false,
    );
  });

  it("#5913: the earlier run of a shared routine opens above a heavy run", async () => {
    const { address, clock } = await engine([
      [{ type: "say", pieces: ["First reply."] }],
      [
        {
          type: "work",
          id: "check",
          kind: "command",
          title: "check",
          detail: "x".repeat(512 * 1024),
          status: "completed",
        },
        { type: "say", pieces: ["Second reply."] },
      ],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: { ...routine(botId), target: "other" },
      key: "shared",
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
    const { runId, runAt, sessionKey } = await run();
    clock.advance(1000);
    expect((await run()).sessionKey).toBe(sessionKey);
    const reader = await peer(address);
    await connected(reader.client);
    const result = await reader.apply({
      type: "readRunConversation",
      id,
      runId,
      runAt,
      sessionKey,
    });
    expect(result).toMatchObject({
      status: "kept",
      items: [{ blocks: [{ text: "First reply." }] }],
    });
    expect(result).not.toHaveProperty("readThrough");
    expect(reader.client.state.transcripts[sessionKey!]).toBeUndefined();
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
    const sent = async () => {
      const reply = await me.apply(read);
      if (reply.status !== "kept") throw new Error("not kept");
      return reply.items.flatMap((item) => [
        ...(item.files ?? []).map((file) => file.name),
        ...(item.pictures ?? []).map((picture) => picture.alt),
      ]);
    };
    // The queued message stands where it began (#6307), so what is above it came from this run.
    withoutFileTurns(me, key);
    expect(await sent()).toEqual(["AGENTS.md", "garden.png"]);
    // From an engine before that, it stands where it was written, above the files: either could be.
    vi.restoreAllMocks();
    withoutFileTurns(me, key, { More: 2 });
    expect(await sent()).toEqual([]);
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

  it("#6705: History, Calendar and one routine keep a manual skip apart from a scheduled run at the same instant, also after restart", async () => {
    const finish = Promise.withResolvers<void>();
    const first = await engine(
      [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Scheduled report."] },
        ],
        [{ type: "end", outcome: "failed", failure: { kind: "other", message: "No water." } }],
        [{ type: "say", pieces: ["Recovered."] }],
      ],
      { agent: { clock: { sleep: () => finish.promise } } },
    );
    const me = await peer(first.address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: { ...routine(botId), target: "other" },
      key: "beds",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id, nextRunAt } = made.routine;
    const target = () => ({ id, listedOn: listedOn(me), stamp: stamp(me.client) });
    const now = () => me.apply({ type: "runRoutineNow", ...target() });
    const runs = async (who: Peer) =>
      (await who.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
    const { clock } = first;
    clock.advance(nextRunAt! - clock.now());
    await until(me.client, () => listed(me)[0]?.lastTurn === "running");
    const [scheduled] = await runs(me);
    const key = scheduled!.sessionKey!;
    await me.apply({ type: "openSession", key });
    try {
      expect((await now()).status).toBe("already-running");
    } finally {
      finish.resolve();
    }
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    const both = await runs(me);
    expect(both).toHaveLength(2);
    expect(both.map((run) => run.runAt)).toEqual([nextRunAt, nextRunAt]);
    expect(both.find((run) => run.runId === scheduled!.runId)).toMatchObject({
      manual: false,
      turn: "done",
    });
    expect(both.find((run) => run.skip === "busy")).toMatchObject({ manual: true });

    expect(
      (await me.apply({ type: "setRoutineEnabled", enabled: false, ...target() })).status,
    ).toBe("saved");
    clock.advance(1000);
    expect((await now()).status).toBe("started");
    await until(me.client, () => listed(me)[0]?.lastStatus === "error");
    clock.advance(1000);
    expect((await now()).status).toBe("started");
    await until(me.client, () => listed(me)[0]?.lastTurn === "done");
    const check = async (who: Peer) => {
      expect(listed(who)[0]).toMatchObject({ enabled: false, nextRunAt: null });
      const each = await runs(who);
      expect(each).toHaveLength(4);
      expect(each[0]).toMatchObject({ manual: true, turn: "done", summary: "Recovered." });
      expect(each[1]).toMatchObject({ manual: true, status: "error" });
      const history = await who.apply({ type: "readRoutineHistory", botId, offset: 0 });
      const calendar = await who.apply({ type: "readCalendarRuns", from: 0, to: clock.now() + 1 });
      const sources = (rows: typeof each) =>
        rows.map(({ runId, manual, runAt, status, skip, turn, summary }) => ({
          runId,
          manual,
          runAt,
          status,
          skip,
          turn,
          summary,
        }));
      expect(sources(history.runs)).toEqual(sources(each));
      expect(sources(calendar.runs)).toEqual(sources(each));
      return sources(each);
    };
    const before = await check(me);
    me.client.disconnect();
    await first.close();
    const again = await engine([], { home: first.home });
    const reopened = await peer(again.address);
    await until(reopened.client, () => listed(reopened)[0]?.id === id);
    expect(await check(reopened)).toEqual(before);
    const resumed = await reopened.apply({
      type: "setRoutineEnabled",
      id,
      listedOn: listedOn(reopened),
      stamp: stamp(reopened.client),
      enabled: true,
    });
    expect(resumed.status).toBe("saved");
    expect(listed(reopened)[0]?.nextRunAt).toBeGreaterThan(again.clock.now());
    expect(await runs(reopened)).toHaveLength(4);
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

describe("#6427: a routine another app changed", () => {
  /** Two apps on one engine, each listing the routine one of them made. */
  async function twoApps(options: Parameters<typeof peer>[1] = {}) {
    const { address } = await engine([]);
    const me = await peer(address, options);
    const other = await peer(address, options);
    const botId = await bot(me);
    const made = await me.apply({
      type: "createRoutine",
      input: routine(botId),
      key: "draft-6427",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const shown = (app: Peer) =>
      until(app.client, (state) => state.routines.routines.find((each) => each.id === id));
    return { me, other, id, shown };
  }
  /** A Save from an editor opened on `shown`, with what the person changed. */
  const save = (app: Peer, shown: Routine, edit: Partial<RoutineFields>) => {
    const original = fieldsOf(shown);
    return app.apply({
      type: "updateRoutine",
      id: shown.id,
      original,
      edit: { ...original, ...edit },
      expected: { ...original, updatedAt: shown.updatedAt },
      stamp: stamp(app.client),
    });
  };
  const remove = (app: Peer, shown: Routine) =>
    app.apply({
      type: "removeRoutine",
      id: shown.id,
      ...deleteGuard(app.client.state.connection, shown),
      listedOn: listedOn(app),
      stamp: stamp(app.client),
    });
  const sentOf = (app: Peer, kind: string) => writes(app).filter((frame) => frame.kind === kind);
  /** Each routine read this app sent and was answered, held until `release`. */
  function holdReads(app: Peer) {
    app.hold.when = (frame) =>
      frame.t === "answer" &&
      app.sockets.some(({ sent }) =>
        sent.some(
          (each) => each.t === "read" && each.kind === "checkin.get" && each.id === frame.id,
        ),
      );
    return () => {
      app.hold.when = null;
      for (const { deliver } of app.hold.frames.splice(0)) deliver();
    };
  }

  it.each([false, true])(
    "#6513: Skip reports a conflict when another app undoes it before read-back (skip again %s)",
    async (again) => {
      const { me, other, id, shown } = await twoApps();
      const { nextRunAt, change } = await shown(me);
      const slot = nextRunAt!;
      const send = me.client.command.bind(me.client);
      let latest: string | undefined;
      vi.spyOn(me.client, "command").mockImplementation(async (...args) => {
        const receipt = await send(...args);
        if (args[0] === "checkin.skip") {
          const replace = async (skip: boolean, ifChange: string) =>
            (await other.client.command("checkin.skip", { checkInId: id, slot, skip, ifChange }))
              .made[0]!;
          latest = await replace(false, receipt.made[0]!);
          if (again) latest = await replace(true, latest);
        }
        return receipt;
      });
      const result = await me.apply({
        type: "setRoutineSkip",
        id,
        slot,
        skip: true,
        ifChange: change ?? null,
        listedOn: listedOn(me),
        stamp: stamp(me.client),
      });
      expect(latest).toBeDefined();
      expect(result).toMatchObject({ status: "conflict", current: { change: latest } });
    },
  );

  it("#6427: two apps saving at once: one saves, the other is asked, and no write goes without its guard", async () => {
    const { me, other, id, shown } = await twoApps();
    const [mine, theirs] = [await shown(me), await shown(other)];
    await Promise.all([me, other].map((app) => app.apply({ type: "refreshRoutines" })));
    const releaseMine = holdReads(me);
    const releaseTheirs = holdReads(other);
    const saving = save(me, mine, { name: "Evening check" });
    const asked = save(other, theirs, { text: "Water the beds." });
    // Both last reads are answered before either write goes.
    await expect.poll(() => me.hold.frames.length > 0 && other.hold.frames.length > 0).toBe(true);
    releaseMine();
    expect(await saving).toMatchObject({ status: "saved", routine: { name: "Evening check" } });
    releaseTheirs();
    expect(await asked).toMatchObject({
      status: "conflict",
      current: { name: "Evening check", text: "Look at the garden beds." },
    });
    expect(await me.apply({ type: "readRoutine", id })).toMatchObject({
      name: "Evening check",
      text: "Look at the garden beds.",
    });
    const updates = [...sentOf(me, "checkin.update"), ...sentOf(other, "checkin.update")];
    expect(updates).toHaveLength(2);
    for (const frame of updates)
      expect((frame.payload as { ifChange?: string }).ifChange).toBe(mine.change);
    // Save mine anyway: held to the version it was shown, with only what the person changed.
    const now = (await asked) as { current: Routine };
    const again = await other.apply({
      type: "updateRoutine",
      id,
      original: fieldsOf(theirs),
      edit: { ...fieldsOf(theirs), text: "Water the beds." },
      expected: { ...fieldsOf(now.current), updatedAt: null },
      stamp: stamp(other.client),
    });
    expect(again).toMatchObject({
      status: "saved",
      routine: { name: "Evening check", text: "Water the beds." },
    });
  });

  it("#6427: a delete held to the row the app showed keeps a routine another app changed, and asks about it as it is", async () => {
    const { me, other, id, shown } = await twoApps();
    const theirs = await shown(other);
    expect(await save(me, await shown(me), { name: "Evening check" })).toMatchObject({
      status: "saved",
    });
    const asked = await remove(other, theirs);
    expect(asked).toMatchObject({ status: "conflict", current: { name: "Evening check" } });
    expect(await other.apply({ type: "readRoutine", id })).toMatchObject({ name: "Evening check" });
    expect(listed(other).find((each) => each.id === id)).toMatchObject({ name: "Evening check" });
    // Only a new press, on the version it asked about, deletes it.
    const now = (asked as { current: Routine }).current;
    expect(await remove(other, now)).toMatchObject({ status: "removed", restorable: true });
    expect(await other.apply({ type: "readRoutine", id })).toBeNull();
    const removes = sentOf(other, "checkin.remove").map(
      (frame) => (frame.payload as { ifChange?: string }).ifChange,
    );
    expect(removes).toEqual([theirs.change, now.change]);
  });

  it("#6427: a field changed away and back still counts as a change, for a save and for a delete", async () => {
    const { me, other, id, shown } = await twoApps();
    const theirs = await shown(other);
    const away = await save(me, await shown(me), { name: "Evening check" });
    if (away.status !== "saved") throw new Error("not saved");
    expect(await save(me, away.routine, { name: "Morning check" })).toMatchObject({
      status: "saved",
      routine: { name: "Morning check" },
    });
    expect(await save(other, theirs, { text: "Water the beds." })).toMatchObject({
      status: "conflict",
      current: { name: "Morning check", text: "Look at the garden beds." },
    });
    expect(await remove(other, theirs)).toMatchObject({ status: "conflict" });
    expect(await me.apply({ type: "readRoutine", id })).toMatchObject({
      text: "Look at the garden beds.",
    });
  });

  it("#6427: a delete question opened before a rename asks again with the new name, and a deleted one isn't said deleted by this app", async () => {
    const { me, other, id, shown } = await twoApps();
    // The question opens on the row as the app showed it.
    const opened = await shown(other);
    expect(await save(me, await shown(me), { name: "Evening check" })).toMatchObject({
      status: "saved",
    });
    const asked = await remove(other, opened);
    expect(asked).toMatchObject({ status: "conflict", current: { id, name: "Evening check" } });
    // Deleted by the other app meanwhile: refused as any delete of a routine that is gone.
    const now = (asked as { current: Routine }).current;
    expect(await remove(me, now)).toMatchObject({ status: "removed" });
    expect(await remove(other, now)).toEqual({
      status: "refused",
      error: "That routine does not exist.",
    });
  });

  it.each(["before its write", "as it is read back"])(
    "#6427: a save whose connection comes back without guards %s is saved, and asks about no change",
    async (when) => {
      let older = false;
      const { me, shown } = await twoApps({
        reshape(frame) {
          if (!older) return;
          if (frame.t === "welcome") delete frame.routineGuards;
          if (frame.t === "answer") delete (frame.value as { changeId?: string } | null)?.changeId;
        },
      });
      const mine = await shown(me);
      await me.apply({ type: "refreshRoutines" });
      const written = () => sentOf(me, "checkin.update").length > 0;
      const release = holdReads(me);
      const isRead = me.hold.when!;
      me.hold.when = (frame) => (when === "before its write" || written()) && isRead(frame);
      const saving = save(me, mine, { name: "Evening check" });
      await expect.poll(() => me.hold.frames.length).toBeGreaterThan(0);
      expect(written()).toBe(when !== "before its write");
      me.sockets.at(-1)!.socket.terminate();
      await until(me.client, (state) => state.connection.status === "reconnecting");
      older = true;
      release();
      me.clock.advance(RETRY_FIRST_MS);
      expect(await saving).toMatchObject({ status: "saved", routine: { name: "Evening check" } });
      expect(me.client.state.connection.routineGuards).toBe(false);
      expect(
        sentOf(me, "checkin.update").map((frame) => "ifChange" in (frame.payload as object)),
      ).toEqual([when !== "before its write"]);
    },
  );

  it("#6427: an engine that doesn't know guards still saves and deletes, with no guard sent", async () => {
    const { me, other, id, shown } = await twoApps({
      reshape(frame) {
        if (frame.t === "welcome") delete frame.routineGuards;
      },
    });
    expect(me.client.state.connection.routineGuards).toBe(false);
    const theirs = await shown(other);
    expect(await save(me, await shown(me), { name: "Evening check" })).toMatchObject({
      status: "saved",
    });
    // As before: only the fields are compared, so another app's save of the same fields goes.
    const now = await until(other.client, (state) =>
      state.routines.routines.find((each) => each.id === id && each.name === "Evening check"),
    );
    expect(await save(other, now, { text: "Water the beds." })).toMatchObject({
      status: "saved",
      routine: { name: "Evening check", text: "Water the beds." },
    });
    expect(await remove(other, theirs)).toMatchObject({ status: "removed" });
    expect(await me.apply({ type: "readRoutine", id })).toBeNull();
    for (const frame of [...writes(me), ...writes(other)])
      expect(frame.payload).not.toHaveProperty("ifChange");
  });
});

it("#6783: deleting a helper lists and pauses only its reports and its lead's affected reports, and Undo skips missed runs", async () => {
  const { address, clock } = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(address);
  const lead = await bot(me, "Pip");
  const helper = await bot(me, "Moss");
  const other = await bot(me, "Lark");
  const chat = async (name: string, who: string) => {
    const members = [lead, who].map((botId) => ({ botId, role: "" }));
    const { teamId } = await me.apply({
      type: "createBotTeam",
      team: { name, goal: "", example: "", leadBotId: lead, route: "open", members },
      stamp: stamp(me.client),
    });
    return async () => (await me.client.command("botTeam.chat", { teamId })).made[0]!;
  };
  const first = await chat("Review", helper);
  const second = await chat("Orders", other);
  const hour = 3_600_000;
  const due = clock.now() + hour;
  const report = async (botId: string, name: string, taskId?: string) => {
    const { made } = await me.client.command("checkin.create", {
      botId,
      name,
      text: "Check totals.",
      schedule: { kind: "every", ms: hour, anchor: due },
      ...(taskId === undefined
        ? { target: "new-task" }
        : {
            target: "one-task",
            taskId,
            purpose: "brief",
            reads: [{ kind: "tasks" }],
            deliver: { chat: true, phone: false },
          }),
    });
    return made[0]!;
  };
  const own = await report(helper, "Stock");
  const team = await report(lead, "Totals", await first());
  const off = await report(lead, "Evening", await first());
  await me.client.command("checkin.disable", { checkInId: off });
  const solo = await report(lead, "Solo");
  const separate = await report(lead, "Totals", await second());
  const facts = await me.apply({ type: "readBotDelete", botId: helper });
  expect.soft(facts.routines?.on).toMatchObject([
    { id: own, name: "Stock", nextRunAt: due },
    { id: team, name: "Totals", lead: "Pip", nextRunAt: due },
  ]);
  await me.apply({
    type: "deleteBot",
    botId: helper,
    stamp: facts.stamp,
    deleteFiles: false,
    typed: "Moss",
    reviewed: reviewOf(facts),
  });
  const get = (checkInId: string) => me.client.read("checkin.get", { checkInId });
  expect
    .soft(await get(team))
    .toMatchObject({ enabled: false, pausedReason: "team", nextRunAt: null });
  expect(await get(own)).toMatchObject({ enabled: false, pausedReason: "bot-removed" });
  const shown = () => listed(me).find((each) => each.id === team);
  await until(me.client, () => shown()?.pausedReason === "team");
  for (const id of [solo, separate])
    expect(await get(id)).toMatchObject({ enabled: true, nextRunAt: due });
  clock.advance(hour + 1);
  expect(await me.apply({ type: "restoreBot", botId: helper, stamp: facts.stamp })).toEqual({
    kind: "restored",
  });
  for (const id of [own, team]) {
    expect
      .soft(await get(id))
      .toMatchObject({ enabled: true, pausedReason: null, nextRunAt: due + hour });
    expect.soft((await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs).toEqual([]);
  }
  expect(await get(off)).toMatchObject({ enabled: false, pausedReason: "person" });
  await until(me.client, () => shown()?.enabled && shown()?.nextRunAt === due + hour);
  for (const id of [solo, separate]) {
    expect((await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs).toHaveLength(1);
  }
});
