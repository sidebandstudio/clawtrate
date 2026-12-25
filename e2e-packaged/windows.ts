// What the launch check needs to ask Windows about processes, through
// PowerShell, which every Windows has. Used only when the check runs there.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
 * What the checks ask of Windows' desktop, in C# 5 for Windows PowerShell's Add-Type: the
 * process's top-level windows, a person's close, a sign-out that is asked about and then cancelled,
 * the place of its icon in the notification area and a press of the mouse. Compiled once a run
 * (`prepareWindowsDesk`), since a compile can take tens of seconds while the antivirus looks.
 */
export const DESK_SOURCE = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace ClawtrateCheck {
[StructLayout(LayoutKind.Sequential)]
public struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public int dwFlags; public int time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)]
public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public int dwFlags; public int time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Explicit)]
public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
[StructLayout(LayoutKind.Sequential)]
public struct INPUT { public int type; public InputUnion u; }
public static class Desk {
  delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [StructLayout(LayoutKind.Sequential)]
  struct IconId { public uint cbSize; public IntPtr hWnd; public uint uID; public Guid guidItem; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, [Out] int[] rect);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref IconId icon, [Out] int[] rect);
  static List<IntPtr> TopLevel(int pid) {
    List<IntPtr> found = new List<IntPtr>();
    EnumWindows(delegate (IntPtr hwnd, IntPtr data) {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if (owner == (uint)pid) found.Add(hwnd);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  static string ClassOf(IntPtr hwnd) {
    StringBuilder name = new StringBuilder(256);
    GetClassName(hwnd, name, name.Capacity);
    return name.ToString();
  }
  // A sign-out the person cancels, as when another app holds it: Windows asks every top-level
  // window, and then tells each that the session goes on. Gives how many of the app's own windows
  // (Chromium's, class Chrome_WidgetWin_1) answered, and how many of those said no.
  public static int[] CancelledSignOut(int pid) {
    int asked = 0, held = 0;
    List<IntPtr> windows = TopLevel(pid);
    foreach (IntPtr hwnd in windows) {
      IntPtr answer;
      // WM_QUERYENDSESSION for a sign-out (ENDSESSION_LOGOFF), never waiting on a window that hangs.
      if (SendMessageTimeout(hwnd, 0x11, IntPtr.Zero, new IntPtr(0x80000000L), 0x2, 5000, out answer) == IntPtr.Zero) continue;
      if (ClassOf(hwnd) != "Chrome_WidgetWin_1") continue;
      asked++;
      if (answer == IntPtr.Zero) held++;
    }
    foreach (IntPtr hwnd in windows) {
      IntPtr ignored;
      // WM_ENDSESSION with FALSE: the session isn't ending.
      SendMessageTimeout(hwnd, 0x16, IntPtr.Zero, new IntPtr(0x80000000L), 0x2, 5000, out ignored);
    }
    return new int[] { asked, held };
  }
  // The visible top-level windows of the process, and of those the ones no other window owns:
  // what a person sees of it, and its main windows.
  public static IntPtr[] Shown(int pid, bool mainOnly) {
    List<IntPtr> shown = new List<IntPtr>();
    foreach (IntPtr hwnd in TopLevel(pid))
      if (IsWindowVisible(hwnd) && (!mainOnly || GetWindow(hwnd, 4) == IntPtr.Zero)) shown.Add(hwnd);
    return shown.ToArray();
  }
  // A person's close, from its caption or Alt+F4: WM_CLOSE to each main window. Gives how many.
  public static int Close(int pid) {
    int closed = 0;
    foreach (IntPtr hwnd in Shown(pid, true))
      if (PostMessage(hwnd, 0x10, IntPtr.Zero, IntPtr.Zero)) closed++;
    return closed;
  }
  public static int[] RectOf(IntPtr hwnd) {
    int[] rect = new int[4];
    GetWindowRect(hwnd, rect);
    return rect;
  }
  // What Windows answers about the icon of one of Electron's host windows, whose icons are numbered
  // from 2: its result, then left, top, right, bottom. S_OK (0) for one it shows, S_FALSE (1) for one
  // behind the hidden icons, or, where no icon has either, the first one's failure.
  static int[] IconOf(IntPtr hwnd) {
    int[] first = null;
    for (uint id = 2; id < 10; id++) {
      IconId icon = new IconId();
      icon.cbSize = (uint)Marshal.SizeOf(typeof(IconId));
      icon.hWnd = hwnd;
      icon.uID = id;
      icon.guidItem = Guid.Empty;
      int[] rect = new int[4];
      int result = Shell_NotifyIconGetRect(ref icon, rect);
      int[] said = new int[] { result, rect[0], rect[1], rect[2], rect[3] };
      if (result >= 0) return said;
      if (first == null) first = said;
    }
    return first;
  }
  // That answer for the process's own icon; null where it has no host window for one.
  public static int[] Icon(int pid) {
    foreach (IntPtr hwnd in TopLevel(pid))
      if (ClassOf(hwnd) == "Electron_NotifyIconHostWindow") return IconOf(hwnd);
    return null;
  }
  // Whether another process's icon is the one at x, y: another Clawtrate's looks the same.
  public static bool AnothersIconAt(int pid, int x, int y) {
    bool found = false;
    EnumWindows(delegate (IntPtr hwnd, IntPtr data) {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if (owner == (uint)pid || ClassOf(hwnd) != "Electron_NotifyIconHostWindow") return true;
      int[] at = IconOf(hwnd);
      if (at[0] == 0 && x >= at[1] && x < at[3] && y >= at[2] && y < at[4]) found = true;
      return !found;
    }, IntPtr.Zero);
    return found;
  }
  // A press of the mouse at x, y on the screen, as a person's: the button down and let go there,
  // through SendInput (link-held-key.spec.ts sends a person's click the same way).
  public static void Press(int x, int y, bool right) {
    if (!SetCursorPos(x, y)) throw new System.ComponentModel.Win32Exception();
    System.Threading.Thread.Sleep(150);
    INPUT[] two = new INPUT[2];
    two[0].type = 0;
    two[0].u.mi.dwFlags = right ? 0x0008 : 0x0002;
    two[1].type = 0;
    two[1].u.mi.dwFlags = right ? 0x0010 : 0x0004;
    if (SendInput(2, two, Marshal.SizeOf(typeof(INPUT))) != 2) throw new System.ComponentModel.Win32Exception();
  }
}
}
`;

/** The compiled helper (`DESK_SOURCE`), once a run's setup has made it. */
const DESK_DLL = "CLAWTRATE_WINDOWS_DESK";

/**
 * Compiles the desktop helper into `dir` and names it for this process and the run's workers,
 * which take its environment. Before anything is timed: a compile can take tens of seconds.
 */
export function prepareWindowsDesk(dir: string): void {
  const dll = join(dir, "clawtrate-check-desk.dll");
  powershell(
    `$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition $env:CLAWTRATE_DESK_SOURCE -OutputAssembly '${dll.replaceAll("'", "''")}' -OutputType Library`,
    { CLAWTRATE_DESK_SOURCE: DESK_SOURCE },
    180_000,
  );
  process.env[DESK_DLL] = dll;
}

