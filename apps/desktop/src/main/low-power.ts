// Whether the Mac is in Low Power Mode, for a moving wallpaper and the scenes' motion to hold while
// it is (#3406). Electron reports no such state, so it is read from `pmset -g`: by its full path, with
// no shell and no input, under a short time limit, once at start and once each time macOS posts
// that the power state changed. It is never polled. Anything that can't be read counts as off,
// which leaves the wallpaper playing as it always has.

import { execFile } from "node:child_process";

/** The tool, by its full path: nothing on the PATH is ever run in its place. */
export const PMSET = "/usr/bin/pmset";
/** How long the read may take, in milliseconds; past it, the read counts as off. */
export const PMSET_TIME_LIMIT_MS = 2_000;
/** What macOS posts, on the app's own notification center, when the power state changes. */
export const POWER_STATE_CHANGED = "NSProcessInfoPowerStateDidChangeNotification";

/** The settings in use now: the lines of `pmset -g`'s "Currently in use" section. */
export function inUse(output: string): string[] {
  const lines = output.split(/\r?\n/);
  const start = lines.findIndex((line) => /^Currently in use:\s*$/.test(line));
  if (start < 0) return [];
  const section: string[] = [];
  // The section ends at the next line that isn't indented: another section's heading.
  for (const line of lines.slice(start + 1)) {
    if (line !== "" && !/^\s/.test(line)) break;
    section.push(line);
  }
  return section;
}

/**
 * Whether `pmset -g`'s output says Low Power Mode is on, from its "Currently in use" section only.
 * A Mac with High Power Mode says `powermode N` (0 automatic, 1 low power, 2 high power); any other
 * says `lowpowermode 0` or `1`; some Macs print neither. On when either says 1, whichever comes
 * first; undefined when neither line is there.
 */
export function lowPowerIn(output: string): boolean | undefined {
  let found: boolean | undefined;
  for (const line of inUse(output)) {
    const setting = /^\s*(lowpowermode|powermode)\s+(\d+)\s*$/.exec(line);
    if (setting) found = found === true || setting[2] === "1";
  }
  return found;
}

/** A Low Power Mode line the app understands: each key with the values it is known to take. */
const UNDERSTOOD = /^\s*(?:lowpowermode\s+[01]|powermode\s+[012])\s*$/;

/**
 * Each Low Power Mode line in the settings in use, and whether it is understood: the key, one
 * space-separated value, and that value one the key is known to take. A line that names the key in
 * another shape or with another value is listed as not understood, so a check can tell it from a
 * section without the key at all. The app reads neither as on.
 */
export function lowPowerLines(output: string): { line: string; understood: boolean }[] {
  return inUse(output)
    .filter((line) => /^\s*(lowpowermode|powermode)\b/.test(line))
    .map((line) => ({ line: line.trim(), understood: UNDERSTOOD.test(line) }));
}

/** How `pmset -g` is run: a test passes its own. */
export type RunPmset = (
  file: string,
  args: readonly string[],
  options: { timeout: number; shell: false; windowsHide: true },
  done: (error: Error | null, stdout: string) => void,
) => void;

const run: RunPmset = (file, args, options, done) =>
  void execFile(file, [...args], { ...options, encoding: "utf8" }, (error, stdout) =>
    done(error, String(stdout)),
  );

/** Low Power Mode now: false on anything but a Mac, and whenever it can't be read. */
export function readLowPower(
  platform: NodeJS.Platform = process.platform,
  runPmset: RunPmset = run,
): Promise<boolean> {
  if (platform !== "darwin") return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      runPmset(
        PMSET,
        ["-g"],
        { timeout: PMSET_TIME_LIMIT_MS, shell: false, windowsHide: true },
        (error, stdout) => resolve(error ? false : (lowPowerIn(stdout) ?? false)),
      );
    } catch {
      resolve(false);
    }
  });
}

/** The part of Electron's `systemPreferences` the watch needs. */
export type Notifications = {
  subscribeLocalNotification(event: string, callback: () => void): number;
  unsubscribeLocalNotification(id: number): void;
};

/**
 * Low Power Mode now and as it changes, on a Mac: read once at start and once per change macOS
 * posts, and told to `onChange` only when it differs from the last told. Nothing anywhere else.
 * What it returns stops the watch.
 */
export function watchLowPower(
  onChange: (on: boolean) => void,
  options: {
    platform?: NodeJS.Platform;
    notifications: Notifications;
    read?: () => Promise<boolean>;
  },
): () => void {
  const {
    platform = process.platform,
    notifications,
    read = () => readLowPower(platform),
  } = options;
  if (platform !== "darwin") return () => {};
  let told: boolean | undefined;
  let stopped = false;
  // Each read in the order begun: one that ends after a later one began is not told.
  let latest = 0;
  const look = () => {
    const mine = ++latest;
    void read().then((on) => {
      if (stopped || mine !== latest || on === told) return;
      told = on;
      onChange(on);
    });
  };
  const id = notifications.subscribeLocalNotification(POWER_STATE_CHANGED, look);
  look();
  return () => {
    stopped = true;
    notifications.unsubscribeLocalNotification(id);
  };
}
