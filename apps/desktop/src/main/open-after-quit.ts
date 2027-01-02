import { spawn } from "node:child_process";

/**
 * Opens `app` once the process `pid` has ended: before that, macOS would bring this one forward.
 * False when what waits for it couldn't start.
 */
export function openAfterQuit(app: string, pid = process.pid, open = "/usr/bin/open"): boolean {
  const wait = 'while /bin/kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done; exec "$3" "$2"';
  const waiting = spawn("/bin/sh", ["-c", wait, "sh", String(pid), app, open], {
    detached: true,
    stdio: "ignore",
  }).on("error", () => {});
  waiting.unref();
  return waiting.pid !== undefined;
}
