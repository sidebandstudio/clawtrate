// Why the engine skipped a routine's run, as the routines the app lists and their runs carry it: the
// engine keeps each run's kind of skip, and the app tells them apart. And whose words a routine has.
import { MISSED_REASONS, PLAN_SKIPPED, WEEK_SKIPPED } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import type { EngineClient } from "../src/index.ts";
import { ROUTINE_COMMANDS, routineOf, runOf } from "../src/commands/routines.ts";

const checkIn = {
  id: "routine-1",
  botId: "wren",
  name: "Morning brief",
  text: "Write my brief.",
  schedule: { kind: "cron" as const, expression: "30 7 * * 1-5", timeZone: "UTC" },
  target: "one-task" as const,
  taskId: null,
  enabled: true,
  pausedReason: null,
  nextRunAt: 1_000,
  lastRunAt: 500,
  lastStatus: null,
  lastError: null,
  madeBy: "person" as const,
};
const run = {
  id: "run-1",
  checkInId: "routine-1",
  slot: 500,
  firedAt: 500,
  taskId: null,
  turnId: null,
  status: "sent",
  reason: null,
  turn: null,
};

describe("#6700: a run that waits to begin", () => {
  it("#6700: a routine and its runs say what it waits for and in which chat, and nothing once it began", async () => {
    const turn = { state: "running", waitsOn: "work", startedAt: null, endedAt: null };
    const sent = { ...run, taskId: "shelves", turnId: "u1" };
    let read = { ...sent, turn } as object;
    const client = {
      state: {
        connection: { hello: 1 },
        routines: { routines: [], omitted: 0 },
        tasksByBot: { wren: [{ key: "shelves", title: "Shelf counts" }] },
      },
      read: async (kind: string) =>
        kind === "checkin.get"
          ? { ...checkIn, lastStatus: "sent" }
          : { runs: [{ ...read, name: "Morning brief", botId: "wren" }], next: null },
    } as unknown as EngineClient;
    const ask = (type: string, more = {}) =>
      ROUTINE_COMMANDS[type as "readRoutine"](
        { type, id: "routine-1", offset: 0, botId: null, ...more } as never,
        { client } as never,
      ) as Promise<unknown>;
    const waits = { waitsOn: "work", waitsIn: "Shelf counts", waitsDue: 400 };
    read = { ...sent, slot: 400, turn };
    expect(await ask("readRoutine")).toMatchObject({
      ...{ lastTurn: "running", waitsTurn: "u1" },
      ...waits,
    });
    for (const type of ["readRoutineRuns", "readRoutineHistory"])
      expect(await ask(type)).toMatchObject({ runs: [{ turn: "running", ...waits }] });
    // One a person started was due at no time of its own.
    read = { ...sent, slot: 400, manual: true, turn };
    expect(await ask("readRoutine")).toMatchObject({ waitsOn: "work" });
    expect(await ask("readRoutine")).not.toHaveProperty("waitsDue");
    // A reason from a newer engine still isn't Running.
    read = { ...sent, turn: { ...turn, waitsOn: "moon" } };
    expect(await ask("readRoutine")).toMatchObject({ waitsOn: "start" });
    read = { ...sent, turn: { ...turn, waitsOn: undefined, startedAt: 500 } };
    expect(await ask("readRoutine")).not.toHaveProperty("waitsOn");
    expect(await ask("readRoutine")).not.toHaveProperty("waitsIn");
  });
});

it("#9580: a missed routine says why as its run does, and nothing where the engine didn't know", () => {
  for (const why of ["asleep", "closed"] as const) {
    const skipped = { lastStatus: "skipped-missed", lastError: MISSED_REASONS[why] };
    expect(routineOf({ ...checkIn, ...skipped })).toMatchObject({
      ...{ lastStatus: "skipped", lastSkip: "missed", lastMissed: why },
    });
    const missed = { ...run, status: "skipped-missed", reason: MISSED_REASONS[why] };
    expect(runOf(missed as never)).toMatchObject({ skip: "missed", missed: why });
  }
  const unknown = { lastStatus: "skipped-missed", lastError: "Its time was missed." };
  expect(routineOf({ ...checkIn, ...unknown })).not.toHaveProperty("lastMissed");
  const busy = { lastStatus: "skipped-busy", lastError: MISSED_REASONS.asleep };
  expect(routineOf({ ...checkIn, ...busy })).not.toHaveProperty("lastMissed");
});

