// One time zone and one locale for both sides of the iPhone checks (#945). The checks work out the
// times they expect in their own Node process, and the app draws them on the Simulator, so the two
// agree only in the same zone and locale. Neither side's default is fixed: Node takes them from the
// shell that runs `pnpm mobile:check`, and the Simulator takes the Mac's time zone.

import { spawnSync } from "node:child_process";
import type { SimctlResult, SimctlRun } from "./boot.ts";

/** The zone and the locale, as `TZ` and `AppleLocale` name them. */
export const PIN = { zone: "UTC", locale: "en_US" } as const;

/**
 * The checks' variables, over the shell's. Node's ICU takes its default locale from `LC_ALL`, then
 * `LC_MESSAGES`, then `LANG`, and never from `LC_TIME`, so `LC_ALL` decides it whatever else is set.
 */
export const CHECKS_ENV = { TZ: PIN.zone, LC_ALL: `${PIN.locale}.UTF-8` } as const;

/**
 * The Simulator's, on every `xcrun simctl` the run makes. simctl gives what it starts each
 * `SIMCTL_CHILD_<name>` of its own environment as `<name>` (`simctl help boot`, `help launch`). On
 * `simctl boot` that is the device's own environment, which every process started on it inherits
 * until it shuts down: the app, however it starts (simctl, Maestro, the app switcher, a link, or
 * iOS starting it again). On `simctl launch` it is the app's own process too. `deviceSetting`
 * reads the device's back before the app is installed.
 */
export const SIMULATOR_ENV = { SIMCTL_CHILD_TZ: PIN.zone } as const;

/** As long as the boot's commands after it may take (boot.ts). */
const LIMIT_MS = 6 * 60_000;

/** A run's output, or an error naming the command and what ended it. */
function output(args: string[], result: SimctlResult): string {
  if (result.status === 0 && !result.error && !result.signal) return result.stdout;
  const why = result.error?.message ?? (result.signal ? `ended by ${result.signal}` : "");
  throw new Error(`simctl ${args.join(" ")}: ${why || result.stderr.trim()}`);
}

/**
 * Commands that write the device's locale and language in its global domain, which an app reads as
 * it starts. Run once the device has booted and before the app is installed.
 */
export function localeCommands(udid: string): string[][] {
  return [
    ["spawn", udid, "defaults", "write", "-globalDomain", "AppleLocale", "-string", PIN.locale],
    [
      "spawn",
      udid,
      "defaults",
      "write",
      "-globalDomain",
      "AppleLanguages",
      "-array",
      PIN.locale.replace("_", "-"),
    ],
  ];
}

/**
 * The device's locale and language, in its global domain, which an app reads as it starts. Written
 * once the device has booted and before the app is installed.
 */
export function pinLocale(udid: string, run: SimctlRun): void {
  for (const args of localeCommands(udid)) output(args, run(args, LIMIT_MS));
}

/** A side's time zone and locale (BCP 47), each null when it has none. */
export type Setting = { zone: string | null; locale: string | null };

/** The checks' own: what Node's `Intl` takes in a process with the checks' environment. */
export function checksSetting(env: NodeJS.ProcessEnv): Setting {
  const script =
    "const o = Intl.DateTimeFormat().resolvedOptions(); console.log(JSON.stringify([o.timeZone, o.locale]))";
  const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`Node could not say its time zone: ${result.error?.message ?? result.stderr}`);
  const [zone, locale] = JSON.parse(result.stdout) as [string, string];
  return { zone, locale };
}

/**
 * The device's: the `TZ` of its own environment, which the app inherits, and the `AppleLocale` of
 * its global domain. A value simctl finds no answer for is null; a run stopped or ended by a signal
 * fails.
 */
export function deviceSetting(udid: string, run: SimctlRun): Setting {
  const read = (args: string[]) => {
    const result = run(args, LIMIT_MS);
    if (result.error || result.signal) output(args, result);
    return (result.status === 0 && result.stdout.trim()) || null;
  };
  const zone = read(["getenv", udid, "TZ"]);
  const locale = read(["spawn", udid, "defaults", "read", "-globalDomain", "AppleLocale"]);
  return { zone, locale: locale?.replace(/_/g, "-") ?? null };
}

/** One line naming both sides when they differ, or null when they agree. */
export function pinDiffers(checks: Setting, device: Setting): string | null {
  if (checks.zone === device.zone && checks.locale === device.locale) return null;
  const side = ({ zone, locale }: Setting) =>
    `${zone ?? "no TZ"} and ${locale ?? "no AppleLocale"}`;
  return (
    "The Simulator didn't take the checks' time zone and locale (#945): " +
    `the checks have ${side(checks)}, the Simulator has ${side(device)}.`
  );
}
