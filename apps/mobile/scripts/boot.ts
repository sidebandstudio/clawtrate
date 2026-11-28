// Booting the checks' Simulator device, and confirming it is booted before anything uses it
// (#1077). On a hosted runner `simctl bootstatus -b` once said the device was already booted, and
// the next command found it shut down. So the device's state is read back after the wait. A device
// that is not booted then is booted once more, with a time limit, and one that still is not fails
// the run with both states it read.

/** How one `xcrun simctl` run ended. `error` is set when it could not start or ran out of time. */
export type SimctlResult = { status: number | null; stdout: string; stderr: string; error?: Error };

/** Runs `xcrun simctl <args>`, stopped after `timeout` milliseconds when one is given. */
export type SimctlRun = (args: string[], timeout?: number) => SimctlResult;

/** How long the second boot, and the wait for it, may each take. */
export const REBOOT_LIMIT_MS = 180_000;

/** A failed run in words: the command, and its error or what simctl printed. */
function failure(args: string[], result: SimctlResult): string {
  return `simctl ${args.join(" ")}: ${result.error?.message ?? result.stderr.trim()}`;
}

/** A run's output, or an error that names the command and says why it failed. */
function output(args: string[], result: SimctlResult): string {
  if (result.status === 0) return result.stdout;
  throw new Error(failure(args, result));
}

/** Boot the device. One that is already booted counts: a second boot fails on it. */
function boot(udid: string, run: SimctlRun, timeout?: number) {
  const args = ["boot", udid];
  const result = run(args, timeout);
  if (result.status !== 0 && /current state: Booted\b/.test(result.stderr)) return;
  output(args, result);
}

/** Wait until the device says it has booted, and log what the wait printed. */
function waitForBoot(udid: string, run: SimctlRun, log: (line: string) => void, timeout?: number) {
  const args = ["bootstatus", udid, "-b"];
  const printed = output(args, run(args, timeout)).trim();
  if (printed) log(printed);
}

/** The device's state as the device list gives it, such as `Booted` or `Shutdown`. */
function state(udid: string, run: SimctlRun): string {
  const args = ["list", "devices", "-j"];
  const result = run(args);
  if (result.status !== 0)
    throw new Error(
      `Could not read whether the Simulator device ${udid} is booted: ${failure(args, result)}`,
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

/**
 * Boot the device, wait for it, and confirm it reads `Booted`. If it reads anything else, boot
 * it once more and wait, each within REBOOT_LIMIT_MS, and confirm again. If it still is not
 * booted, fail with both states it read.
 */
export function bootDevice(
  udid: string,
  run: SimctlRun,
  log: (line: string) => void = console.log,
): void {
  boot(udid, run);
  waitForBoot(udid, run, log);
  const first = state(udid, run);
  if (first === "Booted") return;
  log(`The device ${udid} reads ${first} after its boot; booting it once more…`);
  boot(udid, run, REBOOT_LIMIT_MS);
  waitForBoot(udid, run, log, REBOOT_LIMIT_MS);
  const second = state(udid, run);
  if (second === "Booted") return;
  throw new Error(
    `The Simulator device ${udid} is not booted: it read ${first} after its boot, ` +
      `and ${second} after booting once more.`,
  );
}
