// A daily routine whose time passed with nothing running it, then run by hand, as the app reads it
// from a real engine in this process: what its row under Routines → Schedule and its History go by.
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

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
