// `sleep` and `node --version` stand-ins for the process checks of e2e/processes.ts and
// e2e/run-record.ts, each stopped by its own PID.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { processIdentity, validPid } from "../e2e/processes.ts";

export type Proc = { pid: number; identity: string };

/** Children the tests started; stopped by PID in `stopChildren`. */
export const children: ChildProcess[] = [];

/** The start time of a live process, or a test failure. */
export function identityOf(pid: number): string {
  const found = processIdentity(pid);
  if (found.state !== "alive") throw new Error(`pid ${pid} is not alive: ${JSON.stringify(found)}`);
  return found.identity;
}

/** A live stand-in process with its real identity. */
export function liveProcess(): Proc {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  children.push(child);
  return { pid: child.pid!, identity: identityOf(child.pid!) };
}

/** A PID whose process has exited, with the identity it had. */
export function deadProcess(): Proc {
  // This Node by its own path, so no PATH lookup or shell; `--version` exits before any script loads.
  const result = spawnSync(process.execPath, ["--version"], { stdio: "ignore" });
  if (result.error || result.status !== 0 || !validPid(result.pid)) {
    throw new Error(
      `the stand-in process did not run: pid ${result.pid}, status ${result.status ?? result.signal}` +
        (result.error ? `, ${result.error.message}` : ""),
    );
  }
  return { pid: result.pid, identity: "1970-01-01T00:00:00Z" };
}

export function stopChildren(): void {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
}
