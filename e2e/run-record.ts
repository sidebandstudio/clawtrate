// What an end-to-end run created, saved as it goes so the run itself, or the
// next run in the same checkout after a crash, can remove exactly that.
//
// Every process is judged alive, exited or unknown (state-guard.ts). Unknown
// never authorises anything: the record and the temporary folders stay, and
// the reason is reported.

import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { RUN_DIR } from "../tools/dev-gateway/src/env.ts";
import { runDirFor } from "../tools/dev-gateway/src/instance.ts";
import {
  processIdentity,
  processVerdict,
  validPid,
  type Identify,
} from "../tools/dev-gateway/src/state-guard.ts";

const ROOT = join(import.meta.dirname, "..");
export const TEMP_PREFIX = "clawtrate-e2e-";

export type Proc = { pid: number; identity: string };

/** A Windows engine run can stop only its original child. This marker is never a start time. */
export const WINDOWS_ENGINE_IDENTITY = "windows-engine:absence-only";

export type RunRecord = {
  run: string;
  runner: Proc;
  /** Each instance with the run id this run gave it, written before its start. */
  instances: { name: string; runId: string }[];
  /** Written before the preview host is spawned; it is gated until `host` is written. */
  hostPending?: true;
  host: Proc | null;
  /** A newer build a test starts on the host's data folder, written before it runs. */
  successor?: Proc;
  dirs: string[];
  /**
   * The temporary folder the run made its folders in (`tmpdir()`), written by `saveRecord`, so
   * a later run started with another `TMPDIR` still finds them. A record without it, as an
   * earlier version wrote, is read against the reader's own.
   */
  tmp?: string;
};

/** A live PID, even with a different identity, can never authorize Windows engine cleanup. */
function runLookup(record: RunRecord, identify: Identify, engine?: boolean): Identify {
  if (
    !(engine && process.platform === "win32") &&
    record.runner.identity !== WINDOWS_ENGINE_IDENTITY &&
    record.host?.identity !== WINDOWS_ENGINE_IDENTITY
  )
    return identify;
  return (pid) => {
    const found = identify(pid);
    if (found.state === "unknown" || (found.state === "exited" && found.how === "absent"))
      return found;
    return { state: "unknown", reason: "the Windows engine run needs proof the PID is absent" };
  };
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Windows can briefly hold a file open after a child exits. Retry only the file operation. */
export function retryLocked<T>(operation: () => T, windows = process.platform === "win32"): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        !windows ||
        attempt >= 5 ||
        !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code ?? "")
      )
        throw error;
      sleepSync(25 * (attempt + 1));
    }
  }
}

