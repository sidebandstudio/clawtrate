// Shared values for tests of the run state: a task key, a screen's stamp, and the gateway's
// event and question shapes the visual fixture still folds.

import type { TaskActivity } from "../src/runs.ts";
import type { GatewayStamp } from "../src/types.ts";

export const URL_A = "ws://127.0.0.1:19001";
export const KEY = "agent:otto:disk-space";
/**
 * A screen's stamp (`GatewayStamp`): a gateway's identity and the host's target, given as a
 * number or read from the client the screen belongs to. The host starts its target from the
 * clock; each Connect, Disconnect or new pairing raises it.
 */
export const stampOn = (
  gatewayId: string | null,
  from: number | { state: { connection: { target: number } } } = 0,
): GatewayStamp => ({
  gatewayId,
  target: typeof from === "number" ? from : from.state.connection.target,
});

export const agentEvent = (
  runId: string,
  seq: number,
  stream: string,
  data: Record<string, unknown>,
  sessionKey = KEY,
) => ({ runId, seq, stream, ts: 1_000 + seq, sessionKey, data });

export const questionRecord = (id: string, runId: string, sessionKey = KEY) => ({
  id,
  questions: [
    {
      questionId: "color",
      header: "Color",
      question: "Which?",
      options: [{ label: "Blue" }, { label: "Red" }],
      isOther: true,
    },
  ],
  agentId: "otto",
  sessionKey,
  runId,
  createdAtMs: 1,
  expiresAtMs: 9_000_000_000_000,
  status: "pending",
});

/** A Stop asked of a running or waiting run, as the run state shows it until the run ends. */
export const stopAsked = (activity: TaskActivity, runId: string, now: number): TaskActivity => ({
  ...activity,
  runs: activity.runs.map((run) =>
    run.id === runId && (run.state === "running" || run.state === "waiting")
      ? {
          ...run,
          state: "stopping",
          stopRequestedAt: now,
          stopError: null,
          pendingCards: [],
          suspendedCards: [...run.suspendedCards, ...run.pendingCards],
        }
      : run,
  ),
});
