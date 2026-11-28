// What the launch check needs to ask Windows about processes, through
// PowerShell, which every Windows has. Used only when the check runs there.
import { execFileSync, spawn } from "node:child_process";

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
  /** Ends the reader's PowerShell, whatever it is doing. */
  close(): void;
};

/**
 * What the taskbar says about the app's button, through UI Automation: the
 * button's help text is the description of the overlay icon the app set on it
 * ("3 unread"), and is empty while there is no overlay. The button is found by
 * its application id, which the packaged app sets to its bundle id, compared
 * without regard to case.
 * One Windows PowerShell answers every read, so UI Automation is loaded and
 * the windows first walked once. A PowerShell per read, stopped after 5
 * seconds, paid for that again each time: on a fresh runner the first read
 * took up to 3 seconds with the machine mostly idle, and five checks failed
 * with no read answering in 15 seconds while the app ran on (#448).
 * A read resolves to null only if the search finished and no taskbar has a
 * button with that id, and to undefined if the reader failed, printed neither
 * answer, or gave none within 5 seconds. A search still going then goes on,
 * and the next read takes its answer rather than starting another. A reader
 * that failed is started again by the next read. Each read is appended to
 * `reads`, for the failure's report.
 */
export function taskbarOverlayReader(appId: string): OverlayReader {
  let reader: ReturnType<typeof overlayReader> | null = null;
  let asked: Promise<Answer> | null = null;
  return {
    async read(reads) {
      const at = new Date().toISOString();
      const started = Date.now();
      if (!asked) {
        if (!reader || reader.ended()) reader = overlayReader(appId);
        asked = reader.ask();
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const answer = await Promise.race([
        asked,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), OVERLAY_READ_MS);
        }),
      ]);
      clearTimeout(timer);
      const ms = Date.now() - started;
      if (answer === undefined) {
        reads.push({ at, ms, error: "timed out" });
        return undefined;
      }
      asked = null;
      if ("failure" in answer) {
        reads.push({ at, ms, error: answer.failure });
        return undefined;
      }
      const { line } = answer;
      const value =
        line === ABSENT ? null : line.startsWith(FOUND) ? line.slice(FOUND.length) : undefined;
      reads.push(
        value === undefined
          ? { at, ms, error: line ? "unexpected output" : "no output" }
          : { at, ms, value },
      );
      return value;
    },
    close() {
      reader?.close();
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
  { value: string | null } | { error: string }
);

const FOUND = "found:";
const ABSENT = "absent";

/** The reader's answer to one request: a line it printed, or why it ended before printing one. */
type Answer = { line: string } | { failure: string };

/**
 * A PowerShell that answers each line on its input with one line: "found:" and
 * the help text, or "absent" once every taskbar has been searched. Any error
 * ends the script with a nonzero exit: without the preference, `-Command`
 * prints it, runs the next statement and exits 0, so a failed search would
 * read as one that found nothing. Its end is taken once its output has
 * closed, not at its exit, so no answer it printed before it ended is lost.
 */
function overlayReader(appId: string) {
  const child = spawn(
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
while ($null -ne [Console]::In.ReadLine()) {
  $found = $null
  foreach ($bar in $ae::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
    if ($bar.Current.ClassName -notin 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd') { continue }
    $button = $bar.FindFirst([Windows.Automation.TreeScope]::Descendants, $want)
    if ($button) { $found = '${FOUND}' + $button.Current.HelpText; break }
  }
  [Console]::Out.WriteLine($(if ($null -ne $found) { $found } else { '${ABSENT}' }))
  [Console]::Out.Flush()
}`,
    ],
    {
      env: { ...process.env, CLAWTRATE_CHECK_APP_ID: appId },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const waiting: ((answer: Answer) => void)[] = [];
  let failure: string | null = null;
  let text = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    text += chunk;
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      const line = text.slice(0, end).trim();
      text = text.slice(end + 1);
      waiting.shift()?.({ line });
    }
  });
  const end = (why: string) => {
    failure ??= why;
    for (const answer of waiting.splice(0)) answer({ failure });
  };
  child.on("error", (error) => end(readFailure(error)));
  child.on("close", (status, signal) => end(readFailure({ status, signal })));
  // A request written as it ended; its close says why.
  child.stdin!.on("error", () => {});
  return {
    ended: () => failure !== null,
    ask: () =>
      new Promise<Answer>((resolve) => {
        if (failure !== null) return resolve({ failure });
        waiting.push(resolve);
        child.stdin!.write("read\n");
      }),
    close: () => {
      if (failure === null) child.kill("SIGKILL");
    },
  };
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
