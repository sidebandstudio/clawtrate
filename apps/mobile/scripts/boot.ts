// Booting the checks' Simulator device, and keeping it booted until its post-boot setup commands
// have run (#1077). On a hosted runner `simctl bootstatus -b` once said the device was already
// booted, and the next command found it shut down; another time it found it shutting down (#1226);
// another time the first command finished and a following `simctl spawn` was refused by launchd
// because the device was not booted (#2043). So every post-boot command is watched for
// CoreSimulator's "Shutdown" and "Shutting Down" errors and for launchd's not-booted refusal. For
// launchd's refusal, `simctl list devices <udid> -j` reads the device's state so both recovery and
// any failure say what state it was in. When the device is shut down, it is booted once more, once
// per run, and all post-boot commands are run again. When it is shutting down (or in any other
// non-Shutdown state after a launchd refusal), it is shut down first within a shutdown's limit. A
// device that still is not booted fails the run with every state it was found in. The device's
// state is not read before a command: it can change just after a read. A wait that its limit
// stopped means a boot that stuck, so it spends the same one boot more: the device is shut down,
// booted and waited for again. Every step has a time limit, and a run that did not end by itself
// is never an answer. The post-boot commands give the same result however often they run, so one
// stopped at its limit runs once more, once per run. Any other stop, or a second one, fails the
// run, naming every step that was stopped. The whole boot also has a budget, and each step's limit
// is cut to the time left in it; a boot that runs out of it fails the same way.
//
// Installing the app comes after the boot, outside its budget, with a limit of its own (#1085).
// `simctl install` once crashed in CoreSimulator before the install began, so that one crash runs
// it once more.

import { spawnSync } from "node:child_process";

/**
 * How one `xcrun simctl` run ended. `error` is set when it did not run to its end: `ETIMEDOUT`
 * when its time limit stopped it. `signal` is set when a signal ended it.
 */
export type SimctlResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
  signal?: NodeJS.Signals | null;
};

/** Runs `xcrun simctl` with these arguments, killed outright once it has taken `limitMs`. */
export type SimctlRun = (args: string[], limitMs: number) => SimctlResult;

/**
 * `simctl` within a limit, killed outright at it: a hung simctl may ignore SIGTERM, and spawnSync
 * would wait.
 */
export const within =
  (env: NodeJS.ProcessEnv): SimctlRun =>
  (args, limitMs) =>
    spawnSync("xcrun", ["simctl", ...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: limitMs,
      killSignal: "SIGKILL",
    });

/**
 * How long one step may take. In 79 iPhone jobs on main's check.ts `simctl boot` took up to
 * 7 min 30 s and the wait after it 0 to 4 s; 40 jobs on 28 November agree, with boots up to
 * 4 min 43 s and waits up to 6 s. So a boot gets 10 minutes. In this pull request's runs the
 * device's data migration sometimes went on past the boot, and the wait took 62 s in one job,
 * between 1 min 15 s and 3 min 15 s in another, 81 s to 2 min 56 s in the four jobs of run
 * 46161865658, whose boots took 4 to 22 s, and 3 min 32 s after a 4 s boot in job 3 of run
 * 46173634919, the longest seen. A wait on a machine that is only slow must not be stopped: a
 * second stopped wait fails the run, and the reboot it spends costs minutes of its own. So the wait
 * gets 6 minutes, near twice the longest seen, and only then spends the one boot more. A wait that
 * goes on past that means a boot that stuck, as one did for over 6 minutes in run 46157878102.
 * The appearance command took 76 s to 3 min 33 s in run 46161865658 and 3 min 47 s in that job;
 * on main it and the install after it took 48 s to 4 min 47 s together (19 jobs). A shutdown and
 * the delete after it took at most 3 min 37 s in run 46153027597. So the appearance command, the
 * locale writes, a `simctl list` and a shutdown get 6.
 */
function limit(args: string[]): number {
  switch (args[0]) {
    case "boot":
      return 10 * 60_000;
    case "bootstatus":
      return 6 * 60_000;
    default:
      return 6 * 60_000;
  }
}