/** Only a successful exclusive open gives us a file to roll back, even after a partial write. */
export function writeRunFile(path: string, text: string, destination?: string): void {
  const fd = openSync(path, "wx");
  let created: BigIntStats | undefined;
  try {
    try {
      created = fstatSync(fd, { bigint: true });
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    if (destination) retryLocked(() => renameSync(path, destination));
  } catch (error) {
    retryLocked(() => {
      // A different writer may have replaced the file while a rename was blocked.
      const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (created && current?.ino === created.ino && current.dev === created.dev)
        rmSync(path, { force: true });
    });
    throw error;
  }
}

export const recordPath = (dir: string, run: string) => join(dir, `${run}.json`);

export function saveRecord(dir: string, record: RunRecord, create = false): void {
  mkdirSync(dir, { recursive: true });
  const path = recordPath(dir, record.run);
  const text = `${JSON.stringify({ ...record, tmp: record.tmp ?? tmpdir() }, null, 2)}\n`;
  if (create) writeRunFile(path, text);
  else writeRunFile(`${path}.tmp`, text, path);
}

const isProc = (p: unknown): p is Proc =>
  p !== null &&
  typeof p === "object" &&
  validPid((p as Proc).pid) &&
  typeof (p as Proc).identity === "string" &&
  (p as Proc).identity !== "";

/**
 * What follows `e2e-<run>` in the name of each instance a run starts: the run's own and the
 * sentinel (e2e/global-setup.ts), and each spec's own instance, named in that spec. The suffixes
 * of specs since removed stay, so a run of theirs that was cut short is still recovered.
 */
export const INSTANCE_SUFFIXES = [
  "",
  "-other",
  "-acct",
  "-skills",
  "-gwbot",
  "-tools",
  "-path",
  "-phone",
  "-native",
  "-help",
  "-helpbot",
  "-found",
  "-claude",
  // The engine's own runs (e2e-engine/global-setup.ts): an engine's home, with no gateway.
  "-engine",
] as const;

const recordText = (path: string) => retryLocked(() => readFileSync(path, "utf8"));

export function readRecord(path: string): RunRecord | null {
  try {
    return parseRecord(recordText(path));
  } catch {
    return null;
  }
}

function parseRecord(text: string): RunRecord | null {
  try {
    const record = JSON.parse(text) as RunRecord;
    if (
      /^[0-9a-f]{8}$/.test(record.run) &&
      (record.tmp === undefined || isTempRoot(record.tmp)) &&
      isProc(record.runner) &&
      (record.host === null || isProc(record.host)) &&
      (record.successor === undefined || isProc(record.successor)) &&
      (record.hostPending === undefined || record.hostPending === true) &&
      Array.isArray(record.instances) &&
      Array.isArray(record.dirs) &&
      // Only this run's own instances, each with a run id of the tool's format. A record with any
      // entry naming a `home` (an earlier version's, for a check started under a home in the
      // run's folders) is not read at all, whatever that entry's suffix: the whole record, its
      // instances and folders are left alone, since a reset would run in the wrong home.
      record.instances.every(
        (entry) =>
          INSTANCE_SUFFIXES.some((suffix) => entry?.name === `e2e-${record.run}${suffix}`) &&
          typeof entry.runId === "string" &&
          /^[0-9a-f]{48}$/.test(entry.runId) &&
          !("home" in entry),
      )
    ) {
      return record;
    }
  } catch {
    // unreadable: left alone
  }
  return null;
}

/**
 * Present once the run's cleanup has started: no newer build may start after it.
 * It outlives the record, since a test that read the record before the cleanup
 * can save it again after the cleanup removed it. It names the run's runner, and
 * a later run removes it once that runner, and so its tests, are proven gone.
 */
const closingPath = (path: string) => `${path}.closing`;

/**
 * Records a newer build started on the run's data folder, so the run's cleanup
 * stops it too. The test that starts it runs in a worker and the cleanup in the
 * runner, so each writes its mark before reading the other's
 * (`successorAtCleanUp`): either this call sees that cleanup has started and
 * throws, and the caller never releases the build, or the cleanup reads the
 * build in the record and stops it.
 */
export function recordSuccessor(
  path: string,
  successor: Proc,
  identify: Identify = processIdentity,
): void {
  const record = readRecord(path);
  if (!record) throw new Error(`${path} is not a run record`);
  saveRecord(dirname(path), { ...record, successor });
  // A later run removes the mark only once the runner is dead, so with no mark a live runner
  // means the cleanup has yet to start and will read the build.
  if (
    existsSync(closingPath(path)) ||
    processVerdict(record.runner.pid, record.runner.identity, identify).state === "dead"
  )
    throw new Error("the run's cleanup has started, so the newer build may not start");
}

/**
 * Starts the run's cleanup for newer builds, then returns the one a test recorded, if any.
 * The runner calls it with itself, so the mark names it even when the record is already gone.
 */
export function successorAtCleanUp(path: string, runner: Proc): Proc | undefined {
  writeFileSync(closingPath(path), JSON.stringify(runner));
  return readRecord(path)?.successor;
}

/** A temporary folder a run may have created: directly in its temporary folder, with our prefix. */
export const isRunTempDir = (dir: unknown, root: string = tmpdir()): dir is string =>
  typeof dir === "string" && dirname(dir) === root && basename(dir).startsWith(TEMP_PREFIX);

/**
 * A folder of the run's own at the temporary root resolved, for a check that needs a path with
 * no link on the way, with the record's `tmp` set to that root: a folder made at a root reached
 * through a link and recorded against the link would never be removed (#1401, 13).
 */
export function resolvedRunDir(record: RunRecord): string {
  const root = realpathSync(tmpdir());
  record.tmp = root;
  return mkdtempSync(join(root, TEMP_PREFIX));
}

/** The temporary folder a record's run made its folders in. */
const tempRoot = (record: RunRecord) => record.tmp ?? tmpdir();

/**
 * Whether a recorded temporary folder is one: this process's own, or a real folder other than the
 * home folder that only its owner, this user, can add to (as macOS's `TMPDIR` and a `mkdtemp`
 * folder), or that anyone can add to and only an entry's owner remove from (`/tmp`).
 */
export function isTempRoot(dir: unknown): dir is string {
  if (typeof dir !== "string" || !isAbsolute(dir)) return false;
  if (dir === tmpdir()) return true;
  try {
    const real = realpathSync(dir);
    const stat = statSync(real);
    if (!stat.isDirectory() || real === realpathSync(homedir())) return false;
    const shared = (stat.mode & 0o1002) === 0o1002;
    const own = stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
    return shared || own;
  } catch {
    return false;
  }
}

export function defaultLogsDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const run = env.CLAWTRATE_E2E_RUN;
  return run && /^[0-9a-f]{8}$/.test(run) ? join(ROOT, "test-results", run, "logs") : null;
}

