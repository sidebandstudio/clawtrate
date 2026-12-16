// Trackpad feedback on a Mac: the page names a moment (`HapticKind`), and the main process asks the
// trackpad for that moment's pattern through the small native module packaging builds into the app
// (packaging/haptics.ts). Only the window in front, the key window of the active app, gets any, only
// while the Mac's own setting for trackpad haptic feedback is on, and never in quick succession.
// Elsewhere, and in a build without the module, nothing happens.

import type { HapticKind } from "@clawtrate/core";
import { join } from "node:path";

/** The module's file in the Mac app's Helpers folder. */
export const HAPTICS_FILE = "ClawtrateHaptics.node";

/** The trackpad's pattern for each moment: 0 alignment, 1 a level change, 2 generic. */
const PATTERNS: Record<HapticKind, number> = { align: 0, lift: 1, return: 1, confirm: 2 };

/** The least time after the last feedback before the next one: longer for a step along a scale. */
export const HAPTIC_GAP_MS = { align: 68, other: 45 } as const;

/**
 * The native module, or a stand-in in a test: `perform` asks the trackpad for a pattern, and
 * `forceClick` reads the Mac's own setting for force click and haptic feedback, only ever reading
 * it: true, false, or null where it was never set (on, the Mac's default).
 */
export type NativeHaptics = { perform(pattern: number): unknown; forceClick(): unknown };

/**
 * What the page's haptic calls do: a moment named as a kind word, for the window it came from. It
 * reaches the trackpad when the window is focused (on a Mac, the key window of the active app), the
 * Mac's setting is not off (read at each one, so a change counts at once), and enough time has passed
 * since the last one, by the clock given. Says whether it did.
 */
export function hapticGate(native: NativeHaptics, now: () => number) {
  let last = -Infinity;
  return (raw: unknown, window: { isFocused(): boolean }): boolean => {
    if (typeof raw !== "string" || !Object.hasOwn(PATTERNS, raw)) return false;
    const kind = raw as HapticKind;
    if (!window.isFocused()) return false;
    if (native.forceClick() === false) return false;
    const at = now();
    if (at - last < (kind === "align" ? HAPTIC_GAP_MS.align : HAPTIC_GAP_MS.other)) return false;
    last = at;
    native.perform(PATTERNS[kind]);
    return true;
  };
}

/**
 * The native module in the Mac app's Helpers folder, beside `resources` (the app's Resources folder),
 * loaded into this process, or null where it isn't there or doesn't load (a
 * development build, or another system), and the app goes on without feedback.
 */
export function loadHaptics(
  resources: string,
  open: (module: { exports: unknown }, file: string) => void = process.dlopen,
): NativeHaptics | null {
  try {
    const loaded = { exports: {} as { perform?: unknown; forceClick?: unknown } };
    open(loaded, join(resources, "..", "Helpers", HAPTICS_FILE));
    const { perform, forceClick } = loaded.exports;
    return typeof perform === "function" && typeof forceClick === "function"
      ? { perform: (pattern) => perform(pattern), forceClick: () => forceClick() }
      : null;
  } catch {
    return null;
  }
}