/**
 * How long the whole boot may take, from its first step to the last command's last run: the
 * appearance command, the two locale writes, and the `simctl list` that reads the device's state
 * when launchd refuses one. The install runs after it, outside it. A job that recovers must still
 * end within the iPhone job's 180-minute limit, and job 4 took 107 to 116 minutes on recent runs.
 * The boot and the wait together took at most 7 min 34 s on main and 3 minutes in run 46161865658.
 * In the 62 jobs of runs 51380024925, 51444622508, 51519268725 and 51621865062 the two writes
 * took at most 1 min 2 s together, and a `simctl list` at most 10 s. So the longest recovery on
 * the figures above boots for 7 min 30 s, waits 6 minutes until the wait is stopped, shuts down
 * for 3 min 37 s, boots and waits for 7 min 34 s, runs the appearance command for 3 min 47 s and
 * the writes for 1 min 2 s: 29 min 30 s. Thirty leaves 30 s to spare. It would not fit if the
 * appearance command took all of main's 4 min 47 s for it and the install (30 min 30 s). One from
 * a device found shutting down, whose wait takes as long as that shutdown, takes
 * 7:34 + 3:47 + 3:37 + 7:34 + 3:47 + 1:02 = 27 min 21 s. One whose last write launchd refused
 * also runs the writes and a `simctl list` before its shutdown: 28 min 33 s. A boot more that
 * also has a stopped command may not fit at these figures, and then fails saying the budget ran
 * out.
 */
const BUDGET_MS = 30 * 60_000;

/** How long the wait for a device that is shutting down pauses before it asks again. */
const PAUSE_MS = 5_000;

/** Whether its time limit stopped this run, whatever its status. */
function stopped(result: SimctlResult): boolean {
  return (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
}

/**
 * Run one step within `limitMs`. A run a signal ended or that never started fails here; one its
 * limit stopped is returned for `stopped` to find.
 */
function attempt(run: SimctlRun, args: string[], limitMs: number): SimctlResult {
  const result = run(args, limitMs);
  if (stopped(result)) return result;
  const command = `simctl ${args.join(" ")}`;
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.signal) throw new Error(`${command}: ended by ${result.signal}`);
  return result;
}

/**
 * The lines the wait prints that are quoted when it is stopped: the device it watches, its boot
 * status, the state it is waiting on and how long data migration has taken. A plugin's reason is
 * cut to the plugin's bundle name. Any other line could hold a path or a secret, so it is dropped.
 */
const STATUS_LINES = [
  /^Monitoring boot status for [A-Za-z0-9 ]+ \([0-9A-F-]+\)\.$/,
  /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}\] Status=\d+, isTerminal=(?:YES|NO), Elapsed=\d+:\d\d\.$/,
  /^Waiting on [A-Za-z ]+$/,
  /^Migration Elapsed:\d+:\d\d seconds$/,
];

