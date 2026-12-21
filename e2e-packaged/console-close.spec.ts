// Started from a PowerShell console on Windows, the packaged app keeps running with its engine after
// that console closes, and the agent programs its engine starts open no console window (#312).
//
// The console is the test's own. A helper PowerShell, with no console window of its own, starts a
// hidden PowerShell and checks that console belongs to that PowerShell, holding nothing but it and
// this launch's app, before it closes it. That PowerShell starts the app through the shell, as a
// person's prompt does, so the app gets none of the test's pipes or files as its output and Electron
// attaches it to the console as it would a person's. The app runs in a data folder of its own on a
// path with a space, from the run's environment without any ELECTRON_ variable, with Codex named
// for real and a stand-in for it first on the PATH.
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import { CHECKOUT, launchArgs, launchPlace, packagedExecutable } from "./global-setup.ts";
import { askToClose, windowsProcesses, type WindowsProcess } from "./windows.ts";

test.skip(process.platform !== "win32", "the console a launch attaches to is Windows' own");
test.describe.configure({ mode: "serial", retries: 0 });

/** What the helper reports, one JSON line at each step. */
type Console = { launcher: number; host: number; window: number; list: number[] };
type Closed = { held: number[]; posted: boolean; exit: string | null; hostGone: boolean };
type Refused = { refused: string };

/** The close event's end for a console process that handles none: STATUS_CONTROL_C_EXIT. */
const CLOSED_BY_CONSOLE = "0xC000013A";
/** Longer than the 5 seconds Windows gives a process to handle a console's close before ending it. */
const OUTLIVES_CLOSE_MS = 10_000;

/** A single-quoted PowerShell string. */
const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
/** One argument as a Windows command line reads it; none of the test's own holds a quote mark. */
function argument(value: string): string {
  if (value.includes('"')) throw new Error("an argument with a quote mark");
  return `"${value.replace(/(\\+)$/, "$1$1")}"`;
}
const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");

const NATIVE = String.raw`
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(int pid);
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("kernel32.dll", SetLastError = true)] public static extern int GetConsoleProcessList(int[] list, int count);
[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
[DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);
public static int[] List() { int[] all = new int[64]; int n = GetConsoleProcessList(all, 64); int[] got = new int[n]; System.Array.Copy(all, got, n); return got; }
`;

/**
 * The helper. It starts the launcher in a hidden console of its own and reports that console once
 * it has checked it: its window belongs to the launcher, one console host is the launcher's child,
 * and every other process on it names this launch's data folder. On "close" it checks again, posts
 * WM_CLOSE to that window, and reports how the launcher ended and whether the host went with it.
 * Anything else, or the end of its input, ends the launcher by its handle.
 */
