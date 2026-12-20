import type { ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { stopElectron } from "../apps/desktop/test/update/stop-electron.ts";

const transient = new Set(["EBUSY", "ENOTEMPTY", "EPERM", "EMFILE", "ENFILE"]);
if (process.platform === "win32") transient.add("EACCES");

/** Each launch stops before its shared profile and temporary build go away. */
export function updateAppCleanup(dir: string, remove = rm) {
  const cleanup = new AsyncDisposableStack();
  const apps = new Set<ChildProcess>();
  cleanup.defer(async () => {
    // The stack still runs this after a failed stop. Leave the live app's
    // files alone and let the stack report the stop error.
    if (apps.size) return;

    // Windows can still hold a file after Electron exits. Retry the whole
    // tree asynchronously, with at most 3.6 seconds of backoff (#577).
    for (let retry = 0; ; retry++) {
      try {
        await remove(dir, { recursive: true, force: true });
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (!code || !transient.has(code) || retry === 8) throw error;
        await pause(100 * (retry + 1));
      }
    }
  });

  function track(app: ChildProcess) {
    apps.add(app);
    cleanup.defer(async () => {
      await stopElectron(app);
      apps.delete(app);
    });
  }
  return { cleanup, track };
}
