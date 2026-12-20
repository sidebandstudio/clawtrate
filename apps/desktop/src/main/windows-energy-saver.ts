import { spawn, type ChildProcess } from "node:child_process";
import { win32 } from "node:path";

const STARTUP_MS = 10_000;
const HEARTBEAT_GRACE_MS = 90_000;

/** The helper reports at startup, on a change and once a minute until stdin closes. */
export function watchWindowsEnergySaver(file: string, tell: (on: boolean) => void): () => void {
  if (!win32.isAbsolute(file)) return () => {};
  let child: ChildProcess;
  try {
    child = spawn(file, [], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: {},
    });
  } catch {
    tell(false);
    return () => {};
  }

  let stopped = false;
  let exited = false;
  let deadline: NodeJS.Timeout | undefined;
  let watchdog = setTimeout(unavailable, STARTUP_MS).unref();
  let line = "";

  function reported(on: boolean) {
    clearTimeout(watchdog);
    // Start the second wait only when the first actually fires. Even if the computer
    // slept through that timer, the helper has more than a minute to report after wake.
    watchdog = setTimeout(() => {
      watchdog = setTimeout(unavailable, HEARTBEAT_GRACE_MS).unref();
    }, HEARTBEAT_GRACE_MS).unref();
    // Repeats keep the watch alive. watchLowPower forwards only changes.
    tell(on);
  }

  function receive(chunk: Buffer) {
    for (const byte of chunk) {
      if (stopped) return;
      if (byte === 10) {
        if (/^[01]\r?$/.test(line)) reported(line[0] === "1");
        line = "";
      } else if (line.length < 3) {
        // A third byte invalidates the whole line. Discard the rest through the next newline.
        line += String.fromCharCode(byte);
      }
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(watchdog);
    child.stdout?.off("data", receive);
    if (!exited && child.pid !== undefined) {
      // Give the helper time to exit on EOF. Only this child can be stopped on timeout.
      deadline = setTimeout(() => {
        child.stdin?.destroy();
        child.unref();
        try {
          child.kill("SIGKILL");
        } catch {
          // A failed stop must not interrupt the app's own shutdown.
        }
      }, 1_000);
      deadline.unref();
      child.stdin?.end();
    }
    child.stdout?.destroy();
  }

  function unavailable() {
    if (stopped) return;
    stop();
    tell(false);
  }
  function finished() {
    exited = true;
    clearTimeout(deadline);
    unavailable();
  }

  child.on("error", unavailable);
  child.once("exit", finished);
  child.once("close", finished);
  child.stdin?.on("error", unavailable);
  child.stdout?.on("error", unavailable);
  child.stdout?.once("end", unavailable);
  child.stdout?.once("close", unavailable);
  child.stdout?.on("data", receive);
  return stop;
}
