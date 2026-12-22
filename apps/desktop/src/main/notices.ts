// Keeps a waiting question's notification in Notification Center when the Mac app quits, through
// the small native module packaging builds into the app (packaging/mac/notices.m), since Electron
// takes every notification out as its process ends. Whatever goes wrong here, the quit goes on and
// the notifications go with it.

import { join } from "node:path";

/** The module's file in the Mac app's Helpers folder. */
export const NOTICES_FILE = "ClawtrateNotices.node";

/**
 * The module's one call, from the Helpers folder beside `resources` (the app's Resources folder):
 * the notifications with these ids stay when this process ends. For the end of a quit alone, since
 * nothing in the app can close them after it. Null where the module isn't there or doesn't load.
 */
export function loadNotices(
  resources: string,
  open: (module: { exports: unknown }, file: string) => void = process.dlopen,
): ((ids: string[]) => void) | null {
  try {
    const loaded = { exports: {} as { keep?: unknown } };
    open(loaded, join(resources, "..", "Helpers", NOTICES_FILE));
    const { keep } = loaded.exports;
    if (typeof keep !== "function") return null;
    return (ids) => {
      if (ids.length === 0) return;
      try {
        keep(ids);
      } catch {
        // They go, as they would without the module.
      }
    };
  } catch {
    return null;
  }
}
