// What the launch check needs to ask Windows about processes, through
// PowerShell, which every Windows has. Used only when the check runs there.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";

export type WindowsProcess = { pid: number; ppid: number; command: string };

function powershell(
  script: string,
  env: NodeJS.ProcessEnv = {},
  timeout?: number,
  stderr: "inherit" | "ignore" = "inherit",
): string {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", stderr],
    timeout,
    killSignal: "SIGKILL",
  });
}

/** The longest one process list may take. */
const PROCESS_LIST_MS = 5_000;

/**
 * Every process with its parent and full command line, as Windows reports them.
 * Throws if the query reports an error, rather than return the part it listed,
 * or if it takes longer than `timeout` ms, or 5 seconds if that is less. What
 * the query writes to stderr, which may name paths, is dropped: the caller
 * says by its own words that the list could not be read.
 */
export function windowsProcesses(timeout = PROCESS_LIST_MS): WindowsProcess[] {
  const limit = Math.min(timeout, PROCESS_LIST_MS);
  // execFileSync takes whole milliseconds alone, and 0 as no limit at all.
  if (!Number.isInteger(limit) || limit < 1)
    throw new RangeError("the process list's time limit must be a whole number of milliseconds");
  const out = powershell(
    "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress",
    {},
    limit,
    "ignore",
  );
  const rows = JSON.parse(out) as {
    ProcessId: number;
    ParentProcessId: number;
    CommandLine: string | null;
  }[];
  return rows.map((row) => ({
    pid: row.ProcessId,
    ppid: row.ParentProcessId,
    command: row.CommandLine ?? "",
  }));
}

/** The title of the process's main window, as the window manager has it, or "" if it has none. */
export function mainWindowTitle(pid: number): string {
  return powershell(`(Get-Process -Id ${Number(pid)}).MainWindowTitle`).trim();
}

/** The longest one taskbar overlay read waits for its answer. */
const OVERLAY_READ_MS = 5_000;

export type OverlayReader = {
  /** What the taskbar says now, as `taskbarOverlayReader` describes; appends the read to `reads`. */
  read(reads: OverlayRead[]): Promise<string | null | undefined>;
  /**
   * Ends the reader's PowerShell, whatever it is doing, and any it replaced
   * that has not closed yet. A read still waiting,
   * as when its poll's time ran out, is recorded at once as unanswered at this
   * cutoff, and records nothing more.
   */
  close(): void;
};

/** A read under way: the phase's reads it goes into, and when it began. */
type Read = { reads: OverlayRead[]; at: string; started: number; done: boolean };

/**
 * What the taskbar says about the app's button, through UI Automation: the
 * button's help text is the description of the overlay icon the app set on it
 * ("3 unread"), and is empty while there is no overlay. The button is found by
 * its application id, which the packaged app sets to its bundle id, compared
 * without regard to case.
 * One Windows PowerShell answers every read, so UI Automation is loaded and
 * the windows first walked once. A PowerShell per read, stopped after 5
 * seconds, paid for that again each time; on a fresh runner the first read took
 * up to 3 seconds with the machine mostly idle. Five checks failed with no read
 * answering in 15 seconds while the app ran on (#448); which part of those
 * reads was slow was never recorded.
 * A read resolves to null only if the search finished and no taskbar has a
 * button with that id, and to undefined if the reader failed, printed anything
 * but its answer, or gave none within 5 seconds: "timed out starting" while it
 * was still starting or loading UI Automation, "timed out" while it searched.
 * A search still going then goes on, and the next read of the same `reads`
 * takes its answer rather than asking again; a read for other `reads`, another
 * phase, ends that reader and asks a new one. A reader that ended is started
 * again by the next read. Each read is appended to `reads`, for the failure's
 * report, with the help text as its value and no other text the reader printed.
 */
