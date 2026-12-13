// The development gateway never runs on reused state. Every start deletes the
// tool's own state folder and creates it again empty, so there is nothing old
// to inspect for credentials. OpenClaw keeps secrets in SQLite stores that a
// clean profile also has, so checking contents could never prove a folder clean.
//
// "The tool's own" is decided without following links: the state path is a real
// directory, not a symlink, and holds the marker as a regular file. Anything
// else is foreign and is never deleted or changed.
//
// The marker records every process a start spawned on the folder, each by PID
// and by its start time, so a PID the system has since reused never counts as
// the tool's process. A process the marker cannot identify is unknown, and
// unknown is treated as running: nothing is deleted or signalled on its account.

import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isNamedInstancePort, validateInstanceName } from "./instance.ts";

export const MARKER_FILE = ".clawtrate-dev-gateway";
const CREATED_BY = "clawtrate tools/dev-gateway";

export type ProcessRole = "start" | "provider" | "gateway" | "node";
export const PROCESS_ROLES: readonly ProcessRole[] = ["start", "provider", "gateway", "node"];
/** The processes a start spawns and records. `node` only with `--with-node`. */
export type SpawnedRole = Exclude<ProcessRole, "start">;

/** What a start records about itself when it creates the folder. */
export type MarkerOrigin = {
  /** The instance name, or null for the default instance. */
  instance?: string | null;
  gatewayPort?: number;
  providerPort?: number;
  /** The checkout whose tool created the folder. Local only, never committed. */
  checkout?: string;
  /** The `start` process, alive while the folder is being prepared. */
  startPid?: number;
  startIdentity?: string;
};

export type Marker = MarkerOrigin & {
  createdBy: typeof CREATED_BY;
  createdAt: string;
  /** Unguessable id of the start that created this folder. */
  runId: string;
  /** Written before the process is spawned; replaced by its PID and identity after. */
  providerPending?: true;
  gatewayPending?: true;
  nodePending?: true;
  providerPid?: number;
  providerIdentity?: string;
  gatewayPid?: number;
  gatewayIdentity?: string;
  /** The scripted node host (`--with-node`), when there is one. */
  nodePid?: number;
  nodeIdentity?: string;
};

/**
 * This checkout's claim on an instance, written by `start` once the folder is
 * created and never changed. Processes are proven through the marker.
 */
export type RunRecord = {
  runId: string;
  instance: string | null;
  checkout: string;
  gatewayPort: number;
  providerPort: number;
  startedAt: string;
};

export type Ownership = "absent" | "owned" | "foreign";

export class ForeignStateError extends Error {
  constructor(stateDir: string) {
    super(
      `${stateDir} exists but was not created by the dev-gateway tool. ` +
        "Nothing was deleted or changed. Move it away yourself if it is not needed.",
    );
    this.name = "ForeignStateError";
  }
}