/**
 * Copy an instance's gateway and scripted-model logs before `reset` removes its run folder,
 * redacting the instance's gateway token. Reads only an instance whose `connection.json`
 * carries `runId`. Never throws, so a log that cannot be saved never blocks teardown.
 */
export function saveInstanceLogs(
  instance: string,
  runId: string,
  output: string,
  runRoot: string = RUN_DIR,
): void {
  try {
    const runDir = runDirFor(instance, runRoot);
    const connectionPath = join(runDir, "connection.json");
    if (!existsSync(connectionPath)) return;
    const connection = JSON.parse(readFileSync(connectionPath, "utf8")) as {
      token?: unknown;
      runId?: unknown;
    };
    if (typeof connection.token !== "string" || !connection.token || connection.runId !== runId) {
      return;
    }
    for (const file of ["gateway.log", "provider.log"]) {
      try {
        const text = readFileSync(join(runDir, file), "utf8");
        mkdirSync(output, { recursive: true });
        writeFileSync(join(output, file), text.replaceAll(connection.token, "[redacted]"), {
          mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`Could not save ${instance}'s ${file}.`);
        }
      }
    }
  } catch {
    console.warn(`Could not save ${instance}'s logs.`);
  }
}

/**
 * Remove everything a record lists, synchronously, so it also works from a
 * signal or exit handler. The preview host is signalled only while it is
 * still the recorded process. Each instance's logs are saved to the run's
 * results folder before `reset` removes its run folder; each instance then
 * goes through `reset` by name and run id, which proves its processes itself.
 * The run's folders go last, only once the host is proven gone and every reset
 * has succeeded. If that cannot be determined, they are kept. Returns what
 * could not be cleaned up; the record is removed only when nothing is left.
 */