/** One line the wait printed, as it may be quoted, or `undefined` when it may not be. */
function statusLine(line: string): string | undefined {
  const plugin = /^Reason:Running plugin ([A-Za-z0-9.-]+)(?: \(|$)/.exec(line);
  if (plugin) return `Reason:Running plugin ${plugin[1]}`;
  return STATUS_LINES.some((known) => known.test(line)) ? line : undefined;
}

/**
 * What a stopped step's note says it printed. For the wait, its last four status lines, at most
 * 300 characters; nothing it printed is quoted for any other step.
 */
function printed(args: string[], stdout: string): string {
  if (args[0] !== "bootstatus") return "";
  const lines = stdout
    .split("\n")
    .map((line) => statusLine(line.trim()))
    .filter((line) => line !== undefined)
    .slice(-4)
    .join(" / ");
  if (!lines) return " after printing no status lines";
  return ` after printing "${lines.length > 300 ? `…${lines.slice(-299)}` : lines}"`;
}

/** Runs one step within its limit, or `most` if less; `undefined` when that limit stopped it. */
type Attempt = (args: string[], most?: number) => SimctlResult | undefined;

/**
 * Runs one step of `bootDevice` within its limit. A stop fails the run, except that with `again` a
 * step runs once more, if the run has not already spent that once.
 */
type Step = (args: string[], again?: boolean) => SimctlResult;

/** A run's output, or an error that names the command and holds what simctl said. */
function output(args: string[], result: SimctlResult): string {
  if (result.status === 0) return result.stdout;
  throw new Error(`simctl ${args.join(" ")}: ${result.stderr.trim()}`);
}

/** Boot the device. One that is already booted counts: a second boot fails on it. */
function boot(udid: string, step: Step) {
  const args = ["boot", udid];
  const result = step(args);
  if (result.status !== 0 && /current state: Booted\b/.test(result.stderr)) return;
  output(args, result);
}

/** Shut the device down. One that is already shut down counts. */
function shutDown(udid: string, step: Step) {
  const args = ["shutdown", udid];
  const result = step(args);
  if (result.status !== 0 && /current state: Shutdown\b/.test(result.stderr)) return;
  output(args, result);
}

/**
 * Wait until the device says it has booted, and log what the wait printed. Whether it did before
 * its limit stopped it.
 */
function waitForBoot(udid: string, run: Attempt, log: (line: string) => void): boolean {
  const args = ["bootstatus", udid, "-b"];
  const result = run(args);
  if (!result) return false;
  const printed = output(args, result).trim();
  if (printed) log(printed);
  return true;
}

type NotBooted = { state: "Shutdown" | "Shutting Down" } | { state: undefined };

/**
 * Whether a command failed because the device was not booted: either CoreSimulator's lookup
 * refusal (which already names `Shutdown` or `Shutting Down`) or launchd's spawn refusal (#2043),
 * which does not name the state so `simctl list` must read it.
 */
function foundNotBooted(result: SimctlResult): NotBooted | undefined {
  if (result.status === 0) return undefined;
  const lookup = /Unable to lookup in current state: (Shutdown|Shutting Down)\b/.exec(
    result.stderr,
  );
  if (lookup) return { state: lookup[1] as "Shutdown" | "Shutting Down" };
  if (/Process spawn via launchd failed because device is not booted\b/.test(result.stderr))
    return { state: undefined };
  return undefined;
}

/**
 * The device's state from `simctl list devices <udid> -j`, `"not listed"` when valid JSON omits
 * it, or `undefined` when the output could not be read.
 */
function listedState(stdout: string, udid: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || !("devices" in parsed)) return undefined;
  const { devices } = parsed as { devices?: unknown };
  if (!devices || typeof devices !== "object") return undefined;
  const target = udid.toUpperCase();
  for (const list of Object.values(devices as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const { udid: id, state } = entry as { udid?: unknown; state?: unknown };
      if (typeof id !== "string" || id.toUpperCase() !== target) continue;
      if (typeof state !== "string") return undefined;
      const trimmed = state.trim();
      // Only CoreSimulator's plain state names may be quoted in CI logs.
      return /^[A-Za-z][A-Za-z ]*$/.test(trimmed) ? trimmed : undefined;
    }
  }
  return "not listed";
}

/**
 * Boot the device, wait for it, and run `commands` in order, each of which must give the same
 * result however often it runs. If the wait is stopped at its limit, shut the
 * device down, boot it once more and wait again before running the commands. If a command finds the
 * device not booted, read its state with `simctl list` when stderr did not name it, wait for or run
 * a shutdown unless it is already `Shutdown`, boot it once more, wait, and redo the commands from
 * the first. A run has one boot more, for whichever of these comes first; a device that still is
 * not booted, one that does not reach `Shutdown`, or a second wait that is stopped, fails with
 * every state and stop. A post-boot command stopped at its limit runs once more, once per run; a
 * boot, list, or shutdown stopped at its limit, or a second stopped command, fails with every stop.
 * Each step runs within its own limit or the time left in the boot's budget, whichever is less, and
 * logs how long it took. A step the budget stopped, or one with no time left, fails with every
 * state and stop.
 */
