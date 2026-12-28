// Why the engine skipped a routine's run, as the routines the app lists and their runs carry it: the
// engine keeps each run's kind of skip, and the app tells them apart. And whose words a routine has.
import { PLAN_SKIPPED, WEEK_SKIPPED } from "@clawtrate/engine/wire";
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

  it("#5962: an empty brief keeps its chat and the skipped run carries only the recorded reason", () => {
    const status = "skipped-empty";
    const reason = "nothing new.";
    const brief = routineOf({
      ...checkIn,
      taskId: "chat",
      purpose: "brief",
      reads: [{ kind: "overnight" }],
      deliver: { chat: true, phone: false, skipEmpty: true },
      lastStatus: status,
      lastError: reason,
    });
    expect(brief).toMatchObject({
      lastStatus: "skipped",
      lastSkip: "empty",
      sharedSessionKey: "chat",
      deliver: { chat: true, phone: false, skipEmpty: true },
    });
    expect(runOf({ ...run, status, reason })).toMatchObject({
      status: "skipped",
      skip: "empty",
      error: reason,
      sessionKey: null,
    });
    expect(runOf({ ...run, status: "skipped-busy", reason }).skip).toBe("busy");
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
