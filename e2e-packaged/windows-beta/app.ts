// The installed Windows app, as the Windows beta workflows drive it on a disposable GitHub-hosted
// runner: installed by its own installer, started with a data folder of the run's own and a
// debugging port, and asked over the Chrome DevTools protocol, the one way in a release build
// leaves open. A start with a debugging port is automated, so its engine runs the scripted agent
// (apps/desktop/src/engine/mode.ts): no agent program runs. Run only on a disposable runner.

import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { withinLimit } from "../real-update/verdict.ts";
import { list } from "./first-window.ts";

const run = promisify(execFile);
const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** A drive path such as `D:\a\_temp`: not relative, not a share or a device path, and normal. */
export const drivePath = (path: string): boolean =>
  /^[A-Za-z]:\\/.test(path) && win32.normalize(path) === path;

const inside = (child: string, parent: string) => {
  const path = win32.relative(parent, child);
  return path !== "" && !path.startsWith("..") && !win32.isAbsolute(path);
};

/**
 * Why this computer is not a disposable GitHub-hosted Windows runner a trial may change, in fixed
 * words, or null when it is. `paths`, the folders the trial reads and writes, must be drive paths
 * inside the runner's temporary folder.
 */
export function runnerRefusal(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  paths: readonly string[],
): string | null {
  if (platform !== "win32") return "not Windows";
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  if (env.RUNNER_OS !== "Windows") return "not a Windows runner";
  const temp = env.RUNNER_TEMP ?? "";
  if (!drivePath(temp)) return "the runner's temporary folder is not a drive path";
  if (!paths.every((path) => drivePath(path) && inside(path, temp)))
    return "its folders are not drive paths inside the runner's temporary folder";
  return null;
}

/** Whether anything is at `path`: a file, a folder, or a link or junction, even one to nothing. */
export function present(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    // Unreadable, or under a file: something is in the way.
    return true;
  }
}

/** The names of `places` that something already holds, or that are not drive paths. */
export function leftovers(places: Record<string, string>, isPresent = present): string[] {
  return Object.entries(places)
    .filter(([, path]) => !drivePath(path) || isPresent(path))
    .map(([name]) => name);
}

/**
 * The start of the name of the private data folder an automated start that names none makes in its
 * temporary folder, and on Windows leaves there (apps/desktop/src/setup/startup.ts).
 */
export const PRIVATE_FOLDER = "clawtrate-refused-";

/**
 * How many private data folders are in `temps`, each temporary folder a start of the app could
 * use: its own start's and the account's. A folder that can't be read fails the count.
 */
export function privateFolders(temps: readonly string[]): number {
  return [...new Set(temps)].reduce(
    (count, temp) =>
      count + readdirSync(temp).filter((each) => each.startsWith(PRIVATE_FOLDER)).length,
    0,
  );
}

/** Clawtrate's uninstall entries for this user and the machine, and its running processes. */
export function priorInstall(): { registered: number; running: number } {
  const said = powershell(`
$ErrorActionPreference = 'Stop'
$keys = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
$entries = @($keys | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Get-ChildItem -LiteralPath $_ } |
  ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath } | Where-Object { $_.DisplayName -like 'Clawtrate*' })
$running = @(Get-Process -Name Clawtrate -ErrorAction SilentlyContinue)
"$($entries.Count) $($running.Count)"`);
  const [registered, running] = said.split(" ").map(Number);
  if (!Number.isInteger(registered) || !Number.isInteger(running))
    throw new Error("the uninstall entries and processes could not be counted");
  return { registered: registered!, running: running! };
}

/** A main process of the installed app. */
export interface Main {
  pid: number;
  /** When it started, in ticks, as Windows gives it: with `pid`, it names this process alone. */
  started: string;
  commandLine: string;
}

/** Whether `main` can be named for certain: a process ID and a start time. */
export const identified = (main: Main): boolean => main.pid > 0 && /^\d+$/.test(main.started);

