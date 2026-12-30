// A routine the engine holds because the bot team or the chat it was made for changed, as the
// routines the app lists carry it: why, by kind, and the engine's own words for the run it stopped.
import { describe, expect, it } from "vitest";
import { routineOf, runOf } from "../src/commands/routines.ts";

const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const held = {
  id: "routine-1",
  botId: "wren",
  name: "Morning check",
  text: "Look at the garden beds.",
  schedule: { kind: "cron" as const, expression: "30 7 * * 1-5", timeZone: "UTC" },
  target: "one-task" as const,
  taskId: "garden",
  enabled: false,
  pausedReason: "team",
  nextRunAt: null,
  lastRunAt: 500,
  lastStatus: "failed",
  lastError: CHANGED,
  madeBy: "person" as const,
};
const of = (over: object = {}) => routineOf({ ...held, ...over } as never);

describe("a routine held for its bot team's chat", () => {
  it("#6496: keeps the engine's kind and its words, and its run says the same", () => {
    for (const pausedReason of ["team", "team-lost"])
      expect(of({ pausedReason })).toMatchObject({
        enabled: false,
        pausedReason,
        lastStatus: "error",
        lastFailure: "not-started",
        lastError: CHANGED,
        sharedSessionKey: "garden",
      });
    const run = { id: "run-1", checkInId: "routine-1", firedAt: 500, taskId: null, turnId: null };
    expect(runOf({ ...run, status: "failed", reason: CHANGED, turn: null } as never)).toMatchObject(
      { status: "error", error: CHANGED, sessionKey: null },
    );
  });

  it("#6496: an engine from before says no kind, and the words of its failure make none", () => {
    for (const pausedReason of [
      null,
      "person",
      undefined,
      "bot-removed",
      "later-kind",
      "__proto__",
    ])
      expect(of({ pausedReason }), String(pausedReason)).not.toHaveProperty("pausedReason");
    expect(of({ pausedReason: "imported" }).pausedReason).toBe("imported");
  });
});

it("#7013: a routine that came with its bot from another computer says so, and one from anywhere else doesn't", () => {
  const machine = "machine:mac-1:wren:5:routine:standup";
  expect(of({ pausedReason: "imported", madeBy: "import", sourceId: machine })).toMatchObject({
    pausedReason: "imported",
    movedHere: true,
  });
  for (const sourceId of [undefined, null, "openclaw:0a:schedule:default:j", "hermes:0a:x"])
    expect(of({ pausedReason: "imported", sourceId }), String(sourceId)).not.toHaveProperty(
      "movedHere",
    );
});

it("#6775: a personal pause carries the team check separately and older run notes give no replacement advice", () => {
  const old =
    "The original team chat couldn't be confirmed. Make a new routine in the team chat you want.";
  const reason = "The original team chat couldn't be confirmed, so nothing was sent.";
  const routine = of({ pausedReason: "person", unconfirmedTeam: true, lastError: old });
  expect(routine).toMatchObject({ enabled: false, unconfirmedTeam: true, lastError: reason });
  expect(routine).not.toHaveProperty("pausedReason");
  expect(of({ pausedReason: "person" })).not.toHaveProperty("unconfirmedTeam");
  expect(runOf({ status: "failed", reason: old, turn: null } as never).error).toBe(reason);
});
