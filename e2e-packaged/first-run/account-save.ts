// The fixture's account save, while the gateway restarts for the scripted provider's config.
//
// On OpenClaw 2026.11.10 and later, `models auth paste-api-key --profile-id` looks once at the
// owner of the profile's state. If a gateway owns it, the command refuses at once and does not
// wait. If none does, it takes the state itself and saves. The gateway the app installs runs under
// launchd, so the config change gives it a full process restart: the old process exits and frees
// the state, and a new one, started by launchd, takes it back. A save succeeds only if its one
// look falls in that gap. How long a command takes to reach its look depends on the runner. A slow
// look can land after the new gateway has taken the state back, and then every later attempt is
// refused too. So the fixture does not wait for one attempt to end before the next: it starts a
// stream, one attempt a second, early enough that the first look falls at the config write, and
// keeps it going until the app sees Connected.
import type { SaveFailure } from "./public-result.ts";

/** One run of the save command: how it ended, and why it failed by a fixed id. */
export type SaveAttempt = {
  status: number | null;
  signal: string | null;
  ms: number;
  failure: SaveFailure | null;
};

/** One attempt in time, in ms since the config write (negative before it). */
export type SaveTry = { startedAt: number; endedAt: number | null; failure: SaveFailure | null };

/** When the service's process changed, in ms since the config write. */
export type ProcessChange = {
  /** The last sample that still showed the process running at the config write. */
  oldLastSeenAt: number | null;
  /** The first sample that showed another process. */
  newFirstSeenAt: number | null;
  samples: number;
};

/** What the public result says about the save: numbers and fixed ids only. */
export type SaveRecord = {
  saved: boolean;
  attempts: number;
  /** From the first attempt's start to the last attempt's end. */
  totalMs: number | null;
  /** The winning attempt's, or else the attempt that ended last. */
  status: number | null;
  signal: string | null;
  ms: number | null;
  failure: SaveFailure | null;
  /** How long the lead attempt, against the running gateway, took to be refused. */
  leadMs: number | null;
  tries: SaveTry[];
  gatewayProcess: ProcessChange | null;
};

export const emptySaveRecord = (): SaveRecord => ({
  saved: false,
  attempts: 0,
  totalMs: null,
  status: null,
  signal: null,
  ms: null,
  failure: null,
  leadMs: null,
  tries: [],
  gatewayProcess: null,
});

/** How long one attempt may run before it is stopped. */
export const SAVE_ATTEMPT_MS = 90_000;
/** One attempt starts this often while the window is open. */
export const SAVE_INTERVAL_MS = 1000;
/**
 * Attempts running at once, at most. Each is a Node start of the OpenClaw command line, mostly
 * module loading, on a runner with three cores while the gateway itself starts again and the app
 * reconnects. Three keeps one look a second for a lead of up to three seconds without asking for
 * more processors than the runner has.
 */
export const SAVE_MAX_RUNNING = 3;

/** Why an attempt failed, from how it ended and its own words, which go no further. */
export function saveFailure(ended: {
  status: number | null;
  timedOut: boolean;
  started: boolean;
  output: string;
}): SaveFailure | null {
  if (!ended.started) return "not-started";
  if (ended.timedOut) return "timed-out";
  if (ended.status === 0) return null;
  // OpenClaw 2026.11.10 and later, while a gateway owns the profile's state.
  if (/--profile-id is not supported by models\.authSetApiKey/.test(ended.output)) {
    return "gateway-owns-state";
  }
  // The command could not tell, or could not take, who owns the state.
  if (/^Cannot admit /m.test(ended.output)) return "owner-unavailable";
  if (/auth (?:profile )?store (?:lock may be|is) busy/.test(ended.output)) return "store-busy";
  return "other";
}

/**
 * Saves the account while the gateway restarts, before the app sees it connected again.
 *
 * First one attempt runs against the running gateway. It is refused, and its duration is this
 * runner's lead from a command's start to its look. Then the stream starts: one attempt every
 * `intervalMs`, without waiting for the one before, at most `maxRunning` at once. `applyConfig` is
 * called one lead after the stream's start, when the first of its looks is due. The stream stops
 * at the first save, or when `waitForReturn` resolves with the moment the app saw Connected. No
 * attempt starts after that; those still running end by themselves. A save that ends only after
 * Connected is still the fixture's failure.
 */
