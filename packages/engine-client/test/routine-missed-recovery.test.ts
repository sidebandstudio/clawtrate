// A daily routine whose time passed with nothing running it, then run by hand, as the app reads it
// from a real engine in this process: what its row under Routines → Schedule and its History go by.
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

it("#6706: a run made up for by Run now takes the miss off the routine, and its history keeps both", async () => {
  const says: ScriptStep = { type: "say", pieces: ["Here is the report."] };
  const { address, clock } = await engine([[says]]);
  const me = await peer(address);
  const { client, apply } = me;
  const botId = await bot(me);
  await until(client, (state) => state.routines.status === "loaded");
  const made = await apply({
    type: "createRoutine",
    input: {
      ...{ botId, name: "Daily report", text: "Write it.", target: "isolated", delivery: "none" },
      schedule: {
        ...{ kind: "cron", expr: "30 0 * * *", tz: "UTC" },
        ...{ everyMs: null, at: null, name: null },
      },
    },
    key: "draft-1",
    stamp: stamp(client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id } = made.routine;
  const row = () => client.state.routines.routines.find((each) => each.id === id);
  const due = 30 * MINUTE;

  // Half an hour late: past the ten minutes a run may still be late.
  clock.advance(due + 30 * MINUTE - clock.now());
  await until(client, () => row()?.lastSkip === "missed");
  expect(row()).toMatchObject({ enabled: true, lastDueAt: due, nextRunAt: due + DAY });

  // Run by hand a minute later. Runs of one instant have no order of their own.
  clock.advance(MINUTE);
  const ran = await apply({
    type: "runRoutineNow",
    id,
    listedOn: client.state.routines.listedOn,
    stamp: stamp(client),
  });
  expect(ran.status).toBe("started");
  await until(client, () => row()?.lastTurn === "done");
  expect(row()).toMatchObject({ lastStatus: "ok", lastRunAt: clock.now(), nextRunAt: due + DAY });
  expect(row()).not.toHaveProperty("lastSkip");
  await vi.waitFor(async () => {
    const { runs } = await apply({ type: "readRoutineHistory", botId, offset: 0 });
    expect(runs.map(({ status, skip, turn }) => [status, skip, turn])).toEqual([
      ["ok", undefined, "done"],
      ["skipped", "missed", undefined],
    ]);
  });
});

/** A client with a daily 8:15 routine, made at `from`. A turn that pauses waits for `paused`. */
async function daily815(from: number, turns: ScriptStep[][]) {
  const paused = Promise.withResolvers<void>();
  const { address, clock } = await engine(turns, {
    agent: { clock: { sleep: () => paused.promise } },
  });
  const me = await peer(address);
  const { client, apply } = me;
  const botId = await bot(me);
  await until(client, (state) => state.routines.status === "loaded");
  clock.advance(from - clock.now());
  const made = await apply({
    type: "createRoutine",
    input: {
      ...{ botId, name: "Daily report", text: "Write it.", target: "isolated", delivery: "none" },
      schedule: {
        ...{ kind: "cron", expr: "15 8 * * *", tz: "UTC" },
        ...{ everyMs: null, at: null, name: null },
      },
    },
    key: "draft-1",
    stamp: stamp(client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id } = made.routine;
  const row = () => client.state.routines.routines.find((each) => each.id === id);
  return { client, apply, clock, paused, botId, row };
}

it("#6706: a run that starts at 8:15 and is done at 4 PM gives the routine both times", async () => {
  const day = Date.UTC(2026, 10, 16);
  const { client, clock, paused, row } = await daily815(day + 8 * HOUR, [
    [
      { type: "pause", ms: 1 },
      { type: "say", pieces: ["Here is the report."] },
    ],
  ]);
  // The engine stops a run at its own limit, 50 minutes unless the person chose longer.
  await client.command("settings.set", { turnLimitMinutes: 1440 });
  const due = day + 8 * HOUR + 15 * MINUTE;
  clock.advance(due - clock.now());
  await until(client, () => row()?.lastTurn === "running");
  expect(row()).toMatchObject({ lastRunAt: due });
  expect(row()).not.toHaveProperty("lastEndedAt");
  const four = day + 16 * HOUR;
  clock.advance(four - clock.now());
  paused.resolve();
  await until(client, () => row()?.lastTurn === "done");
  expect(row()).toMatchObject({ lastStatus: "ok", lastRunAt: due, lastEndedAt: four });
});

it("#6706: away from Friday evening to Monday at 9, the engine gives the last run due and when it was back", async () => {
  const friday = Date.UTC(2026, 10, 13);
  const { client, clock, apply, botId, row } = await daily815(friday + 18 * HOUR, []);
  const monday = friday + 3 * DAY;
  clock.advance(monday + 9 * HOUR - clock.now());
  await until(client, () => row()?.lastSkip === "missed");
  const last = monday + 8 * HOUR + 15 * MINUTE;
  expect(row()).toMatchObject({
    ...{ lastDueAt: last, lastRunAt: monday + 9 * HOUR },
    nextRunAt: monday + DAY + 8 * HOUR + 15 * MINUTE,
  });
  // Each day has a record of its own, newest first.
  const { runs } = await apply({ type: "readRoutineHistory", botId, offset: 0 });
  expect(runs.map(({ skip, dueAt }) => [skip, dueAt])).toEqual([
    ["missed", last],
    ["missed", last - DAY],
    ["missed", last - 2 * DAY],
  ]);
});
