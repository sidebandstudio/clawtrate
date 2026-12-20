// A scripted engine in the web host's process, in a folder and on a port of this run's own.
// The gate opens only once the record names the host. On Windows only the original child
// handle can stop it. A later run can clean up only after both PIDs are absent.
import { execFileSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { newRunId, ownIdentity, processIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { startHost } from "../e2e/global-setup.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import {
  cleanUp,
  recoverDeadRuns,
  retryLocked,
  saveRecord,
  TEMP_PREFIX,
  WINDOWS_ENGINE_IDENTITY,
  writeRunFile,
  type RunRecord,
} from "../e2e/run-record.ts";
import { spawnWindowsHost, windowsHostUrl } from "./windows-host.ts";

const ROOT = join(import.meta.dirname, "..");

// Child errors can include the command and its arguments. Keep only known codes.
function hostErrorCode(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "EACCES":
    case "EPERM":
    case "ESRCH":
    case "EINVAL":
    case "ENOSYS":
    case "EPIPE":
    case "ERR_IPC_DISCONNECTED":
    case "ERR_IPC_CHANNEL_CLOSED":
      return code;
    default:
      return "unknown";
  }
}

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** An error or a successful kill request doesn't mean the process exited. */
function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (exited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    // A failed spawn has no PID and emits close without an exit event.
    const event = child.pid === undefined ? "close" : "exit";
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off(event, done);
      resolve(exited(child));
    }, ms);
    child.once(event, done);
  });
}