/** The PowerShell that loads the helper: the run's, or compiled here where there is none. */
function desk(script: string): [string, NodeJS.ProcessEnv] {
  const dll = process.env[DESK_DLL];
  const load =
    dll && existsSync(dll)
      ? `Add-Type -Path $env:${DESK_DLL}`
      : "Add-Type -TypeDefinition $env:CLAWTRATE_DESK_SOURCE";
  return [
    `$ErrorActionPreference = 'Stop'\n${load}\n${script}`,
    { CLAWTRATE_DESK_SOURCE: DESK_SOURCE },
  ];
}

/**
 * Turns "Keep running when the window closes" off in the app's data folder before its start, as a
 * person who turned it off in Settings left it: closing its window then quits it, its engine stopped
 * first (#5498). For every check that has to end its app and isn't about what a close does.
 */
export function quitsWhenClosed(data: string): void {
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "window-close.json"), JSON.stringify({ keepRunning: false }));
}

/**
 * Asks a process to close its windows; never forces it. The app quits at that only where its data
 * folder says so (`quitsWhenClosed`). Returns taskkill's complaint if the request could not be sent.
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

/** Closes the process's main windows as a person does, with WM_CLOSE. Gives how many. */
export function closeAsPerson(pid: number): number {
  const [script, env] = desk(`[ClawtrateCheck.Desk]::Close(${Number(pid)})`);
  return Number(powershell(script, env, 60_000).trim());
}