/** Thrown instead of deleting, restarting or signalling when that cannot be proven safe. */
export class StateInUseError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "StateInUseError";
  }
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A regular file's JSON object, never through a link; null otherwise. */
export function readJsonFile(path: string): Record<string, unknown> | null {
  if (!lstatOrNull(path)?.isFile()) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readMarker(stateDir: string): Marker | null {
  const marker = readJsonFile(join(stateDir, MARKER_FILE));
  if (marker?.createdBy !== CREATED_BY) return null;
  return marker as Marker;
}

/** Decided with `lstat` only: no link is followed. */
export function ownership(stateDir: string): Ownership {
  const stat = lstatOrNull(stateDir);
  if (!stat) return "absent";
  if (stat.isSymbolicLink() || !stat.isDirectory()) return "foreign";
  return readMarker(stateDir) ? "owned" : "foreign";
}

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
 * The kernel's own link to the folder the running Windows started from, on whatever drive. The
 * system resolves it; neither the environment's SystemRoot nor a guessed drive is ever used.
 */
const SYSTEM_ROOT = "\\\\?\\GLOBALROOT\\SystemRoot";

/**
 * Reads one process's creation time from the kernel. It opens that PID alone, never a list of
 * processes, with the least access that reads the time and waits on the process
 * (PROCESS_QUERY_LIMITED_INFORMATION and SYNCHRONIZE). Only .NET is called, so no command, module
 * or profile is looked up. It prints the time as Windows keeps it, 100 ns intervals since 1601 in
 * UTC, and exits nonzero when it cannot. A process that has exited keeps its creation time while
 * any handle to it is open, so the time is printed only when a zero-time wait on that same handle,
 * after the read, finds the process still running.
 */
function creationTimeScript(pid: number): string {
  const kernel32 = (name: string, returns: string, takes: string) =>
    `$kernel.DefinePInvokeMethod('${name}', 'kernel32.dll', 'Public, Static, PinvokeImpl', 'Standard', ${returns}, [Type[]]@(${takes}), 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig')`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$kernel = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ProcessTimes'), 'Run').DefineDynamicModule('ProcessTimes').DefineType('Kernel32', 'Public, Class')",
    kernel32("OpenProcess", "[IntPtr]", "[UInt32], [Boolean], [UInt32]"),
    kernel32("GetProcessTimes", "[Boolean]", `[IntPtr]${", [Int64].MakeByRefType()".repeat(4)}`),
    kernel32("WaitForSingleObject", "[UInt32]", "[IntPtr], [UInt32]"),
    kernel32("CloseHandle", "[Boolean]", "[IntPtr]"),
    "$kernel = $kernel.CreateType()",
    `$handle = $kernel::OpenProcess(0x101000, $false, ${pid})`,
    "if ($handle -eq [IntPtr]::Zero) { exit 2 }",
    "$created = [Int64]0; $unused = [Int64]0",
    "$read = $kernel::GetProcessTimes($handle, [ref]$created, [ref]$unused, [ref]$unused, [ref]$unused)",
    "$wait = $kernel::WaitForSingleObject($handle, 0)",
    "$null = $kernel::CloseHandle($handle)",
    "if (-not $read) { exit 3 }",
    // WAIT_OBJECT_0: it has exited. Only WAIT_TIMEOUT shows it running; any other answer is none.
    "if ($wait -eq 0) { exit 4 }",
    "if ($wait -ne 0x102) { exit 5 }",
    "[Console]::Out.Write($created.ToString([Globalization.CultureInfo]::InvariantCulture))",
  ].join("\n");
}

/** 100 ns intervals from 1601, where Windows' clock starts, to 1970. */
const FILETIME_1970 = 116_444_736_000_000_000n;

/**
 * A creation time as Windows keeps it, as the identity this tool records:
 * "2026-11-16T21:27:01.1234567Z", the same whatever time zone the caller runs in. Windows can give
 * a freed PID to the next process at once, so the identity keeps every digit, not whole seconds.
 */
function fileTimeIdentity(output: string): string | null {
  if (!/^\d{1,19}$/.test(output)) return null;
  const since1970 = BigInt(output) - FILETIME_1970;
  const date = new Date(Number(since1970 / 10_000n));
  if (since1970 < 0n || date.getUTCFullYear() > 9999) return null;
  return `${date.toISOString().slice(0, 19)}.${String(since1970 % 10_000_000n).padStart(7, "0")}Z`;
}

/** The shape of an identity `fileTimeIdentity` writes. */
const WINDOWS_IDENTITY = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{7})Z$/;

/**
 * Whether `identity` is exactly what `fileTimeIdentity` writes for a creation time: seven digits
 * after the second, in UTC, on a date and at a time that exist.
 */
function isWindowsIdentity(identity: string): boolean {
  const match = WINDOWS_IDENTITY.exec(identity);
  const ms = match ? Date.parse(`${match[1]}Z`) : Number.NaN;
  if (Number.isNaN(ms)) return false;
  const ticks = BigInt(ms) * 10_000n + BigInt(match![2]!) + FILETIME_1970;
  return fileTimeIdentity(String(ticks)) === identity;
}

/**
 * A process lookup on Windows, run by the PowerShell of the Windows that is running: the
 * process's creation time from the kernel, which together with its PID identifies it.
 */
