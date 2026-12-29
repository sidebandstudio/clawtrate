// Run now of a routine that is already running (#6426), through the session as the Routines
// screens send it, against a real engine in this process with the scripted agent.
import type { NewRoutine, RoutineSchedule } from "@clawtrate/core";
import { expect, it, onTestFinished } from "vitest";
import { createEngineSession } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const HOURLY: RoutineSchedule = {
  kind: "every",
  everyMs: 3_600_000,
  expr: null,
  tz: null,
  at: null,
  name: null,
};

const listed = (me: Peer) => me.client.state.routines.routines;
const starts = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command" && frame.kind === "checkin.run");

/** A routine made on `me`, and its Run now through `session`: the phone's retries its starts. */
async function routineOf(
  me: Peer,
  session: Pick<Peer, "apply"> = me,
  plan: Pick<NewRoutine, "schedule" | "target"> = { schedule: HOURLY, target: "isolated" },
) {
  const botId = await bot(me);
  await until(me.client, (state) => state.routines.status === "loaded");
  const made = await me.apply({
    type: "createRoutine",
    input: {
      botId,
      name: "Morning check",
      text: "Look at the garden beds.",
      ...plan,
      delivery: "none",
    },
    key: "draft-1",
    stamp: stamp(me.client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id } = made.routine;
  return {
    id,
    runNow: () =>
      session.apply({
        type: "runRoutineNow",
        id,
        listedOn: me.client.state.routines.listedOn,
        stamp: stamp(me.client),
      }),
  };
}

it.each(["stopped", "finished"])(
  "#6700: Run now leaves one 8:15 report in its chat when the earlier work is %s",
  async (outcome) => {
    const shelves = Promise.withResolvers<void>();
    const writing = Promise.withResolvers<void>();
    const holds = [shelves.promise, writing.promise];
    const { address, clock, agent } = await engine(
      [
        [{ type: "say", pieces: ["First report."] }],
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Counted."] },
        ],
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Morning report."] },
        ],
      ],
      { agent: { clock: { sleep: async () => holds.shift() } } },
    );
    const due = Date.UTC(2026, 11, 14, 8, 15);
    clock.step(due - clock.now() - 10_000);
    const me = await peer(address);
    const { id, runNow } = await routineOf(me, me, {
      target: "other",
      schedule: { ...HOURLY, kind: "cron", expr: "15 8 * * *", tz: "UTC", everyMs: null },
    });
    const runs = async () => (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
    // Establish the routine's chat, then start work there just before the next planned run.
    await runNow();
    await until(me.client, () => listed(me)[0]?.lastTurn === "done");
    const key = (await runs())[0]!.sessionKey!;
    await me.apply({ type: "openSession", key });
    expect(listed(me)[0]!.nextRunAt).toBe(due);
    clock.advance(5_000);
    const { messageId } = await me.apply({
      type: "sendMessage",
      key,
      text: "Count the shelves.",
      mode: "auto",
      attachmentIds: [],
    });
    const turns = () => me.client.record(key)?.turns ?? [];
    const work = await until(me.client, () =>
      turns().find((turn) => turn.messageId === messageId && turn.status === "running"),
    );
    clock.advance(5_000);
    await until(me.client, () => listed(me)[0]?.waitsOn === "work");
    const report = (await runs())[0]!;
    const history = await me.apply({ type: "readRoutineHistory", botId: null, offset: 0 });
    const calendar = await me.apply({ type: "readCalendarRuns", from: due, to: due + 1 });
    const { title } = me.client.state.tasksByBot[history.runs[0]!.botId]![0]!;
    const waits = { waitsOn: "work", waitsIn: title, waitsDue: due };
    expect(calendar.runs).toHaveLength(1);
    for (const run of [report, history.runs[0], calendar.runs[0]])
      expect(run).toMatchObject({ runAt: due, sessionKey: key, manual: false, ...waits });
    expect(listed(me)[0]).toMatchObject({ ...waits, waitsTurn: report.turnId });
    clock.advance(1_000);
    expect(await runNow()).toEqual({ status: "already-running" });
    expect(listed(me)[0]).toMatchObject({ ...waits, sharedSessionKey: key });
    expect(agent.prompts).toHaveLength(2);

    if (outcome === "stopped") {
      await me.client.stopTurn(key, work.id);
      await until(me.client, () => turns().some((t) => t.id === work.id && t.status === "stopped"));
    }
    shelves.resolve();
    const reached = (status: string) => () =>
      turns().some((turn) => turn.id === report.turnId && turn.status === status);
    // Running as soon as it starts, and not before.
    await until(me.client, reached("running"));
    await until(me.client, () => listed(me)[0]?.waitsOn === undefined);
    expect(listed(me)[0]).toMatchObject({ lastTurn: "running" });
    expect(listed(me)[0]).not.toHaveProperty("waitsDue");
    writing.resolve();
    await until(me.client, reached("finished"));
    await until(me.client, () => listed(me)[0]?.lastTurn !== "running");
    expect(turns().find((turn) => turn.id === work.id)?.status).toBe(outcome);
    expect(agent.prompts).toHaveLength(3);
    const after = await runs();
    expect(after.map((run) => run.skip ?? run.turn)).toEqual(["busy", "done", "done"]);
    expect(after[1]).toMatchObject({ runId: report.runId, sessionKey: key, runAt: due });
    expect(after[1]).toMatchObject({ manual: false, summary: "Morning report." });
    expect(after[1]).not.toHaveProperty("waitsOn");
    expect(after[0]).toMatchObject({ manual: true });
    expect(listed(me)[0]!.nextRunAt).toBe(due + 86_400_000);
  },
);

it("#6700: a run started by hand behind other work says no time it was due, also beside the 8:15 one", async () => {
  const shelves = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  const holds = [shelves.promise, writing.promise];
  onTestFinished(() => {
    shelves.resolve();
    writing.resolve();
  });
  const { address, clock } = await engine(
    [
      [{ type: "say", pieces: ["First report."] }],
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Counted."] },
      ],
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Morning report."] },
      ],
      [{ type: "say", pieces: ["Morning report."] }],
    ],
    { agent: { clock: { sleep: async () => holds.shift() } } },
  );
  const due = Date.UTC(2026, 11, 14, 8, 15);
  clock.step(due - clock.now() - 10_000);
  const me = await peer(address);
  const { id, runNow } = await routineOf(me, me, {
    target: "other",
    schedule: { ...HOURLY, kind: "cron", expr: "15 8 * * *", tz: "UTC", everyMs: null },
  });
  const runs = async () => (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
  await runNow();
  await until(me.client, () => listed(me)[0]?.lastTurn === "done");
  const key = (await runs())[0]!.sessionKey!;
  await me.apply({ type: "openSession", key });
  await me.apply({
    type: "sendMessage",
    key,
    text: "Count the shelves.",
    mode: "auto",
    attachmentIds: [],
  });
  await until(me.client, () =>
    me.client.record(key)?.turns.some((turn) => turn.status === "running"),
  );
  clock.advance(1_000);
  expect(await runNow()).toMatchObject({ status: "started" });
  await until(me.client, () => listed(me)[0]?.waitsOn === "work");
  const byHand = (await runs())[0]!;
  const history = await me.apply({ type: "readRoutineHistory", botId: null, offset: 0 });
  const calendar = await me.apply({ type: "readCalendarRuns", from: due - 10_000, to: due + 1 });
  const onCalendar = calendar.runs.find(({ runId }) => runId === byHand.runId);
  for (const run of [byHand, history.runs[0], onCalendar]) {
    expect(run).toMatchObject({ manual: true, waitsOn: "work" });
    expect(run).not.toHaveProperty("waitsDue");
  }
  expect(listed(me)[0]).not.toHaveProperty("waitsDue");
  // The day's own run waits behind it from 8:15, and only that one was due then.
  clock.advance(10_000);
  await until(me.client, () => listed(me)[0]?.waitsDue === due);
  const [planned, before] = await runs();
  expect(planned).toMatchObject({ manual: false, waitsOn: "work", waitsDue: due });
  expect(before).toMatchObject({ runId: byHand.runId, manual: true, waitsOn: "work" });
  expect(before).not.toHaveProperty("waitsDue");

  // The older one begins. All the list says of its last run stays, but for what is still to come.
  const { lastRunAt, runsToCome } = listed(me)[0]!;
  expect(runsToCome).toBe(4);
  shelves.resolve();
  await until(me.client, () => listed(me)[0]?.runsToCome === 3);
  const still = { lastRunAt, lastTurn: "running", waitsOn: "work", waitsDue: due };
  expect(listed(me)[0]).toMatchObject(still);
  const [after, begun] = await runs();
  expect(after).toMatchObject({ runId: planned!.runId, waitsOn: "work", waitsDue: due });
  expect(begun).toMatchObject({ runId: byHand.runId, turn: "running" });
  expect(begun).not.toHaveProperty("waitsOn");
  writing.resolve();
  await until(me.client, () => listed(me)[0]?.lastTurn === "done");
  expect(listed(me)[0]).not.toHaveProperty("runsToCome");
});

