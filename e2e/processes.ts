// Which process is which, for the end-to-end runs that start the app and a web host. A process
// is its PID and its start time, so a PID the system has since reused never counts as the one a
// run started. A process that can't be identified is unknown, and unknown is treated as running:
// nothing is deleted or signalled on its account.

import { randomBytes } from "node:crypto";
import {
  spawnSync,
  type ChildProcess,
  type spawn,
  type SpawnOptions,
  type StdioOptions,
} from "node:child_process";
import { existsSync } from "node:fs";
import type { Writable } from "node:stream";

export function newRunId(): string {
  return randomBytes(24).toString("hex");
}

/** A PID that may be checked or signalled: an integer above 1. Never 0, 1 or a group. */
export function validPid(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 1;
}

/**
 * What a look at one PID established. "exited" needs positive evidence: the
 * kernel reports no such process, or `ps` shows it as a zombie. A lookup that
 * failed, timed out or could not be read is "unknown", never "exited".
 */
export type Lookup =
  | { state: "alive"; identity: string }
  | { state: "exited"; how: "absent" | "zombie" }
  | { state: "unknown"; reason: string };

export type Identify = (pid: number) => Lookup;

const unknown = (reason: string): Lookup => ({ state: "unknown", reason });

/** Asks the kernel whether the PID exists. Signal 0 delivers nothing. */
function kernelSaysAbsent(pid: number): boolean | string {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return true;
    // EPERM: it exists and belongs to someone else. Anything else is not an answer.
    return code === "EPERM" ? false : `could not check pid ${pid}: ${String(code)}`;
  }
}

/**
 * One row of `ps -o stat= -o lstart=` in the C locale: a state field, then a
 * start time such as `Mon Nov 16 21:27:01 2026`. The state's first character
 * varies by system; macOS shows `?E` for a process that is exiting.
 */