/** How many main windows of the process are visible. */
export function windowsShown(pid: number): number {
  const [script, env] = desk(`[ClawtrateCheck.Desk]::Shown(${Number(pid)}, $true).Count`);
  return Number(powershell(script, env, 60_000).trim());
}

/** A sign-out that Windows asks the process about and the person cancels: how many windows of the app's answered, and how many said no. */
export function cancelledSignOut(pid: number): { asked: number; held: number } {
  const [script, env] = desk(`[ClawtrateCheck.Desk]::CancelledSignOut(${Number(pid)}) -join ' '`);
  const [asked, held] = powershell(script, env, 60_000).trim().split(" ").map(Number);
  return { asked: asked!, held: held! };
}

/** What `exitFromTray` saw: where Windows put the icon, the menu's items and its picture. */
export type TrayMenu = {
  /** What Windows answered about the icon at first, and once the hidden icons were shown. */
  icon: string;
  shownIcon: string | null;
  /** The name of what was pressed to show the hidden icons; null when nothing had to be. */
  chevron: string | null;
  items: string[];
  /** Whether Exit was there and pressed. */
  pressed: boolean;
  /** The open menu alone, as a PNG. */
  png: Buffer;
};

/**
 * Right-presses the process's own icon in the notification area, as a person does, reads the menu it
 * opens, takes its picture and presses Exit there, all in one script: a menu left open for a second
 * one could close meanwhile. The icon is pressed where Windows says it is, and only where no other
 * process's icon is, since another Clawtrate's looks the same. One that Windows keeps behind "Show
 * hidden icons" is pressed once that is open.
 */
export function exitFromTray(pid: number): TrayMenu {
  const [script, env] = desk(trayMenuScript(pid));
  try {
    return trayMenuFrom(powershell(script, env, 120_000));
  } catch (error) {
    // How far it came, for the failure's report: never the picture.
    const said = String((error as { stdout?: unknown }).stdout ?? "")
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith("png "));
    throw new Error(`the icon's menu could not be used, after: ${said.join("; ") || "nothing"}`, {
      cause: error,
    });
  }
}

