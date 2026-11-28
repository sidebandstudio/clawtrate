// How the install starts its programs (docs/design/setup.md §2 rules 2, 4
// and 6, §19): an absolute program and an argument array, never a shell the
// host chooses for a value; an environment the caller names in full; output
// read line by line in memory up to a limit, standard error read and
// dropped. Each request is checked against the exact commands the install
// builds for its place before anything starts. Each program leads a process
// group of its own, so that the host ends and waits for exactly what it
// started, descendants too, before an attempt's files are removed or the app
// quits. A gateway a service manager starts is that manager's, never in it.

import { execFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

export type InstallRequest = {
  program: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
  timeoutMs: number;
  /** The most standard output kept; past it the program is ended. */
  maxBytes: number;
  /** Each whole line of standard output as it arrives; `"stop"` ends the program. */
  onLine?: (line: string) => "stop" | void;
};

export type InstallResult = {
  exitCode: number | null;
  stdout: string;
  timedOut: boolean;
  tooLarge: boolean;
  /** Ended because `onLine` asked. */
  stopped: boolean;
  /** Could not be started at all. */
  failed: boolean;
  /**
   * Its process group couldn't be confirmed ended, even after SIGKILL and a
   * bounded wait: what it may still write is never removed on its account.
   */
  lingering: boolean;
  /** The group that may still run, when `lingering`: what an attempt's record keeps of it. */
  group?: GroupMark | null;
};

/**
 * A process group an install started whose end couldn't be confirmed: its id, which is its
 * leader's PID, and that leader's start time as the system reports it, or null when it couldn't
 * be read. Kept in the attempt's record, so that a later app process knows it too.
 */
export type GroupMark = { pgid: number; start: string | null };

export type RunInstallProgram = (request: InstallRequest) => Promise<InstallResult>;

/**
 * Told the group a program leads as soon as it has started, before its result: what a record
 * keeps of it while it runs, so a later app process knows the group even if this one stops.
 * The result waits until it has resolved.
 */
export type OnGroup = (mark: GroupMark) => void | Promise<void>;

const STOP_GRACE_MS = 3_000;
/** How long a group gets to be gone after SIGKILL before it is reported as lingering. */
const KILL_WAIT_MS = 5_000;
/** How long a finished program's group gets to end on its own before it is ended. */
const DRAIN_MS = 1_000;
const POLL_MS = 50;
const SAFE_ENV_VALUE = /^[A-Za-z0-9._:/@+=, -]*$/;

/** Whether a value is one the install's runner passes: a path or word with no quoting or shell syntax. */
export const safeValue = (value: string) => SAFE_ENV_VALUE.test(value) && value.length <= 4096;

/** Throws when a value could be read as more than one thing by the program or the system. */
export function checkShape(request: InstallRequest): void {
  if (!isAbsolute(request.program) || /[\t\n\r'"`$;&|<>\\*?(){}[\]!#~]/.test(request.program))
    throw new Error("refusing a program that is not a fixed absolute path");
  if (!isAbsolute(request.cwd)) throw new Error("refusing a program without a working folder");
  for (const [key, value] of Object.entries(request.env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !SAFE_ENV_VALUE.test(value) || value.length > 4096)
      throw new Error("refusing an environment variable the install doesn't pass");
  }
}

/**
 * What `processStart` found: the process's start stamp, no process with that PID, or not known
 * (the lookup failed or timed out), which is never taken as ended.
 */
export type Started = { start: string } | "absent" | "unknown";

/**
 * A stamp as this build writes it: `utc:` and `ps`'s start time read in UTC on macOS, `ticks:`
 * and `/proc`'s start time on Linux. A stamp without one of these prefixes was written before
 * stamps were read in UTC (local time, which moves with the time zone): it proves nothing.
 */
const STAMP = /^(utc|ticks):\S/;

/**
 * When the process `pid` started, as the system reports it: `/proc/<pid>/stat`'s start time on
 * Linux, `ps`'s on macOS read in UTC, so a change of time zone doesn't change it. With the PID
 * it tells one process from a later one given the same number.
 */
export async function processStart(
  pid: number,
  /** For the host's tests: another `ps` or `/proc` read, a shorter wait, or another system's way. */
  how: LookupHow = {},
): Promise<Started> {
  if (!Number.isInteger(pid) || pid <= 1) return "unknown";
  if ((how.platform ?? process.platform) === "linux") {
    const stat = await procStat(pid, how);
    if (typeof stat !== "object") return stat;
    // The fields after the command's closing parenthesis; the start time is the 22nd field.
    const start = stat.text.slice(stat.text.lastIndexOf(")") + 2).split(" ")[19];
    return start && /^\d+$/.test(start) ? { start: `ticks:${start}` } : "unknown";
  }
  const read = await psField(pid, "lstart=", how);
  if (typeof read !== "object") return read;
  return read.text ? { start: `utc:${read.text}` } : "unknown";
}

type LookupHow = {
  ps?: string;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  readStat?: (path: string) => Promise<string>;
};

/** How long a lookup of one process may take before it is not known. */
const LOOKUP_MS = 5_000;

/** What a lookup read: its text, no process of that PID, or not known. */
type Lookup = { text: string } | "absent" | "unknown";

/** `/proc/<pid>/stat` within the lookup's deadline: a read that misses it is not known. */
async function procStat(pid: number, how: LookupHow): Promise<Lookup> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"unknown">((done) => {
    timer = setTimeout(() => done("unknown"), how.timeoutMs ?? LOOKUP_MS);
    timer.unref?.();
  });
  try {
    const read = (how.readStat ?? ((path: string) => readFile(path, "utf8")))(`/proc/${pid}/stat`);
    // A read that ends after the deadline is dropped, its failure too.
    read.catch(() => {});
    const text = await Promise.race([read, late]);
    return text === "unknown" ? "unknown" : { text };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unknown";
  } finally {
    clearTimeout(timer);
  }
}

/** One field of `ps` for `pid`, read in UTC: its text, no process of that PID, or not known. */
function psField(pid: number, field: string, how: LookupHow): Promise<Lookup> {
  return new Promise((done) => {
    execFile(
      how.ps ?? "/bin/ps",
      ["-o", field, "-p", String(pid)],
      {
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC0" },
        timeout: how.timeoutMs ?? LOOKUP_MS,
        maxBuffer: 4096,
      },
      (error, stdout, stderr) => {
        const text = stdout.trim();
        // `ps` exits 1 and prints nothing, on either stream, for a PID with no process; a
        // timeout, a message of its own or any other failure is not known.
        if (error)
          done(
            error.code === 1 && !error.killed && text === "" && stderr.trim() === ""
              ? "absent"
              : "unknown",
          );
        else done({ text });
      },
    );
  });
}

/** The process group `pid` belongs to, or null when it couldn't be read. */
export async function processGroup(pid: number, how: LookupHow = {}): Promise<number | null> {
  const linux = (how.platform ?? process.platform) === "linux";
  const read = linux ? await procStat(pid, how) : await psField(pid, "pgid=", how);
  if (typeof read !== "object") return null;
  // On Linux, after the command's closing parenthesis: the state, the parent, then the group.
  const text = linux
    ? (read.text.slice(read.text.lastIndexOf(")") + 2).split(" ")[2] ?? "")
    : read.text.trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}

/**
 * Whether a group an earlier app process recorded may still run. Its leader is looked up by its
 * PID first, which sends it nothing: the same start time is the same process, still running; a
 * process with another start time holds that number now, so the recorded leader ended, and the
 * group with it, since a PID isn't given out again while a group of that id has a member left.
 * Only with no process of that PID is the group asked, with signal 0, which delivers nothing,
 * whether any member is left. A leader whose start couldn't be recorded, or was recorded in an
 * older form, and a lookup that failed or timed out are not known, and taken as running.
 */
export async function markedGroupRuns(
  mark: GroupMark,
  start: (pid: number) => Promise<Started> = processStart,
  alive: (pgid: number) => boolean = groupAlive,
): Promise<boolean> {
  const leader = await start(mark.pgid);
  if (leader === "unknown") return true;
  if (leader === "absent") return alive(mark.pgid);
  if (mark.start === null || !STAMP.test(mark.start)) return true;
  return leader.start === mark.start;
}

/** Whether any process of the group `pgid` is still there. */
export function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    // EPERM: a process of the group lives under another account.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    // already gone
  }
}

