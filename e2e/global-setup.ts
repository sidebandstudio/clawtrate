// Shared helpers for the engine and packaged end-to-end suites: resetting a
// development instance, stopping a child process cleanly, and starting the
// web preview host behind a spawn gate.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { gatedSpawn, type Gated } from "../tools/dev-gateway/src/env.ts";
export { FORBIDDEN_PORTS } from "./ports.ts";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "tools/dev-gateway/src/cli.ts");

function cliEnv(): NodeJS.ProcessEnv {
  // The instance is named by the flag alone, never inherited from the environment.
  const env = { ...process.env };
  delete env.CLAWTRATE_DEV_INSTANCE;
  return env;
}

/**
 * Reset one of this run's instances, only if it still holds the run this run
 * gave it. A reset that fails throws with everything it printed, so a failed
 * teardown says what kept the instance.
 */
export const resetInstance = (name: string, runId: string) => {
  const args = ["reset", "--run-id", runId, "--instance", name];
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    env: cliEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) {
    const printed = [result.stdout, result.stderr]
      .map((text) => (text ?? "").trim())
      .filter(Boolean)
      .join("\n");
    throw new Error(
      `dev-gateway ${args.join(" ")} failed (${result.error?.message ?? result.status ?? result.signal})` +
        (printed ? `:\n${printed}` : " and printed nothing"),
    );
  }
};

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
 * The preview host, spawned behind a gate so it cannot run before it is
 * recorded. A test that quits and restarts a client starts its own with this,
 * on its own copy of the host's data, and stops it by its process.
 *
 * A host on the engine (`CLAWTRATE_ENGINE` in `env`) takes no data folder: `dataDir` is null.
 * Any other host asks for the gateway with `--gateway`, since the host's default is the engine.
 */
export function startHost(
  instance: string,
  staticDir: string,
  dataDir: string | null,
  options: {
    readOnly?: boolean;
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
      ...(options.env?.CLAWTRATE_ENGINE === "1" ? [] : ["--gateway"]),
      "--host",
      "127.0.0.1",
      // The system picks a free port; the host prints the one it bound.
      "--port",
      String(options.port ?? 0),
      "--instance",
      instance,
      "--static-dir",
      staticDir,
      ...(dataDir === null ? [] : ["--data-dir", dataDir]),
      // A host pinned to the read tier: it never asks for more access.
      ...(options.readOnly ? ["--read-only"] : []),
    ],
    // The instance is named by the flag alone, never inherited from the environment.
    { cwd: ROOT, env: { ...cliEnv(), ...options.env }, stdio: ["ignore", "pipe", "inherit"] },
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
    host.once("error", (error) =>
      finish(() => reject(new Error(`preview host failed to spawn: ${error.message}`))),
    );
    host.once("exit", (code, signal) =>
      finish(() => reject(new Error(`preview host exited with ${code ?? signal}:\n${output}`))),
    );
  });
  return { host, url, gated };
}
