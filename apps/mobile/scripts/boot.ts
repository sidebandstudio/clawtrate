// Booting the checks' Simulator device, and keeping it booted until its first command has run
// (#1077). On a hosted runner `simctl bootstatus -b` once said the device was already booted, and
// the next command found it shut down. So the device's state is read back after the wait, and the
// first command that uses the device is watched for CoreSimulator's "Shutdown" error, since the
// device can shut down just after a read that found it booted. Either way the device is booted
// once more, once per run, and that one command is run once more; a device that still is not
// booted fails the run with every state it was found in. Every step has a time limit, and a run
// that did not end by itself is a failure, never an answer.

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
 * How long one step may take. Booting a new device on a loaded runner can take a minute or more,
 * and the wait for it covers the device's first start, so they get longer than a read or a
 * setting, which is answered in seconds.
 */
function limit(args: string[]): number {
  switch (args[0]) {
    case "boot":
      return 2 * 60_000;
    case "bootstatus":
      return 5 * 60_000;
    default:
      return 60_000;
  }
}

/** Run one step within its limit. A run that was stopped, killed or never started fails here. */
function attempt(run: SimctlRun, args: string[]): SimctlResult {
  const limitMs = limit(args);
  const result = run(args, limitMs);
  const command = `simctl ${args.join(" ")}`;
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
    throw new Error(`${command}: stopped after ${limitMs / 1000} s with no answer`);
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.signal) throw new Error(`${command}: ended by ${result.signal}`);
  return result;
}

/** A run's output, or an error that names the command and holds what simctl said. */
function output(args: string[], result: SimctlResult): string {
  if (result.status === 0) return result.stdout;
  throw new Error(`simctl ${args.join(" ")}: ${result.stderr.trim()}`);
}

/** Boot the device. One that is already booted counts: a second boot fails on it. */
function boot(udid: string, run: SimctlRun) {
  const args = ["boot", udid];
  const result = attempt(run, args);
  if (result.status !== 0 && /current state: Booted\b/.test(result.stderr)) return;
  output(args, result);
}

/** Wait until the device says it has booted, and log what the wait printed. */
function waitForBoot(udid: string, run: SimctlRun, log: (line: string) => void) {
  const args = ["bootstatus", udid, "-b"];
  const printed = output(args, attempt(run, args)).trim();
  if (printed) log(printed);
}

/** The device's state as the device list gives it, such as `Booted` or `Shutdown`. */
function state(udid: string, run: SimctlRun): string {
  const args = ["list", "devices", "-j"];
  const result = attempt(run, args);
  if (result.status !== 0)
    throw new Error(
      `Could not read whether the Simulator device ${udid} is booted: ` +
        `simctl ${args.join(" ")}: ${result.stderr.trim()}`,
    );
  const { devices } = JSON.parse(result.stdout) as {
    devices: { [runtime: string]: Array<{ udid: string; state: string }> };
  };
  return (
    Object.values(devices)
      .flat()
      .find((d) => d.udid === udid)?.state ?? "not listed"
  );
}

/** Whether a command failed because CoreSimulator found the device shut down. */
function foundShutDown(result: SimctlResult): boolean {
  return result.status !== 0 && /Unable to lookup in current state: Shutdown\b/.test(result.stderr);
}

/**
 * Boot the device, wait for it, confirm it reads `Booted`, and run `command`, the first one that
 * uses it. If it reads anything else, or `command` finds it shut down, boot it once more, wait,
 * and confirm again; that happens once per run. A command that found it shut down then runs once
 * more. A device that still is not booted fails with every state it was found in.
 */
export function bootDevice(
  udid: string,
  command: string[],
  run: SimctlRun,
  log: (line: string) => void = console.log,
): void {
  const seen: string[] = [];
  const notBooted = () =>
    new Error(`The Simulator device ${udid} is not booted: ${seen.join(", then ")}.`);
  let rebooted = false;
  /** Boot, wait and read the state back, noting it. Whether the device reads `Booted`. */
  const bootAndRead = () => {
    boot(udid, run);
    waitForBoot(udid, run, log);
    const read = state(udid, run);
    seen.push(`it read ${read} after ${rebooted ? "booting once more" : "its boot"}`);
    return read === "Booted";
  };
  const bootOnceMore = () => {
    if (rebooted) throw notBooted();
    log(`The device ${udid} is not booted (${seen.at(-1)}); booting it once more…`);
    rebooted = true;
    if (!bootAndRead()) throw notBooted();
  };
  const noteShutDown = () => seen.push(`simctl ${command.join(" ")} found it shut down`);

  if (!bootAndRead()) bootOnceMore();
  const first = attempt(run, command);
  if (!foundShutDown(first)) {
    output(command, first);
    return;
  }
  noteShutDown();
  bootOnceMore();
  const second = attempt(run, command);
  if (foundShutDown(second)) {
    noteShutDown();
    throw notBooted();
  }
  output(command, second);
}
