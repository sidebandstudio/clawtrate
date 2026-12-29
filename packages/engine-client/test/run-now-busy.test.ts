// Run now of a routine that is already running (#6426), through the session as the Routines
// screens send it, against a real engine in this process with the scripted agent.
import type { RoutineSchedule } from "@clawtrate/core";
import { expect, it } from "vitest";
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
async function routineOf(me: Peer, session: Pick<Peer, "apply"> = me) {
  const botId = await bot(me);
  await until(me.client, (state) => state.routines.status === "loaded");
  const made = await me.apply({
    type: "createRoutine",
    input: {
      botId,
      name: "Morning check",
      text: "Look at the garden beds.",
      schedule: HOURLY,
      target: "isolated",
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
