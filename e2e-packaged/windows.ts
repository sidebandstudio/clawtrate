// What the launch check needs to ask Windows about processes, through
// PowerShell, which every Windows has. Used only when the check runs there.
import { execFileSync } from "node:child_process";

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

/**
 * What the taskbar says about the app's button, through UI Automation: the
 * button's help text is the description of the overlay icon the app set on it
 * ("3 unread"), and is empty while there is no overlay. The button is found by
 * its application id, which the packaged app sets to its bundle id, compared
 * without regard to case.
 * Returns null only if the search finished and no taskbar has a button with
 * that id, and undefined if the read failed, took longer than `OVERLAY_READ_MS`
 * or printed neither answer: a synchronous read blocks the event loop, so one
 * that hangs would outlast any poll around it. Each read is appended to
 * `reads`, for the failure's report.
 */
export function taskbarOverlayDescription(
  appId: string,
  reads: OverlayRead[],
): string | null | undefined {
  const at = new Date().toISOString();
  const started = Date.now();
  try {
    const out = readOverlay(appId);
    const value =
      out === ABSENT ? null : out.startsWith(FOUND) ? out.slice(FOUND.length) : undefined;
    reads.push(
      value === undefined
        ? { at, ms: Date.now() - started, error: out ? "unexpected output" : "no output" }
        : { at, ms: Date.now() - started, value },
    );
    return value;
  } catch (error) {
    reads.push({ at, ms: Date.now() - started, error: readFailure(error) });
    return undefined;
  }
}

/**
 * A failed read by its exit status, signal or system error code alone, never
 * its message: that holds the whole script, and PowerShell's complaint.
 */
function readFailure(error: unknown): string {
  const { status, signal, code } = error as { status?: unknown; signal?: unknown; code?: unknown };
  if (code === "ETIMEDOUT") return "timed out";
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

/**
 * The longest one read may take. Each starts PowerShell and loads UI Automation anew: up to 5 s on
 * an idle runner, 14 s measured on a busy one. One cut short begins again from nothing, so a limit
 * near that lets none of them finish.
 */
const OVERLAY_READ_MS = 20_000;

const FOUND = "found:";
const ABSENT = "absent";

/**
 * The read's output: "found:" and the help text, or "absent" once every
 * taskbar has been searched. Any error ends the script with a nonzero exit:
 * without the preference, `-Command` prints it, runs the next statement and
 * exits 0, so a failed search would read as one that found nothing.
 */
function readOverlay(appId: string): string {
  return powershell(
    `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [Windows.Automation.AutomationElement]
$want = 'Appid: ' + $env:CLAWTRATE_CHECK_APP_ID
$found = $null
foreach ($bar in $ae::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)) {
  if ($bar.Current.ClassName -notin 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd') { continue }
  $button = $bar.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($ae::AutomationIdProperty, $want, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)))
  if ($button) { $found = '${FOUND}' + $button.Current.HelpText; break }
}
if ($null -ne $found) { $found } else { '${ABSENT}' }`,
    { CLAWTRATE_CHECK_APP_ID: appId },
    OVERLAY_READ_MS,
  ).trim();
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

/** The longest the read of a process's questions may take, as `OVERLAY_READ_MS` has it. */
const QUESTION_READ_MS = 20_000;

/**
 * Whether the process has a question up, and its words and buttons, for the failure of a quit that
 * never came. Reads only, and never throws. The caller still holds the process, so its PID is its
 * own. Electron's message box is a task dialog, a window of class #32770 that UI Automation puts
 * under the window that owns it.
 */
export function openQuestion(pid: number): string {
  try {
    return saidQuestion(
      powershell(
        `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$own = New-Object Windows.Automation.PropertyCondition($ae::ProcessIdProperty, ${Number(pid)})
$boxes = foreach ($window in $ae::RootElement.FindAll($scope::Children, $own)) {
  $window
  $window.FindAll($scope::Children, $own)
}
$found = foreach ($box in $boxes) {
  if ($box.Current.ClassName -ne '#32770') { continue }
  $said = foreach ($each in $box.FindAll($scope::Descendants, $own)) {
    $now = $each.Current
    $button = $now.AutomationId -match '^Command(Button|Link)_'
    if (-not $button -and $now.AutomationId -notin 'MainInstruction', 'ContentText' -and
      $now.ControlType -ne [Windows.Automation.ControlType]::Text) { continue }
    $name = $now.Name -replace '\\s+', ' '
    if ($button) { "[$name]" } else { $name }
  }
  '${FOUND}' + ($said -join ' ')
}
if ($found) { $found | Select-Object -Unique } else { '${ABSENT}' }`,
        {},
        QUESTION_READ_MS,
        "ignore",
      ),
    );
  } catch (error) {
    return saidQuestion(undefined, readFailure(error));
  }
}

/** What `openQuestion` says of its read's output, or of the read's failure. */
function saidQuestion(out: string | undefined, failure = "unexpected output"): string {
  const lines = (out ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 1 && lines[0] === ABSENT) return "no question was up";
  if (lines.length === 0 || !lines.every((line) => line.startsWith(FOUND)))
    return `whether a question was up couldn't be read: ${failure}`;
  const said = lines.map((line) => line.slice(FOUND.length).trim() || "one with no words");
  return `a question was up: ${said.join("; ")}`;
}

/** Hold the process open while checking its identity, so Windows cannot reuse its PID. */
export function closeTestWindow(pid: number, exe: string, userData: string): boolean {
  try {
    const sent = powershell(
      String.raw`
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id ${Number(pid)}
try {
  $null = $app.Handle
  $row = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"
  if ($row.ExecutablePath -ne $env:TEST_EXE -or $row.CommandLine -match '\s--type=' -or
      !$row.CommandLine.Contains($env:TEST_DATA_ARG) -or $app.HasExited) { return }
  $app.CloseMainWindow()
} finally { $app.Dispose() }`,
      { TEST_EXE: exe, TEST_DATA_ARG: `"--user-data-dir=${userData}"` },
      5_000,
      "ignore",
    );
    return sent.trim() === "True";
  } catch {
    return false;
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