export function windowsIdentity(timeoutMs = PS_TIMEOUT_MS): Identify {
  return (pid) => {
    if (!validPid(pid)) return unknown(`${String(pid)} is not a process id this tool checks`);
    // Windows has no zombies: a process that has exited is absent here once it has an exit code.
    const absent = kernelSaysAbsent(pid);
    if (absent === true) return { state: "exited", how: "absent" };
    if (typeof absent === "string") return unknown(absent);
    // Node can't start a program by the link's own path (EINVAL), so it starts the one the link
    // resolves to. Unresolved, or nothing there: no answer, and nothing else is tried.
    let root: string;
    try {
      root = realpathSync.native(SYSTEM_ROOT);
    } catch (error) {
      return unknown(
        `the running Windows folder could not be resolved: ${(error as NodeJS.ErrnoException).code}`,
      );
    }
    const shell = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    if (!existsSync(shell)) return unknown("the system's PowerShell was not found");
    const result = spawnSync(
      shell,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", creationTimeScript(pid)],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        windowsHide: true,
        // SystemRoot is the resolved folder, not the caller's. Node adds the few other variables
        // Windows needs, such as PATH and TEMP, from this process; the script looks up no command,
        // so PATH chooses nothing. PSModulePath is not one of them, so a PowerShell 7 that started
        // the caller can't hand Windows PowerShell its own modules.
        env: { SystemRoot: root },
      },
    );
    // A process that exited between the two looks can't be opened, or has exited on the handle
    // PowerShell opened. Neither shows its PID gone: only the kernel's second look can.
    const failed = (reason: string): Lookup =>
      kernelSaysAbsent(pid) === true ? { state: "exited", how: "absent" } : unknown(reason);
    if (result.error) {
      return failed(`could not run PowerShell for pid ${pid}: ${result.error.message}`);
    }
    if (result.status !== 0) {
      const reason = `PowerShell for pid ${pid} exited with ${result.status ?? result.signal}`;
      // A failed wait on its handle is no answer, whatever the kernel says of the PID afterwards.
      return result.status === 5 ? unknown(reason) : failed(reason);
    }
    // Only one whole creation time counts; anything else must never become an identity.
    const identity = fileTimeIdentity(result.stdout.trim());
    if (identity === null) return failed(`could not read PowerShell output for pid ${pid}`);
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
      : `pid ${pid} exists, and on Windows only commands that read state identify a process`,
  );
};

/** The system's own process lookup on `platform`, for any decision; never one the environment chooses. */
export function systemIdentity(platform: NodeJS.Platform): Identify {
  return platform === "win32" ? windowsAbsenceOnly : psIdentity(SYSTEM_PS);
}

/** The system's own process lookup: `ps` on macOS and Linux; on Windows only absence is known. */
export const processIdentity: Identify = systemIdentity(process.platform);

/**
 * The lookup for commands that only read and print state, such as `list`. On Windows it reads a
 * live process's creation time with the running Windows' own PowerShell; nothing that starts,
 * signals or deletes may use it. Elsewhere it is `processIdentity`.
 */
export const readOnlyIdentity: Identify =
  process.platform === "win32" ? windowsIdentity() : processIdentity;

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

export function processState(pid: unknown, identity: unknown, identify: Identify): ProcessState {
  return processVerdict(pid, identity, identify).state;
}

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
  // A Windows start time is compared only with one written the same way. Whole seconds, another
  // format or a date that doesn't exist can't show that the live process is another one.
  if (
    WINDOWS_IDENTITY.test(now.identity) &&
    !(isWindowsIdentity(now.identity) && isWindowsIdentity(identity))
  ) {
    return { state: "unknown", reason: "its record's start time is not a Windows creation time" };
  }
  // A live process with another start time holds a reused PID: the recorded one is gone.
  return { state: now.identity === identity ? "alive" : "dead" };
}

/** Markers written by versions of the tool before process identities were recorded. */
export function isLegacyMarker(marker: Marker): boolean {
  return marker.startIdentity === undefined;
}