/** Keep a run's child separate from the JSON that survives the runner. */
export function engineRuns(root: string, windows = process.platform === "win32", stopMs = 10_000) {
  const records = join(root, "tools/dev-gateway/.run/e2e-engine");
  // A snapshot taken while the gate was closed can still say "pending" after release.
  // Only the original object knows whether a child has since started.
  const hosts = new WeakMap<RunRecord, { child: ChildProcess; errorCode: string } | null>();
  const finished = new WeakSet<RunRecord>();
  function originalHost(record: RunRecord) {
    const host = hosts.get(record);
    if (host === undefined) throw new Error("the original engine run record is required");
    return host;
  }
  // A saved name alone cannot prove who created the folder. Refuse to adopt an older
  // instance, and check its marker again both on restart and before cleanup.
  const ownerFile = (home: string) => join(home, ".engine-run");
  const ourHome = (instance: string, runId: string) =>
    retryLocked(() => {
      const home = devRunDir(root, instance);
      const directory = lstatSync(home, { throwIfNoEntry: false });
      if (!directory) return null;
      const marker = ownerFile(home);
      if (
        !directory.isDirectory() ||
        !lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
        readFileSync(marker, "utf8") !== runId
      )
        throw new Error("the engine folder does not belong to this run");
      return home;
    }, windows);
  const removeHome = (instance: string, runId: string) => {
    const home = ourHome(instance, runId);
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: windows ? 5 : 0 });
  };

  function engineRecord(run = randomBytes(4).toString("hex")): RunRecord {
    if (!/^[0-9a-f]{8}$/.test(run)) throw new Error("the engine run needs an unused run id");
    const record: RunRecord = {
      run,
      runner: { pid: process.pid, identity: windows ? WINDOWS_ENGINE_IDENTITY : ownIdentity() },
      instances: [],
      host: null,
      dirs: [],
    };
    try {
      saveRecord(records, record, true);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new Error("the engine run needs an unused run id", { cause: error });
    }
    hosts.set(record, null);
    return record;
  }

  function engineTemp(record: RunRecord) {
    originalHost(record);
    if (finished.has(record)) throw new Error("the engine run is finished");
    const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
    record.dirs.push(dir);
    try {
      saveRecord(records, record);
    } catch (error) {
      record.dirs.pop();
      retryLocked(() => rmdirSync(dir), windows);
      throw error;
    }
    return dir;
  }

  /** Stop the current host without removing its home. A restart reuses the same instance. */
  async function stopEngineHost(record: RunRecord) {
    const host = originalHost(record);
    if (!host) {
      if (record.host) throw new Error("the engine host's child handle is missing");
      return;
    }
    const { child } = host;
    let graceMs = 0;
    for (const force of [false, true]) {
      if (exited(child)) break;
      const started = performance.now();
      const ended = waitForExit(child, stopMs);
      let killed: boolean | undefined;
      let failure: unknown;
      try {
        if (force) killed = child.kill("SIGKILL");
        else if (!windows) child.kill("SIGTERM");
        else if (child.connected) child.disconnect();
      } catch (error) {
        // Even a failed request can race with exit. Only the original handle can confirm it.
        if (windows) host.errorCode = hostErrorCode(error);
        else failure = error;
      }
      if (await ended) break;
      const elapsed = Math.round(performance.now() - started);
      if (force) {
        const message = "could not confirm the engine host exited; its folders are kept";
        if (!windows) throw new Error(message, { cause: failure });
        throw new Error(
          `${message} (kill=${killed ?? "threw"}, code=${host.errorCode}, ` +
            `grace=${graceMs}ms, force=${elapsed}ms, deadline=${stopMs}ms each)`,
        );
      }
      graceMs = elapsed;
    }
    hosts.set(record, null);
    record.host = null;
  }

  async function cleanUpEngine(record: RunRecord) {
    if (finished.has(record)) return;
    await stopEngineHost(record);
    const problems = cleanUp(records, record, removeHome, undefined, undefined, {
      logsDir: null,
      engine: true,
    });
    if (problems.length > 0) throw new Error(problems.join("\n"));
    finished.add(record);
  }

  async function startEngineHost(
    record: RunRecord,
    staticDir: string,
    more: { env?: Record<string, string>; port?: number } = {},
  ) {
    if (finished.has(record)) throw new Error("the engine run is finished");
    if (originalHost(record) || record.host)
      throw new Error("the previous engine host hasn't stopped");
    const instance = `e2e-${record.run}-engine`;
    const previous = record.instances.find((entry) => entry.name === instance);
    const runId = previous?.runId ?? newRunId();
    if (previous) {
      if (!ourHome(instance, runId)) throw new Error("the engine's folder is gone");
    } else {
      const home = devRunDir(root, instance);
      mkdirSync(dirname(home), { recursive: true });
      mkdirSync(home);
      try {
        writeRunFile(ownerFile(home), runId);
      } catch (error) {
        // Never recursively remove an unmarked folder, even one we just created.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST")
          retryLocked(() => rmdirSync(home), windows);
        throw error;
      }
      record.instances.push({ name: instance, runId });
    }
    record.hostPending = true;
    try {
      saveRecord(records, record);
    } catch (error) {
      delete record.hostPending;
      if (!previous) {
        const home = ourHome(instance, runId);
        if (home) {
          retryLocked(() => rmSync(ownerFile(home)), windows);
          retryLocked(() => rmdirSync(home), windows);
        }
        record.instances.pop();
      }
      throw error;
    }
    const env = { ...more.env, CLAWTRATE_ENGINE: "1" };
    const posix = windows ? null : startHost(instance, staticDir, null, { ...more, env, root });
    const child = posix?.host ?? spawnWindowsHost(root, instance, staticDir, env, more.port);
    const host = { child, errorCode: "none" };
    hosts.set(record, host);
    const ready =
      posix?.url ??
      windowsHostUrl(child, (error) => {
        host.errorCode = hostErrorCode(error);
      });
    try {
      if (!child.pid) throw new Error("could not spawn the web host");
      let identity = WINDOWS_ENGINE_IDENTITY;
      if (posix) {
        const found = processIdentity(child.pid);
        if (found.state !== "alive") throw new Error("could not record the web host");
        identity = found.identity;
      }
      record.host = { pid: child.pid, identity };
      delete record.hostPending;
      saveRecord(records, record);
      if (posix) posix.gated.release();
      else child.send("release");
      const url = await ready;
      if (FORBIDDEN_PORTS.includes(Number(new URL(url).port)))
        throw new Error("the web host is on a port e2e never uses");
      return { child, url };
    } catch (error) {
      ready.catch(() => {});
      posix?.gated.abort();
      await stopEngineHost(record);
      throw error;
    }
  }

  return {
    engineRecord,
    engineTemp,
    startEngineHost,
    stopEngineHost,
    cleanUpEngine,
    recover: () => recoverDeadRuns(records, removeHome, undefined, undefined, { engine: true }),
  };
}

const runs = engineRuns(ROOT);
export const { engineRecord, engineTemp, startEngineHost, stopEngineHost, cleanUpEngine } = runs;

export default async function globalSetup() {
  runs.recover();
  const record = engineRecord((process.env.CLAWTRATE_E2E_RUN ??= randomBytes(4).toString("hex")));
  const teardown = () => cleanUpEngine(record);
  try {
    const staticDir = engineTemp(record);
    const desktop = join(ROOT, "apps/desktop");
    execFileSync(
      process.execPath,
      [
        join(desktop, "node_modules/vite/bin/vite.js"),
        "build",
        "--config",
        "vite.web.config.ts",
        "--mode",
        "engine-test",
        "--outDir",
        staticDir,
        "--emptyOutDir",
      ],
      { cwd: desktop, stdio: "ignore" },
    );
    process.env.CLAWTRATE_E2E_URL = (await startEngineHost(record, staticDir)).url;
    process.env.CLAWTRATE_E2E_STATIC = staticDir;
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
