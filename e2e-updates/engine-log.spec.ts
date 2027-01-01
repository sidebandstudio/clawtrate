// What the app's log says when its engine can't start, from the real app and the engine's real
// process: on Windows that process has no standard error of the app's to write to.
import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appEnv } from "../e2e-packaged/desktop-driver.ts";
import { takeHomeLock } from "../packages/engine/src/record-switch.ts";

test("#9301: the app's log says why its engine didn't start, once, and its exit code", async () => {
  const builtOut = process.env.CLAWTRATE_UPDATE_TEST_OUT;
  if (!builtOut) throw new Error("Missing CLAWTRATE_UPDATE_TEST_OUT from globalSetup");
  const desktop = join(import.meta.dirname, "../apps/desktop");
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-engine-log-")));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  );
  cpSync(builtOut, join(dir, "out"), { recursive: true });
  cpSync(join(desktop, "resources"), join(dir, "resources"), { recursive: true });
  const modules = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(join(desktop, "node_modules"), join(dir, "node_modules"), modules);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      ...{ name: "engine-log-test", version: "0.1.0", type: "module" },
      main: "out/main/index.js",
    }),
  );
  // Another engine has the home and keeps it, past the wait for one that only ends (#9305).
  const profile = join(dir, "profile");
  const home = join(profile, "engine");
  mkdirSync(home, { recursive: true });
  const lock = takeHomeLock(home);
  cleanup.defer(() => lock.release());

  const electron = createRequire(join(desktop, "package.json"))("electron") as string;
  const app = spawn(electron, [dir, `--user-data-dir=${profile}`], {
    cwd: dir,
    env: { ...appEnv(), CLAWTRATE_DEV_INSTANCE: "engine-log-test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(app, "exit");
  // Its dialog waits for a press, so it is ended through its own handle.
  cleanup.defer(async () => {
    app.kill("SIGKILL");
    await exited;
  });
  let output = "";
  for (const stream of [app.stdout, app.stderr])
    stream.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  const engineLines = () => output.split(/\r?\n/).filter((line) => line.startsWith("[engine] "));
  const said = [
    `[engine] Another engine is running in ${home}.`,
    "[engine] The engine stopped before it listened. Its exit code was 1.",
  ];
  await expect.poll(engineLines, { timeout: 60_000 }).toHaveLength(said.length);
  expect(engineLines()).toEqual(said);
});
