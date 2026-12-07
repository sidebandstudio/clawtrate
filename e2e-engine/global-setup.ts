// Starts the web host on the engine for the engine's end-to-end specs, and returns the teardown
// that stops it. No gateway: the engine runs in the host's process with scripted agents only, in
// the run folder of an instance named for this run, on ports the system picks.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownIdentity, processIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { startHost, stopChild } from "../e2e/global-setup.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "../e2e/run-record.ts";

const ROOT = join(import.meta.dirname, "..");
const RECORDS = join(ROOT, "tools/dev-gateway/.run/e2e");

/** A web host on the engine in `instance`'s run folder; the engine starts where it last was. */
export const startEngineHost = (instance: string, staticDir: string, dataDir: string) =>
  startHost(instance, staticDir, dataDir, { env: { CLAWTRATE_ENGINE: "1" } });

/** Removes an instance's run folder, where its engine kept its home. */
export const removeEngineHome = (instance: string) =>
  rmSync(devRunDir(ROOT, instance), { recursive: true, force: true });

export default async function globalSetup() {
  const run = (process.env.CLAWTRATE_E2E_RUN ??= randomBytes(4).toString("hex"));
  const instance = `e2e-eng-${run}`;
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: ownIdentity() },
    instances: [],
    host: null,
    dirs: [],
  };
  saveRecord(RECORDS, record);
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
    record.dirs.push(dir);
    saveRecord(RECORDS, record);
    return dir;
  };
  let host: ReturnType<typeof startHost>["host"] | null = null;
  const teardown = async () => {
    if (host) await stopChild(host);
    const problems = cleanUp(RECORDS, record, () => {});
    removeEngineHome(instance);
    if (problems.length > 0) throw new Error(problems.join("\n"));
  };
  try {
    const staticDir = tempDir();
    execFileSync(
      "pnpm",
      [
        "--filter",
        "@clawtrate/desktop",
        "exec",
        "vite",
        "build",
        "--config",
        "vite.web.config.ts",
        "--outDir",
        staticDir,
        "--emptyOutDir",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );
    record.hostPending = true;
    saveRecord(RECORDS, record);
    const started = startEngineHost(instance, staticDir, tempDir());
    host = started.host;
    const found = processIdentity(host.pid!);
    if (found.state !== "alive") {
      started.url.catch(() => {});
      started.gated.abort();
      throw new Error("could not record the web host");
    }
    record.host = { pid: host.pid!, identity: found.identity };
    delete record.hostPending;
    saveRecord(RECORDS, record);
    started.gated.release();
    const url = await started.url;
    if (FORBIDDEN_PORTS.includes(Number(new URL(url).port))) {
      throw new Error(`the web host is on ${url}, a port e2e never uses`);
    }
    process.env.CLAWTRATE_E2E_URL = url;
    process.env.CLAWTRATE_E2E_STATIC = staticDir;
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