export function taskbarOverlayReader(appId: string): OverlayReader {
  let reader: Reader | null = null;
  // Readers replaced before their PowerShell closed, as after a child error or a kill that
  // failed: nothing else holds them, so `close` ends them too.
  let replaced: Reader[] = [];
  // The request a search is answering, and the reads it was asked for.
  let asked: { reads: OverlayRead[]; answer: Promise<Answer> } | null = null;
  let current: Read | null = null;
  return {
    async read(reads) {
      const attempt: Read = {
        reads,
        at: new Date().toISOString(),
        started: Date.now(),
        done: false,
      };
      current = attempt;
      if (asked && asked.reads !== reads) {
        reader!.kill();
        asked = null;
      }
      if (!asked) {
        if (!reader || reader.failure() !== null) {
          replaced = replaced.filter((each) => !each.closed());
          if (reader && !reader.closed()) replaced.push(reader);
          reader = overlayReader(appId);
        }
        asked = { reads, answer: reader.ask() };
      }
      const asker = reader!;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const answer = await Promise.race([
        asked.answer,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), OVERLAY_READ_MS);
        }),
      ]);
      clearTimeout(timer);
      // Recorded already, at the cutoff.
      if (attempt.done) return undefined;
      attempt.done = true;
      current = null;
      const ms = Date.now() - attempt.started;
      if (answer === undefined) {
        reads.push({
          at: attempt.at,
          ms,
          error: asker.ready() ? "timed out" : "timed out starting",
        });
        return undefined;
      }
      asked = null;
      if ("failure" in answer) {
        reads.push({ at: attempt.at, ms, error: answer.failure });
        return undefined;
      }
      reads.push({ at: attempt.at, ms, value: answer.value });
      return answer.value;
    },
    close() {
      if (current && !current.done) {
        current.done = true;
        current.reads.push({
          at: current.at,
          ms: Date.now() - current.started,
          error: reader?.ready() ? "no answer at cutoff" : "no answer at cutoff, starting",
        });
      }
      current = null;
      asked = null;
      for (const each of replaced) each.kill();
      reader?.kill();
    },
  };
}

/**
 * A failed reader by its exit status, signal or system error code alone, never
 * its message: that holds the whole script, and PowerShell's complaint.
 */
function readFailure(error: unknown): string {
  const { status, signal, code } = error as { status?: unknown; signal?: unknown; code?: unknown };
  if (typeof status === "number") return `failed with exit ${status}`;
  const name = [signal, code].find(
    (each): each is string => typeof each === "string" && /^[A-Z][A-Z0-9_]*$/.test(each),
  );
  return name ? `failed with ${name}` : "failed";
}

export type OverlayRead = { at: string; ms: number } & (
  | { value: string | null }
  | { error: string }
);

/** The reader's answer to one request: the help text, null for no button, or why it ended first. */
type Answer = { value: string | null } | { failure: string };

/** The reader's answer to request <number>: the help text as base64 of its UTF-8, or absent. */
const ANSWER = /^(\d+):(?:found:([A-Za-z0-9+/=]*)|absent)$/;

/** The help text the reader sent, or undefined if `base64` is not exactly what it would send. */
function decoded(base64: string): string | undefined {
  const text = Buffer.from(base64, "base64").toString("utf8");
  return Buffer.from(text, "utf8").toString("base64") === base64 ? text : undefined;
}

type Reader = {
  /** Whether it has loaded UI Automation and taken requests. */
  ready(): boolean;
  /** Why it can answer no more, or null while it can. */
  failure(): string | null;
  /** Whether its PowerShell has closed, or never started. */
  closed(): boolean;
  ask(): Promise<Answer>;
  /** Stops it answering, and ends its PowerShell unless that has ended. */
  kill(): void;
};

/**
 * A PowerShell that says "ready" once UI Automation is loaded, then answers
 * each request number on its input with one line: the number, then "found:"
 * and the help text as base64 of its UTF-8, or "absent" once every taskbar has
 * been searched. Help text with a line break stays on its line, and an answer
 * is taken only for the request waiting for it: any other line ends the reader,
 * so nothing it printed can answer a later read. Any error ends the script with
 * a nonzero exit: without the preference, `-Command` prints it, runs the next
 * statement and exits 0, so a failed search would read as one that found
 * nothing. Its end is taken once its output has closed, not at its exit, so no
 * answer it printed before it ended is lost. A spawn that throws, or gives no
 * pipes, is a reader that failed, never an error of the read.
 */