/**
 * Everything wrong with a marker for the instance whose folder it sits in.
 * Any problem makes the folder untrusted: never started over, signalled or
 * deleted by the tool. Markers of older versions always have problems.
 */
export function markerProblems(marker: Marker, instance: string | null): string[] {
  const problems: string[] = [];
  if (isLegacyMarker(marker)) {
    problems.push("it was written by an older version of this tool (see the README on migrating)");
  }
  if (typeof marker.runId !== "string" || !/^[0-9a-f]{48}$/.test(marker.runId)) {
    problems.push("its run id is missing or malformed");
  }
  if (marker.instance !== instance) {
    problems.push(
      `it names instance ${JSON.stringify(marker.instance ?? null)}, not ${JSON.stringify(instance)}`,
    );
  } else if (instance !== null) {
    try {
      validateInstanceName(instance);
    } catch {
      problems.push("its instance name is invalid");
    }
  }
  if (typeof marker.checkout !== "string" || marker.checkout === "") {
    problems.push("it records no checkout");
  }
  if (instance !== null) {
    if (!isNamedInstancePort(marker.gatewayPort) || !isNamedInstancePort(marker.providerPort)) {
      problems.push("it records no valid ports");
    }
  }
  for (const role of PROCESS_ROLES) {
    const pid = marker[`${role}Pid`];
    const identity = marker[`${role}Identity`];
    const recorded = pid !== undefined || identity !== undefined;
    if (role === "start" && !recorded) problems.push("it records no start process");
    if (recorded && (!validPid(pid) || typeof identity !== "string" || identity === "")) {
      problems.push(`its ${role} process record is incomplete or invalid`);
    }
    if (role !== "start") {
      const pending = marker[`${role}Pending`];
      if (pending !== undefined && (pending !== true || recorded)) {
        problems.push(`its ${role} process record is inconsistent`);
      }
    }
  }
  return problems;
}

function instanceLabel(instance: string | null, stateDir: string): string {
  const name = instance === null ? "the default instance" : `instance "${instance}"`;
  return `${name} (${stateDir})`;
}

type Activity =
  | { kind: "idle" }
  | { kind: "untrusted"; reason: string }
  | { kind: "running"; role: ProcessRole; pid: number; marker: Marker }
  | { kind: "unknown"; role: ProcessRole; pid: unknown; reason: string; marker: Marker };

/**
 * Whether anything recorded on an owned folder could still be running. "idle"
 * needs every recorded process proven gone. A process recorded as pending, to
 * be spawned but not yet recorded, is gated (see `gatedSpawn` in env.ts): it
 * cannot run before its record is written, and exits as soon as the start that
 * spawned it is gone. So it counts as running while that start runs, unknown
 * while that start is unknown, and gone once that start is proven gone.
 */
function activity(stateDir: string, instance: string | null, identify: Identify): Activity {
  if (ownership(stateDir) !== "owned") return { kind: "idle" };
  const marker = readMarker(stateDir)!;
  const problems = markerProblems(marker, instance);
  if (problems.length > 0) return { kind: "untrusted", reason: problems.join("; ") };
  // A start holds the instance's lifecycle lock until it has finished, so a
  // caller that is itself the recorded start process (and holds that lock, as
  // every deleting command does) knows that start is over.
  const startIsSelf = marker.startPid === process.pid;
  const start = startIsSelf
    ? ({ state: "none" } as const)
    : processVerdict(marker.startPid, marker.startIdentity, identify);
  for (const role of PROCESS_ROLES) {
    const pending = role !== "start" && marker[`${role}Pending`] === true;
    const verdict = pending
      ? start
      : role === "start"
        ? start
        : processVerdict(marker[`${role}Pid`], marker[`${role}Identity`], identify);
    const pid = pending ? marker.startPid : marker[`${role}Pid`];
    if (verdict.state === "alive") return { kind: "running", role, pid: pid!, marker };
    if (verdict.state === "unknown") {
      return { kind: "unknown", role, pid, reason: verdict.reason ?? "unknown", marker };
    }
  }
  return { kind: "idle" };
}