describe("how a run that was stopped ended", () => {
  it("#9533: the time limit's is told from a person's Stop, and an older engine's reads as stopped", () => {
    for (const [stopReason, said] of [
      ["limit", "time-limit"],
      [undefined, "stopped"],
      ["moon", "stopped"],
    ] as const) {
      const turn = { state: "stopped", ...(stopReason && { stopReason }) };
      const ran = { ...run, status: "sent", turn };
      expect(runOf(ran as never)).toMatchObject({ status: "ok", turn: said });
      const last = routineOf({ ...checkIn, lastStatus: "sent" } as never, turn as never);
      expect(last).toMatchObject({ lastStatus: "ok", lastTurn: said });
    }
  });
});

describe("#3537: why a run was skipped", () => {
  it("#3537: a routine's last run and each run name their kind of skip", () => {
    const kinds = [
      ["skipped-missed", "missed"],
      ["skipped-busy", "busy"],
      ["skipped-too-soon", "too-soon"],
      ["skipped-no-subscription", "no-subscription"],
      ["skipped-away", "away"],
    ] as const;
    for (const [status, skip] of kinds) {
      expect(routineOf({ ...checkIn, lastStatus: status } as never)).toMatchObject({
        lastStatus: "skipped",
        lastSkip: skip,
      });
      expect(runOf({ ...run, status } as never)).toMatchObject({ status: "skipped", skip });
    }
  });

  it("#6703: a missed run says the computer was asleep or without Clawtrate only where the engine does", () => {
    const status = "skipped-missed";
    for (const [reason, missed] of [
      ["The computer was asleep when it was due.", "asleep"],
      ["Clawtrate was closed when it was due.", "closed"],
    ])
      expect(runOf({ ...run, status, reason } as never)).toMatchObject({ skip: "missed", missed });
    const reason = "Its time was missed.";
    expect(runOf({ ...run, status, reason } as never)).not.toHaveProperty("missed");
    // Another skip's words never tell of it.
    const asleep = "The computer was asleep when it was due.";
    const busy = runOf({ ...run, status: "skipped-busy", reason: asleep } as never);
    expect(busy).not.toHaveProperty("missed");
  });

  it("#4319: a routine and its run skipped for the bot's daily run limit say so", () => {
    const status = "skipped-run-limit";
    const reason = "Its bot had used its 20 runs for the day.";
    expect(routineOf({ ...checkIn, lastStatus: status } as never)).toMatchObject({
      lastStatus: "skipped",
      lastSkip: "run-limit",
    });
    expect(runOf({ ...run, status, reason } as never)).toMatchObject({
      status: "skipped",
      skip: "run-limit",
      error: reason,
    });
  });

  it("#4659: one skipped for the bot's weekly limit is told from the daily one, which has its status", () => {
    const status = "skipped-run-limit";
    const reason = WEEK_SKIPPED;
    const routine = routineOf({ ...checkIn, lastStatus: status, lastError: reason } as never);
    expect(routine).toMatchObject({ lastSkip: "week-limit", lastError: reason });
    expect(routine).not.toHaveProperty("notRun");
    expect(runOf({ ...run, status, reason } as never)).toMatchObject({
      status: "skipped",
      skip: "week-limit",
      error: reason,
    });
    expect(routineOf({ ...checkIn, notRun: "week-limit" } as never).notRun).toBe("week-limit");
  });

  it("#8503: a failed routine keeps the subscription that needs sign-in, never a model or plugin refusal", () => {
    const turn = {
      state: "failed" as const,
      failureKind: "auth-required",
      signIn: "opencode",
      failureMessage: "OpenCode isn't signed in.",
    };
    expect(runOf({ ...run, turn }).signIn).toBe("opencode");
    expect(
      runOf({ ...run, turn: { ...turn, failureKind: "not-signed-in", signIn: "work" } }).signIn,
    ).toBe("work");
    expect(
      runOf({ ...run, turn: { ...turn, failureMessage: "A plugin is unavailable." } }).signIn,
    ).toBeUndefined();
    expect(runOf({ ...run, turn: { ...turn, state: "done" } }).signIn).toBeUndefined();
    const { signIn: _absent, ...old } = turn;
    expect(runOf({ ...run, turn: old }).signIn).toBeUndefined();
  });

  it("#2532: a routine's run whose computer disconnected is told from one that failed", () => {
    const failureMessage = "Spare laptop disconnected. We couldn't confirm how this run ended.";
    const turn = { state: "failed", failureKind: "machine-away", failureMessage } as never;
    expect(routineOf({ ...checkIn, lastStatus: "sent" }, turn)).toMatchObject({
      lastStatus: "error",
      lastFailure: "machine-away",
      lastError: failureMessage,
    });
    expect(runOf({ ...run, turn })).toMatchObject({ cutOff: true, error: failureMessage });
    const other = { state: "failed", failureKind: "other", failureMessage: "It failed." } as never;
    expect(runOf({ ...run, turn: other })).not.toHaveProperty("cutOff");
  });

  it("#6493: a run can wait in a helper's chat and still show the lead's own conversation", () => {
    const turn = { state: "running" as const, waitingTaskId: "fern" };
    const waiting = runOf({ ...run, taskId: "garden", turnId: "lead-run", turn });
    expect(waiting).toMatchObject({
      waiting: true,
      waitingSessionKey: "fern",
      sessionKey: "garden",
      turnId: "lead-run",
    });
    const direct = runOf({ ...run, taskId: "garden", turn: { ...turn, waiting: true } });
    expect(direct).toMatchObject({ sessionKey: "garden", waiting: true });
    expect(direct).not.toHaveProperty("waitingSessionKey");
    for (const state of ["done", "stopped", "failed"] as const) {
      const ended = runOf({ ...run, taskId: "garden", turn: { ...turn, state } });
      expect(ended).not.toHaveProperty("waiting");
      expect(ended).not.toHaveProperty("waitingSessionKey");
    }
  });

  it("#6493: the schedule follows the blocking chat across a skip and clears it on the next read", async () => {
    const check = { ...checkIn, lastStatus: "sent" };
    const sent = { ...run, taskId: "garden", turn: { state: "running", waitingTaskId: "fern" } };
    const reads: Record<string, unknown> = {
      "checkin.get": check,
      "checkin.runs": { runs: [sent] },
      "checkins.runs": { runs: [{ ...sent, name: check.name, botId: check.botId }], next: null },
    };
    const client = { read: async (kind: string) => reads[kind] } as unknown as EngineClient;
    const read = () =>
      ROUTINE_COMMANDS.readRoutine({ type: "readRoutine", id: check.id }, { client } as never);
    expect(await read()).toMatchObject({
      waitingSessionKey: "fern",
      waitingOnHelper: true,
      botId: "wren",
    });
    const history = await ROUTINE_COMMANDS.readRoutineHistory(
      { type: "readRoutineHistory", botId: null, offset: 0 },
      { client } as never,
    );
    expect(history.runs[0]).toMatchObject({
      botId: "wren",
      sessionKey: "garden",
      waitingSessionKey: "fern",
      waiting: true,
    });
    check.lastStatus = "skipped-busy";
    expect(await read()).toMatchObject({ waitingSessionKey: "fern", lastStatus: "skipped" });
    reads["checkin.runs"] = { runs: [{ ...sent, turn: { state: "running", waiting: true } }] };
    expect(await read()).toMatchObject({ waitingSessionKey: "garden" });
    expect(await read()).not.toHaveProperty("waitingOnHelper");
    reads["checkin.runs"] = { runs: [{ ...sent, turn: { state: "running" } }] };
    expect(await read()).not.toHaveProperty("waitingSessionKey");
  });

  it("#2532: a routine's run not begun yet names the computer it waits for, until it begins", () => {
    const turn = { state: "running", waitsFor: "laptop" } as never;
    expect(routineOf(checkIn, turn)).toMatchObject({ lastTurn: "running", waitsFor: "laptop" });
    expect(runOf({ ...run, turn })).toMatchObject({ turn: "running", waitsFor: "laptop" });
    const begun = { state: "running" } as never;
    expect(routineOf(checkIn, begun)).not.toHaveProperty("waitsFor");
    expect(runOf({ ...run, turn: begun })).not.toHaveProperty("waitsFor");
  });

  it("#2532: a routine whose later run was skipped still says which computer the one before it waits for", async () => {
    const reads: Record<string, unknown> = {
      "checkin.get": { ...checkIn, lastStatus: "skipped-away" },
      "checkin.runs": { runs: [{ ...run, turn: { state: "running", waitsFor: "laptop" } }] },
    };
    const client = { read: async (kind: string) => reads[kind] } as unknown as EngineClient;
    const read = () =>
      ROUTINE_COMMANDS.readRoutine({ type: "readRoutine", id: "routine-1" }, { client } as never);
    const skipped = { lastStatus: "skipped", lastSkip: "away" };
    expect(await read()).toMatchObject({ ...skipped, lastTurn: "running", waitsFor: "laptop" });
    reads["checkin.runs"] = { runs: [{ ...run, turn: { state: "done" } }] };
    expect(await read()).toMatchObject(skipped);
    expect(await read()).not.toHaveProperty("lastTurn");
  });

  it("#5276: one skipped while its bot's plan was used up is told from both limits", () => {
    const status = "skipped-run-limit";
    const reason = `Claude Code${PLAN_SKIPPED}`;
    expect(routineOf({ ...checkIn, lastStatus: status, lastError: reason } as never)).toMatchObject(
      { lastStatus: "skipped", lastSkip: "plan-out", lastError: reason },
    );
    expect(runOf({ ...run, status, reason } as never)).toMatchObject({
      status: "skipped",
      skip: "plan-out",
      error: "Claude Code was used up.",
    });
  });

  it("#3537: names none for a run that wasn't skipped, or a kind this app doesn't know", () => {
    for (const status of ["sent", "failed", null, "skipped-later-kind"]) {
      const routine = routineOf({ ...checkIn, lastStatus: status } as never);
      expect(routine).not.toHaveProperty("lastSkip");
      if (status !== null) expect(runOf({ ...run, status } as never)).not.toHaveProperty("skip");
    }
    // A kind it doesn't know still reads as skipped, as before.
    expect(routineOf({ ...checkIn, lastStatus: "skipped-later-kind" } as never).lastStatus).toBe(
      "skipped",
    );
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty", "skipped-later-kind"])(
    "#3537: a status %s this app doesn't know reads as skipped with no reason, and puts no function or object in a routine or a run",
    (status) => {
      const routine = routineOf({ ...checkIn, lastStatus: status } as never);
      const one = runOf({ ...run, status } as never);
      expect(routine).not.toHaveProperty("lastSkip");
      expect(one).not.toHaveProperty("skip");
      expect(routine.lastStatus).toBe("skipped");
      expect(one.status).toBe("skipped");
      expect(() => structuredClone([routine, one])).not.toThrow();
    },
  );
});

describe("whose words a routine has, on an engine several people share", () => {
  it("#3617: a routine says its words are another person's, and whose, only where the engine does", () => {
    const whose = { name: "Sam" };
    expect(routineOf({ ...checkIn, cantReword: true, whose } as never)).toMatchObject({
      cantReword: true,
      whose,
    });
    // On a device nobody marked, no one is named.
    const nobodys = routineOf({ ...checkIn, cantReword: true } as never);
    expect(nobodys.cantReword).toBe(true);
    expect(nobodys).not.toHaveProperty("whose");
    const own = routineOf(checkIn as never);
    expect(own).not.toHaveProperty("cantReword");
    expect(own).not.toHaveProperty("whose");
  });
});