export async function saveDuringRestart(params: {
  attempt: () => Promise<SaveAttempt>;
  applyConfig: () => void;
  waitForReturn: () => Promise<number>;
  now: () => number;
  record: SaveRecord;
  intervalMs?: number;
  maxRunning?: number;
}): Promise<{
  stop: "account-save-failed" | "account-saved-after-reconnect" | null;
  savedAt: number | null;
  connectedAt: number;
}> {
  const { now, record, intervalMs = SAVE_INTERVAL_MS, maxRunning = SAVE_MAX_RUNNING } = params;
  const runs: { start: number; end: number | null; result: SaveAttempt | null }[] = [];
  const ending = new Set<Promise<void>>();
  let configAt: number | null = null;
  let savedAt: number | null = null;
  let running = 0;
  let open = true;

  const sync = () => {
    const ended = runs.filter((run) => run.result !== null);
    const winner = runs.find((run) => run.result?.failure === null);
    const shown =
      winner ??
      ended.reduce<(typeof runs)[number] | null>((a, b) => (a && a.end! > b.end! ? a : b), null);
    const lead = runs[0];
    Object.assign(record, {
      saved: winner !== undefined,
      attempts: runs.length,
      totalMs:
        ended.length === 0
          ? null
          : Math.round(Math.max(...ended.map((run) => run.end!)) - runs[0]!.start),
      status: shown?.result!.status ?? null,
      signal: shown?.result!.signal ?? null,
      ms: shown?.result!.ms ?? null,
      failure: shown?.result!.failure ?? null,
      leadMs: lead?.end == null ? null : Math.round(lead.end - lead.start),
      tries:
        configAt === null
          ? []
          : runs.map((run) => ({
              startedAt: Math.round(run.start - configAt!),
              endedAt: run.end === null ? null : Math.round(run.end - configAt!),
              failure: run.result?.failure ?? null,
            })),
    });
  };

  const launch = () => {
    const run = { start: now(), end: null as number | null, result: null as SaveAttempt | null };
    runs.push(run);
    running += 1;
    sync();
    const done = params
      .attempt()
      .catch((): SaveAttempt => ({ status: null, signal: null, ms: 0, failure: "other" }))
      .then((result) => {
        run.end = now();
        run.result = result;
        running -= 1;
        if (result.failure === null && savedAt === null) savedAt = run.end;
        sync();
      });
    ending.add(done);
    void done.finally(() => ending.delete(done));
    return done;
  };

  // The lead: refused by the running gateway, it measures how long a command takes to look.
  await launch();
  const leadMs = runs[0]!.end! - runs[0]!.start;

  let ticker: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (!open || savedAt !== null) return;
    if (running < maxRunning) void launch();
    ticker = setTimeout(tick, intervalMs);
  };
  const written = new Promise<void>((resolve, reject) =>
    setTimeout(() => {
      try {
        params.applyConfig();
        configAt = now();
        sync();
        resolve();
      } catch (error) {
        reject(error);
      }
    }, leadMs),
  );
  tick();
  let connectedAt: number;
  try {
    await written;
    connectedAt = await params.waitForReturn();
  } finally {
    open = false;
    clearTimeout(ticker);
  }
  await Promise.all([...ending]);
  if (savedAt === null) return { stop: "account-save-failed", savedAt, connectedAt };
  if (!(savedAt < connectedAt)) {
    return { stop: "account-saved-after-reconnect", savedAt, connectedAt };
  }
  return { stop: null, savedAt, connectedAt };
}

/**
 * Samples the gateway service's process id until stopped. `readPid` gives the running process's
 * id, null when none runs, and throws when it cannot tell; such a sample is not counted.
 */
export function watchGatewayProcess(
  readPid: () => Promise<number | null>,
  now: () => number,
  intervalMs = 250,
) {
  let first = true;
  let oldPid: number | null = null;
  let oldLastSeen: number | null = null;
  let newFirstSeen: number | null = null;
  let samples = 0;
  let stopped = false;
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
      } catch {
        // Not counted: the sample could not tell.
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  })();
  return {
    async stop() {
      stopped = true;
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
