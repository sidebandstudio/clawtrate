// One JSON object a line over a child process's standard input and output.

import { spawn } from "node:child_process";
import type { AgentTransport, ProgramExit } from "../transport.ts";
import type { CodexLaunch } from "./launch.ts";

/** The running program: its frames, and a way to end it. */
export interface CodexProcess {
  readonly transport: AgentTransport;
  stop(): void;
}

export function spawnCodex(launch: CodexLaunch): CodexProcess {
  const child = spawn(launch.command, [...launch.args], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const frameListeners = new Set<(frame: unknown) => void>();
  const exitListeners = new Set<(exit: ProgramExit) => void>();
  let exited: ProgramExit | null = null;
  let stopped = false;

  const exit = (result: ProgramExit) => {
    if (exited) return;
    exited = result;
    for (const listener of [...exitListeners]) listener(result);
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
      for (const listener of [...frameListeners]) listener(frame);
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
        if (exited) listener(exited);
        return () => exitListeners.delete(listener);
      },
    },
    stop() {
      if (exited || stopped) return;
      stopped = true;
      child.kill();
    },
  };
}
