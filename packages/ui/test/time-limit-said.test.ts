// The running line in the last minutes before the engine's time limit stops the run (#7312): it says
// the minutes the engine gives, as they are, and works out none itself.
import { emptyActivity, newRun, type Run, type Transcript } from "@clawtrate/core";
import { expect, it } from "vitest";
import { statusLineFor } from "../src/live.ts";

const START = Date.UTC(2026, 11, 28, 9, 0);
const run = (change: Partial<Run> = {}): Run => ({
  ...newRun("run-1", { state: "running", origin: "gateway", bound: true }, START),
  reportedStartAt: START,
  ...change,
});
/** What stands beside the line's phrase. */
const beside = (options: Partial<Parameters<typeof statusLineFor>[2]>, of = run()) => {
  const transcript = {
    ...{ ...emptyActivity, linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: "t1" },
    ...{ status: "ready", items: [], error: null, hasMore: false, live: null, loadedAt: START },
    runs: [of],
  } as unknown as Transcript;
  return statusLineFor(of, transcript, { connected: true, interactive: true, ...options })
    .nothingNew;
};

it("#7312: says the engine's minutes, in place of how long nothing came", () => {
  expect(beside({ limitIn: 4 })).toBe("time limit in 4 min");
  expect(beside({ limitIn: 1, nothingNewFor: 12 })).toBe("time limit in 1 min");
  expect(beside({ nothingNewFor: 12 })).toBe("nothing new for 12 min");
  expect(beside({})).toBeUndefined();
});

it("#7312: says none while the run stops or isn't seen live", () => {
  expect(beside({ limitIn: 4 }, run({ state: "waiting" }))).toBeUndefined();
  const stopping = run({ state: "stopping", stopRequestedAt: START });
  expect(beside({ limitIn: 4 }, stopping)).toBeUndefined();
  expect(beside({ limitIn: 4, connected: false })).toBeUndefined();
  expect(beside({ limitIn: 4, current: false })).toBeUndefined();
});
