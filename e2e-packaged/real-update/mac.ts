// What the real update check asks this Mac about the app: its windows, its Dock icon, and to close
// its window.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isWindowOf, type SeenWindow } from "./verdict.ts";

/** The windows on screen, from the window server: nothing in the app is touched. */
export async function listWindows(): Promise<SeenWindow[]> {
  const script = join(import.meta.dirname, "..", "first-run", "window-server.js");
  const args = ["-l", "JavaScript", script];
  return JSON.parse(
    execFileSync("/usr/bin/osascript", args, { encoding: "utf8", timeout: 20_000 }),
  ) as SeenWindow[];
}

/** Whether process `pid` has a Dock icon, as Launch Services says; null when it doesn't say. */
export function dockIcon(pid: number): boolean | null {
  try {
    const args = ["info", "-only", "ApplicationType", String(pid)];
    const said = execFileSync("/usr/bin/lsappinfo", args, { encoding: "utf8", timeout: 10_000 });
    const type = /="(\w+)"/.exec(said)?.[1];
    return type === undefined ? null : type === "Foreground";
  } catch {
    return null;
  }
}

/**
 * Closes the app's window as a person does, with File › Close Window, and waits until it is off the
 * screen. False when it is still there after three tries, or the windows can't be listed.
 */
export async function closeWindow(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 3; tries += 1) {
    try {
      execFileSync(
        "/usr/bin/osascript",
        [
          "-e",
          `tell application "System Events" to tell (first application process whose unix id is ${pid})
            set frontmost to true
            click menu item "Close Window" of menu "File" of menu bar 1
          end tell`,
        ],
        { timeout: 12_000 },
      );
    } catch (error) {
      console.error(String(error));
    }
    for (let looks = 0; looks < 5; looks += 1) {
      const windows = await listWindows().catch(() => null);
      if (windows !== null && !windows.some(isWindowOf(pid))) return true;
      await sleep(500);
    }
  }
  return false;
}
