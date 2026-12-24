// Shared helpers for the engine and packaged end-to-end suites: stopping a child
// process cleanly, and starting the web preview host behind a spawn gate.

import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { gatedSpawn, type Gated } from "./processes.ts";
export { FORBIDDEN_PORTS } from "./ports.ts";

const ROOT = join(import.meta.dirname, "..");

function cliEnv(): NodeJS.ProcessEnv {
  // The instance is named by the flag alone, never inherited from the environment.
  const env = { ...process.env };
  delete env.CLAWTRATE_DEV_INSTANCE;
  return env;
}

/** Stop a child we started: SIGTERM, a bounded wait, then SIGKILL. */
export async function stopChild(child: ChildProcess, timeoutMs = 10_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  if (!child.kill("SIGTERM")) return;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<"timeout">((resolve) => {
    handle = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const outcome = await Promise.race([exited, timer]);
  clearTimeout(handle);
  if (outcome === "timeout" && child.exitCode === null && child.signalCode === null) {
    if (!child.kill("SIGKILL")) return;
    await exited;
  }
}

/**
 * The preview host on the engine of `instance`, spawned behind a gate so it cannot run before it
 * is recorded. A test that quits and restarts a client starts its own with this, and stops it by
 * its process.
 */
export function startHost(
  instance: string,
  staticDir: string,
  options: {
    env?: Record<string, string>;
    /** The port to listen on; else the system picks one. */
    port?: number;
  } = {},
) {
  const gated: Gated = gatedSpawn(
    spawn,
    process.execPath,
    [
      join(ROOT, "apps/desktop/src/web-host/main.ts"),
      "--host",
      "127.0.0.1",
      // The system picks a free port; the host prints the one it bound.
      "--port",
      String(options.port ?? 0),
      "--instance",
      instance,
      "--static-dir",
      staticDir,
    ],
    // The instance is named by the flag alone, never inherited from the environment.
    { cwd: ROOT, env: { ...cliEnv(), ...options.env }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const host = gated.child;
  const url = new Promise<string>((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`preview host did not start:\n${output}`))),
      20_000,
    );
    host.stdout!.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match = /Local\s+(http:\/\/\S+)/.exec(output);
      if (match) finish(() => resolve(match[1]!.replace("localhost", "127.0.0.1")));
    });
    // Why it ended is said here: its words go into the error, and on to this process's own.
    host.stderr!.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      process.stderr.write(chunk);
    });
    host.once("error", (error) =>
      finish(() => reject(new Error(`preview host failed to spawn: ${error.message}`))),
    );
    // Once all it wrote is read.
    host.once("close", (code, signal) =>
      finish(() => reject(new Error(`preview host exited with ${code ?? signal}:\n${output}`))),
    );
  });
  return { host, url, gated };
}