it("#6700: a report still waiting when the next day's time is missed keeps its wait and its due time", async () => {
  const { address, clock } = await engine([
    [{ type: "say", pieces: ["First report."] }],
    // Unanswered overnight.
    [{ type: "ask", id: "shelf", kind: "question", prompt: "The top shelf too?" }],
    [{ type: "say", pieces: ["Morning report."] }],
  ]);
  const due = Date.UTC(2026, 11, 14, 8, 15);
  const day = 86_400_000;
  clock.step(due - clock.now() - 10_000);
  const me = await peer(address);
  const { id, runNow } = await routineOf(me, me, {
    target: "other",
    schedule: { ...HOURLY, kind: "cron", expr: "15 8 * * *", tz: "UTC", everyMs: null },
  });
  await runNow();
  await until(me.client, () => listed(me)[0]?.lastTurn === "done");
  const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
  const key = runs[0]!.sessionKey!;
  await me.apply({ type: "openSession", key });
  await me.apply({
    type: "sendMessage",
    key,
    text: "Count the shelves.",
    mode: "auto",
    attachmentIds: [],
  });
  clock.advance(10_000);
  await until(me.client, () => listed(me)[0]?.waitsOn === "answer");
  const { waitsTurn } = listed(me)[0]!;
  // The computer sleeps past the next day's time.
  clock.step(day + 3_600_000);
  clock.advance(10_000);
  await until(me.client, () => listed(me)[0]?.lastSkip === "missed");
  expect(listed(me)[0]).toMatchObject({
    ...{ lastDueAt: due + day, lastTurn: "running" },
    ...{ waitsOn: "answer", waitsDue: due, waitsTurn },
  });
});