const pause = (ms: number) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
  });

type GroupTiming = {
  alive: (pgid: number) => boolean;
  graceMs: number;
  killWaitMs: number;
  identify: (pid: number) => Promise<Started>;
};

/**
 * Ends the group `pgid` and waits until none of it is left: SIGTERM, then
 * SIGKILL after the grace period, then a bounded wait. Resolves whether the
 * group is gone.
 */
async function endGroup(
  pgid: number,
  timing: GroupTiming,
  started: Promise<Started>,
): Promise<boolean> {
  const { alive } = timing;
  /**
   * Just before a signal: `gone` when the leader's number now belongs to a process that started
   * at another time, so this group ended and the number was given out again; `hold` when the
   * lookup gave no answer, so nothing is sent and the group counts as still running; else the
   * signal goes. A leader that has exited can't be looked up; its group keeps the number while
   * any member is left.
   */
  const before = async (): Promise<"signal" | "gone" | "hold"> => {
    const was = await started;
    if (typeof was !== "object") return "signal";
    const now = await timing.identify(pgid).catch((): Started => "unknown");
    if (now === "unknown") return "hold";
    return typeof now === "object" && now.start !== was.start ? "gone" : "signal";
  };
  if (!alive(pgid)) return true;
  let next = await before();
  if (next !== "signal") return next === "gone";
  signalGroup(pgid, "SIGTERM");
  const until = Date.now() + timing.graceMs;
  while (alive(pgid) && Date.now() < until) await pause(POLL_MS);
  if (!alive(pgid)) return true;
  next = await before();
  if (next !== "signal") return next === "gone";
  signalGroup(pgid, "SIGKILL");
  const last = Date.now() + timing.killWaitMs;
  while (alive(pgid) && Date.now() < last) await pause(POLL_MS);
  return !alive(pgid);
}

