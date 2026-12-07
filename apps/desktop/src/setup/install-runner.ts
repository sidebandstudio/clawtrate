// How the install starts its programs (docs/design/setup.md §2 rules 2, 4
// and 6, §19): an absolute program and an argument array, never a shell the
// host chooses for a value; an environment the caller names in full; output
// read line by line in memory up to a limit, standard error read and
// dropped. Each request is checked against the exact commands the install
// builds for its place before anything starts. Each program leads a process
// group of its own, so that the host ends and waits for exactly what it
// started, descendants too, before an attempt's files are removed or the app
// quits. A gateway a service manager starts is that manager's, never in it.

import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { closeSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  holdShared,
  KEEPER_ASKS,
  KEEPER_GONE_CHECK_MS,
  KEEPER_GONE_CHECKS,
  KEEPER_LET_GO_MS,
  openShared,
  startKeeper,
  testLock,
  type HeldLock,
} from "./attempt-lock.ts";

/**
 * A command that may run only under its keeper waits in this shell for one line, written once the
 * keeper holds the lock, and then becomes the program in the same process group. An app that ends
 * first closes the line unwritten, and the program never starts.
 */
const PARKED = 'read -r go || exit 75; exec "$@"';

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
  /**
   * Its first line of standard output, answered: the program reads `yes` on its input when this
   * says so, and otherwise its input closes unanswered. `pid` is the program's process.
   */
  confirm?: (line: string, pid: number) => boolean;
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
  /**
   * With a lock: whether a keeper had started on the command's group, and the milliseconds the
   * lock took before the command started and after its group had ended (the host's log).
   */
  lock?: { watched: boolean; beforeMs: number; afterMs: number };
};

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

type GroupTiming = { alive: (pgid: number) => boolean; graceMs: number; killWaitMs: number };

/**
 * Ends the group `pgid` and waits until none of it is left: SIGTERM, then
 * SIGKILL after the grace period, then a bounded wait. Resolves whether the
 * group is gone.
 */
