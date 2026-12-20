// The actual Windows gate and run lifecycle with a disposable checkout and Node stand-ins.
// No socket, engine, browser or agent starts here.
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { engineRuns } from "../e2e-engine/global-setup.ts";
import * as windowsHost from "../e2e-engine/windows-host.ts";
import {
  readRecord,
  recordPath,
  recoverDeadRuns,
  saveRecord,
  TEMP_PREFIX,
  WINDOWS_ENGINE_IDENTITY,
  type RunRecord,
} from "../e2e/run-record.ts";
import * as gateway from "../tools/dev-gateway/src/env.ts";
import * as guard from "../tools/dev-gateway/src/state-guard.ts";
import type { Lookup } from "../tools/dev-gateway/src/state-guard.ts";
import { tempDir } from "./temp-dir.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    openSync: vi.fn(fs.openSync),
    readFileSync: vi.fn(fs.readFileSync),
    writeFileSync: vi.fn(fs.writeFileSync),
    renameSync: vi.fn(fs.renameSync),
    rmSync: vi.fn(fs.rmSync),
  };
});
const realFs = await vi.importActual<typeof Fs>("node:fs");

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

const standIn = `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

writeFileSync("imported", String(process.pid));
const option = name => process.argv[process.argv.indexOf(name) + 1];
const instance = option("--instance");
const run = instance.split("-")[1];
const record = JSON.parse(readFileSync("tools/dev-gateway/.run/e2e-engine/" + run + ".json"));
if (record.hostPending || record.host.pid !== process.pid || record.instances[0].name !== instance ||
    option("--host") !== "127.0.0.1" || option("--static-dir") !== record.dirs[0] ||
    process.env.CLAWTRATE_ENGINE !== "1" || process.env.CLAWTRATE_DEV_INSTANCE) process.exit(2);
if (Object.keys(process.env).some(name => /^CLAWTRATE_KEPT_(LINK|CHECK)$/i.test(name))) process.exit(5);
const home = join("tools/dev-gateway/.run/instances", instance);
mkdirSync(home, { recursive: true });
const mark = text => appendFileSync(join(home, "history"), text);
mark("start ");
if (process.env.SCENARIO === "early") process.exit(3);
setTimeout(() => process.exit(4), 8000);
const listen = () => process.on("SIGTERM", () => {
  if (process.env.SCENARIO !== "stuck") setTimeout(() => { mark("closed "); process.exit(0); }, 20);
});
if (process.env.SCENARIO === "late") setTimeout(listen, 150);
else listen();
process.stdout.write("  Local    http://localhost:" + option("--port") + "/");
setTimeout(() => console.log("ready"), 10);
`;

function fixture(stopMs = 3000) {
  const root = tempDir("engine-gate-");
  const source = join(root, "apps/desktop/src/web-host");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "main.ts"), standIn);
  const runs = engineRuns(root, true, stopMs);
  const record = runs.engineRecord();
  const dir = tempDir(TEMP_PREFIX);
  record.dirs.push(dir);
  const records = join(root, "tools/dev-gateway/.run/e2e-engine");
  const path = recordPath(records, record.run);
  const instance = `e2e-${record.run}-engine`;
  const home = join(root, "tools/dev-gateway/.run/instances", instance);
  const history = () => readFileSync(join(home, "history"), "utf8");
  const start = (port = 4321, scenario = "") =>
    runs.startEngineHost(record, dir, { port, env: { SCENARIO: scenario } });
  const assets = () => [path, home, dir].map((file) => existsSync(file));
  return { root, runs, record, records, path, dir, instance, home, history, start, assets };
}

it("#2110: the gate never borrows a pairing or profile from the environment", async () => {
  vi.stubEnv("CLAWTRATE_KEPT_LINK", "inherited");
  vi.stubEnv("clawtrate_kept_check", "inherited");
  const { runs, record, start } = fixture();
  try {
    await expect(start()).resolves.toMatchObject({ url: "http://127.0.0.1:4321/ready" });
  } finally {
    await runs.cleanUpEngine(record);
  }
});

