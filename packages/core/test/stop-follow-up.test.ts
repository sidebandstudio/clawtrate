// The turn the gateway starts on its own in a task once a recipient's run that this client
// stopped for a Stop in that task has ended (#645). On OpenClaw 2026.10.6 and 2026.11.10 alike, a
// send that left its reply to come later (`delivery: {status: "pending"}`) makes the gateway wait
// for the recipient's run; when that run ends without a reply, it starts one turn in the sending
// task, sent as the recipient's: "sessions_send delivery to … failed … retry or report the
// failure" (`runSessionsSendA2AFlow`). This client stops that turn as the Stop would have, found by
// what the gateway sends: never by its words.

import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyActivity, newRun, unmarkStoppedAsFollowUp } from "../src/runs.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the gateway's own turn: what the automated review found at 201f4b060 (#645)", () => {
  it("#645: a late answer to the automatic stop never undoes a Stop of the person's on a run rebuilt since", () => {
    const stopping = newRun("run-f", { state: "stopping", origin: "history", bound: true }, 1);
    const asked = { ...stopping, stopRequestedAt: 5 };
    const activity = { ...emptyActivity, runs: [asked] };
    // Not marked as the automatic stop's: the person's Stop stands.
    expect(unmarkStoppedAsFollowUp(activity, "run-f")).toBe(activity);
    // Marked: it goes back to running.
    const marked = { ...activity, runs: [{ ...asked, stoppedAsFollowUp: true as const }] };
    const back = unmarkStoppedAsFollowUp(marked, "run-f").runs[0]!;
    expect(back.state).toBe("running");
    expect(back.stoppedAsFollowUp).toBeUndefined();
  });
});
