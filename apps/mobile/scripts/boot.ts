// Booting the checks' Simulator device, and keeping it booted until its first command has run
// (#1077). On a hosted runner `simctl bootstatus -b` once said the device was already booted, and
// the next command found it shut down. So that first command is watched for CoreSimulator's
// "Shutdown" error. When it finds the device shut down, the device is booted once more, once per
// run, and the command is run once more; a device that still is not booted fails the run with
// every state it was found in. The device's state is not read before the command: the device can
// shut down just after a read that found it booted, and the only state a second boot recovers
// from is `Shutdown`, which the command finds too. Every step has a time limit, and a run that did
// not end by itself is never an answer. The command gives the same result however often it runs,
// so it runs once more when its limit stopped it. Any other stop, or a second one, fails the run,
// naming every step that was stopped.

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
 * How long any one step may take. On a hosted runner CoreSimulator can take minutes to answer
 * after a boot. On main's iPhone jobs a boot took 2 min 17 s to 3 min 38 s (18 jobs), and the
 * appearance and install commands after the wait took 48 s to 4 min 47 s together, about 3 minutes
 * at the median (19 jobs). In run 46153027597 the first command after the wait got no answer within
 * a minute on all four jobs, and the wait itself, the first command after the boot, took over a
 * minute to say the device was booted. So every step gets 6 minutes, more than the slowest of these.
 */
const LIMIT_MS = 6 * 60_000;

/**
 * Run one step within its limit. `undefined` when the limit stopped it, whatever its status. A
 * run a signal ended or that never started fails here.
 */
function attempt(run: SimctlRun, args: string[]): SimctlResult | undefined {
  const result = run(args, LIMIT_MS);
  const command = `simctl ${args.join(" ")}`;
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") return undefined;
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.signal) throw new Error(`${command}: ended by ${result.signal}`);
  return result;
}

/** Runs one step of `bootDevice` within its limit; `again` runs it once more if the limit stopped it. */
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

/** Wait until the device says it has booted, and log what the wait printed. */
function waitForBoot(udid: string, step: Step, log: (line: string) => void) {
  const args = ["bootstatus", udid, "-b"];
  const printed = output(args, step(args)).trim();
  if (printed) log(printed);
}

/** Whether a command failed because CoreSimulator found the device shut down. */
function foundShutDown(result: SimctlResult): boolean {
  return result.status !== 0 && /Unable to lookup in current state: Shutdown\b/.test(result.stderr);
}

/**
 * Boot the device, wait for it, and run `command`, the first one that uses it, which must give the
 * same result however often it runs. If `command` finds the device shut down, boot it once more,
 * wait, and run `command` once more; that happens once per run. A device that still is not booted
 * fails with every state it was found in. `command` stopped at its limit runs once more; a boot or
 * a wait stopped at its limit, or `command` stopped twice, fails with every stop.
 */
export function bootDevice(
  udid: string,
  command: string[],
  run: SimctlRun,
  log: (line: string) => void = console.log,
): void {
  const seen: string[] = [];
  const failure = (what: string) => new Error(`${what}: ${seen.join(", then ")}.`);
  const step: Step = (args, again = false) => {
    const result = attempt(run, args);
    if (result) return result;
    seen.push(`simctl ${args.join(" ")} stopped after ${LIMIT_MS / 1000} s with no answer`);
    if (!again) throw failure(`CoreSimulator did not answer for the Simulator device ${udid}`);
    log(`${seen.at(-1)}; running it once more…`);
    return step(args);
  };
  const shutDown = (after: string) =>
    seen.push(`simctl ${command.join(" ")} found it shut down after ${after}`);

  boot(udid, step);
  waitForBoot(udid, step, log);
  const first = step(command, true);
  if (!foundShutDown(first)) {
    output(command, first);
    return;
  }
  shutDown("its boot");
  log(`The device ${udid} is not booted (${seen.at(-1)}); booting it once more…`);
  boot(udid, step);
  waitForBoot(udid, step, log);
  const second = step(command, true);
  if (foundShutDown(second)) {
    shutDown("booting once more");
    throw failure(`The Simulator device ${udid} is not booted`);
  }
  output(command, second);
}