/** Whether `a` and `b` are one process: the same ID and start time. */
export const same = (a: Main, b: Main): boolean =>
  identified(a) && a.pid === b.pid && a.started === b.started;

/** The PowerShell that lists the main processes of `exe`: not Electron's helpers, which carry `--type=`. */
export function mainsScript(exe: string): string {
  return `
$ErrorActionPreference = 'Stop'
ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Where-Object {
  $_.ExecutablePath -eq ${quoted(exe)} -and $_.CommandLine -notmatch '--type='
} | ForEach-Object {
  # A process can end between the list and this read: its start time is then unknown.
  $started = ''
  try { $started = [string](Get-Process -Id $_.ProcessId).StartTime.ToUniversalTime().Ticks } catch {}
  [pscustomobject]@{ pid = [int]$_.ProcessId; started = $started; commandLine = [string]$_.CommandLine }
})`;
}

/** `mainsScript`'s output. */
export function parseMains(text: string): Main[] {
  if (!text) return [];
  return list(JSON.parse(text)).flatMap((each) => {
    const { pid, started, commandLine } = (each ?? {}) as Record<string, unknown>;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return [];
    return [
      {
        pid,
        started: typeof started === "string" ? started : "",
        commandLine: typeof commandLine === "string" ? commandLine : "",
      },
    ];
  });
}

/** How a start the trial made ended. */
export interface Ended {
  /** Its process ID, when Windows gave one. */
  pid: number | undefined;
  code: number | null;
  signal: string | null;
  /** Whether it could not start at all. */
  failed: boolean;
}

/** Waits up to `ms` for `child` to end: how it ended, or null while it still runs. */
export function ending(child: ChildProcess, ms: number): Promise<Ended | null> {
  return new Promise((resolve) => {
    const done = (ended: Ended | null) => {
      clearTimeout(timer);
      child.off("exit", exit);
      child.off("error", error);
      resolve(ended);
    };
    const exit = (code: number | null, signal: NodeJS.Signals | null) =>
      done({ pid: child.pid, code, signal, failed: false });
    const error = () => done({ pid: child.pid, code: null, signal: null, failed: true });
    const timer = setTimeout(() => done(null), ms);
    child.once("exit", exit);
    child.once("error", error);
    if (child.exitCode !== null || child.signalCode !== null)
      exit(child.exitCode, child.signalCode);
  });
}

/**
 * Whether a second open handed over to window `first`: it started with a process ID of its own,
 * ended by itself with exit code 0, and left `first` the app's one main process.
 */
export function handedOver(ended: Ended | null, mains: readonly Main[], first: Main): boolean {
  return (
    ended !== null &&
    !ended.failed &&
    Number.isInteger(ended.pid) &&
    ended.pid! > 0 &&
    ended.pid !== first.pid &&
    ended.code === 0 &&
    ended.signal === null &&
    mains.length === 1 &&
    same(mains[0]!, first)
  );
}

/**
 * What the trial asks of a process's windows, in C# 5 for Windows PowerShell's Add-Type: a
 * person's close, WM_CLOSE to its main windows alone, as its caption's close and Alt+F4 send it;
 * the end of the session at a sign-out, asked about and then told to every top-level window, at which
 * Electron ends the process; and whether Electron's host window of an icon in the notification area is there, which a build that
 * puts its window away on a close keeps while it runs (#5498).
 */
