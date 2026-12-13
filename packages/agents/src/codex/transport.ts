// One JSON object a line over a child process's standard input and output.

import { spawn as nodeSpawn } from "node:child_process";
import type { ProgramLaunch } from "../adapter.ts";
import { stopThenKill } from "../name.ts";
import type { AgentTransport, ProgramExit } from "../transport.ts";

/** The running program: its frames, and a way to end it. */
export interface CodexProcess {
  readonly transport: AgentTransport;
  stop(): void;
}

/**
 * Whether an exit `spawnCodex` reported is the child's own end, seen as its `exit` event (a
 * success, a stop, or a code or signal), and not a failure only of the transport (its `error`
 * event, as a kill or a start that failed, reported with the message alone): after that, the
 * child may still be running.
 */
export const childEnded = (exit: ProgramExit): boolean =>
  exit.status !== "error" || (typeof exit.error === "object" && exit.error !== null);

export function spawnCodex(
  launch: ProgramLaunch,
  spawn: typeof nodeSpawn = nodeSpawn,
): CodexProcess {
  const child = spawn(launch.command, [...launch.args], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "ignore"],
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  const frameListeners = new Set<(frame: unknown) => void>();
  const exitListeners = new Set<(exit: ProgramExit) => void>();
  let exited: ProgramExit | null = null;
  let stopped = false;

  const exit = (result: ProgramExit) => {
    if (exited) return;
    exited = result;
    for (const listener of [...exitListeners]) guarded(() => listener(result));
  };
  child.on("error", (error) => exit({ status: "error", error: error.message }));
  child.on("exit", (code, signal) => {
    if (stopped) exit({ status: "cancelled" });
    else if (code === 0) exit({ status: "success" });
    else exit({ status: "error", error: { code, signal } });
  });
  // A write after the program ended fails here instead of throwing.
  child.stdin.on("error", () => {});

  let buffered = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffered += chunk;
    let end = buffered.indexOf("\n");
    while (end !== -1) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      end = buffered.indexOf("\n");
      if (line === "") continue;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      for (const listener of [...frameListeners]) guarded(() => listener(frame));
    }
  });

  return {
    transport: {
      send(frame) {
        if (!exited) child.stdin.write(`${JSON.stringify(frame)}\n`);
      },
      onFrame(listener) {
        frameListeners.add(listener);
        return () => frameListeners.delete(listener);
      },
      onExit(listener) {
        exitListeners.add(listener);
        if (exited) guarded(() => listener(exited!));
        return () => exitListeners.delete(listener);
      },
    },
    stop() {
      if (exited || stopped) return;
      stopped = true;
      stopThenKill(child);
    },
  };
}

/** Nothing the program sends may throw out into the host. */
function guarded(deliver: () => void) {
  try {
    deliver();
  } catch {
    // The listener's own guard reports what it could not handle.
  }
}
