// A message the bot took and never answered (#1244, F-616). OpenClaw 2026.11.10 and later end a
// person's turn with no message when the model answers exactly `NO_REPLY`, and a turn can end on
// tool calls alone: the gateway sends a bare `chat` final for the steer's own id when the run
// takes it in, then the run's `chat` final with no message, and history holds no row of the run
// after the steer. Every name and text here is invented.
import { describe, expect, it } from "vitest";
import { KEY } from "./client-harness.ts";
import {
  applyChatEvent,
  emptyActivity,
  newRun,
  RawTable,
  registerRunAlias,
  type TaskActivity,
} from "../src/runs.ts";

describe("F-616: what stands between a run's message and its line (#1244, review)", () => {
  it("a run renamed to its send's id before the steer's bare final keeps the steer", () => {
    const ctx = { sessionKey: KEY, now: 2, raw: new RawTable() };
    const running = newRun(
      "gateway-id",
      { state: "running", origin: "gateway", bound: true, text: "Looking." },
      1,
    );
    let activity: TaskActivity = {
      ...emptyActivity,
      runs: [running],
      steerAliases: { "steer-1": "gateway-id" },
    };
    activity = registerRunAlias(activity, "gateway-id", "send-id");
    activity = applyChatEvent(
      activity,
      { runId: "steer-1", sessionKey: KEY, state: "final" },
      null,
      ctx,
    );
    expect(activity.runs.find((run) => run.id === "send-id")?.steers).toEqual(["steer-1"]);
  });
});