it("#2110: an existing engine folder is never opened or removed by a new run", async () => {
  const { root, runs, record, start, home, path } = fixture();
  const original = readFileSync(path);
  expect(() => runs.engineRecord(record.run)).toThrow();
  expect(readFileSync(path)).toEqual(original);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "sentinel"), "other");
  try {
    await expect(start()).rejects.toThrow();
    expect(existsSync(join(root, "imported"))).toBe(false);
  } finally {
    await runs.cleanUpEngine(record);
  }
  expect(readFileSync(join(home, "sentinel"), "utf8")).toBe("other");
});

function failPartialWrite() {
  vi.mocked(writeFileSync).mockImplementationOnce((file) => {
    realFs.writeFileSync(file, "partial");
    throw new Error("short write");
  });
}

it("#2110: a partial reservation leaves the run id available without disturbing another record", async () => {
  const { runs, records, record, path } = fixture();
  const original = readFileSync(path);
  const next = record.run === "00000001" ? "00000002" : "00000001";
  failPartialWrite();
  expect(() => runs.engineRecord(next)).toThrow("short write");
  expect(existsSync(recordPath(records, next))).toBe(false);
  await runs.cleanUpEngine(runs.engineRecord(next));
  expect(readFileSync(path)).toEqual(original);
  await runs.cleanUpEngine(record);
});

it("#2110: a partial marker or a failed first rename rolls back the new engine folder", async () => {
  const { runs, record, path, start, assets } = fixture();
  const original = readFileSync(path);
  failPartialWrite();
  await expect(start()).rejects.toThrow("short write");
  expect(assets()).toEqual([true, false, true]);
  expect(record.instances).toEqual([]);
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("rename failed");
  });
  await expect(start()).rejects.toThrow("rename failed");
  expect(assets()).toEqual([true, false, true]);
  expect(record.instances).toEqual([]);
  expect(record.hostPending).toBeUndefined();
  expect(readFileSync(path)).toEqual(original);
  expect(existsSync(path + ".tmp")).toBe(false);
  await runs.cleanUpEngine(record);
});

it("#2110: a failed save removes only the temporary file and folder it created", async () => {
  const { runs, record, path, dir } = fixture();
  const original = readFileSync(path);
  const temp = path + ".tmp";
  failPartialWrite();
  expect(() => runs.engineTemp(record)).toThrow("short write");
  expect(existsSync(temp)).toBe(false);
  vi.mocked(renameSync).mockImplementationOnce(() => {
    realFs.renameSync(temp, temp + ".moved");
    writeFileSync(temp, "another writer");
    throw new Error("file replaced");
  });
  expect(() => runs.engineTemp(record)).toThrow("file replaced");
  expect(() => runs.engineTemp(record)).toThrow();
  expect(record.dirs).toEqual([dir]);
  expect(readFileSync(path)).toEqual(original);
  await runs.cleanUpEngine(record);
  expect(readFileSync(temp, "utf8")).toBe("another writer");
});

it("#2110: an unexpected marker in a new engine folder survives failed registration", async () => {
  const { runs, record, home, start } = fixture();
  const marker = join(home, ".engine-run");
  vi.mocked(openSync).mockImplementationOnce((file, flags, mode) => {
    realFs.writeFileSync(marker, "another owner");
    return realFs.openSync(file, flags, mode);
  });
  await expect(start()).rejects.toThrow();
  await runs.cleanUpEngine(record);
  expect(readFileSync(marker, "utf8")).toBe("another owner");
});

it("#2110: restart and teardown refuse a replacement engine folder", async () => {
  const { runs, record, start, home, path } = fixture();
  await start();
  await runs.stopEngineHost(record);
  renameSync(home, home + "-first");
  mkdirSync(home);
  writeFileSync(join(home, "sentinel"), "other");
  try {
    await expect(start()).rejects.toThrow();
    await expect(runs.cleanUpEngine(record)).rejects.toThrow();
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(join(home, "sentinel"), "utf8")).toBe("other");
  } finally {
    await runs.stopEngineHost(record);
  }
});

