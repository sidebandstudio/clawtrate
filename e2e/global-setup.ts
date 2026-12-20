// Shared helpers for the engine and packaged end-to-end suites: stopping a child
// process cleanly, and starting the web preview host behind a spawn gate.

import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { gatedSpawn, type Gated } from "../tools/dev-gateway/src/env.ts";
export { FORBIDDEN_PORTS } from "./ports.ts";

const ROOT = join(import.meta.dirname, "..");

/** Only the fixture starting this host can choose its instance, saved profile and pairing. */
export function hostEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^CLAWTRATE_(DEV_INSTANCE|KEPT_CHECK|KEPT_LINK|ENGINE)$/i.test(name)) delete env[name];
  }
  return { ...env, ...overrides };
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
    root?: string;
    readOnly?: boolean;
    env?: Record<string, string>;
    /** The port to listen on; else the system picks one. */
    port?: number;
  } = {},
) {
  const root = options.root ?? ROOT;
  const gated: Gated = gatedSpawn(
    spawn,
    process.execPath,
    [
      join(root, "apps/desktop/src/web-host/main.ts"),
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
    { cwd: root, env: hostEnv(options.env), stdio: ["ignore", "pipe", "inherit"] },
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
