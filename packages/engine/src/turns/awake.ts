// How long this computer was awake, which is what a run's time limit counts. Node's own clocks don't
// say it on every system: `process.hrtime` stands still in a sleep on Linux (`CLOCK_MONOTONIC`), and
// goes on in one on a Mac (`mach_continuous_time`) and on Windows (`QueryPerformanceCounter`).
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TurnClock } from "./runner.ts";

/** macOS's `CLOCK_UPTIME_RAW`, by its number in `<time.h>`: it stands still while the Mac sleeps. */
const MAC = ["-MTime::HiRes=clock_gettime", "-e", "print clock_gettime(8)"];
/** Windows' count of 100 ns that leaves out sleep and hibernation, with no compiler started for it. */
const WINDOWS = String.raw`
$ErrorActionPreference = 'Stop'
$type = [AppDomain]::CurrentDomain.DefineDynamicAssembly(
  [Reflection.AssemblyName]'Awake', [Reflection.Emit.AssemblyBuilderAccess]::Run
).DefineDynamicModule('Awake').DefineType('Kernel', 'Public, Class')
$type.DefinePInvokeMethod('QueryUnbiasedInterruptTime', 'kernel32.dll', 'Public, Static, PinvokeImpl',
  'Standard', [Int32], [Type[]]@([UInt64].MakeByRefType()), 'Winapi', 'Unicode'
).SetImplementationFlags('PreserveSig')
$Kernel = $type.CreateType()
$time = [UInt64]0
if ($Kernel::QueryUnbiasedInterruptTime([ref]$time) -eq 0) { exit 1 }
[Console]::Out.Write($time)
`;
/** A reading that takes longer is given up: a run held to its limit never waits on it for ever. */
export const AWAKE_WAIT_MS = 20_000;
const run = async (file: string, args: readonly string[], env: Record<string, string>) =>
  (await promisify(execFile)(file, args, { env, timeout: 15_000, windowsHide: true })).stdout;

/**
 * The milliseconds this computer was awake since it started, by the system's own clock for it;
 * undefined when the system can't say.
 */
export async function readAwake(): Promise<number | undefined> {
  try {
    if (process.platform === "darwin") {
      return Number.parseFloat(await run("/usr/bin/perl", MAC, {})) * 1000 || undefined;
    }
    if (process.platform === "win32") {
      const root = realpathSync.native("\\\\?\\GLOBALROOT\\SystemRoot");
      const said = await run(
        join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(WINDOWS, "utf16le").toString("base64"),
        ],
        { SystemRoot: root },
      );
      return Number.parseInt(said, 10) / 10_000 || undefined;
    }
    return Number(process.hrtime.bigint() / 1_000_000n);
  } catch {
    return undefined;
  }
}

/** The time the engine's runs are held to: a sleep is out of it once `look` has read of it. */
export interface AwakeTime {
  /** A count of milliseconds, only to compare with another one of the same process. */
  now(): number;
  /** Since this computer started: how long it was awake, and how long that is; undefined unread. */
  sinceStart(): { awake: number; up: number } | undefined;
  /**
   * Reads how long this computer was awake. `anew`: from here on, whatever it slept before.
   * `fix` gets the sleep it found, to take off a time taken from `now` before it was known. `late`
   * is how long nothing was looked at: that was sleep where the system can't say.
   * Undefined where its clock says nothing of sleep.
   */
  look(anew?: boolean, fix?: (slept: number) => void, late?: number): Promise<void> | undefined;
  /** Whether such a reading is under way. */
  looking(): boolean;
}

export function awakeTime(clock: TurnClock): AwakeTime {
  const elapsed = () => clock.elapsed?.() ?? clock.now();
  let slept = 0;
  const now = () => elapsed() - slept;
  let read: { at: number; awake: number } | undefined;
  let reading: Promise<void> | undefined;
  let again = false;
  let missed = 0;
  const fixes: ((slept: number) => void)[] = [];
  const ask = (awake: Promise<number | undefined>) =>
    new Promise<number | undefined>((resolve) => {
      const cancel = clock.after(AWAKE_WAIT_MS, () => resolve(undefined));
      void awake.then((said) => {
        cancel();
        resolve(said);
      });
    });
  return {
    now,
    sinceStart: () =>
      read && { awake: read.awake + now() - read.at, up: clock.up?.() ?? Number.POSITIVE_INFINITY },
    look(anew = false, fix, late = 0) {
      again ||= anew;
      missed = Math.max(missed, late);
      if (clock.awake === undefined) return undefined;
      if (fix !== undefined) fixes.push(fix);
      return (reading ??= ask(clock.awake()).then((awake) => {
        reading = undefined;
        const before = slept;
        // What it slept while no run went on is no run's.
        if (again) read = undefined;
        if (awake !== undefined && read !== undefined)
          slept = Math.max(slept, elapsed() - read.at - (awake - read.awake));
        else if (!again) slept += missed;
        if (awake !== undefined) read ??= { at: now(), awake };
        again = false;
        missed = 0;
        for (const each of fixes.splice(0)) each(slept - before);
      }));
    },
    looking: () => reading !== undefined,
  };
}