it("#2110: disconnecting a waiting Windows gate exits without importing the host", async () => {
  const { root, dir, instance } = fixture();
  const child = windowsHost.spawnWindowsHost(root, instance, dir, {});
  const ended = once(child, "exit");
  child.disconnect();
  expect(await ended).toEqual([70, null]);
  expect(existsSync(join(root, "imported"))).toBe(false);
});

it("#2110: release runs the recorded Windows child and a graceful restart keeps its home", async () => {
  const { root, runs, record, path, start, history, assets } = fixture();
  const first = await start();
  try {
    expect(first.url).toBe("http://127.0.0.1:4321/ready");
    expect(readFileSync(join(root, "imported"), "utf8")).toBe(String(first.child.pid));
    expect(readRecord(path)).toMatchObject({
      runner: { pid: process.pid, identity: WINDOWS_ENGINE_IDENTITY },
      host: { pid: first.child.pid, identity: WINDOWS_ENGINE_IDENTITY },
    });
    await expect(start()).rejects.toThrow("hasn't stopped");
    await expect(runs.cleanUpEngine(readRecord(path)!)).rejects.toThrow(
      "original engine run record",
    );
    expect(assets()).toEqual([true, true, true]);
    await runs.stopEngineHost(record);
    expect(first.child.exitCode).toBe(0);
    expect(history()).toBe("start closed ");
    const second = await start(4322);
    expect(second.url).toBe("http://127.0.0.1:4322/ready");
    expect(readRecord(path)?.host?.pid).toBe(second.child.pid);
    expect(history()).toBe("start closed start ");
    await runs.stopEngineHost(record);
    expect(second.child.exitCode).toBe(0);
    expect(history()).toBe("start closed start closed ");
  } finally {
    await runs.cleanUpEngine(record);
  }
  expect(assets()).toEqual([false, false, false]);
});

it("#2110: a pending snapshot cannot control a released host or remove its files", async () => {
  const { runs, record, start, path, dir, assets } = fixture();
  const spawn = windowsHost.spawnWindowsHost;
  let snapshot: RunRecord | null = null;
  vi.spyOn(windowsHost, "spawnWindowsHost").mockImplementationOnce((...args) => {
    snapshot = readRecord(path);
    return spawn(...args);
  });
  const { child } = await start();
  try {
    expect(snapshot).toMatchObject({ hostPending: true, host: null });
    expect(() => runs.engineTemp(snapshot!)).toThrow("original engine run record");
    await expect(runs.stopEngineHost(snapshot!)).rejects.toThrow("original engine run record");
    await expect(runs.startEngineHost(snapshot!, dir)).rejects.toThrow(
      "original engine run record",
    );
    await expect(runs.cleanUpEngine(snapshot!)).rejects.toThrow("original engine run record");
    expect(assets()).toEqual([true, true, true]);
    expect(readRecord(path)?.host?.pid).toBe(child.pid);
    expect(child.connected).toBe(true);
  } finally {
    await runs.cleanUpEngine(record);
  }
  expect(assets()).toEqual([false, false, false]);
});

it("#2110: the POSIX gate runs the host from the checkout that owns the engine", async () => {
  const root = tempDir("engine-posix-");
  vi.spyOn(guard, "ownIdentity").mockReturnValue("synthetic-runner");
  const gate = vi.spyOn(gateway, "gatedSpawn").mockImplementation(() => {
    throw new Error("stop before spawning");
  });
  const runs = engineRuns(root, false);
  const record = runs.engineRecord();
  try {
    await expect(runs.startEngineHost(record, root)).rejects.toThrow("stop before spawning");
    const [, , args, options] = gate.mock.calls[0]!;
    expect(args[0]).toBe(join(root, "apps/desktop/src/web-host/main.ts"));
    expect(options.cwd).toBe(root);
  } finally {
    await runs.cleanUpEngine(record);
  }
});