const TRIAL_DESK = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace ClawtrateTrial {
public static class Desk {
  delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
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
  public static int Close(int pid) {
    int closed = 0;
    foreach (IntPtr hwnd in TopLevel(pid))
      if (IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == IntPtr.Zero && PostMessage(hwnd, 0x10, IntPtr.Zero, IntPtr.Zero)) closed++;
    return closed;
  }
  public static int EndSession(int pid) {
    int asked = 0;
    List<IntPtr> windows = TopLevel(pid);
    foreach (IntPtr hwnd in windows) {
      IntPtr answer;
      if (SendMessageTimeout(hwnd, 0x11, IntPtr.Zero, new IntPtr(0x80000000L), 0x2, 5000, out answer) == IntPtr.Zero) continue;
      if (ClassOf(hwnd) != "Chrome_WidgetWin_1") continue;
      if (answer == IntPtr.Zero) return 0;
      asked++;
    }
    if (asked == 0) return 0;
    foreach (IntPtr hwnd in windows) {
      IntPtr ignored;
      SendMessageTimeout(hwnd, 0x16, new IntPtr(1), new IntPtr(0x80000000L), 0x2, 5000, out ignored);
    }
    return asked;
  }
  public static bool IconHost(int pid) {
    foreach (IntPtr hwnd in TopLevel(pid))
      if (ClassOf(hwnd) == "Electron_NotifyIconHostWindow") return true;
    return false;
  }
}
}
`;

/** How `stopScript` ends a process: by force with its tree, or by a person's close, or as at sign-out. */
export type StopBy = "force" | "close" | "sign-out";

/**
 * The PowerShell that ends `main`, a process of `exe`, only while it is still that process. It
 * opens the process first, which keeps its ID from naming another, then checks its start time and
 * executable through that handle. It prints `gone`, `other` or `failed`, or else `stopped` for a
 * stop by force with every process under it, or `asked` once a person's close reached a window
 * (`close`), or once the app's own windows let a sign-out go on and were told of it (`sign-out`).
 */
export function stopScript(main: Main, exe: string, by: StopBy = "force"): string {
  const id = Number(main.pid);
  const started = /^\d+$/.test(main.started) ? main.started : "-1";
  const end =
    by === "force"
      ? `& taskkill.exe /PID ${id} /T /F | Out-Null
if ($LASTEXITCODE -eq 0) { 'stopped' } else { 'failed' }`
      : `Add-Type -TypeDefinition @'
${TRIAL_DESK}
'@
if ([ClawtrateTrial.Desk]::${by === "close" ? "Close" : "EndSession"}(${id}) -gt 0) { 'asked' } else { 'failed' }`;
  return `
$ErrorActionPreference = 'Stop'
$p = Get-Process -Id ${id} -ErrorAction SilentlyContinue
if ($null -eq $p) { 'gone'; exit 0 }
try { $null = $p.Handle } catch { 'other'; exit 0 }
if ($p.HasExited) { 'gone'; exit 0 }
if ($p.StartTime.ToUniversalTime().Ticks -ne ${started} -or $p.Path -ne ${quoted(exe)}) { 'other'; exit 0 }
${end}`;
}

/**
 * The PowerShell that says whether `main`, while it is still that process of `exe`, has Electron's
 * host window of an icon in the notification area: `host` or `none`, else `gone` or `other`.
 */
export function iconHostScript(main: Main, exe: string): string {
  const id = Number(main.pid);
  const started = /^\d+$/.test(main.started) ? main.started : "-1";
  return `