/** Why the folder must not be deleted because something on it may run, or null. */
export function activityRefusal(
  stateDir: string,
  instance: string | null,
  identify: Identify = processIdentity,
): string | null {
  const found = activity(stateDir, instance, identify);
  const label = instanceLabel(instance, stateDir);
  if (found.kind === "untrusted") {
    return `${label} has a marker this tool cannot trust: ${found.reason}. Nothing was changed.`;
  }
  if (found.kind === "unknown") {
    return `${label}: could not determine whether its ${found.role} process (pid ${String(found.pid)}) is still running (${found.reason}). Nothing was changed.`;
  }
  if (found.kind === "running") {
    const where = found.marker.checkout ? `, started from ${found.marker.checkout}` : "";
    return `${label} is in use: its ${found.role} process (pid ${found.pid}${where}) is still running. Nothing was changed.`;
  }
  return null;
}

/** True when this checkout's run file proves the folder's current run is this checkout's. */
export function runMatches(
  run: RunRecord | null,
  marker: Marker | null,
  instance: string | null,
  checkout: string,
): boolean {
  return (
    run !== null &&
    marker !== null &&
    typeof marker.runId === "string" &&
    marker.runId !== "" &&
    run.runId === marker.runId &&
    run.instance === instance &&
    marker.instance === instance &&
    run.checkout === checkout &&
    marker.checkout === checkout
  );
}

/**
 * Why this checkout must not touch the folder because processes it cannot
 * prove its own may run on it, or because it cannot tell, or null. Running
 * processes of this checkout's own run are for `stop` to prove and stop.
 */
export function inUseRefusal(
  stateDir: string,
  instance: string | null,
  run: RunRecord | null,
  checkout: string,
  identify: Identify = processIdentity,
): string | null {
  const found = activity(stateDir, instance, identify);
  if (found.kind === "idle") return null;
  if (found.kind === "running" && runMatches(run, found.marker, instance, checkout)) return null;
  if (found.kind !== "running") return activityRefusal(stateDir, instance, identify);
  const where = found.marker.checkout ? ` (${found.marker.checkout})` : "";
  return (
    `${instanceLabel(instance, stateDir)} is in use: its ${found.role} process (pid ${found.pid}) ` +
    `is still running and was started by another checkout${where}, not by this one. ` +
    "Nothing was changed. Use another instance name, or stop it from the checkout that started it."
  );
}

function writeMarker(stateDir: string, marker: Marker): void {
  // Written whole and renamed into place, so a reader never sees half a marker.
  const temp = join(stateDir, `${MARKER_FILE}.${process.pid}.tmp`);
  writeFileSync(temp, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, join(stateDir, MARKER_FILE));
}

/**
 * Leave the state folder empty apart from a new marker for `runId`. An owned
 * folder is deleted first only when nothing recorded on it can still be
 * running (links inside it are removed, never followed); a foreign one is
 * refused untouched. Callers hold the instance's lifecycle lock and check for
 * listeners first.
 */
export function prepareFreshState(
  stateDir: string,
  runId: string,
  origin: MarkerOrigin,
  identify: Identify = processIdentity,
  now = new Date(),
): void {
  const owner = ownership(stateDir);
  if (owner === "foreign") throw new ForeignStateError(stateDir);
  if (owner === "owned") {
    const busy = activityRefusal(stateDir, origin.instance ?? null, identify);
    if (busy) throw new StateInUseError(busy);
    rmSync(stateDir, { recursive: true });
  }
  // Fails if anything appeared in the meantime, rather than reusing it.
  mkdirSync(stateDir, { mode: 0o700 });
  writeMarker(stateDir, { ...origin, createdBy: CREATED_BY, createdAt: now.toISOString(), runId });
}

function markerOfRun(stateDir: string, runId: string): Marker {
  const marker = readMarker(stateDir);
  if (ownership(stateDir) !== "owned" || marker?.runId !== runId) {
    throw new Error(`${stateDir} is no longer the state this start created`);
  }
  return marker;
}