it("#2110: a failed host record write aborts and reaps the still-gated child", async () => {
  const { root, runs, record, path, start } = fixture();
  const spawn = windowsHost.spawnWindowsHost;
  const attempt = vi.spyOn(windowsHost, "spawnWindowsHost").mockImplementationOnce((...args) => {
    const child = spawn(...args);
    mkdirSync(path + ".tmp");
    return child;
  });
  await expect(start()).rejects.toThrow();
  const child = attempt.mock.results[0]!.value;
  expect(child.exitCode).toBe(70);
  expect(existsSync(join(root, "imported"))).toBe(false);
  expect(readRecord(path)?.hostPending).toBe(true);
  await runs.cleanUpEngine(record);
});

it("#2110: early exit and a rejected host URL both finish stopping before startup rejects", async () => {
  const { runs, record, start, history, assets } = fixture();
  await expect(start(4321, "early")).rejects.toThrow("exited with 3");
  // The URL is rejected before the asynchronous host has installed its shutdown handler.
  await expect(start(5311, "late")).rejects.toThrow("port e2e never uses");
  expect(history()).toBe("start start closed ");
  await runs.cleanUpEngine(record);
  expect(assets()).toEqual([false, false, false]);
});

it("#2110: a failed force request reports safe diagnostics and keeps all assets until exit", async () => {
  const { runs, record, start, assets, path } = fixture(350);
  const { child } = await start(4321, "stuck");
  const force = vi.spyOn(child, "kill").mockImplementation(() => {
    const error = Object.assign(new Error("private child details"), { code: "EPERM" });
    queueMicrotask(() => child.emit("error", error));
    return false;
  });
  try {
    await expect(runs.cleanUpEngine(record)).rejects.toThrow(
      /^could not confirm the engine host exited; its folders are kept \(kill=false, code=EPERM, grace=[1-9]\d*ms, force=[1-9]\d*ms, deadline=350ms each\)$/,
    );
    expect(force).toHaveBeenCalledWith("SIGKILL");
    force.mockImplementationOnce(() => {
      throw Object.assign(new Error("private request details"), { code: "PRIVATE" });
    });
    const retry = runs.cleanUpEngine(record);
    await expect(retry).rejects.toThrow("kill=threw, code=unknown");
    await expect(retry).rejects.not.toHaveProperty("cause");
    expect(child.exitCode).toBeNull();
    expect(readRecord(path)?.host?.pid).toBe(child.pid);
    expect(assets()).toEqual([true, true, true]);
    await expect(start()).rejects.toThrow("hasn't stopped");
  } finally {
    force.mockRestore();
    await runs.cleanUpEngine(record);
  }
  expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  expect(assets()).toEqual([false, false, false]);
});

it("#2110: recovery reports a locked record without assuming its runner is gone", () => {
  const { records, path } = fixture();
  const identify = vi.fn(() => ({ state: "exited", how: "absent" }) as const);
  const log = vi.fn();
  const read = vi.mocked(readFileSync).mockImplementation(() => {
    throw Object.assign(new Error("record locked"), { code: "EACCES" });
  });
  recoverDeadRuns(records, vi.fn(), log, identify, { engine: true });
  expect(read).toHaveBeenCalledTimes(process.platform === "win32" ? 6 : 1);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("record locked"));
  expect(identify).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(true);
});