$ErrorActionPreference = 'Stop'
$p = Get-Process -Id ${id} -ErrorAction SilentlyContinue
if ($null -eq $p) { 'gone'; exit 0 }
try { $null = $p.Handle } catch { 'other'; exit 0 }
if ($p.HasExited) { 'gone'; exit 0 }
if ($p.StartTime.ToUniversalTime().Ticks -ne ${started} -or $p.Path -ne ${quoted(exe)}) { 'other'; exit 0 }
Add-Type -TypeDefinition @'
${TRIAL_DESK}
'@
if ([ClawtrateTrial.Desk]::IconHost(${id})) { 'host' } else { 'none' }`;
}

/**
 * Whether `child`, a start of this run's own, may still be stopped by its ID: until Node has seen
 * it end, it holds the process open, so its ID names it alone. After that, the ID can name another.
 */
export const stoppable = (child: ChildProcess): boolean =>
  child.pid !== undefined && child.exitCode === null && child.signalCode === null;

/** Polls `probe` until it gives something other than null, for at most `ms`. */
export async function until<T>(
  what: string,
  ms: number,
  probe: () => Promise<T | null> | T | null,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`timed out waiting for ${what}`);
    await sleep(Math.min(500, left));
  }
}

// Windows PowerShell started from a PowerShell 7 step inherits its module path, which hides its
// own modules, the certificate drive among them: it finds its own without it.
const powershellEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"),
  );
const powershellArgs = (script: string) => [
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-Command",
  script,
];

/** Runs a PowerShell script and returns what it printed; a script that throws fails the call. */
export function powershell(script: string): string {
  const ran = spawnSync("powershell.exe", powershellArgs(script), {
    encoding: "utf8",
    timeout: 120_000,
    env: powershellEnv(),
  });
  if (ran.status !== 0)
    throw new Error(`PowerShell failed: ${ran.stderr || ran.stdout || ran.error || ran.signal}`);
  return ran.stdout.trim();
}

/** As `powershell`, without blocking this process: for a script that needs this process to answer. */
export async function powershellAsync(script: string): Promise<string> {
  try {
    const { stdout } = await run("powershell.exe", powershellArgs(script), {
      encoding: "utf8",
      timeout: 120_000,
      env: powershellEnv(),
    });
    return stdout.trim();
  } catch (error) {
    const failed = error as { stderr?: string; stdout?: string };
    throw new Error(`PowerShell failed: ${failed.stderr || failed.stdout || String(error)}`, {
      cause: error,
    });
  }
}

export interface Installation {
  /** The folder the installer wrote, from its own key. */
  location: string;
  /** The version its uninstall entry names. */
  displayVersion: string;
}

/** The one Clawtrate the installer registered for this user. */
export function installation(): Installation {
  const said = powershell(`
$entry = @(Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall |
  Get-ItemProperty | Where-Object { $_.DisplayName -like 'Clawtrate*' })
