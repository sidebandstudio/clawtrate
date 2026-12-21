// Starts the web host on the engine for the engine's end-to-end specs, and returns the teardown
// that stops it. No gateway: the engine runs in the host's process with scripted agents only, in
// the run folder of an instance named for the run, on ports the system picks.
//
// Each host is written to a run record of its own folder before it runs, with its engine's
// instance, so a run killed outright is cleaned up by the next one: its host stopped once its
// runner is proven gone, then its engine's home and temporary folders removed.

import type { FullConfig } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newRunId, ownIdentity, processIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { startHost } from "../e2e/global-setup.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import {
  cleanUp,
  recoverDeadRuns,
  saveRecord,
  TEMP_PREFIX,
  type RunRecord,
} from "../e2e/run-record.ts";

const ROOT = join(import.meta.dirname, "..");
/** Apart from the gateway runs' records, whose cleanup resets gateway instances. */
const RECORDS = join(ROOT, "tools/dev-gateway/.run/e2e-engine");

/** Removes an instance's run folder, where its engine keeps its home. */
const removeEngineHome = (instance: string) =>
  rmSync(devRunDir(ROOT, instance), { recursive: true, force: true });

/** A run record of this process's own, saved. */
export function engineRecord(run = randomBytes(4).toString("hex")): RunRecord {
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: ownIdentity() },
    instances: [],
    host: null,
    dirs: [],
  };
  saveRecord(RECORDS, record);
  return record;
}

/** Stops the record's host and removes its engine's home, its folders and the record. */
export function cleanUpEngine(record: RunRecord): void {
  const problems = cleanUp(RECORDS, record, removeEngineHome);
  if (problems.length > 0) throw new Error(problems.join("\n"));
}

/**
 * A web host on the engine of `e2e-<run>-engine`, written to the record before it runs. Started
 * again on the same record, it is the same engine: its home is where the last one left it.
 */
export async function startEngineHost(
  record: RunRecord,
  staticDir: string,
  more: { env?: Record<string, string>; port?: number } = {},
) {
  const instance = `e2e-${record.run}-engine`;
  if (!record.instances.some((entry) => entry.name === instance))
    record.instances.push({ name: instance, runId: newRunId() });
  record.hostPending = true;
  saveRecord(RECORDS, record);
  const started = startHost(instance, staticDir, {
    ...(more.env === undefined ? {} : { env: more.env }),
    ...(more.port === undefined ? {} : { port: more.port }),
  });
  const found = processIdentity(started.host.pid!);
  if (found.state !== "alive") {
    started.url.catch(() => {});
    started.gated.abort();
    throw new Error("could not record the web host");
  }
  record.host = { pid: started.host.pid!, identity: found.identity };
  delete record.hostPending;
  saveRecord(RECORDS, record);
  started.gated.release();
  const url = await started.url;
  if (FORBIDDEN_PORTS.includes(Number(new URL(url).port))) {
    throw new Error(`the web host is on ${url}, a port e2e never uses`);
  }
  return { child: started.host, url };
}

export default async function globalSetup({ workers }: FullConfig) {
  recoverDeadRuns(RECORDS, removeEngineHome);
  const cleanup = new DisposableStack();
  const record = cleanup.adopt(engineRecord(process.env.CLAWTRATE_E2E_RUN), cleanUpEngine);
  try {
    const staticDir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
    record.dirs.push(staticDir);
    saveRecord(RECORDS, record);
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
        "--mode",
        "engine-test",
        "--outDir",
        staticDir,
        "--emptyOutDir",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );
    // Share the read-only build. Each host has its own bots, record and home.
    // Dispose in reverse order so the build is the last thing removed.
    const hosts = [];
    for (let i = 0; i < workers; i++) {
      const owner = i === 0 ? record : cleanup.adopt(engineRecord(), cleanUpEngine);
      const { url } = await startEngineHost(owner, staticDir);
      hosts.push({ run: owner.run, url });
    }
    process.env.CLAWTRATE_E2E_HOSTS = JSON.stringify(hosts);
    process.env.CLAWTRATE_E2E_URL = hosts[0]!.url;
    process.env.CLAWTRATE_E2E_STATIC = staticDir;
  } catch (error) {
    cleanup.dispose();
    throw error;
  }
  return () => cleanup.dispose();
}