export function bootDevice(
  udid: string,
  commands: readonly string[][],
  run: SimctlRun,
  log: (line: string) => void = console.log,
  // Monotonic, so a change of the system clock can't move the budget, in whole milliseconds.
  now: () => number = () => Math.floor(performance.now()),
  // Blocks, as each step does.
  pause: (ms: number) => void = (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
): void {
  const deadline = now() + BUDGET_MS;
  const seen: string[] = [];
  /** Failures that already say what was seen. */
  const said = new WeakSet<Error>();
  const failure = (what: string) => {
    const error = new Error(`${what}: ${seen.join(", then ")}.`);
    said.add(error);
    return error;
  };
  const noAnswer = () => failure(`CoreSimulator did not answer for the Simulator device ${udid}`);
  const notBooted = () => failure(`The Simulator device ${udid} is not booted`);
  const notShutDown = () => failure(`The Simulator device ${udid} did not reach Shutdown`);
  const outOfTime = () =>
    failure(
      `The ${BUDGET_MS / 60_000}-minute budget for booting the Simulator device ${udid} ran out`,
    );
  const runStep: Attempt = (args, most = limit(args)) => {
    const simctl = `simctl ${args.join(" ")}`;
    const started = now();
    const left = deadline - started;
    if (left <= 0) {
      seen.push(`no time was left for ${simctl}`);
      throw outOfTime();
    }
    const limitMs = Math.min(most, left);
    const result = attempt(run, args, limitMs);
    if (!stopped(result)) {
      log(`${simctl} took ${Math.round((now() - started) / 1000)} s`);
      return result;
    }
    seen.push(
      `${simctl} stopped after ${Math.round(limitMs / 1000)} s with no answer` +
        printed(args, result.stdout),
    );
    if (left <= most) throw outOfTime();
    return undefined;
  };
  let mayRunAgain = true;
  const step: Step = (args, again = false) => {
    const result = runStep(args);
    if (result) return result;
    if (!again || !mayRunAgain) throw noAnswer();
    mayRunAgain = false;
    log(`${seen.at(-1)}; running it once more…`);
    return step(args);
  };
  /**
   * Wait until a device found shutting down has reached `Shutdown`, within a shutdown's limit and
   * the time left. In CoreSimulator a device goes on from "Shutting Down" to `Shutdown` in one task
   * on the device's own queue, and a shutdown asked meanwhile runs on that queue after it, so it
   * should find the device shut down, which counts, as one that shuts it down does. One that still
   * finds it shutting down is asked again after a pause. One stopped at its limit is no answer.
   */
  const waitForShutdown = () => {
    const args = ["shutdown", udid];
    const started = now();
    const until = started + limit(args);
    for (let asked = 0; ; asked++) {
      // A pause can overrun on a loaded machine. Past the budget, `runStep` says so itself.
      const left = until - now();
      if (left <= 0 && until < deadline) throw notShutDown();
      const result = runStep(args, left);
      if (!result) throw notShutDown();
      if (result.status === 0 || /current state: Shutdown\b/.test(result.stderr)) return;
      if (!/current state: Shutting Down\b/.test(result.stderr)) output(args, result);
      // One note for all the answers that it is still shutting down.
      if (asked > 0) seen.pop();
      seen.push(
        `simctl ${args.join(" ")} found it still shutting down after ` +
          `${Math.round((now() - started) / 1000)} s`,
      );
      if (Math.min(until, deadline) - now() <= PAUSE_MS)
        throw until < deadline ? notShutDown() : outOfTime();
      pause(PAUSE_MS);
    }
  };

  const readState = (): string | undefined => {
    const result = runStep(["list", "devices", udid, "-j"]);
    if (!result) throw noAnswer();
    if (result.status !== 0) return undefined;
    return listedState(result.stdout, udid);
  };

  // At most twice: the second time round is the one boot more.
  let rebooted = false;
  const bootAndRun = (): boolean => {
    boot(udid, step);
    if (!waitForBoot(udid, runStep, log)) {
      if (rebooted) throw noAnswer();
      rebooted = true;
      log(
        `The device ${udid} did not finish booting (${seen.at(-1)}); ` +
          "shutting it down and booting it once more…",
      );
      shutDown(udid, step);
      return false;
    }
    for (const args of commands) {
      const result = step(args, true);
      const refusal = foundNotBooted(result);
      if (!refusal) {
        output(args, result);
        continue;
      }
      const when = rebooted ? "booting once more" : "its boot";
      let state: string | undefined;
      if (refusal.state) {
        state = refusal.state;
        seen.push(
          `simctl ${args.join(" ")} found it ${state === "Shutting Down" ? "shutting down" : "shut down"} ` +
            `after ${when}`,
        );
      } else {
        // Record the refusal before reading the state so a timeout or error in `simctl list` keeps it.
        seen.push(`simctl ${args.join(" ")} found it not booted after ${when}`);
        state = readState();
        const detail =
          state === "not listed" ? "not listed" : state ? `state: ${state}` : "state unknown";
        seen[seen.length - 1] =
          `simctl ${args.join(" ")} found it not booted (${detail}) after ${when}`;
      }
      if (rebooted) throw notBooted();
      rebooted = true;
      const action =
        state === "Shutdown"
          ? ""
          : state === "Shutting Down"
            ? "waiting for it to shut down and "
            : "shutting it down and ";
      log(`The device ${udid} is not booted (${seen.at(-1)}); ${action}booting it once more…`);
      if (state !== "Shutdown") waitForShutdown();
      return false;
    }
    return true;
  };
  try {
    while (!bootAndRun());
  } catch (error) {
    // A step that failed for another reason keeps what was seen before it, the reason a boot more
    // was tried among it.
    if (!(error instanceof Error) || said.has(error) || seen.length === 0) throw error;
    throw new Error(`${error.message.replace(/\.$/, "")}, after ${seen.join(", then ")}.`, {
      cause: error,
    });
  }
}

/**
 * How long one install may take before it is killed. Since #1080 timed it on its own,
 * `simctl install` took 23 to 113 s in 8 iPhone jobs (runs 46173634919 and 46180648381), and the
 * log's timestamps give 22 to 89 s in run 46161865658. Before that it was timed only together with
 * the appearance command, which took 66 to 227 s alone in those 8 jobs: the two took 25 s to
 * 6 min 58 s in 579 iPhone jobs on 27 and 28 November, 3 min 4 s at the median. Eight minutes is
 * longer than the slowest of those, so it would have stopped none of their installs, and over four
 * times the longest install timed on its own. With its one more run after a crash, the install
 * holds the job for at most 16 minutes; on main it had no limit.
 */
const INSTALL_MS = 8 * 60_000;

/**
 * The crash in #1085. `simctl` itself ended on this uncaught exception while it opened the default
 * device set: the stack had `-[SimDeviceSet addDevicePairAsync:]`, from a "device pair added" notice
 * with no pair in it, under `-[SimServiceContext defaultDeviceSetWithError:]`. `simctl` finds the
 * device it installs on in that set, so the install had not begun. Only these two fixed parts are
 * quoted: the rest of what the crash printed holds paths.
 */
const CRASH = {
  exception: "NSInternalInconsistencyException",
  reason: "Invalid parameter not satisfying: devicePair",
};

/** Whether a run that ended by itself is that crash: an exit status, or SIGABRT, with its text. */
function crashed(result: SimctlResult): boolean {
  const failed = result.signal ? result.signal === "SIGABRT" : result.status !== 0;
  return failed && result.stderr.includes(CRASH.exception) && result.stderr.includes(CRASH.reason);
}

/**
 * Install the app at `app` on the device, each run within its limit, and log how long each run that
 * ended by itself took. A run that ends with the crash in #1085 runs once more: it crashed before
 * the install began, and installing the same build again gives the same result as installing it
 * once. A run stopped at its limit, one that never started or that another signal ended, any other
 * failure, or a second crash fails with everything seen. A crash's note quotes only the exception's
 * name and reason, never what it printed or the app's path.
 */
export function installApp(
  udid: string,
  app: string,
  run: SimctlRun,
  log: (line: string) => void = console.log,
  now: () => number = () => Math.floor(performance.now()),
): void {
  const args = ["install", udid, app];
  const simctl = `simctl install ${udid}`;
  const seen: string[] = [];
  /** `what` failed, after what was seen before it. */
  const failure = (what: string) =>
    new Error(seen.length ? `${what.replace(/\.$/, "")}, after ${seen.join(", then ")}.` : what);
  for (let runs = 1; ; runs++) {
    const started = now();
    const result = run(args, INSTALL_MS);
    if (stopped(result)) {
      seen.push(`${simctl} stopped after ${INSTALL_MS / 1000} s with no answer`);
      throw new Error(
        `CoreSimulator did not answer for the Simulator device ${udid}: ${seen.join(", then ")}.`,
      );
    }
    if (result.error) throw failure(`${simctl}: ${result.error.message}`);
    log(`${simctl} took ${Math.round((now() - started) / 1000)} s`);
    if (crashed(result)) {
      seen.push(`${simctl} crashed with ${CRASH.exception}, "${CRASH.reason}"`);
      if (runs === 2)
        throw new Error(
          `The app could not be installed on the Simulator device ${udid}: ${seen.join(", then ")}.`,
        );
      log(`${seen.at(-1)}; running it once more…`);
      continue;
    }
    if (result.signal) throw failure(`${simctl}: ended by ${result.signal}`);
    // Any other failure says what `output` says for the boot's steps.
    if (result.status !== 0) throw failure(`simctl ${args.join(" ")}: ${result.stderr.trim()}`);
    return;
  }
}