export function cleanUp(
  dir: string,
  record: RunRecord,
  reset: (name: string, runId: string) => void,
  identify: Identify = processIdentity,
  hostStopMs = 10_000,
  options: { logsDir?: string | null; runRoot?: string; engine?: boolean } = {},
): string[] {
  const problems: string[] = [];
  const lookup = runLookup(record, identify, options.engine);
  // A pending host without a record never ran: its gate opens only after the record.
  const hosts = [
    ...(record.host ? [{ proc: record.host, label: "the preview host" }] : []),
    ...(record.successor ? [{ proc: record.successor, label: "the newer build" }] : []),
  ];
  for (const { proc, label } of hosts) {
    const { pid, identity } = proc;
    let verdict = processVerdict(pid, identity, lookup);
    if (verdict.state === "alive") {
      process.kill(pid, "SIGTERM");
      const deadline = Date.now() + hostStopMs;
      // Through "unknown" too: a lookup can fail for a moment while a process exits.
      while (verdict.state !== "dead" && Date.now() < deadline) {
        sleepSync(100);
        verdict = processVerdict(pid, identity, lookup);
      }
    }
    if (verdict.state !== "dead") {
      problems.push(
        verdict.state === "alive"
          ? `${label} (pid ${pid}) did not exit after SIGTERM; its folders are kept`
          : `could not determine whether ${label} (pid ${pid}) is running: ${verdict.reason}; its folders are kept`,
      );
    }
  }
  // An engine runs inside the host. Its reset would remove a possibly open database.
  if (problems.length && (options.engine || record.runner.identity === WINDOWS_ENGINE_IDENTITY))
    return problems;
  const logsDir = options.logsDir === undefined ? defaultLogsDir() : options.logsDir;
  for (const { name, runId } of [...record.instances].reverse()) {
    if (logsDir !== null) saveInstanceLogs(name, runId, join(logsDir, name), options.runRoot);
    try {
      reset(name, runId);
    } catch (error) {
      problems.push(`reset ${name}: ${String(error)}`);
    }
  }
  if (problems.length === 0) {
    const root = tempRoot(record);
    const windows =
      process.platform === "win32" || record.runner.identity === WINDOWS_ENGINE_IDENTITY;
    try {
      for (const path of record.dirs) {
        if (isRunTempDir(path, root))
          retryLocked(() => rmSync(path, { recursive: true, force: true }), windows);
      }
      retryLocked(() => rmSync(recordPath(dir, record.run), { force: true }), windows);
    } catch (error) {
      problems.push(`Kept the record for run ${record.run}: ${String(error)}`);
    }
  }
  return problems;
}

/**
 * Clean up this checkout's earlier runs that were killed and could not clean
 * up themselves: only those whose runner is proven gone. A run whose runner is
 * running, or cannot be checked, is left alone with its record.
 */
export function recoverDeadRuns(
  dir: string,
  reset: (name: string, runId: string) => void,
  log: (line: string) => void = console.log,
  identify: Identify = processIdentity,
  options: { engine?: boolean } = {},
): void {
  let files: string[];
  try {
    files = retryLocked(() => readdirSync(dir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log(`Could not read the end-to-end run records: ${String(error)}`);
    return;
  }
  for (const file of files) {
    if (!/^[0-9a-f]{8}\.json$/.test(file)) continue;
    try {
      const path = join(dir, file);
      const text = recordText(path);
      const record = parseRecord(text);
      if (
        !record ||
        (options.engine &&
          (file !== `${record.run}.json` ||
            record.instances.some(({ name }) => name !== `e2e-${record.run}-engine`)))
      ) {
        log(`Left ${file} alone: it is not a run record this version wrote`);
        continue;
      }
      const runner = processVerdict(
        record.runner.pid,
        record.runner.identity,
        runLookup(record, identify, options.engine),
      );
      if (runner.state === "alive") continue;
      if (runner.state === "unknown") {
        log(
          `Left end-to-end run ${record.run} alone: could not determine whether it is still running (${runner.reason})`,
        );
        continue;
      }
      // The runner could have recorded and released its host between the first read
      // and the proof that it exited. Never clean up from that stale snapshot.
      if (options.engine && recordText(path) !== text) {
        log(`Left ${file} alone: its record changed while checking the runner`);
        continue;
      }
      log(`Cleaning up interrupted end-to-end run ${record.run}`);
      const problems = cleanUp(dir, record, reset, identify, undefined, {
        ...options,
        logsDir: null,
      });
      for (const problem of problems) log(problem);
    } catch (error) {
      log(`Could not recover ${file}: ${String(error)}`);
    }
  }
  forgetFinishedCleanUps(dir, files, identify, log);
}

/** Removes the cleanup marks of runs whose record is gone and whose runner is proven gone. */
function forgetFinishedCleanUps(
  dir: string,
  files: string[],
  identify: Identify,
  log: (line: string) => void,
): void {
  for (const file of files) {
    if (!/^[0-9a-f]{8}\.json\.closing$/.test(file)) continue;
    const mark = join(dir, file);
    if (existsSync(mark.slice(0, -".closing".length))) continue;
    try {
      const runner: unknown = JSON.parse(retryLocked(() => readFileSync(mark, "utf8")));
      if (isProc(runner) && processVerdict(runner.pid, runner.identity, identify).state === "dead")
        retryLocked(() => rmSync(mark, { force: true }));
    } catch (error) {
      log(`Left ${file} alone: ${String(error)}`);
    }
  }
}
