// A daily routine on a computer that was away over a weekend, as the app reads it from a real engine
// in this process: Calendar's days, History, the routine and the line in its chat.
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Friday 13 November 2026. */
const FRIDAY = Date.UTC(2026, 10, 13);
/** 8:15 AM, `days` after that Friday. */
const due = (days: number) => FRIDAY + days * DAY + 8.25 * HOUR;

it("#6703: away from Friday evening to Monday at 9, Calendar has all three missed days, and nothing is sent", async () => {
  const { address, clock, agent } = await engine([]);
  const me = await peer(address);
  const { client, apply } = me;
  const botId = await bot(me);
  await until(client, (state) => state.routines.status === "loaded");
  clock.advance(FRIDAY + 18 * HOUR - clock.now());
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

  const back = FRIDAY + 3 * DAY + 9 * HOUR;
  clock.advance(back - clock.now());
  await until(client, () => row()?.lastSkip === "missed");
  // The routine names the last one due, and keeps its plan.
  expect(row()).toMatchObject({ enabled: true, lastDueAt: due(3), nextRunAt: due(4) });

  const missed = [due(3), due(2), due(1)].map((dueAt) => ({
    ...{ jobId: id, dueAt, runAt: back, skip: "missed", missed: "asleep" },
  }));
  const history = await apply({ type: "readRoutineHistory", botId, offset: 0 });
  expect(history.runs).toMatchObject(missed);
  expect(history.runs).toHaveLength(3);
  // Saturday and Sunday are in the week before the one they were recorded in.
  const monday = FRIDAY + 3 * DAY;
  const week = (from: number) =>
    apply({ type: "readCalendarRuns", from, to: from + 7 * DAY }).then(({ runs }) =>
      runs.map((run) => run.dueAt).toSorted((a, b) => a! - b!),
    );
  expect(await week(monday - 7 * DAY)).toEqual([due(1), due(2)]);
  expect(await week(monday)).toEqual([due(3)]);

  const chats = client.state.tasksByBot[botId]!.filter((task) => task.missedRun);
  expect(chats.map((task) => task.missedRun)).toMatchObject([
    { name: "Daily report", dueAt: due(3), sinceWallAt: due(1), days: 3, why: "asleep" },
  ]);
  expect(agent.prompts).toEqual([]);
});