if ($entry.Count -ne 1) { throw "expected one uninstall entry for Clawtrate, found $($entry.Count)" }
$own = Get-ItemProperty -LiteralPath "HKCU:\\Software\\$($entry[0].PSChildName)"
[pscustomobject]@{ location = [string]$own.InstallLocation; displayVersion = [string]$entry[0].DisplayVersion } |
  ConvertTo-Json -Compress`);
  const found = JSON.parse(said) as Installation;
  if (!found.location) throw new Error("the installer recorded no location");
  return found;
}

/** Runs `installer` silently for this user, as its default choice installs, and waits for it. */
export function install(installer: string): Installation {
  const ran = spawnSync(installer, ["/S"], { stdio: "inherit", timeout: 600_000 });
  if (ran.status !== 0) throw new Error(`the installer exited with ${ran.status}`);
  return installation();
}

/** A minimal Chrome DevTools protocol client for one page. */
export class Page {
  private next = 1;
  private readonly waiting = new Map<number, (message: Record<string, unknown>) => void>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number };
      if (message.id === undefined) return;
      this.waiting.get(message.id)?.(message);
      this.waiting.delete(message.id);
    });
    // The app quits on a restart before it answers that call.
    socket.addEventListener("close", () => {
      for (const resolve of this.waiting.values()) resolve({ error: "the page closed" });
      this.waiting.clear();
    });
  }
  static async open(url: string): Promise<Page> {
    const socket = new WebSocket(url);
    await withinLimit(
      "opening the page",
      30_000,
      new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve, { once: true });
        socket.addEventListener("error", reject, { once: true });
      }),
      () => socket.close(),
    );
    return new Page(socket);
  }
  /** Evaluates `expression` in the page, awaiting a promise, and returns its value as JSON. */
  async evaluate<T>(expression: string, ms = 60_000): Promise<T> {
    const id = this.next++;
    const reply = await withinLimit(
      expression.slice(0, 80),
      ms,
      new Promise<Record<string, unknown>>((resolve) => {
        this.waiting.set(id, resolve);
        this.socket.send(
          JSON.stringify({
            id,
            method: "Runtime.evaluate",
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      }),
      () => this.waiting.delete(id),
    );
    const evaluated = reply.result as
      | { result?: { value?: T }; exceptionDetails?: unknown }
      | undefined;
    if (reply.error || evaluated?.exceptionDetails)
      throw new Error(JSON.stringify(reply.error ?? evaluated?.exceptionDetails));
    return evaluated!.result!.value as T;
  }
  close() {
    this.socket.close();
  }
}

export interface Running {
  child: ChildProcess;
  pid: number;
  page: Page;
}

/**
 * Starts the app in `location` with `userData` as its data folder, a debugging port and `env`, and
 * opens its window's page once its bridge is there.
 */
export async function launch(
  location: string,
  userData: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Running> {
  // A port file left from an earlier start would name that start's port.
  rmSync(join(userData, "DevToolsActivePort"), { force: true });
  const child = spawn(
    join(location, "Clawtrate.exe"),
    [`--user-data-dir=${userData}`, "--remote-debugging-port=0"],
    { stdio: "ignore", env },
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error("the app did not start");
  const port = await until("the debugging port", 60_000, () => {
    if (child.exitCode !== null) throw new Error(`the app exited with ${child.exitCode}`);
    try {
      const text = readFileSync(join(userData, "DevToolsActivePort"), "utf8");
      return text.includes("\n") ? Number(text.split("\n")[0]) : null;
    } catch {
      return null;
    }
  });
  const target = await until("the app's window", 60_000, async () => {
    const listed = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!listed?.ok) return null;
    const targets = (await listed.json()) as {
      type: string;
      url: string;
      webSocketDebuggerUrl: string;
    }[];
    // Never the small window of a start that takes long, whose page is its own address.
    return targets.find((each) => each.type === "page" && !each.url.startsWith("data:")) ?? null;
  });
  const page = await Page.open(target.webSocketDebuggerUrl);
  await until("the app's bridge", 120_000, () =>
    page
      .evaluate<boolean>(
        `typeof window.clawtrateHost?.desktopUpdates?.get === "function" && typeof window.clawtrateHost?.hello === "function"`,
      )
      .then((ok) => (ok ? true : null)),
  );
  return { child, pid, page };
}

/** Stops the app this run started, by its PID, with every process under it, while that ID is its. */
export function stop(running: Running): void {
  running.page.close();
  if (stoppable(running.child))
    spawnSync("taskkill.exe", ["/PID", String(running.pid), "/T", "/F"], { stdio: "ignore" });
}

export interface UpdateSnapshot {
  revision: number;
  runningVersion: string | null;
  runningTrack: string | null;
  selectedTrack: string | null;
  tracks: { track: string; source: string }[];
  state: { kind: string; offerId?: string; version?: string; reason?: string; cause?: string };
  install: { kind: string; reason?: string; offerId?: string };
}

export const UPDATES = "window.clawtrateHost.desktopUpdates";

/** The update service's snapshot, once its handler answers (an older build can register it late). */
export function updates(page: Page): Promise<UpdateSnapshot> {
  return until("the update service", 120_000, () =>
    page.evaluate<UpdateSnapshot>(`${UPDATES}.get()`).catch((error: unknown) => {
      if (/No handler registered/.test(String(error))) return null;
      throw error;
    }),
  );
}

/** What the running app says of itself: its version, its track and feed, and its engine's version. */
export async function facts(page: Page): Promise<{
  version: string | null;
  track: string | null;
  feedHost: string;
  engineVersion: string;
}> {
  const snapshot = await updates(page);
  const engineVersion = await until("the engine's welcome", 120_000, () =>
    page.evaluate<string | null>(
      "window.clawtrateHost.hello().then((hello) => hello.state.connection.serverVersion ?? null)",
    ),
  );
  return {
    version: snapshot.runningVersion,
    track: snapshot.tracks.length === 1 ? snapshot.runningTrack : null,
    feedHost: snapshot.tracks.map((each) => each.source).join(","),
    engineVersion,
  };
}
