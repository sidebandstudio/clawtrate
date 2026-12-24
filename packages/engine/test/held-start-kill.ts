// Starts held-start-child.ts for held-start.test.ts and stale-switch-start.test.ts.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished } from "vitest";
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
  // Also when the test times out first, before the `finally` below runs.
  onTestFinished(() => void child.kill("SIGKILL"));
  let killing = false;
  // A child that ends on its own, or a spawn that fails (`error` and never `exit`), ends the wait.
  const ended = new Promise((resolve, reject) => {
    child.once("error", reject).once("exit", (code, signal) => {
      if (killing) resolve(undefined);
      else reject(new Error(`The child ended before it was ${at}, with ${code ?? signal}.`));
    });
  });
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
  const status = () =>
    askControl(home, { request: "status" }, process.platform).catch(() => ({ reason: "none" }));
  const reached =
    at === "marked"
      ? expect.poll(() => said, { timeout: WAIT_MS }).toContain("marked\n")
      : expect.poll(async () => (await status()).reason, { timeout: WAIT_MS }).toBe(at);
  try {
    await Promise.race([reached, ended]);
  } finally {
    killing = true;
    child.kill("SIGKILL");
    await ended;
  }
}