it("#2110: recovery leaves a pending record that changed while it checked the runner", () => {
  const { records, record, path, home, instance, assets } = fixture();
  mkdirSync(home, { recursive: true });
  record.instances.push({ name: instance, runId: "b".repeat(48) });
  record.hostPending = true;
  saveRecord(records, record);
  const reset = vi.fn();
  const log = vi.fn();
  recoverDeadRuns(
    records,
    reset,
    log,
    () => {
      delete record.hostPending;
      record.host = { pid: process.pid + 1, identity: WINDOWS_ENGINE_IDENTITY };
      saveRecord(records, record);
      return { state: "exited", how: "absent" };
    },
    { engine: true },
  );
  expect(log).toHaveBeenCalledWith(expect.stringContaining("record changed"));
  expect(reset).not.toHaveBeenCalled();
  expect(readRecord(path)?.host).toEqual(record.host);
  expect(assets()).toEqual([true, true, true]);
});

it("#2110: Windows recovery retries locked files and keeps a failed record while finishing others", () => {
  const root = tempDir("engine-recovery-");
  const runs = engineRuns(root, true);
  const records = join(root, "tools/dev-gateway/.run/e2e-engine");
  const first = runs.engineRecord("00000001");
  const second = runs.engineRecord("00000002");
  const folder = tempDir(TEMP_PREFIX);
  first.dirs.push(folder);
  saveRecord(records, first);
  const firstPath = recordPath(records, first.run);
  const secondPath = recordPath(records, second.run);
  const log: string[] = [];
  const recover = () =>
    recoverDeadRuns(
      records,
      () => {
        throw new Error("no instance to reset");
      },
      (line) => log.push(line),
      () => ({ state: "exited", how: "absent" }),
      { engine: true },
    );
  let folderAttempts = 0;
  let fileAttempts = 0;
  vi.mocked(rmSync).mockImplementation((file, options) => {
    if (file === folder) {
      folderAttempts++;
      throw Object.assign(new Error("folder busy"), { code: "EBUSY" });
    }
    if (file === secondPath && ++fileAttempts === 1)
      throw Object.assign(new Error("file locked"), { code: "EPERM" });
    realFs.rmSync(file, options);
  });
  recover();
  expect(folderAttempts).toBe(6);
  expect(fileAttempts).toBe(2);
  expect(log.join("\n")).toMatch(/00000001.*folder busy/);
  expect(readRecord(firstPath)?.dirs).toEqual([folder]);
  expect(existsSync(folder)).toBe(true);
  expect(existsSync(secondPath)).toBe(false);
  vi.mocked(rmSync).mockReset();
  recover();
  expect(existsSync(folder)).toBe(false);
  expect(existsSync(firstPath)).toBe(false);
});

it("#2110: recovery needs proof both Windows PIDs are absent and never signals by PID", () => {
  const { record, records, runs, home, instance, assets } = fixture();
  mkdirSync(home, { recursive: true });
  record.instances.push({ name: instance, runId: "a".repeat(48) });
  record.host = { pid: process.pid + 1, identity: WINDOWS_ENGINE_IDENTITY };
  saveRecord(records, record);
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw new Error("unexpected PID signal");
  });
  const reset = vi.fn(() => rmSync(home, { recursive: true }));
  const absent: Lookup = { state: "exited", how: "absent" };
  const recover = (runner: Lookup, host: Lookup) =>
    recoverDeadRuns(
      records,
      reset,
      () => {},
      (pid) => (pid === record.runner.pid ? runner : host),
      {
        engine: true,
      },
    );
  const unresolved: Lookup[] = [
    { state: "alive", identity: WINDOWS_ENGINE_IDENTITY },
    { state: "alive", identity: "reused" },
    { state: "unknown", reason: "access denied" },
    { state: "exited", how: "zombie" },
  ];
  for (const found of unresolved) {
    recover(found, absent);
    recover(absent, found);
    expect(reset).not.toHaveBeenCalled();
    expect(assets()).toEqual([true, true, true]);
  }
  expect(() => runs.engineRecord(record.run)).toThrow("unused run id");
  recover(absent, absent);
  expect(kill).not.toHaveBeenCalled();
  expect(reset).toHaveBeenCalledExactlyOnceWith(instance, "a".repeat(48));
  expect(assets()).toEqual([false, false, false]);
});