function helperScript(launch: string, userData: string): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -Namespace ClawtrateCheck -Name Console -MemberDefinition @'
${NATIVE}
'@
function Say($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
$userData = ${quoted(userData)}
$launcher = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -WindowStyle Hidden -PassThru -ArgumentList '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded(launch)}'
$null = $launcher.Handle
function Look {
  $null = [ClawtrateCheck.Console]::FreeConsole()
  # A console takes a moment to accept others after its first process starts.
  $deadline = (Get-Date).AddSeconds(10)
  while (-not [ClawtrateCheck.Console]::AttachConsole($launcher.Id)) {
    if ($launcher.HasExited -or (Get-Date) -gt $deadline) { return @{ refused = 'the launcher has no console to attach to' } }
    Start-Sleep -Milliseconds 100
  }
  try {
    $window = [ClawtrateCheck.Console]::GetConsoleWindow()
    $list = [ClawtrateCheck.Console]::List()
  } finally { $null = [ClawtrateCheck.Console]::FreeConsole() }
  $owner = 0
  $null = [ClawtrateCheck.Console]::GetWindowThreadProcessId($window, [ref]$owner)
  $hosts = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($launcher.Id) AND Name='conhost.exe'")
  $foreign = @($list | Where-Object { $_ -ne $PID -and $_ -ne $launcher.Id } | Where-Object {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$_"
    -not ($process -and $process.CommandLine -and $process.CommandLine.Contains($userData))
  })
  if ($window -eq [IntPtr]::Zero -or $owner -ne $launcher.Id) { return @{ refused = 'the console window is not the launcher''s' } }
  if ($hosts.Count -ne 1) { return @{ refused = "the launcher has $($hosts.Count) console hosts" } }
  if ($foreign.Count -gt 0) { return @{ refused = "processes other than the launch's are on the console: $($foreign -join ', ')" } }
  return @{ launcher = $launcher.Id; host = [int]$hosts[0].ProcessId; window = [int64]$window; list = @($list | Where-Object { $_ -ne $PID }) }
}
try {
  $first = Look
  Say $first
  if ($first.refused) { return }
  if ([Console]::In.ReadLine() -ne 'close') { return }
  $again = Look
  if ($again.refused -or $again.window -ne $first.window -or $again.host -ne $first.host) { Say @{ refused = 'the console changed before it was closed' }; return }
  $posted = [ClawtrateCheck.Console]::PostMessage([IntPtr]$first.window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
  $exit = $null
  if ($launcher.WaitForExit(15000)) { $exit = '0x{0:X8}' -f $launcher.ExitCode }
  $deadline = (Get-Date).AddSeconds(5)
  while ((Get-Process -Id $first.host -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  Say @{ held = $again.list; posted = $posted; exit = $exit; hostGone = $null -eq (Get-Process -Id $first.host -ErrorAction SilentlyContinue) }
} finally {
  if (-not $launcher.HasExited) { $launcher.Kill() }
}
`;
}

/** PowerShell's arguments for the helper, whose launcher starts `exe` with `args` by the shell. */
function helperArgs(exe: string, args: string[]): string[] {
  const line = args.map(argument).join(" ");
  const launch = `Start-Process -FilePath ${quoted(exe)} -ArgumentList ${quoted(line)}; Start-Sleep -Seconds 900`;
  return [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    encoded(helperScript(launch, userData)),
  ];
}

/** The stand-in for Codex: it writes its PID and its console's window, 0 for none, and exits. */
function codexStandIn(bin: string, record: string): void {
  mkdirSync(bin, { recursive: true });
  const script = join(bin, "record.ps1");
  writeFileSync(
    script,
    String.raw`$ErrorActionPreference = 'Stop'
Add-Content -LiteralPath ${quoted(record)} -Value "started $PID"
Add-Type -Namespace ClawtrateCheck -Name Window -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();'
Add-Content -LiteralPath ${quoted(record)} -Value ("window {0} {1}" -f $PID, [int64][ClawtrateCheck.Window]::GetConsoleWindow())
`,
  );
  writeFileSync(
    join(bin, "codex.cmd"),
    `@"${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}"\r\n`,
  );
}

/**
 * The app's processes, each named by this launch's data folder in its command line. A list that
 * timed out is asked for again: this spec runs first, and the run's first list can take longer than
 * its 5 seconds on a slow runner (#1209).
 */
function appProcesses(userData: string): WindowsProcess[] {
  for (let tries = 1; ; tries += 1) {
    try {
      return windowsProcesses().filter(({ command }) => command.includes(userData));
    } catch (error) {
      if (tries === 3 || (error as NodeJS.ErrnoException).code !== "ETIMEDOUT") throw error;
    }
  }
}
const isMain = ({ command }: WindowsProcess) => !/\s--type=/.test(command);
const isEngine = ({ command }: WindowsProcess) =>
  /\s--utility-sub-type=node\.mojom\.NodeService(\s|$)/.test(command);

/** The debugging port the app wrote into its data folder, once it has. */
async function debuggingPort(userData: string): Promise<number> {
  const deadline = Date.now() + 45_000;
  for (;;) {
    try {
      const text = readFileSync(join(userData, "DevToolsActivePort"), "utf8");
      if (text.includes("\n")) {
        const port = Number(text.split("\n")[0]);
        if (!Number.isInteger(port) || port <= 0 || FORBIDDEN_PORTS.includes(port))
          throw new Error(`unexpected debugging port ${port}`);
        return port;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EBUSY") throw error;
    }
    if (Date.now() > deadline) throw new Error("the app did not open its debugging port");
    await sleep(200);
  }
}

let dir: string;
let userData: string;
let record: string;
let helper: ChildProcessWithoutNullStreams;
let said: AsyncIterator<string>;
let console_: Console;
let browser: Browser | undefined;
let page: Page;
let main: WindowsProcess;
let engine: WindowsProcess;

/**
 * The helper's next line within `ms`, read as JSON; a refusal fails the test with its reason. Its
 * first line waits on PowerShell compiling its helper, which can take tens of seconds on a runner's
 * first compile while the antivirus looks at it.
 */
async function next<T>(ms: number): Promise<T> {
  const line = await Promise.race([said.next(), sleep(ms).then(() => null)]);
  if (line === null) throw new Error(`the helper said nothing for ${ms / 1000} seconds`);
  if (line.done) throw new Error("the helper said nothing more");
  const value = JSON.parse(line.value) as T | Refused;
  if (typeof value === "object" && value !== null && "refused" in value)
    throw new Error(`the helper refused: ${value.refused}`);
  return value as T;
}

const hello = () =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateHost: { hello(): Promise<{ state: ClawtrateState }> } }
    ).clawtrateHost.hello(),
  );
/** Whether the engine's own server answers a WebSocket at `url`. */
const answers = (url: string) =>
  new Promise<boolean>((resolve) => {
    const socket = new WebSocket(url);
    socket.onopen = () => (socket.close(), resolve(true));
    socket.onerror = () => resolve(false);
  });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate console-")));
  mkdirSync(join(dir, "setup"), { recursive: true });
  const sandbox = writeSandbox({
    instance: `e2e-console-${process.pid}`,
    parent: join(dir, "setup"),
    run: "0".repeat(48),
  });
  userData = realpathSync.native(sandbox.appData);
  const place = launchPlace(dir);
  const leaked = Object.keys(place.env).filter((key) => /^ELECTRON_/i.test(key));
  expect(leaked, "the launch's environment names no ELECTRON_ variable").toEqual([]);
  record = join(dir, "codex-console.txt");
  const bin = join(dir, "bin");
  codexStandIn(bin, record);
  const pathKey = Object.keys(place.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  place.env[pathKey] = `${bin};${place.env[pathKey] ?? ""}`;
  place.env.CLAWTRATE_REAL_AGENTS = "codex";
  const exe = packagedExecutable(process.env.CLAWTRATE_PACKAGED_APP!);
  // The helper's environment and folder reach the app through the launcher's shell unchanged.
  helper = spawn("powershell.exe", helperArgs(exe, launchArgs(userData, sandbox.file, CHECKOUT)), {
    cwd: place.cwd,
    env: place.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  helper.stderr.resume();
  said = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  console_ = await next<Console>(120_000);

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${await debuggingPort(userData)}`);
  await expect
    .poll(() => browser!.contexts().flatMap((context) => context.pages()).length)
    .toBeGreaterThan(0);
  page = browser.contexts().flatMap((context) => context.pages())[0]!;
  await expect(page.getByTestId("bot-list")).toBeVisible({ timeout: 45_000 });
});

test.afterAll(async () => {
  await browser?.close().catch(() => {});
  const problems: string[] = [];
  // Whatever of the app is left is asked to close, by the PID the list shows with its data folder.
  let left = userData ? appProcesses(userData) : [];
  for (const each of left.filter(isMain)) askToClose(each.pid);
  for (let i = 0; i < 75 && left.length > 0; i += 1) {
    await sleep(200);
    left = appProcesses(userData);
  }
  if (left.length > 0)
    problems.push(
      `app processes still running, check them by hand: pid ${left.map(({ pid }) => pid).join(", ")}`,
    );
  if (helper && helper.exitCode === null) {
    helper.stdin.end();
    await Promise.race([new Promise((resolve) => helper.once("exit", resolve)), sleep(20_000)]);
    if (helper.exitCode === null) helper.kill();
  }
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (problems.length > 0) throw new Error(problems.join("\n"));
});

test("#312: an agent program the engine starts opens no console window", async () => {
  // The stand-in compiles its helper as it starts, which can be slow on a runner's first compile.
  test.setTimeout(150_000);
  // The window follows the engine's shell once it shows, and the engine then looks at Codex.
  await expect
    .poll(() => readFileSync(record, { encoding: "utf8", flag: "a+" }), {
      message: "the Codex stand-in reported its console",
      timeout: 120_000,
    })
    .toMatch(/^window \d+ -?\d+\r?$/m);
  const said = readFileSync(record, "utf8");
  const windows = [...said.matchAll(/^window (\d+) (-?\d+)\r?$/gm)];
  expect(
    windows.map((match) => ({ pid: Number(match[1]), window: Number(match[2]) })),
    `each Codex program's console window, as the stand-in wrote:\n${said}`,
  ).toEqual(windows.map((match) => ({ pid: Number(match[1]), window: 0 })));
});

test("#312: started from a console, the app keeps running with its engine after it closes", async () => {
  test.setTimeout(120_000);
  const before = appProcesses(userData);
  main = before.find(isMain)!;
  engine = before.find(isEngine)!;
  expect(main, "the app's main process").toBeDefined();
  expect(engine, "the engine's process").toBeDefined();
  const { connection } = (await hello()).state;
  expect(connection.status).toBe("connected");
  expect(await answers(connection.gatewayUrl!), "the engine answers before the close").toBe(true);

  helper.stdin.write("close\n");
  const closed = await next<Closed>(60_000);
  // The console really closed: its launcher got the close event, and its host is gone.
  const { held, ...ended } = closed;
  expect(ended, `the console ${console_.window}, which held ${held.join(", ")}`).toEqual({
    posted: true,
    exit: CLOSED_BY_CONSOLE,
    hostGone: true,
  });

  const until = Date.now() + OUTLIVES_CLOSE_MS;
  while (Date.now() < until) {
    const running = appProcesses(userData).map(({ pid }) => pid);
    expect(running, "the app's main process after the console closed").toContain(main.pid);
    expect(running, "the engine's process after the console closed").toContain(engine.pid);
    await sleep(500);
  }
  // Still the same window, answering, on the same engine, which still answers.
  expect(await page.evaluate(() => document.title)).toBe("Clawtrate");
  const after = (await hello()).state.connection;
  expect(after.status).toBe("connected");
  expect(after.gatewayUrl).toBe(connection.gatewayUrl);
  expect(await answers(after.gatewayUrl!), "the engine answers after the close").toBe(true);
  // Nothing of the app held the console, so a person's prompt closes it with `exit` too.
  expect(held, "the processes on the console as it closed").toEqual([console_.launcher]);

  // And it closes when asked, leaving nothing of it running.
  await browser!.close();
  browser = undefined;
  expect(askToClose(main.pid), "asking the app to close").toBeNull();
  await expect
    .poll(() => appProcesses(userData).map(({ pid }) => pid), {
      message: "the app's processes after it was asked to close",
      timeout: 15_000,
    })
    .toEqual([]);
});
