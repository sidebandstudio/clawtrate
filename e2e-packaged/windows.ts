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
[StructLayout(LayoutKind.Sequential)]
public struct SPOT { public int x; public int y; }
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
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string kind, string name);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(SPOT spot);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint which);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int which, out int value, int size);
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
  public static string ClassOf(IntPtr hwnd) {
    StringBuilder name = new StringBuilder(256);
    GetClassName(hwnd, name, name.Capacity);
    return name.ToString();
  }
  public static int Owner(IntPtr hwnd) {
    uint owner;
    GetWindowThreadProcessId(hwnd, out owner);
    return (int)owner;
  }
  public static IntPtr Taskbar() { return FindWindow("Shell_TrayWnd", null); }
  // The top-level window a press at x, y would reach.
  public static IntPtr RootAt(int x, int y) {
    SPOT spot = new SPOT();
    spot.x = x;
    spot.y = y;
    return GetAncestor(WindowFromPoint(spot), 2);
  }
  // The top-level windows on the screen, every process's: visible, and not kept off it by Windows
  // (cloaked), as a flyout that is closed can be.
  public static IntPtr[] OnScreen() {
    List<IntPtr> found = new List<IntPtr>();
    EnumWindows(delegate (IntPtr hwnd, IntPtr data) {
      int cloaked;
      if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) != 0) cloaked = 0;
      if (IsWindowVisible(hwnd) && cloaked == 0) found.Add(hwnd);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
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
  // The pointer over x, y, with nothing pressed.
  public static void Point(int x, int y) {
    if (!SetCursorPos(x, y)) throw new System.ComponentModel.Win32Exception();
  }
  // A press of the mouse at x, y on the screen, as a person's: the button down and let go there,
  // through SendInput (link-held-key.spec.ts sends a person's click the same way).
  public static void Press(int x, int y, bool right) {
    Point(x, y);
    System.Threading.Thread.Sleep(150);
    INPUT[] two = new INPUT[2];
    two[0].type = 0;
    two[0].u.mi.dwFlags = right ? 0x0008 : 0x0002;
    two[1].type = 0;
    two[1].u.mi.dwFlags = right ? 0x0010 : 0x0004;
    if (SendInput(2, two, Marshal.SizeOf(typeof(INPUT))) != 2) throw new System.ComponentModel.Win32Exception();
  }
  // Escape, which closes a menu that is another app's.
  public static void Escape() {
    INPUT[] two = new INPUT[2];
    two[0].type = 1;
    two[0].u.ki.wVk = 0x1B;
    two[1].type = 1;
    two[1].u.ki.wVk = 0x1B;
    two[1].u.ki.dwFlags = 0x0002;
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

/** What `exitFromTray` saw. */
export type TrayMenu = {
  /** Every line of the script but the picture: where the icon was, what was pressed and what opened. */
  said: string[];
  items: string[];
  /** Whether Exit was there and pressed. */
  pressed: boolean;
  /** The open menu alone, as a PNG; where the icon is, when the script failed. */
  png: Buffer;
};

/**
 * Right-presses the process's own icon in the notification area, as a person does, reads the menu it
 * opens, takes its picture and presses Exit there, all in one script: a menu left open for a second
 * one could close meanwhile. The icon is pressed where Windows says it is, behind "Show hidden icons"
 * too. Where Windows gives no place on the screen for it, each icon named Clawtrate there is pressed
 * in turn: another Clawtrate's looks the same, so only a menu of the process itself is read and
 * pressed. Every press is on the taskbar, on what the hidden icons are shown in, or on that menu.
 *
 * On GitHub it says the names of everything there, and a failure has a picture of that corner of the
 * screen. On a person's own computer those can be private, so there it says only Clawtrate's own
 * names and how many others there are, and its one picture is of the app's own menu.
 */
export function exitFromTray(pid: number): TrayMenu {
  const [script, env] = desk(trayMenuScript(pid));
  try {
    return trayMenuFrom(powershell(script, env, 150_000));
  } catch (error) {
    const { stdout, status, signal } = error as Record<string, unknown>;
    const { said, png } = trayMenuFrom(String(stdout ?? ""));
    if (png.length > 0) console.log(pictureLines("#5498 where the icon is", png).join("\n"));
    throw new Error(
      `the icon's menu could not be used:\n${said.join("\n") || "nothing was said"}\nPowerShell ended with ${signal ?? status}`,
      { cause: error },
    );
  }
}

/** `exitFromTray`'s PowerShell, after the helper is loaded. */
export function trayMenuScript(pid: number): string {
  return `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing
$ae = [Windows.Automation.AutomationElement]
$desk = [ClawtrateCheck.Desk]
$under = [Windows.Automation.TreeScope]::Descendants
[void]$desk::SetProcessDPIAware()
$id = ${Number(pid)}
function Note($line) { [Console]::Out.WriteLine($line) }
# Other apps' names and the corner of the screen are for GitHub's log alone.
$github = $env:GITHUB_ACTIONS -ceq 'true'
# A picture of a part of the screen, for the log.
function Picture($r) {
  $picture = New-Object Drawing.Bitmap ($r[2] - $r[0]), ($r[3] - $r[1])
  $drawing = [Drawing.Graphics]::FromImage($picture)
  $drawing.CopyFromScreen($r[0], $r[1], 0, 0, $picture.Size)
  $bytes = New-Object IO.MemoryStream
  $picture.Save($bytes, [Drawing.Imaging.ImageFormat]::Png)
  Note "png $([Convert]::ToBase64String($bytes.ToArray()))"
}
$bar = [IntPtr]::Zero
trap {
  Note "failed $($_.Exception.Message)"
  # The corner with the hidden icons and what opens over them, as a person would see it.
  if ($github) { try { $r = $desk::RectOf($bar); Picture @([Math]::Max($r[0], $r[2] - 480), ($r[3] - 300), $r[2], $r[3]) } catch { Note "no picture: $($_.Exception.Message)" } }
  break
}
$bar = $desk::Taskbar()
if ($bar -eq [IntPtr]::Zero) { throw 'there is no taskbar' }
$shell = $desk::Owner($bar)
Note "app $id, taskbar $shell"
# A window's process, kind and place. Off GitHub another app's is only that, with its process ID.
function Whose($window) {
  if ($window -eq [IntPtr]::Zero) { return 'no window' }
  $owner = $desk::Owner($window)
  $name = (Get-Process -Id $owner -ErrorAction SilentlyContinue).ProcessName
  $what = if ($github -or $owner -eq $id -or $owner -eq $shell -or $name -eq 'Clawtrate') { "$name $owner $($desk::ClassOf($window))" } else { "another app $owner" }
  "$what at $($desk::RectOf($window) -join ',')"
}
# An element's name; empty for one that went meanwhile.
function NameOf($part) { try { $part.Current.Name } catch { '' } }
# A name with what isn't a letter around it dropped: Windows Server 2025 names the hidden icon
# " Clawtrate", with a character in front that needn't be a space.
function Plain($name) { $name -replace '^\\P{L}+|\\P{L}+$', '' }
function IsClawtrate($part) { (Plain (NameOf $part)) -like 'Clawtrate*' }
# A name for the log, where a first character that isn't a letter, and any the log can't show, is its code.
function Coded($name) { [regex]::Replace($name, '^\\P{L}|[^\\x20-\\x7E]', { param($found) '<U+{0:X4}>' -f [int][char]$found.Value }) }
# Names for the log. An icon's or a taskbar button's can hold an account or a window's title, so off
# GitHub only those that are Clawtrate and no more are said, and the others counted.
function Told($names) {
  $names = @($names | Where-Object { $_ })
  $said = @($names | Where-Object { $github -or (Plain $_) -eq 'Clawtrate' })
  $rest = @(if ($said.Count -lt $names.Count) { "$($names.Count - $said.Count) more" })
  (@($said | Select-Object -First 30 | ForEach-Object { Coded $_ }) + $rest) -join '|'
}
# Windows' result and the place it gave: S_OK for an icon it shows, S_FALSE for one behind the hidden
# icons, an error for one it doesn't have.
function Say($at) {
  if ($null -eq $at) { return 'no host window' }
  $code = switch ($at[0]) { 0 { 'S_OK' } 1 { 'S_FALSE' } default { '0x{0:X8}' -f $at[0] } }
  $code + ' ' + ($at[1..4] -join ',')
}
# What Windows shows the hidden icons in: a window of the taskbar's process, by its known kinds, else
# one that opened with the press on Show hidden icons.
$kinds = 'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow'
$before = @($desk::OnScreen())
function Flyout {
  $all = @($desk::OnScreen() | Where-Object { $desk::Owner($_) -eq $shell })
  $known = @($all | Where-Object { $kinds -contains $desk::ClassOf($_) })
  $new = @($all | Where-Object { $before -notcontains $_ -and $desk::ClassOf($_) -notmatch 'tooltip|#32768|WindowedPopup' })
  $known + $new | Select-Object -First 1
}
# Whether a press at x, y reaches the taskbar or the hidden icons, and no other window.
function InTray($x, $y) {
  $root = $desk::RootAt($x, $y)
  if ($root -eq $bar) { return $true }
  $flyout = Flyout
  $null -ne $flyout -and $root -eq $flyout
}
# Whether Windows shows the icon there: Clawtrate's is under its middle, and it is no other process's.
function OnIcon($at) {
  if ($null -eq $at -or $at[0] -ne 0 -or $at[3] -le $at[1] -or $at[4] -le $at[2]) { return $false }
  $x = [int](($at[1] + $at[3]) / 2); $y = [int](($at[2] + $at[4]) / 2)
  if (-not (InTray $x $y) -or $desk::AnothersIconAt($id, $x, $y)) { return $false }
  try {
    # The icon's picture can be a nameless part of what has its name.
    $part = $ae::FromPoint((New-Object Windows.Point $x, $y))
    for ($up = 0; $up -lt 4 -and $null -ne $part; $up++) {
      if (IsClawtrate $part) { return $true }
      $part = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($part)
    }
  } catch {}
  return $false
}
$at = $null
function Place {
  $script:at = $desk::Icon($id)
  if (OnIcon $script:at) { Say $script:at } else { '' }
}
# The middles of the hidden icons named Clawtrate, each once though its parts have its name too, and
# last the ones Windows says are another process's.
function Named {
  $flyout = Flyout
  if ($null -eq $flyout) { return '' }
  $boxes = @()
  foreach ($part in $ae::FromHandle($flyout).FindAll($under, [Windows.Automation.Condition]::TrueCondition)) {
    if (-not (IsClawtrate $part)) { continue }
    $box = $part.Current.BoundingRectangle
    if ($box.Width -le 0 -or $box.Height -le 0) { continue }
    $x = [int]($box.X + $box.Width / 2); $y = [int]($box.Y + $box.Height / 2)
    if (-not ($boxes | Where-Object { $x -ge $_[0] -and $x -lt $_[2] -and $y -ge $_[1] -and $y -lt $_[3] })) {
      $boxes += , @($box.X, $box.Y, ($box.X + $box.Width), ($box.Y + $box.Height), "$x,$y")
    }
  }
  $spots = @($boxes | ForEach-Object { $_[4] })
  $others = @($spots | Where-Object { $x, $y = [int[]]($_ -split ','); $desk::AnothersIconAt($id, $x, $y) })
  (@($spots | Where-Object { $others -notcontains $_ }) + $others) -join ' '
}
# What a read gives twice in a row, so nothing still sliding is pressed; empty when it never does.
function Settled($read, $tries) {
  $last = ''
  for ($i = 0; $i -lt $tries; $i++) {
    $now = & $read
    if ($now -and $now -eq $last) { return $now }
    $last = $now
    Start-Sleep -Milliseconds 250
  }
  ''
}
# The names in a window: all in the app's own, else as Told says them.
function Names($window) {
  $names = @($ae::FromHandle($window).FindAll($under, [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { NameOf $_ } | Where-Object { $_ })
  if ($desk::Owner($window) -eq $id) { @($names | Select-Object -First 30 | ForEach-Object { Coded $_ }) -join '|' } else { Told $names }
}
# What is under the middle of the place Windows gave: its window, then the names there, inside out.
function Under($at) {
  $x = [int](($at[1] + $at[3]) / 2); $y = [int](($at[2] + $at[4]) / 2)
  $names = @()
  try {
    $part = $ae::FromPoint((New-Object Windows.Point $x, $y))
    for ($up = 0; $up -lt 4 -and $null -ne $part; $up++) { $names += NameOf $part; $part = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($part) }
  } catch {}
  "under it $(Whose ($desk::RootAt($x, $y))), named $(Told $names)"
}
# Ends the script, with what is on the taskbar and which windows of its process are on the screen.
function Lost($why) {
  Note "taskbar holds $(Names $bar)"
  foreach ($window in $desk::OnScreen()) { if ($desk::Owner($window) -eq $shell) { Note "on the screen $(Whose $window)" } }
  throw $why
}
function ShowHidden {
  if ($null -ne (Flyout)) { return }
  $button = $null; $by = $null
  # By its names first: other items of Windows 11's taskbar can have its automation ID too.
  foreach ($way in @($ae::NameProperty, 'Show Hidden Icons'), @($ae::NameProperty, 'Notification Chevron'), @($ae::AutomationIdProperty, 'SystemTrayIcon')) {
    if (-not $button) { $by = $way[1]; $button = $ae::FromHandle($bar).FindFirst($under, (New-Object Windows.Automation.PropertyCondition($way[0], $way[1], [Windows.Automation.PropertyConditionFlags]::IgnoreCase))) }
  }
  if (-not $button) { Lost 'the taskbar has no Show hidden icons' }
  $box = $button.Current.BoundingRectangle
  $x = [int]($box.X + $box.Width / 2); $y = [int]($box.Y + $box.Height / 2)
  Note "chevron $by at $x,$y"
  if (-not (InTray $x $y)) { throw "over Show hidden icons is $(Whose ($desk::RootAt($x, $y)))" }
  $script:before = @($desk::OnScreen())
  # Twice at most: a menu still open can take the first press, only to close.
  for ($press = 0; $press -lt 2 -and $null -eq (Flyout) -and (InTray $x $y); $press++) {
    $desk::Press($x, $y, $false)
    for ($i = 0; $i -lt 16 -and $null -eq (Flyout); $i++) { Start-Sleep -Milliseconds 250 }
  }
  $flyout = Flyout
  if ($null -eq $flyout) { Lost 'the hidden icons did not open' }
  Note "flyout $(Whose $flyout), holds $(Names $flyout)"
}
# A window's menu items that have a place on the screen.
function Items($window) {
  try {
    foreach ($part in $ae::FromHandle($window).FindAll($under, (New-Object Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [Windows.Automation.ControlType]::MenuItem)))) {
      if ($part.Current.BoundingRectangle.Width -gt 0) { $part }
    }
  } catch {}
}
# Right-presses at x, y and gives the menu it opened, only when that is the app's own. The app can
# have more than one window there, as a menu's shadow is one, and Electron opens its menu anew when
# Windows tells it of the press twice. So the menu is the one with items, once it is there two reads
# in a row.
function MenuFrom($x, $y) {
  Note "right-press at $x,$y"
  $was = @($desk::OnScreen())
  $desk::Press($x, $y, $true)
  $new = @(); $own = @(); $last = $null
  for ($i = 0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 250
    $new = @($desk::OnScreen() | Where-Object { $was -notcontains $_ })
    $own = @($new | Where-Object { $desk::Owner($_) -eq $id })
    $now = $own | Where-Object { @(Items $_).Count -gt 0 } | Select-Object -First 1
    if ($null -ne $now -and $now -eq $last) { Note "opened $(Whose $now), holds $(Names $now)"; return $now }
    $last = $now
  }
  if ($new.Count -eq 0) { Note 'opened nothing' }
  foreach ($window in $new) {
    if ($own -contains $window) { Note "opened $(Whose $window), with no menu items, holds $(Names $window)" } else { Note "opened another's $(Whose $window)" }
  }
}
$menu = $null
$placed = Settled \${function:Place} 4
Note "icon $(Say $at)"
if ($null -eq $at) { throw 'the app has no icon' }
if (-not $placed) {
  ShowHidden
  $placed = Settled \${function:Place} 20
  Note "shown $(Say $at), $(Under $at)"
}
if ($placed) { $menu = MenuFrom ([int](($at[1] + $at[3]) / 2)) ([int](($at[2] + $at[4]) / 2)) }
for ($n = 0; $n -lt 4 -and $null -eq $menu; $n++) {
  # Its place didn't lead to its menu: each hidden icon of the name in turn. The menu another one
  # opened is closed with Escape, never pressed, and that can close the hidden icons too.
  if ($n -gt 0 -or $placed) { $desk::Escape(); Start-Sleep -Milliseconds 500 }
  ShowHidden
  $spots = @((Settled \${function:Named} 12) -split ' ' | Where-Object { $_ })
  Note "named Clawtrate $($spots.Count): $($spots -join ' ')"
  if ($n -ge $spots.Count) { break }
  $x, $y = [int[]]($spots[$n] -split ',')
  if (InTray $x $y) { $menu = MenuFrom $x $y } else { Note "over $x,$y is $(Whose ($desk::RootAt($x, $y)))" }
}
if ($null -eq $menu) { throw 'no menu of the app itself opened' }
$items = @(Items $menu)
Note "items $(($items | ForEach-Object { Plain (NameOf $_) }) -join '|')"
# Ends the script when another window lies over Exit: then it is neither in the picture nor pressed.
function ExitShows {
  $root = $desk::RootAt($x, $y)
  if ($root -ne $menu) { throw "over Exit at $x,$y is $(Whose $root)" }
}
$exit = $items | Where-Object { (Plain (NameOf $_)) -eq 'Exit' } | Select-Object -First 1
if ($exit) {
  $box = $exit.Current.BoundingRectangle
  $x = [int]($box.X + $box.Width / 2); $y = [int]($box.Y + $box.Height / 2)
  Note "exit at $x,$y"
  # The icon's own tooltip can lie over the menu, and goes once the pointer has left the icon.
  $desk::Point($x, $y)
  for ($i = 0; $i -lt 16 -and $desk::RootAt($x, $y) -ne $menu; $i++) { Start-Sleep -Milliseconds 250 }
  ExitShows
}
Picture ($desk::RectOf($menu))
if ($exit) {
  ExitShows
  $desk::Press($x, $y, $false)
  Note 'pressed Exit'
}`;
}

/** What `exitFromTray`'s script printed, line by line. */
export function trayMenuFrom(out: string): TrayMenu {
  const lines = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const after = (word: string) =>
    lines.findLast((line) => line.startsWith(`${word} `))?.slice(word.length + 1);
  return {
    said: lines.filter((line) => !line.startsWith("png ")),
    items: after("items")?.split("|") ?? [],
    pressed: after("pressed") === "Exit",
    png: Buffer.from(after("png") ?? "", "base64"),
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
