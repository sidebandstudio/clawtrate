// Starts held-start-child.ts for held-start.test.ts and stale-switch-start.test.ts.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { askControl } from "../src/control.ts";

const CHILD = fileURLToPath(new URL("./held-start-child.ts", import.meta.url));

/** How long a wait for the engine may take: well under a test's 15 s, which would hide the cause. */
export const WAIT_MS = 10_000;

/**
 * Starts the child on `home` and kills it, by its handle, once it is where `at` sends it. A wait
 * longer than `WAIT_MS` fails with what it waited for, and the child is killed and gone all the same.
 */
export async function killedAt(home: string, at: "settling" | "marked"): Promise<void> {
  const child = spawn(process.execPath, [CHILD, home, at], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  // A spawn that fails sends `error` and never `exit`. It is awaited below, and then reported.
  const ended = new Promise((resolve, reject) => child.once("exit", resolve).once("error", reject));
  ended.catch(() => undefined);
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
  const status = () =>
    askControl(home, { request: "status" }, process.platform).catch(() => ({ reason: "none" }));
  try {
    if (at === "marked") await expect.poll(() => said, { timeout: WAIT_MS }).toContain("marked\n");
    else await expect.poll(async () => (await status()).reason, { timeout: WAIT_MS }).toBe(at);
  } finally {
    child.kill("SIGKILL");
    await ended;
  }
}