export class InstallRunner {
  /** The process groups of programs still running or still draining, by group id. */
  private readonly groups = new Map<number, Promise<boolean>>();
  /** Each group's one end: asked once, by its step or by the quit, and waited for by both. */
  private readonly ends = new Map<number, () => Promise<boolean>>();
  /** Groups whose end couldn't be confirmed, kept until a signal 0 finds none of them left. */
  private readonly unended = new Set<number>();
  private readonly spawnImpl: typeof nodeSpawn;
  private readonly timing: GroupTiming;

  private closed = false;

  constructor(
    options: {
      spawn?: typeof nodeSpawn;
      /** For the host's tests: whether a group is still there. */
      alive?: (pgid: number) => boolean;
      graceMs?: number;
      killWaitMs?: number;
      /** For the host's tests: when a process started (`processStart`). */
      identify?: (pid: number) => Promise<Started>;
    } = {},
  ) {
    this.spawnImpl = options.spawn ?? nodeSpawn;
    this.timing = {
      alive: options.alive ?? groupAlive,
      graceMs: options.graceMs ?? STOP_GRACE_MS,
      killWaitMs: options.killWaitMs ?? KILL_WAIT_MS,
      identify: options.identify ?? processStart,
    };
  }

  /** Runs one request that `check` has accepted; `check` throws for any other. */
  run(
    request: InstallRequest,
    check: (request: InstallRequest) => void,
    onGroup?: OnGroup,
  ): Promise<InstallResult> {
    checkShape(request);
    check(request);
    const notStarted: InstallResult = {
      exitCode: null,
      stdout: "",
      timedOut: false,
      tooLarge: false,
      stopped: false,
      failed: true,
      lingering: false,
    };
    // Once the app quits, nothing more starts.
    if (this.closed) return Promise.resolve(notStarted);
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = this.spawnImpl(request.program, [...request.args], {
          env: { ...request.env },
          cwd: request.cwd,
          shell: false,
          // Its own process group: the group id is its PID.
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch {
        resolve(notStarted);
        return;
      }
      const pgid = child.pid;
      if (pgid === undefined) {
        child.once("error", () => resolve(notStarted));
        return;
      }
      // Read while the leader is surely there: what a record keeps if the group outlives its step.
      const started = this.timing.identify(pgid).catch((): Started => "unknown");
      const mark = async (): Promise<GroupMark> => {
        const was = await started;
        return { pgid, start: typeof was === "object" ? was.start : null };
      };
      // The group as soon as its leader's start is read; the result waits for it.
      const reported = mark()
        .then((group) => onGroup?.(group))
        .catch(() => {});
      let ended: Promise<boolean> | null = null;
      /** Ends the whole group once, and remembers the wait. */
      const end = () => (ended ??= endGroup(pgid, this.timing, started));
      this.ends.set(pgid, end);
      let exited = false;
      let markExited: () => void = () => {};
      const exitedOnce = new Promise<void>((done) => (markExited = done));
      const drained = (async () => {
        await exitedOnce;
        // What it started gets a moment to end with it, then is ended: nothing outlives the step.
        const until = Date.now() + DRAIN_MS;
        while (this.timing.alive(pgid) && Date.now() < until) await pause(POLL_MS);
        return end();
      })();
      this.groups.set(pgid, drained);
      void drained.then((gone) => {
        this.groups.delete(pgid);
        this.ends.delete(pgid);
        if (!gone) this.unended.add(pgid);
      });
      const kept: string[] = [];
      let size = 0;
      let partial = "";
      let timedOut = false;
      let tooLarge = false;
      let stopped = false;
      let settled = false;
      let code: number | null = null;
      const line = (text: string) => {
        if (stopped || tooLarge) return;
        kept.push(text);
        let stop: "stop" | void;
        try {
          stop = request.onLine?.(text);
        } catch {
          // A reader that failed ends the step as a stop would: the step's result says it was stopped.
          stop = "stop";
        }
        if (stop === "stop") {
          stopped = true;
          void end().then(stopFailed);
        }
      };
      const finish = (failed: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (partial) line(partial);
        partial = "";
        child.stdout?.destroy();
        child.stderr?.destroy();
        // Resolved only once nothing of the group is left.
        void drained.then(async (gone) => {
          await reported;
          resolve({
            exitCode: code,
            stdout: tooLarge ? "" : kept.join("\n"),
            timedOut,
            tooLarge,
            stopped,
            failed,
            lingering: !gone,
            group: gone ? null : await mark(),
          });
        });
      };
      /**
       * A stop that couldn't end the group (its leader survived SIGKILL) settles the step now, as
       * still running: no exit may ever come. The group stays tracked until it is gone, and a late
       * exit changes nothing.
       */
      const stopFailed = async (gone: boolean) => {
        if (gone || settled) return;
        settled = true;
        clearTimeout(timer);
        child.stdout?.destroy();
        child.stderr?.destroy();
        const group = await mark();
        await reported;
        resolve({
          exitCode: null,
          stdout: tooLarge ? "" : kept.join("\n"),
          timedOut,
          tooLarge,
          stopped,
          failed: false,
          lingering: true,
          group,
        });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        void end().then(stopFailed);
      }, request.timeoutMs);
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        size += Buffer.byteLength(chunk);
        if (size > request.maxBytes) {
          if (!tooLarge) {
            tooLarge = true;
            void end().then(stopFailed);
          }
          return;
        }
        const lines = (partial + chunk).split("\n");
        partial = lines.pop() ?? "";
        for (const text of lines) line(text.replace(/\r$/, ""));
      });
      // Read and dropped: a program's own messages are never kept or shown.
      child.stderr!.on("data", () => {});
      child.once("error", () => {
        exited = true;
        markExited();
        finish(true);
      });
      child.once("exit", (exitCode) => {
        exited = true;
        code = exitCode;
        markExited();
        // A descendant that keeps the pipes open doesn't keep the install waiting: the group's end does.
        void drained.then(() => finish(false));
      });
      child.once("close", (exitCode) => {
        if (!exited) code = exitCode;
        finish(false);
      });
    });
  }

  /** The process groups still running or draining. */
  running(): number[] {
    return [...this.groups.keys()];
  }

  /**
   * Whether a program this runner started may still be running: a group it still tracks, or one
   * whose end it couldn't confirm, that a signal 0 to the group still finds. A group found gone
   * is forgotten, so this turns false once every one has ended.
   */
  stillRunning(): boolean {
    const { alive } = this.timing;
    for (const pgid of this.unended) if (!alive(pgid)) this.unended.delete(pgid);
    return this.unended.size > 0 || [...this.groups.keys()].some((pgid) => alive(pgid));
  }

  /** Ends every group this runner started that still runs. */
  stopAll(): void {
    for (const end of this.ends.values()) void end();
  }

  /**
   * For the app's quit: nothing more starts, every group is ended, and this
   * resolves once none is left or `withinMs` has passed.
   */
  async close(withinMs: number): Promise<void> {
    this.closed = true;
    this.stopAll();
    await Promise.race([Promise.all(this.groups.values()), pause(withinMs)]);
  }
}