const PS_ROW =
  /^\s*([DIRSTUWXZt?][A-Za-z+<>]{0,7})\s+((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A start time as `ps` prints it in UTC ("Mon Nov 16 21:27:01 2026"), as the
 * identity this tool records: "2026-11-16T21:27:01Z", the same whatever time
 * zone the caller runs in.
 */
function utcIdentity(lstart: string): string | null {
  const [, month, day, time, year] = lstart.trim().split(/\s+/);
  const index = MONTHS.indexOf(month ?? "");
  if (index < 0 || !day || !time || !year) return null;
  return `${year}-${String(index + 1).padStart(2, "0")}-${day.padStart(2, "0")}T${time}Z`;
}

/**
 * An identity recorded by earlier versions: the start time in the local time
 * zone of whoever recorded it, which can't be compared with one read now.
 */
const LOCAL_IDENTITY =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}$/;

/** Where the system keeps `ps`, in order; a merged `/usr` has both. */
const SYSTEM_PS = ["/bin/ps", "/usr/bin/ps"];

/**
 * How long one `ps` may take. Locally it answers in well under a second, and in up to 2 s at a
 * load average of 280. On GitHub's Xcode 27 runner, with a Simulator booting beside it, one took
 * more than the 5 s this used to allow (#582).
 */
const PS_TIMEOUT_MS = 15_000;

/**
 * A process lookup that runs the first of `candidates` that exists: the
 * process's start time from `ps`, which together with its PID identifies it.
 */
export function psIdentity(candidates: readonly string[], timeoutMs = PS_TIMEOUT_MS): Identify {
  return (pid) => {
    if (!validPid(pid)) return unknown(`${String(pid)} is not a process id this tool checks`);
    const absent = kernelSaysAbsent(pid);
    if (absent === true) return { state: "exited", how: "absent" };
    if (typeof absent === "string") return unknown(absent);
    // The system's own ps, by its fixed path, never one PATH would choose; none there, no answer.
    const ps = candidates.find((path) => existsSync(path));
    if (ps === undefined) return unknown("the system's ps was not found");
    const result = spawnSync(ps, ["-o", "stat=", "-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: timeoutMs,
      // A fixed environment, so every caller reads the same start time: English day and month
      // names in the C locale, in UTC whatever the caller's time zone.
      env: { LC_ALL: "C", TZ: "UTC" },
    });
    // A process that exited between the two looks makes ps fail; that much is still positive.
    const failed = (reason: string): Lookup =>
      kernelSaysAbsent(pid) === true ? { state: "exited", how: "absent" } : unknown(reason);
    if (result.error) return failed(`could not run ps for pid ${pid}: ${result.error.message}`);
    if (result.status !== 0) {
      return failed(`ps for pid ${pid} exited with ${result.status ?? result.signal}`);
    }
    // Only one complete row counts: a known state field and a whole start time. Anything
    // else, such as an error message printed with exit status 0, is not an answer, and
    // must never become an identity that differs from the recorded one.
    const rows = result.stdout.split("\n").filter((line) => line.trim() !== "");
    const match = rows.length === 1 ? PS_ROW.exec(rows[0]!) : null;
    if (!match) return failed(`could not read ps output for pid ${pid}`);
    // A zombie has exited; only its parent has not collected it yet.
    if (match[1]!.startsWith("Z")) return { state: "exited", how: "zombie" };
    const identity = utcIdentity(match[2]!);
    if (identity === null) return failed(`could not read ps output for pid ${pid}`);
    return { state: "alive", identity };
  };
}

/**
 * What a decision to start, signal or delete may know about a process on Windows: only that the
 * kernel has no such PID. Nothing is run, and a live or uncheckable process is unknown, so no
 * such decision is ever made on a live process's word there.
 */
const windowsAbsenceOnly: Identify = (pid) => {
  if (!validPid(pid)) return unknown(`${String(pid)} is not a process id this tool checks`);
  const absent = kernelSaysAbsent(pid);
  if (absent === true) return { state: "exited", how: "absent" };
  return unknown(
    typeof absent === "string"
      ? absent
      : `pid ${pid} exists, and on Windows nothing identifies a live process`,
  );
};

/** The system's own process lookup on `platform`, for any decision; never one the environment chooses. */
export function systemIdentity(platform: NodeJS.Platform): Identify {
  return platform === "win32" ? windowsAbsenceOnly : psIdentity(SYSTEM_PS);
}

/** The system's own process lookup: `ps` on macOS and Linux; on Windows only absence is known. */
export const processIdentity: Identify = systemIdentity(process.platform);

/** How many times a process looks itself up before it gives up. */
const OWN_LOOKUPS = 3;

/**
 * This process's own identity. The process is alive by definition, so a lookup that gives no
 * answer, such as a slow `ps`, is asked again, a few times. A lookup is never taken for an answer
 * it did not give: when none answers, this throws with each one's reason.
 */
export function ownIdentity(identify: Identify = processIdentity, pauseMs = 2_000): string {
  const reasons: string[] = [];
  for (let attempt = 1; attempt <= OWN_LOOKUPS; attempt += 1) {
    const found = identify(process.pid);
    if (found.state === "alive") return found.identity;
    if (found.state === "exited") {
      reasons.push(`it looked ${found.how === "zombie" ? "like a zombie" : "absent"}`);
      break;
    }
    reasons.push(found.reason);
    if (attempt < OWN_LOOKUPS)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
  }
  throw new Error(`could not determine this process's start time: ${reasons.join("; ")}`);
}

/** "none": not recorded. "unknown": not determinable, so treated as possibly running. */
export type ProcessState = "none" | "dead" | "alive" | "unknown";

/** The state of a recorded process, with why it is unknown when it is. */
export function processVerdict(
  pid: unknown,
  identity: unknown,
  identify: Identify,
): { state: ProcessState; reason?: string } {
  if (pid === undefined && identity === undefined) return { state: "none" };
  if (!validPid(pid) || typeof identity !== "string" || identity === "") {
    return { state: "unknown", reason: "its record cannot identify a process" };
  }
  const now = identify(pid);
  if (now.state === "unknown") return { state: "unknown", reason: now.reason };
  if (now.state === "exited") return { state: "dead" };
  // A start time recorded in a local time zone: neither a match nor a mismatch.
  if (LOCAL_IDENTITY.test(identity)) {
    return { state: "unknown", reason: "its record's start time is in a local time zone" };
  }
  // A live process with another start time holds a reused PID: the recorded one is gone.
  return { state: now.identity === identity ? "alive" : "dead" };
}

/**
 * The shell a gated process starts as. It waits for one line on file
 * descriptor 3, then replaces itself with the real command, keeping its PID
 * and start time. If the pipe closes first, because the process that spawned
 * it died before recording it, it exits without running anything.
 */
export const GATE_SCRIPT = 'read -r _ <&3 || exit 70; exec "$0" "$@" 3<&-';

export type Gated = {
  child: ChildProcess;
  /** Let the command run. Called only once its PID and start time are recorded. */
  release(): void;
  /** Make it exit without running the command. */
  abort(): void;
};

/**
 * Spawn a command so that it cannot run before the caller has recorded it.
 * A spawn followed by a file write is not atomic against the caller being
 * killed; with the gate, a process the caller never recorded never runs.
 */
export function gatedSpawn(
  spawnFn: typeof spawn,
  command: string,
  args: string[],
  options: SpawnOptions,
): Gated {
  const base: unknown[] = Array.isArray(options.stdio)
    ? options.stdio
    : ["ignore", "ignore", "ignore"];
  const stdio = [base[0], base[1], base[2], "pipe"] as StdioOptions;
  const child: ChildProcess = spawnFn("/bin/sh", ["-c", GATE_SCRIPT, command, ...args], {
    ...options,
    stdio,
  });
  const gate = child.stdio[3] as Writable | null | undefined;
  // A gate that closes early only means the command does not run.
  gate?.on("error", () => {});
  return {
    child,
    // Closed once the line is written, so the gate never keeps this process alive.
    release: () => gate?.end("go\n", () => gate.destroy()),
    abort: () => gate?.destroy(),
  };
}
