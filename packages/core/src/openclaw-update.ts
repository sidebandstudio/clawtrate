// The view of an OpenClaw update run (#565): its phases, its outcome and the words
// Settings › Updates shows for it.

import { type UpdatedRun } from "./update-notice.ts";

/** The gateway's phases, in its order (`UPDATE_RUN_PHASES`). */
export const UPDATE_PHASES = [
  "requested",
  "staging",
  "validating",
  "repairing",
  "activating",
  "restarting",
  "verifying",
  "finished",
] as const;
export type UpdatePhase = (typeof UPDATE_PHASES)[number];
/** The longest reason code kept, and the longest of the gateway's own sentences. */
export const MAX_UPDATE_REASON_CHARS = 128;
export const MAX_UPDATE_NOTE_CHARS = 400;

export type UpdateOutcome =
  | "running"
  | "updated"
  | "unconfirmed"
  | "failed"
  | "rolled-back"
  | "skipped"
  | "late"
  | "away"
  | "elsewhere";

/** The run Clawtrate follows, as the screens show it. */
export type UpdateRunView = {
  runId: string;
  /** The gateway it runs on (its identity): nothing about it is said on another. */
  gatewayId: string;
  /**
   * This device's press started it (true), another device, the CLI or the gateway did (false),
   * or nothing the gateway records tells which (null).
   */
  mine: boolean | null;
  from: string | null;
  to: string | null;
  phase: UpdatePhase;
  outcome: UpdateOutcome;
  reason: string | null;
  note: string | null;
  /** After a succeeded record, the version the gateway reports when it isn't the new one. */
  reported: string | null;
};

export type OpenClawUpdateState = {
  run: UpdateRunView | null;
  /** The updates this device's own press started and saw succeed, the latest last; absent when none. */
  updated?: UpdatedRun[];
  /**
   * Connected, and what this device keeps for the gateway on screen (a run of its press, or a
   * press whose answer was lost) hasn't been read yet: Update is held until it is. Absent otherwise.
   */
  checkingKept?: true;
  /** The press being sent, until the gateway answers. */
  starting: boolean;
  /** Why this gateway can't update itself, in its words: no button while it runs. */
  blocked: { reason: string; note: string | null } | null;
  /** Why the last press sent nothing, or what is not known of it. */
  error: string | null;
  /**
   * A press went out and its answer was lost: the update may be under way. No other press is
   * sent until the gateway's record settles it, on the next connection.
   */
  looking: boolean;
  /** Asking the gateway about that press failed: Check again and Stop waiting are offered. */
  lookFailed: boolean;
  /** The gateway (its identity) and the version of what `looking` waits on; gone when it ends. */
  held?: { gatewayId: string; to: string | null };
};

export const initialOpenClawUpdate: OpenClawUpdateState = {
  run: null,
  starting: false,
  blocked: null,
  error: null,
  looking: false,
  lookFailed: false,
};
