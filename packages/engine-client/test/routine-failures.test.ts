// Why an engine's last run of a routine failed, as the routines the app lists carry it: a run the
// engine could not start, or the kind of the failure of the turn it started.
import { describe, expect, it } from "vitest";
import { routineOf, runOf, withDue } from "../src/commands/routines.ts";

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
  lastStatus: "sent",
  lastError: null,
  madeBy: "person" as const,
};
const failedTurn = (failureKind: unknown) =>
  ({ state: "failed", failureKind, failureMessage: "It stopped." }) as never;

describe("why a routine's last run failed", () => {
  it("#3604: is a run the engine could not start, with the engine's sentence", () => {
    const routine = routineOf({
      ...checkIn,
      lastStatus: "failed",
      lastError: "Wren wasn't ready to run it.",
    } as never);
    expect(routine).toMatchObject({
      lastStatus: "error",
      lastFailure: "not-started",
      lastError: "Wren wasn't ready to run it.",
    });
  });

  it("#3604: is the failed turn's kind, each the engine names", () => {
    for (const kind of ["usage-limit", "not-signed-in", "model-refused", "choice-needed", "other"])
      expect(routineOf(checkIn as never, failedTurn(kind))).toMatchObject({
        lastStatus: "error",
        lastFailure: kind,
        lastError: "It stopped.",
      });
  });

  it("#3604: reads a kind it doesn't know, or none, as other, and never as not started", () => {
    for (const odd of ["later-kind", "not-started", "", 7, null, undefined, {}, "__proto__"])
      expect(routineOf(checkIn as never, failedTurn(odd)).lastFailure, String(odd)).toBe("other");
  });

  it("#3604: is absent for a run that didn't fail", () => {
    for (const lastStatus of ["sent", "skipped-missed", null])
      expect(routineOf({ ...checkIn, lastStatus } as never)).not.toHaveProperty("lastFailure");
    expect(routineOf(checkIn as never, { state: "done" } as never)).not.toHaveProperty(
      "lastFailure",
    );
  });
});

describe("why one of a routine's runs failed", () => {
  const run = { id: "run-1", checkInId: "routine-1", firedAt: 500, status: "sent", reason: null };

  it("#7147: is the failed turn's kind, one it doesn't know as other, beside the engine's words", () => {
    for (const [given, kind] of [
      ["process-ended", "process-ended"],
      ["not-signed-in", "not-signed-in"],
      ["later-kind", "other"],
      ["not-started", "other"],
      [undefined, "other"],
    ])
      expect(runOf({ ...run, turn: failedTurn(given) } as never), given).toMatchObject({
        status: "error",
        failure: kind,
        error: "It stopped.",
      });
  });

  it("#7147: a refused model keeps the choice only when the engine gave one", () => {
    const refused = (failureChoice?: string) =>
      runOf({
        ...run,
        turn: { state: "failed", failureKind: "model-refused", failureChoice },
      } as never);
    expect(refused("small")).toMatchObject({ failure: "model-refused", failureChoice: "small" });
    expect(refused()).not.toHaveProperty("failureChoice");
  });

  it("#7147: comes with the engine's own guidance and the computer it was on, where the engine says them", () => {
    const guidance = "Check what Wren did before you send it again.";
    const turn = {
      ...{ state: "failed", failureKind: "process-ended", failureMessage: guidance },
      ...{ failureDetail: guidance, elsewhere: true, ranOn: "laptop" },
    };
    expect(runOf({ ...run, turn } as never)).toMatchObject({
      failure: "process-ended",
      failureDetail: guidance,
      elsewhere: true,
      ranOn: "laptop",
    });
    // From an engine before it said so.
    const older = runOf({ ...run, turn: failedTurn("not-signed-in") } as never);
    for (const key of ["failureDetail", "elsewhere", "ranOn"])
      expect(older).not.toHaveProperty(key);
  });

  it("#7147: is absent for one that never started, whose reason is the engine's own, or didn't fail", () => {
    const notStarted = { ...run, status: "failed", reason: "That bot is not ready.", turn: null };
    expect(runOf(notStarted as never)).toMatchObject({ status: "error", error: notStarted.reason });
    expect(runOf(notStarted as never)).not.toHaveProperty("failure");
    expect(runOf({ ...run, turn: { state: "done" } } as never)).not.toHaveProperty("failure");
  });
});

describe("when a routine's last run was due", () => {
  const due = 1_700_000_000_000;
  const missed = { ...checkIn, lastStatus: "skipped-missed", lastRunAt: due + 92 * 60_000 };
  const run = (fields: object) =>
    ({
      id: "run-1",
      checkInId: "routine-1",
      firedAt: due + 92 * 60_000,
      taskId: null,
      turnId: null,
      reason: null,
      turn: null,
      ...fields,
    }) as never;

  it("#3604: is the run's slot, apart from when the engine recorded it", () => {
    const routine = withDue(
      routineOf(missed as never),
      "skipped-missed",
      run({ status: "skipped-missed", slot: due }),
    );
    expect(routine.lastRunAt).toBe(due + 92 * 60_000);
    expect(routine.lastDueAt).toBe(due);
    const failed = withDue(
      routineOf({ ...missed, lastStatus: "failed" } as never),
      "failed",
      run({ status: "failed", slot: due }),
    );
    expect(failed.lastDueAt).toBe(due);
  });

  it("#3604: ignores another run's slot even when its status matches", () => {
    const routine = routineOf(missed as never);
    for (const fields of [{ firedAt: missed.lastRunAt + 1 }, { checkInId: "another" }]) {
      const latest = run({ status: "skipped-missed", slot: due, ...fields });
      expect(withDue(routine, "skipped-missed", latest)).not.toHaveProperty("lastDueAt");
    }
  });

  it("#3604: is absent for a run of another status than the last, or a slot that isn't a time", () => {
    const routine = routineOf(missed as never);
    expect(
      withDue(routine, "skipped-missed", run({ status: "sent", slot: due })),
    ).not.toHaveProperty("lastDueAt");
    expect(withDue(routine, "skipped-missed", undefined)).not.toHaveProperty("lastDueAt");
    for (const slot of [undefined, null, "7:30", Number.NaN, Infinity, Number.MAX_VALUE, 0, -1, {}])
      expect(
        withDue(routine, "skipped-missed", run({ status: "skipped-missed", slot })),
        String(slot),
      ).not.toHaveProperty("lastDueAt");
  });
});