/** Record, before spawning it, that this start is about to spawn a process. */
export function recordPending(stateDir: string, runId: string, role: SpawnedRole): void {
  writeMarker(stateDir, { ...markerOfRun(stateDir, runId), [`${role}Pending`]: true });
}

/**
 * Forget a process of this run that is proven gone, so that it can be spawned
 * again under the same run: the gateway, started again after a command
 * OpenClaw runs only while it is stopped. A process not proven gone is kept.
 */
export function forgetStoppedProcess(
  stateDir: string,
  runId: string,
  role: SpawnedRole,
  identify: Identify = processIdentity,
): void {
  const marker = markerOfRun(stateDir, runId);
  const pid = marker[`${role}Pid`];
  if (pid !== undefined && processState(pid, marker[`${role}Identity`], identify) !== "dead") {
    throw new Error(`the ${role} process (pid ${pid}) is not proven stopped; its record is kept`);
  }
  const next: Marker = { ...marker };
  delete next[`${role}Pid`];
  delete next[`${role}Identity`];
  writeMarker(stateDir, next);
}

/** Complete a pending record with the PID and start time of the process just spawned. */
export function recordProcess(
  stateDir: string,
  runId: string,
  role: SpawnedRole,
  pid: number | undefined,
  identify: Identify = processIdentity,
): void {
  const marker = markerOfRun(stateDir, runId);
  const found = validPid(pid) ? identify(pid) : null;
  if (!validPid(pid) || found?.state !== "alive") {
    throw new Error(
      `the ${role} process (pid ${String(pid)}) could not be recorded: ${found?.state === "unknown" ? found.reason : "it is not running"}`,
    );
  }
  const next: Marker = { ...marker, [`${role}Pid`]: pid, [`${role}Identity`]: found.identity };
  delete next[`${role}Pending`];
  writeMarker(stateDir, next);
}

/** A run file, if it is a regular file with every field of the current format. */
export function readRunRecord(path: string): RunRecord | null {
  const run = readJsonFile(path);
  if (
    !run ||
    typeof run.runId !== "string" ||
    !(run.instance === null || typeof run.instance === "string") ||
    typeof run.checkout !== "string" ||
    typeof run.gatewayPort !== "number" ||
    typeof run.providerPort !== "number" ||
    typeof run.startedAt !== "string"
  ) {
    return null;
  }
  return run as RunRecord;
}

/**
 * Why OpenClaw must not run now, or null when it may. It may run only against
 * the tool's own state, and only during the start that just created it
 * (`freshRunId`) or while the gateway this checkout's run recorded is running.
 */
export function spawnRefusal(params: {
  stateDir: string;
  run: RunRecord | null;
  freshRunId: string | null;
  /** The instance this folder must belong to; null is the default instance. */
  instance: string | null;
  checkout: string;
  identify?: Identify;
}): string | null {
  const owner = ownership(params.stateDir);
  if (owner === "absent") {
    return "There is no development gateway state. Run `pnpm dev-gateway start`.";
  }
  if (owner === "foreign") return new ForeignStateError(params.stateDir).message;
  const marker = readMarker(params.stateDir)!;
  const { instance } = params;
  const problems = markerProblems(marker, instance);
  if (problems.length > 0) {
    return `${params.stateDir} has a marker this tool cannot trust: ${problems.join("; ")}.`;
  }
  if (params.freshRunId !== null && marker.runId === params.freshRunId) return null;
  const { run } = params;
  if (
    !runMatches(run, marker, instance, params.checkout) ||
    run!.gatewayPort !== (instance === null ? run!.gatewayPort : marker.gatewayPort) ||
    run!.providerPort !== (instance === null ? run!.providerPort : marker.providerPort)
  ) {
    return "The development gateway state does not belong to the gateway this checkout last started. Run `pnpm dev-gateway start`.";
  }
  const state = processState(
    marker.gatewayPid,
    marker.gatewayIdentity,
    params.identify ?? processIdentity,
  );
  if (state !== "alive") {
    return `The development gateway started on this state (pid ${marker.gatewayPid ?? "?"}) is not running. Run \`pnpm dev-gateway start\`.`;
  }
  return null;
}
