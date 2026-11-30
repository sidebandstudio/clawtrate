// The fixture's account save, while the gateway restarts for the scripted provider's config.
//
// On OpenClaw 2026.11.10 and later, `models auth paste-api-key --profile-id` saves only when no
// gateway owns the profile's state. Its own look at the owner does not wait: if a gateway owns
// the state, the command refuses at once (`gateway-owns-state`). The gateway the app installs
// runs under launchd, so the config change gives it a full process restart: the old process
// exits and frees the state, and the new one takes it back once it has started. A save succeeds
// when its look lands in that gap. Once it has the state, it holds it until it has saved, and
// the new gateway waits for it.
//
// Two saves in the gap only get in each other's way: the one that gets in first holds the state,
// and the other is refused (`gateway-owns-state`, `owner-unavailable` or `state-in-maintenance`).
// A save that holds the state during its own start can also make the new gateway's start fail.
// So the attempts run one after another, never side by side, and there are two at most. The
// first starts at the config write, as one save always has. If it is refused, the second starts
// when the old process is seen gone (at once, if that was seen already or cannot be seen): the
// gap opens then, and a command started then reaches its look sooner than the new gateway,
// whose start is heavier, takes the state back. No attempt starts after Connected, and a save
// that ends only after Connected is still the fixture's failure.
import type { SaveFailure } from "./public-result.ts";

/** How one attempt ended: its own exit code, a signal, the fixture's limit, or no start. */
export type SaveExit = "code" | "signal" | "limit" | "not-started";

/** One run of the save command: how it ended, and why it failed by a fixed id. */
export type SaveAttempt = {
  exit: SaveExit;
  status: number | null;
  signal: string | null;
  failure: SaveFailure | null;
};

/** One attempt in time, in ms since the config write. */
export type SaveTry = SaveAttempt & { startedAt: number; endedAt: number };

/** When the gateway service's process changed, in ms since the config write. */
export type ProcessChange = {
  /** The last sample that still showed the process that ran at the config write. */
  oldLastSeenAt: number | null;
  /** The first sample that showed another process. */
  newFirstSeenAt: number | null;
  samples: number;
};

/** What the public result says about the save: numbers and fixed ids only. */
export type SaveRecord = {
  saved: boolean;
  attempts: SaveTry[];
  gatewayProcess: ProcessChange | null;
};

export const emptySaveRecord = (): SaveRecord => ({
  saved: false,
  attempts: [],
  gatewayProcess: null,
});

/** Attempts at most: the first at the config write, and one more if it is refused in time. */
export const SAVE_ATTEMPTS = 2;
/** How long one attempt may run before the fixture stops it. */
export const SAVE_ATTEMPT_MS = 90_000;

/** Why an attempt failed, from how it ended and its own words, which go no further. */
export function saveFailure(ended: {
  exit: SaveExit;
  status: number | null;
  output: string;
}): SaveFailure | null {
  if (ended.exit === "not-started") return "not-started";
  if (ended.exit === "limit") return "timed-out";
  if (ended.exit === "code" && ended.status === 0) return null;
  // A gateway, or another save, owns the profile's state (2026.11.10 and later).
  if (/--profile-id is not supported by models\.authSetApiKey/.test(ended.output)) {
    return "gateway-owns-state";
  }
  // The command could not tell, or could not take, who owns the state.
  if (/^Cannot admit /m.test(ended.output)) return "owner-unavailable";
  // A file lock it needs, such as the config's, stayed held past its retries.
  if (/file lock timeout/.test(ended.output)) return "lock-timed-out";
  // Another OpenClaw process held the state for its own start-up maintenance.
  if (/is undergoing offline maintenance by /.test(ended.output)) return "state-in-maintenance";
  if (/auth (?:profile )?store (?:lock may be|is) busy/.test(ended.output)) return "store-busy";
  return "other";
}

/**
 * Saves the account during the restart: the config write, then at most two attempts one after
 * another. `waitForReturn` resolves with the moment the app saw Connected. `onExit` hears each
 * attempt's end, for the trace.
 */