function overlayReader(appId: string): Reader {
  let ready = false;
  let failure: string | null = null;
  let exited = false;
  let child: ChildProcess | null = null;
  let input: Writable | null = null;
  let pending: { id: number; resolve: (answer: Answer) => void } | null = null;
  let requests = 0;
  let text = "";
  const retire = (why: string) => {
    failure ??= why;
    pending?.resolve({ failure });
    pending = null;
  };
  const kill = (why: string) => {
    retire(why);
    if (child && !exited && child.pid !== undefined) child.kill("SIGKILL");
  };
  const take = (line: string) => {
    if (!ready && line === "ready") {
      ready = true;
      return;
    }
    const match = ANSWER.exec(line);
    const value =
      match && ready && pending && Number(match[1]) === pending.id
        ? match[2] === undefined
          ? null
          : decoded(match[2])
        : undefined;
    if (value === undefined) return kill("unexpected output");
    pending!.resolve({ value });
    pending = null;
  };
  const reader: Reader = {
    ready: () => ready,
    failure: () => failure,
    closed: () => child === null || exited,
    ask: () =>
      new Promise<Answer>((resolve) => {
        if (failure !== null) return resolve({ failure });
        requests += 1;
        pending = { id: requests, resolve };
        input!.write(`${requests}\n`);
      }),
    kill: () => kill("closed"),
  };
  try {
    child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [Windows.Automation.AutomationElement]
$want = New-Object Windows.Automation.PropertyCondition($ae::AutomationIdProperty, ('Appid: ' + $env:CLAWTRATE_CHECK_APP_ID), [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
while ($null -ne ($request = [Console]::In.ReadLine())) {
  $found = $null
  foreach ($bar in $ae::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
    if ($bar.Current.ClassName -notin 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd') { continue }
    $button = $bar.FindFirst([Windows.Automation.TreeScope]::Descendants, $want)
    if ($button) { $found = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$button.Current.HelpText)); break }
  }
  [Console]::Out.WriteLine($(if ($null -ne $found) { $request + ':found:' + $found } else { $request + ':absent' }))
  [Console]::Out.Flush()
}`,
      ],
      {
        env: { ...process.env, CLAWTRATE_CHECK_APP_ID: appId },
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
  } catch (error) {
    retire(readFailure(error));
    return reader;
  }
  child.on("error", (error) => retire(readFailure(error)));
  child.on("close", (status, signal) => {
    exited = true;
    retire(readFailure({ status, signal }));
  });
  const { stdin, stdout } = child;
  if (!stdin || !stdout) {
    kill("failed");
    return reader;
  }
  // A request written as it ended; its close says why.
  stdin.on("error", () => {});
  stdout.on("error", (error) => kill(readFailure(error)));
  input = stdin;
  stdout.setEncoding("utf8");
  stdout.on("data", (chunk: string) => {
    text += chunk;
    for (let end = text.indexOf("\n"); end >= 0 && failure === null; end = text.indexOf("\n")) {
      const line = text.slice(0, end).replace(/\r$/, "");
      text = text.slice(end + 1);
      take(line);
    }
  });
  return reader;
}

/**
 * The mandatory integrity level of each process's token, as Windows reports
 * it: 0 is untrusted, 4096 low, 8192 medium. Chromium starts a sandboxed
 * renderer with a restricted token at untrusted integrity, and its main
 * process at the user's own level. One call for all, because PowerShell
 * compiles the small C# helper each time, and the first compile on a machine
 * can take tens of seconds while the antivirus looks at it.
 */
export function integrityLevels(pids: number[]): Map<number, number> {
  const script = `
Add-Type -Namespace ClawtrateCheck -Name Token -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
[DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
[DllImport("advapi32.dll", SetLastError = true)] public static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);
[DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
[DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
public static int Level(int pid) {
  IntPtr process = OpenProcess(0x1000, false, pid);
  if (process == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
  IntPtr token;
  if (!OpenProcessToken(process, 0x8, out token)) throw new System.ComponentModel.Win32Exception();
  int length;
  GetTokenInformation(token, 25, IntPtr.Zero, 0, out length);
  IntPtr info = System.Runtime.InteropServices.Marshal.AllocHGlobal(length);
  try {
    if (!GetTokenInformation(token, 25, info, length, out length)) throw new System.ComponentModel.Win32Exception();
    IntPtr sid = System.Runtime.InteropServices.Marshal.ReadIntPtr(info);
    int count = System.Runtime.InteropServices.Marshal.ReadByte(GetSidSubAuthorityCount(sid));
    return System.Runtime.InteropServices.Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
  } finally {
    System.Runtime.InteropServices.Marshal.FreeHGlobal(info);
    CloseHandle(token);
    CloseHandle(process);
  }
}
'@
foreach ($id in @(${pids.map(Number).join(", ")})) { "$id $([ClawtrateCheck.Token]::Level($id))" }`;
  return new Map(
    powershell(script)
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim().split(" ").map(Number) as [number, number]),
  );
}

/**
 * Asks a process to close its windows, as the system does at sign-out; never
 * forces it. Returns taskkill's complaint if the request could not be sent.
 */
export function askToClose(pid: number): string | null {
  try {
    execFileSync("taskkill.exe", ["/PID", String(Number(pid))], {
      stdio: "pipe",
      timeout: 5_000,
      killSignal: "SIGKILL",
    });
    return null;
  } catch (error) {
    return (error as { stderr?: Buffer }).stderr?.toString().trim() || String(error);
  }
}

/** Ends a process and its children by PID, for cleanup after a failure only. */
export function forceEnd(pid: number): void {
  try {
    execFileSync("taskkill.exe", ["/F", "/T", "/PID", String(Number(pid))], {
      stdio: "ignore",
      timeout: 5_000,
      killSignal: "SIGKILL",
    });
  } catch {
    // already gone
  }
}
