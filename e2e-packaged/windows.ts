// What the launch check needs to ask Windows about processes, through
// PowerShell, which every Windows has. Used only when the check runs there.
import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { resolve, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export type WindowsProcess = {
  pid: number;
  ppid: number;
  command: string;
  executable?: string;
  created?: string;
  usesFolder?: boolean;
};

export type EnergySaverProcess = { pid: number; created: string };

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
    windowsHide: true,
    timeout,
    killSignal: "SIGKILL",
  });
}

/** The longest one process list may take. */
const PROCESS_LIST_MS = 5_000;

function processId(pid: number): number {
  if (!Number.isInteger(pid) || pid < 1 || pid > 0xffffffff)
    throw new RangeError("invalid process id");
  return pid;
}

type ProcessScope =
  | { parent: number }
  | { app: number }
  | { dir: string; helper?: number | undefined };

/**
 * Ask for command lines only for the app's direct children. For Energy Saver
 * at launch, identify the app and its children by path and creation time.
 * At teardown look for the run's folder and, if observed, its helper by PID.
 * Throws if the query reports an error, rather than return the part it listed,
 * or if it takes longer than `timeout` ms, or 5 seconds if that is less. What
 * the query writes to stderr, which may name paths, is dropped: the caller
 * says by its own words that the list could not be read.
 */
export function windowsProcesses(timeout = PROCESS_LIST_MS, scope: ProcessScope): WindowsProcess[] {
  const limit = Math.min(timeout, PROCESS_LIST_MS);
  // execFileSync takes whole milliseconds alone, and 0 as no limit at all.
  if (!Number.isInteger(limit) || limit < 1)
    throw new RangeError("the process list's time limit must be a whole number of milliseconds");
  // Keep the full creation time as decimal text. JSON numbers round Windows file times.
  const created =
    "@{Name='Created'; Expression={ if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc().ToString() } }}";
  let filter: string;
  let fields: string;
  let guard = "";
  let where = "";
  const env: NodeJS.ProcessEnv = {};
  if ("parent" in scope) {
    filter = `ParentProcessId = ${processId(scope.parent)}`;
    fields = "CommandLine";
  } else if ("app" in scope) {
    const pid = processId(scope.app);
    filter = `ProcessId = ${pid} OR ParentProcessId = ${pid}`;
    fields = `ExecutablePath, ${created}`;
  } else {
    // Each data folder is directly under a fresh mkdtemp folder. Only that
    // name is safe in LIKE. A path may contain quotes or WQL wildcards.
    const sandbox = win32.basename(win32.dirname(scope.dir));
    if (!/^(?:clawtrate-setup|spelling|clawtrate-e2e)-[A-Za-z0-9]{6}$/.test(sandbox))
      throw new Error("invalid process list sandbox");
    env.CLAWTRATE_CHECK_SANDBOX = sandbox;
    env.CLAWTRATE_CHECK_FOLDER = scope.dir;
    guard =
      "if (!$env:CLAWTRATE_CHECK_SANDBOX -or !$env:CLAWTRATE_CHECK_FOLDER) { throw 'missing process scope' }";
    filter = "CommandLine LIKE '%$env:CLAWTRATE_CHECK_SANDBOX%'";
    const helper = scope.helper === undefined ? undefined : processId(scope.helper);
    if (helper !== undefined) filter = `ProcessId = ${helper} OR ${filter}`;
    // LIKE only narrows the candidates. Keep the exact, case-sensitive
    // substring test and return its result without disclosing command lines.
    const uses = "$_.CommandLine -and $_.CommandLine.Contains($env:CLAWTRATE_CHECK_FOLDER)";
    const tracked = helper === undefined ? "" : `$_.ProcessId -eq ${helper} -or `;
    where = ` | Where-Object { ${tracked}(${uses}) }`;
    fields = `@{Name='UsesFolder'; Expression={ ${uses} }}, ${created}`;
  }
  const out = powershell(
    `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
${guard}
$rows = @(Get-CimInstance Win32_Process -Filter "${filter}"${where} | Select-Object ProcessId, ParentProcessId, ${fields})
ConvertTo-Json -InputObject $rows -Compress`,
    env,
    limit,
    "ignore",
  );
  const rows = JSON.parse(out) as {
    ProcessId: number;
    ParentProcessId: number;
    CommandLine?: string | null;
    ExecutablePath?: string | null;
    Created?: string | null;
    UsesFolder?: boolean;
  }[];
  return rows.map((row) => {
    if (!Number.isInteger(row.ProcessId) || row.ProcessId < 0 || row.ProcessId > 0xffffffff)
      throw new Error("invalid process id");
    const entry: WindowsProcess = {
      pid: row.ProcessId,
      ppid: row.ParentProcessId,
      command: row.CommandLine ?? "",
    };
    if (typeof row.ExecutablePath === "string") entry.executable = row.ExecutablePath;
    if (typeof row.Created === "string" && /^[1-9]\d{0,18}$/.test(row.Created))
      entry.created = row.Created;
    if (typeof row.UsesFolder === "boolean") entry.usesFolder = row.UsesFolder;
    return entry;
  });
}

/**
 * The helper takes no arguments, so its command line never names this run.
 * Match the executable beside the app we launched, under that app, excluding
 * orphans from an earlier owner of the app's PID. Keep only its identity.
 */
export async function observeEnergySaver(app: string, pid: number): Promise<EnergySaverProcess> {
  const helper = resolve(app, "ClawtrateEnergySaver.exe");
  try {
    if (!lstatSync(helper).isFile()) throw new Error();
  } catch {
    throw new Error("the packaged app is missing ClawtrateEnergySaver.exe");
  }
  const executable = resolve(app, "Clawtrate.exe");
  const matches = (path: string | undefined, expected: string) =>
    path && win32.normalize(path).toLowerCase() === win32.normalize(expected).toLowerCase();

  // Chromium may open the debugging port first. A cold CIM provider can also
  // take more than one five-second look to answer (#1209).
  const deadline = performance.now() + 15_000;
  for (;;) {
    const look = Math.floor(deadline - performance.now());
    if (look < 1) break;
    let rows: WindowsProcess[] | undefined;
    try {
      rows = windowsProcesses(look, { app: pid });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") continue;
      // The exception can contain executable paths or part of the process list.
    }
    if (!rows) throw new Error("could not read the packaged app's processes for Energy Saver");
    const parent = rows.find((row) => row.pid === pid && row.ppid === process.pid);
    if (!parent?.created || !matches(parent.executable, executable))
      throw new Error("could not identify the packaged app for Energy Saver");
    const started = BigInt(parent.created);
    const children = rows.filter(
      (row) =>
        row.ppid === pid &&
        row.pid > 0 &&
        row.pid !== pid &&
        matches(row.executable, helper) &&
        row.created &&
        BigInt(row.created) >= started,
    );
    if (children.length > 1)
      throw new Error("the packaged app started multiple Energy Saver helpers");
    const child = children[0];
    if (child?.created) return { pid: child.pid, created: child.created };
    const pause = Math.floor(deadline - performance.now());
    if (pause < 1) break;
    await sleep(Math.min(200, pause));
  }
  throw new Error(
    "could not confirm the packaged app started its own Energy Saver helper within 15 seconds",
  );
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
 * that id, and undefined if the read failed, took longer than 5 seconds or
 * printed neither answer: a synchronous read blocks the event loop, so one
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
    5_000,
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