async function endGroup(pgid: number, timing: GroupTiming): Promise<boolean> {
  const { alive } = timing;
  if (!alive(pgid)) return true;
  signalGroup(pgid, "SIGTERM");
  const until = Date.now() + timing.graceMs;
  while (alive(pgid) && Date.now() < until) await pause(POLL_MS);
  if (!alive(pgid)) return true;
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
  private readonly unended = new Map<number, () => void>();
  private readonly spawnImpl: typeof nodeSpawn;
  private readonly timing: GroupTiming;
  private readonly platform: NodeJS.Platform;
  private readonly keeperImpl: typeof startKeeper;
  private readonly keeperAsks: number;
  private readonly keeperChecks: number;
  /** Keepers whose group has ended, until each has let go: at most one per command just run. */
  private readonly lettingGo = new Set<Promise<boolean>>();
  /** Keepers whose count ran out with their group still there, since the last wait said so. */
  private notLetGo = 0;
  private closed = false;

  constructor(
    options: {
      spawn?: typeof nodeSpawn;
      /** For the host's tests: whether a group is still there. */
      alive?: (pgid: number) => boolean;
      graceMs?: number;
      killWaitMs?: number;
      /** For the host's tests: the system whose lock the keepers take. */
      platform?: NodeJS.Platform;
      /** For the host's tests: how a keeper is started (`startKeeper`). */
      startKeeper?: typeof startKeeper;
      /** For the host's tests: fewer asks before a keeper lets go (`KEEPER_ASKS`). */
      keeperAsks?: number;
      /** For the host's tests: fewer checks that a keeper whose group has ended is gone. */
      keeperChecks?: number;
    } = {},
  ) {
    this.spawnImpl = options.spawn ?? nodeSpawn;
    this.keeperImpl = options.startKeeper ?? startKeeper;
    this.keeperAsks = options.keeperAsks ?? KEEPER_ASKS;
    this.keeperChecks = options.keeperChecks ?? KEEPER_GONE_CHECKS;
    this.platform = options.platform ?? process.platform;
    this.timing = {
      alive: options.alive ?? groupAlive,
      graceMs: options.graceMs ?? STOP_GRACE_MS,
      killWaitMs: options.killWaitMs ?? KILL_WAIT_MS,
    };
  }

  /** Runs one request that `check` has accepted; `check` throws for any other. */
  /**
   * Runs one request that `check` has accepted; `check` throws for any other. With `lock`, the
   * attempt's lock file: a keeper holds it shared while the command's group has a member, so a
   * later app process can tell that a program of the attempt is alive (`attempt-lock.ts`). A
   * command whose lock a clean-up holds whole isn't started.
   */
  run(
    request: InstallRequest,
    check: (request: InstallRequest) => void,
    lock?: string,
    /** Called at once, while the command runs, when it has a lock but no keeper holds it. */
    unwatched?: () => void,
    /**
     * Whether the command may run only once its keeper holds `lock`: without a lock or a keeper
     * it never starts, rather than running unwatched.
     */
    keeperFirst = false,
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
    if (this.closed || (keeperFirst && !lock)) return Promise.resolve(notStarted);
    // A clean-up holds the lock whole: nothing starts beside it. One that can't be opened at all
    // starts unwatched rather than not at all; the look holds where the lock can't be trusted.
    // Linux: a flock of the app's holds it shared from before the command starts.
    const asked = Date.now();
    if (lock && this.platform === "linux")
      return holdShared(lock, this.platform).then((pre) =>
        pre === "held" || this.closed || (keeperFirst && typeof pre !== "object")
          ? (typeof pre === "object" && void pre.release(), notStarted)
          : this.start(
              request,
              lock,
              null,
              typeof pre === "object" ? pre : null,
              notStarted,
              asked,
              unwatched,
              keeperFirst,
            ),
      );
    const shared = lock ? openShared(lock, this.platform) : null;
    if (shared === "held" || (keeperFirst && typeof shared !== "number"))
      return Promise.resolve(notStarted);
    return this.start(
      request,
      lock,
      typeof shared === "number" ? shared : null,
      null,
      notStarted,
      asked,
      unwatched,
      keeperFirst,
    );
  }

  /**
   * Starts a command already checked, holding the attempt's lock shared from before it starts:
   * `shared` is the app's descriptor (macOS), `pre` its flock (Linux). The descriptor goes once
   * the keeper has started; the flock, and a descriptor no keeper took, once the group has ended.
   */
  private start(
    request: InstallRequest,
    lock: string | undefined,
    shared: number | null,
    pre: HeldLock | null,
    notStarted: InstallResult,
    asked: number,
    unwatched: (() => void) | undefined,
    keeperFirst: boolean,
  ): Promise<InstallResult> {
    const beforeMs = Date.now() - asked;
    let afterMs = 0;
    let watched = false;
    let closed = false;
    /** The app's own descriptor, given up once the keeper has it, or at the end. */
    const handOver = () => {
      if (closed || shared === null) return;
      closed = true;
      try {
        closeSync(shared);
      } catch {
        // already closed
      }
    };
    /** Everything of the app's that holds the lock, at the end; resolves once it has let go. */
    const giveUp = async (): Promise<void> => {
      handOver();
      await pre?.release();
    };
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = keeperFirst
          ? this.spawnImpl(
              "/bin/sh",
              ["-c", PARKED, "clawtrate-parked", request.program, ...request.args],
              {
                env: { ...request.env },
                cwd: request.cwd,
                shell: false,
                detached: true,
                stdio: ["pipe", "pipe", "pipe"],
              },
            )
          : this.spawnImpl(request.program, [...request.args], {
              env: { ...request.env },
              cwd: request.cwd,
              shell: false,
              // Its own process group: the group id is its PID.
              detached: true,
              stdio: [request.confirm ? "pipe" : "ignore", "pipe", "pipe"],
            });
      } catch {
        void giveUp().then(() => resolve(notStarted));
        return;
      }
      const pgid = child.pid;
      if (pgid === undefined) {
        const released = giveUp();
        child.once("error", () => void released.then(() => resolve(notStarted)));
        return;
      }
      let keeper: ChildProcess | null = null;
      let keeperExit: Promise<boolean> | null = null;
      let told = false;
      let parked = keeperFirst;
      let dispatched = false;
      /** A parked command's line: written once its keeper holds the lock, or closed unwritten. */
      const dispatch = (go: boolean) => {
        if (!parked) return;
        parked = false;
        dispatched = go;
        // One that asks for an answer keeps its input open for it.
        if (go && request.confirm) child.stdin?.write("go\n");
        else child.stdin?.end(go ? "go\n" : undefined);
      };
      child.stdin?.on("error", () => {});
      /**
       * Lets a parked command go once the lock is held with the app's own hold given up: then only
       * the keeper holds it (Linux's starts waiting for it, macOS's has it from its start).
       */
      const whenKept = async () => {
        const own = pre;
        pre = null;
        await own?.release();
        for (const until = Date.now() + KEEPER_LET_GO_MS; parked && Date.now() < until;) {
          if ((await testLock(lock!, this.platform)) === "held") return dispatch(true);
          await pause(KEEPER_GONE_CHECK_MS);
        }
        dispatch(false);
      };
      /**
       * Says once that no keeper holds the lock for this command: it runs unwatched. A keeper-first
       * one never runs without its keeper, so there is nothing to say.
       */
      const noKeeper = () => {
        if (told || watched || !lock || keeperFirst) return;
        told = true;
        unwatched?.();
      };
      // On macOS a keeper only with the lock the app opened for it; Linux's takes its own.
      if (lock && (shared !== null || this.platform !== "darwin")) {
        try {
          keeper = this.keeperImpl(lock, pgid, shared, this.platform, this.keeperAsks);
          // The app's copy goes only once the keeper has really started; a start that fails,
          // now or later, leaves the app holding it until the group has ended. Nothing waits
          // for this: the command already runs, under the app's own copy until then.
          keeper.once("spawn", () => {
            watched = true;
            handOver();
            if (keeperFirst) void whenKept();
          });
          const started = keeper;
          keeperExit = new Promise<boolean>((done) => {
            // Let go once none of its group is left: a keeper ended on purpose (below) can exit a
            // moment before what it started (its pause, its ask), which shares its descriptor.
            started.once("exit", () => {
              const id = started.pid;
              void (async () => {
                for (
                  let checks = 0;
                  id !== undefined && groupAlive(id) && checks < this.keeperChecks;
                  checks += 1
                )
                  await pause(KEEPER_GONE_CHECK_MS);
                // False with its count spent and its group still there.
                done(id === undefined || !groupAlive(id));
              })();
            });
            started.once("error", () => {
              noKeeper();
              dispatch(false);
              done(true);
            });
          });
        } catch {
          // No keeper: the app keeps its own copy until the group has ended.
        }
      }
      if (!keeper) {
        noKeeper();
        dispatch(false);
      }
      let ended: Promise<boolean> | null = null;
      /** Ends the whole group once, and remembers the wait. */
      const end = () => (ended ??= endGroup(pgid, this.timing));
      this.ends.set(pgid, end);
      let exited = false;
      let markExited: () => void = () => {};
      const exitedOnce = new Promise<void>((done) => (markExited = done));
      const drained = (async () => {
        await exitedOnce;
        // What it started gets a moment to end with it, then is ended: nothing outlives the step.
        const until = Date.now() + DRAIN_MS;
        while (this.timing.alive(pgid) && Date.now() < until) await pause(POLL_MS);
        const gone = await end();
        // The group has ended. Its keeper lets go at its next ask; nothing here waits for that:
        // the next command takes the lock shared beside it, and a taker of the whole lock waits,
        // bounded, when it comes (`takeLock`). The app's own hold goes now, before the result.
        if (gone) {
          const letGo = Date.now();
          await giveUp();
          afterMs = Date.now() - letGo;
          // The runner has seen the group end: its keeper is ended now rather than at its next
          // ask, which is all that ask would do. It is this app's child, not yet reaped, so its
          // id is still its own group's (its loop, and on Linux the flock above it).
          const own = keeper;
          if (own?.pid !== undefined && own.exitCode === null && own.signalCode === null) {
            try {
              process.kill(-own.pid, "SIGTERM");
            } catch {
              // already gone
            }
          }
          // Kept until it has let go, for a lock check that comes meanwhile (`keepersLetGo`).
          const exit = keeperExit;
          if (exit) {
            this.lettingGo.add(exit);
            // Not let go: the next wait says so, unless one already has (`keepersLetGo`).
            void exit.then((letGo) => {
              if (this.lettingGo.delete(exit) && !letGo) this.notLetGo += 1;
            });
          }
        }
        return gone;
      })();
      this.groups.set(pgid, drained);
      void drained.then((gone) => {
        this.groups.delete(pgid);
        this.ends.delete(pgid);
        // A group that outlived its step keeps the app's copy of the lock, if it still has
        // one, until a later check finds the group gone.
        if (!gone) this.unended.set(pgid, () => void giveUp());
      });
      const kept: string[] = [];
      let size = 0;
      let partial = "";
      let timedOut = false;
      let tooLarge = false;
      let stopped = false;
      let settled = false;
      let answered = false;
      let code: number | null = null;
      const line = (text: string) => {
        if (stopped || tooLarge) return;
        if (request.confirm && !answered) {
          answered = true;
          child.stdin?.end(request.confirm(text, pgid) ? "yes\n" : undefined);
          return;
        }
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
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        // Resolved only once nothing of the group is left.
        void drained.then((gone) =>
          resolve({
            exitCode: code,
            stdout: tooLarge ? "" : kept.join("\n"),
            timedOut,
            tooLarge,
            stopped,
            failed,
            lingering: !gone,
            ...(lock ? { lock: { watched, beforeMs, afterMs } } : {}),
          }),
        );
      };
      /**
       * A stop that couldn't end the group (its leader survived SIGKILL) settles the step now, as
       * still running: no exit may ever come. The group stays tracked until it is gone, and a late
       * exit changes nothing.
       */
      const stopFailed = (gone: boolean) => {
        if (gone || settled) return;
        settled = true;
        clearTimeout(timer);
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve({
          exitCode: null,
          stdout: tooLarge ? "" : kept.join("\n"),
          timedOut,
          tooLarge,
          stopped,
          failed: false,
          lingering: true,
          ...(lock ? { lock: { watched, beforeMs, afterMs } } : {}),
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
        void drained.then(() => finish(keeperFirst && !dispatched));
      });
      child.once("close", (exitCode) => {
        if (!exited) code = exitCode;
        finish(keeperFirst && !dispatched);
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
  /**
   * Resolves once every keeper of a group that has ended has let go, checked at once and then
   * up to `KEEPER_GONE_CHECKS` times `KEEPER_GONE_CHECK_MS` apart (counted, not timed, so a sleep
   * doesn't spend it): a lock check that comes straight after a command then sees only someone
   * else's hold. Says whether they all have: false once the count has run out.
   */
  async keepersLetGo(): Promise<boolean> {
    for (let checks = 0; this.lettingGo.size > 0 && checks < this.keeperChecks; checks += 1)
      await pause(KEEPER_GONE_CHECK_MS);
    const all = this.lettingGo.size === 0 && this.notLetGo === 0;
    this.notLetGo = 0;
    // A keeper still letting go is said by this answer, not again when its own count runs out.
    this.lettingGo.clear();
    return all;
  }

  stillRunning(): boolean {
    const { alive } = this.timing;
    for (const [pgid, release] of this.unended)
      if (!alive(pgid)) {
        this.unended.delete(pgid);
        release();
      }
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