it("#6426: Run now while a routine's run holds says it is already running, and a repeat of that press says the same", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { address, agent } = await engine(
    [
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Done."] },
      ],
    ],
    { agent: { clock: { sleep: () => held } } },
  );
  const me = await peer(address);
  const { id, runNow } = await routineOf(me);
  const next = listed(me)[0]!.nextRunAt;
  const started = await runNow();
  expect(started).toEqual({
    status: "started",
    runId: expect.any(String),
    sessionKey: expect.any(String),
  });
  await until(me.client, () => listed(me)[0]?.lastTurn === "running");
  expect(await runNow()).toEqual({ status: "already-running" });
  release();
  // The skip is its last run now: its row no longer names a turn once the held one is done.
  await until(me.client, () => listed(me)[0]?.lastTurn === undefined);
  const second = String(starts(me)[1]!.id);
  const again = await me.client.commandOnce("checkin.run", { checkInId: id }, second);
  expect(again.runOutcome).toBe("skipped-busy");
  expect(second).not.toBe(starts(me)[0]!.id);
  expect(starts(me).map((frame) => frame.id)).toEqual([starts(me)[0]!.id, second, second]);
  expect(agent.prompts).toHaveLength(1);
  const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
  // Both at the engine's one test time, so in no order of their own.
  expect(runs.map((run) => run.skip ?? run.status).sort()).toEqual(["busy", "ok"]);
  const { runId, sessionKey } = runs.find((run) => run.status === "ok")!;
  expect(started).toEqual({ status: "started", runId, sessionKey });
  expect(listed(me)[0]!.nextRunAt).toBe(next);
});

it("#6426: an engine that doesn't say what Run now did is asked once, and the press isn't confirmed", async () => {
  const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(address, {
    reshape: (frame) => {
      if (frame.t === "result") delete frame.runOutcome;
    },
  });
  const phone = createEngineSession(me.client, { retryRoutineStarts: true });
  const { runNow } = await routineOf(me, phone);
  expect(await runNow()).toEqual({
    status: "unknown",
    error:
      "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  });
  expect(starts(me)).toHaveLength(1);
  // It was answered: the next press is a run of its own.
  await runNow();
  expect(new Set(starts(me).map((frame) => frame.id)).size).toBe(2);
  phone.dispose();
});