export async function saveDuringRestart(params: {
  attempt: () => Promise<SaveAttempt>;
  applyConfig: () => void;
  waitForReturn: () => Promise<number>;
  /** Settles when the gateway's old process is seen gone, or when that cannot be seen. */
  oldProcessGone: Promise<unknown>;
  now: () => number;
  record: SaveRecord;
  onExit?: (attempt: SaveTry, at: number) => void;
}): Promise<{
  stop: "account-save-failed" | "account-saved-after-reconnect" | null;
  savedAt: number | null;
  connectedAt: number;
}> {
  const { now, record } = params;
  params.applyConfig();
  const configAt = now();
  let open = true;
  let closeWindow!: () => void;
  const windowClosed = new Promise<void>((resolve) => (closeWindow = resolve));
  let savedAt: number | null = null;

  const run = async () => {
    const startedAt = now();
    const result = await params
      .attempt()
      .catch((): SaveAttempt => ({ exit: "code", status: null, signal: null, failure: "other" }));
    const endedAt = now();
    const entry: SaveTry = {
      ...result,
      startedAt: Math.round(startedAt - configAt),
      endedAt: Math.round(endedAt - configAt),
    };
    record.attempts.push(entry);
    params.onExit?.(entry, endedAt);
    return { saved: result.failure === null, endedAt };
  };

  const saving = (async () => {
    for (let n = 0; n < SAVE_ATTEMPTS && open; n++) {
      if (n > 0) await Promise.race([params.oldProcessGone, windowClosed]);
      if (!open) return;
      const { saved, endedAt } = await run();
      if (saved) {
        record.saved = true;
        savedAt = endedAt;
        return;
      }
    }
  })();
  let connectedAt: number;
  try {
    connectedAt = await params.waitForReturn();
  } finally {
    open = false;
    closeWindow();
  }
  await saving;
  if (savedAt === null) return { stop: "account-save-failed", savedAt, connectedAt };
  if (!(savedAt < connectedAt)) {
    return { stop: "account-saved-after-reconnect", savedAt, connectedAt };
  }
  return { stop: null, savedAt, connectedAt };
}

/**
 * Samples the gateway service's process id, twice a second, until stopped. `readPid` gives the
 * running process's id, null when none runs, and throws when it cannot tell; such a sample is
 * not counted.
 */
export function watchGatewayProcess(
  readPid: () => Promise<number | null>,
  now: () => number,
  intervalMs = 500,
) {
  let first = true;
  let oldPid: number | null = null;
  let oldLastSeen: number | null = null;
  let newFirstSeen: number | null = null;
  let samples = 0;
  let stopped = false;
  let wake: (() => void) | undefined;
  let markGone!: () => void;
  const gone = new Promise<void>((resolve) => (markGone = resolve));
  const loop = (async () => {
    while (!stopped) {
      const at = now();
      try {
        const pid = await readPid();
        samples += 1;
        if (first) oldPid = pid;
        first = false;
        if (pid !== null && pid === oldPid) oldLastSeen = at;
        else if (pid !== null) newFirstSeen ??= at;
        // Gone: another process or none. With no process to begin with, nothing can be seen.
        if (oldPid === null || pid !== oldPid) markGone();
      } catch {
        // Not counted: the sample could not tell, so nobody waits on it.
        markGone();
      }
      if (!stopped) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, intervalMs);
        });
      }
    }
  })();
  return {
    /** Settles when the first process is seen gone, or when a sample cannot tell. */
    gone,
    async stop() {
      markGone();
      stopped = true;
      wake?.();
      await loop;
    },
    /** The change in ms since `zero`, the config write; null when nothing could be read. */
    change(zero: number | null): ProcessChange | null {
      if (samples === 0 || zero === null) return null;
      const since = (at: number | null) => (at === null ? null : Math.round(at - zero));
      return { oldLastSeenAt: since(oldLastSeen), newFirstSeenAt: since(newFirstSeen), samples };
    },
  };
}