/** `exitFromTray`'s PowerShell, after the helper is loaded. */
export function trayMenuScript(pid: number): string {
  return `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing
[void][ClawtrateCheck.Desk]::SetProcessDPIAware()
$ae = [Windows.Automation.AutomationElement]
$id = ${Number(pid)}
# Windows' result and the place it gave: S_OK for an icon it shows, S_FALSE for one behind the hidden
# icons, an error for one it doesn't have.
function Say($at) {
  if ($null -eq $at) { return 'no host window' }
  $code = switch ($at[0]) { 0 { 'S_OK' } 1 { 'S_FALSE' } default { '0x{0:X8}' -f $at[0] } }
  $code + ' ' + ($at[1..4] -join ',')
}
# Whether Windows shows the icon there: Clawtrate's is under its middle, and it is no other process's.
function OnIcon($at) {
  if ($null -eq $at -or $at[0] -ne 0 -or $at[3] -le $at[1] -or $at[4] -le $at[2]) { return $false }
  $x = [int](($at[1] + $at[3]) / 2); $y = [int](($at[2] + $at[4]) / 2)
  if ([ClawtrateCheck.Desk]::AnothersIconAt($id, $x, $y)) { return $false }
  try {
    # The icon's picture can be a nameless part of what has its name.
    $part = $ae::FromPoint((New-Object Windows.Point $x, $y))
    for ($up = 0; $up -lt 4 -and $null -ne $part; $up++) {
      if ($part.Current.Name -like 'Clawtrate*') { return $true }
      $part = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($part)
    }
  } catch {}
  return $false
}
$at = [ClawtrateCheck.Desk]::Icon($id)
'icon ' + (Say $at)
if (-not (OnIcon $at)) {
  $ignore = [Windows.Automation.PropertyConditionFlags]::IgnoreCase
  $bars = @($ae::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ClassName -eq 'Shell_TrayWnd' })
  # By its names first: other items of Windows 11's taskbar can have its automation ID too.
  $button = $null
  foreach ($way in @($ae::NameProperty, 'Show Hidden Icons'), @($ae::NameProperty, 'Notification Chevron'), @($ae::AutomationIdProperty, 'SystemTrayIcon')) {
    foreach ($bar in $bars) {
      if (-not $button) { $button = $bar.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($way[0], $way[1], $ignore))) }
    }
  }
  if (-not $button) { throw 'the icon is not on the taskbar, and it has no Show hidden icons' }
  'chevron ' + $button.Current.Name
  $box = $button.Current.BoundingRectangle
  [ClawtrateCheck.Desk]::Press([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2), $false)
  for ($i = 0; $i -lt 20 -and -not (OnIcon $at); $i++) {
    Start-Sleep -Milliseconds 250
    $at = [ClawtrateCheck.Desk]::Icon($id)
  }
  'shown ' + (Say $at)
  if (-not (OnIcon $at)) { throw 'the icon is not where Windows says it is' }
}
$before = @([ClawtrateCheck.Desk]::Shown($id, $false))
[ClawtrateCheck.Desk]::Press([int](($at[1] + $at[3]) / 2), [int](($at[2] + $at[4]) / 2), $true)
$menu = $null
for ($i = 0; $i -lt 40 -and $null -eq $menu; $i++) {
  Start-Sleep -Milliseconds 250
  $menu = @([ClawtrateCheck.Desk]::Shown($id, $false)) | Where-Object { $before -notcontains $_ } | Select-Object -First 1
}
if ($null -eq $menu) { throw 'no menu opened' }
# The menu tells its items only once it has been asked for them, so it is asked again while it has none.
$items = @()
for ($i = 0; $i -lt 20 -and $items.Count -eq 0; $i++) {
  Start-Sleep -Milliseconds 500
  $items = @($ae::FromHandle($menu).FindAll([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [Windows.Automation.ControlType]::MenuItem))))
}
'items ' + (($items | ForEach-Object { $_.Current.Name }) -join '|')
$exit = $items | Where-Object { $_.Current.Name -eq 'Exit' } | Select-Object -First 1
if ($exit) { $box = $exit.Current.BoundingRectangle }
$r = [ClawtrateCheck.Desk]::RectOf($menu)
$picture = New-Object Drawing.Bitmap ($r[2] - $r[0]), ($r[3] - $r[1])
$drawing = [Drawing.Graphics]::FromImage($picture)
$drawing.CopyFromScreen($r[0], $r[1], 0, 0, $picture.Size)
$bytes = New-Object IO.MemoryStream
$picture.Save($bytes, [Drawing.Imaging.ImageFormat]::Png)
'png ' + [Convert]::ToBase64String($bytes.ToArray())
if ($exit) {
  if (@([ClawtrateCheck.Desk]::Shown($id, $false)) -notcontains $menu) { throw 'the menu closed before Exit was pressed' }
  [ClawtrateCheck.Desk]::Press([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2), $false)
  'pressed Exit'
}`;
}

/** What `exitFromTray`'s script printed, line by line. */
export function trayMenuFrom(out: string): TrayMenu {
  const said = new Map(
    out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)]),
  );
  return {
    icon: said.get("icon") ?? "nothing",
    shownIcon: said.get("shown") ?? null,
    chevron: said.get("chevron") ?? null,
    items: said.get("items")?.split("|") ?? [],
    pressed: said.get("pressed") === "Exit",
    png: Buffer.from(said.get("png") ?? "", "base64"),
  };
}

/**
 * A picture in the log, for a person to take from it: base64 in lines of 76, between a line that
 * begins it and one that ends it, both naming it.
 */
export function pictureLines(name: string, png: Buffer): string[] {
  const text = png.toString("base64");
  const lines = [];
  for (let at = 0; at < text.length; at += 76) lines.push(text.slice(at, at + 76));
  return [`----- BEGIN ${name} (PNG, base64) -----`, ...lines, `----- END ${name} -----`];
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
