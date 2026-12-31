// Started from a PowerShell console on Windows, the packaged app keeps running with its engine after
// that console closes, and the agent programs its engine starts open no console window (#312). A
// launch Electron logs to standard error stays in its console, and one whose copy can't start
// carries on there.
//
// Each console is the test's own. A helper PowerShell, with no console window of its own, starts a
// hidden PowerShell and checks that console belongs to that PowerShell, holding nothing but it and
// this launch's app, before it reports on it or closes it. That PowerShell starts the app as a
// person's prompt would, so the app gets none of the test's pipes or files as its output and
// Electron attaches it to the console as it would a person's. Each launch has a data folder of its
// own on a path with a space, and an environment of the run's own folders and Windows' alone
// (`standInEnvironment`), where the only `codex` is a stand-in.
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { findCodex } from "../packages/agents/src/codex/launch.ts";
import { withInstallerFolders } from "../packages/engine/src/agents/installers.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import { ownWindow } from "./desktop-driver.ts";
import { CHECKOUT, launchArgs, launchPlace, packagedExecutable } from "./global-setup.ts";
import { codexStandIn, standInEnvironment } from "./stand-in-codex.ts";
import {
  closeTestWindow,
  forceEnd,
  mainWindowTitle,
  windowsProcesses,
  type WindowsProcess,
} from "./windows.ts";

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
/** The longest command line CreateProcess takes, its closing NUL aside. */
const LONGEST_COMMAND_LINE = 32_766;
/** What Electron's relauncher puts between its own executable and the launch's command line. */
const RELAUNCHER_TYPE = " --type=relauncher --- ";

const SYSTEM_ROOT = process.env.SystemRoot ?? "C:\\Windows";
const POWERSHELL = win32.join(
  SYSTEM_ROOT,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

/** A single-quoted PowerShell string. */
const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
/**
 * One argument as Electron's relauncher writes it (`AddQuoteForArg`): quoted when it holds a space,
 * a backslash or a quote mark. None of the test's own holds a quote mark.
 */
function argument(value: string): string {
  if (value.includes('"')) throw new Error("an argument with a quote mark");
  return /[ \\]/.test(value) ? `"${value.replace(/(\\+)$/, "$1$1")}"` : value;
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
 * and every other process on it names this launch's data folder. On "look" it checks and reports
 * again. On "close" it checks again, posts WM_CLOSE to that window, and reports how the launcher
 * ended and whether the host went with it. Anything else, or the end of its input, ends the launcher
 * by its handle.
 */
function helperScript(launch: string, userData: string): string {
  // Owning a console doesn't mean PowerShell has reached Start-Process yet.
  // Only the launcher in this private profile can report that it returned.
  const started = quoted(join(userData, "launcher-started"));
  const command = `$ErrorActionPreference = 'Stop'; ${launch}; [IO.File]::WriteAllText(${started}, ''); Start-Sleep -Seconds 900`;
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$readyBy = [DateTime]::UtcNow.AddSeconds(120)
Add-Type -Namespace ClawtrateCheck -Name Console -MemberDefinition @'
${NATIVE}
'@
function Say($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
$userData = ${quoted(userData)}
$launcher = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -WindowStyle Hidden -PassThru -ArgumentList '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded(command)}'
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
  if ($first.refused) { Say $first; return }
  while (-not [IO.File]::Exists(${started})) {
    if ($launcher.HasExited) { Say @{ refused = 'the launcher exited before starting the app' }; return }
    if ([DateTime]::UtcNow -ge $readyBy) { Say @{ refused = 'the launcher did not start the app in time' }; return }
    Start-Sleep -Milliseconds 100
  }
  Say $first
  for (;;) {
    $asked = [Console]::In.ReadLine()
    if ($asked -eq 'look') { Say (Look); continue }
    if ($asked -ne 'close') { return }
    $again = Look
    if ($again.refused -or $again.window -ne $first.window -or $again.host -ne $first.host) { Say @{ refused = 'the console changed before it was closed' }; return }
    $posted = [ClawtrateCheck.Console]::PostMessage([IntPtr]$first.window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
    $exit = $null
    if ($launcher.WaitForExit(15000)) { $exit = '0x{0:X8}' -f $launcher.ExitCode }
    $deadline = (Get-Date).AddSeconds(5)
    while ((Get-Process -Id $first.host -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    Say @{ held = $again.list; posted = $posted; exit = $exit; hostGone = $null -eq (Get-Process -Id $first.host -ErrorAction SilentlyContinue) }
    return
  }
} finally {
  if (-not $launcher.HasExited) { $launcher.Kill() }
  $launcher.WaitForExit()
}
`;
}

/**
 * PowerShell's arguments for the helper. Its launcher starts `exe` with `args` through the shell
 * (`Start-Process`), or with `padded`, from .NET with exactly that command line, `args` and a switch
 * of the app's own that fills it to `padded` characters, `"<exe>" ` included.
 */
function helperArgs(exe: string, args: string[], userData: string, padded?: number): string[] {
  const line = args.map(argument).join(" ");
  const pad = " --clawtrate-console-pad=";
  const fill = padded === undefined ? 0 : padded - `"${exe}" ${line}${pad}`.length;
  const launch =
    padded === undefined
      ? `Start-Process -FilePath ${quoted(exe)} -ArgumentList ${quoted(line)}`
      : `$s = New-Object System.Diagnostics.ProcessStartInfo; $s.FileName = ${quoted(exe)}; ` +
        `$s.Arguments = ${quoted(line + pad)} + ('a' * ${fill}); $s.UseShellExecute = $false; ` +
        `$null = [System.Diagnostics.Process]::Start($s)`;
  return [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    encoded(helperScript(launch, userData)),
  ];
}

/**
 * The app's processes, each named by its launch's data folder in its command line. A list that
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

/** One launch from a console of the test's own, from the moment its helper starts. */
interface Started {
  dir: string;
  userData: string;
  /** Where the Codex stand-in writes what it saw. */
  record: string;
  exe: string;
  helper: ChildProcessWithoutNullStreams;
  said: AsyncIterator<string>;
}
/** A launch whose helper reported its console and whose app opened its port. */
interface Launch extends Started {
  console: Console;
  port: number;
}
const launches: Started[] = [];

/**
 * The helper's next line within `ms`, read as JSON; a refusal fails the test with its reason. Its
 * first line waits on PowerShell compiling its helper, which can take tens of seconds on a runner's
 * first compile while the antivirus looks at it.
 */
async function next<T>(launch: Pick<Launch, "said">, ms: number, stage: string): Promise<T> {
  const line = await Promise.race([launch.said.next(), sleep(ms).then(() => null)]);
  if (line === null) throw new Error(`no reply during ${stage} after ${ms / 1000} seconds`);
  if (line.done) throw new Error(`the helper stopped replying during ${stage}`);
  const value = JSON.parse(line.value) as T | Refused;
  if (typeof value === "object" && value !== null && "refused" in value)
    throw new Error(`the helper refused: ${value.refused}`);
  return value as T;
}

/**
 * Launches the app from a hidden console of the test's own, with `args` after the sandbox's own,
 * Codex named for real when `codex` says so, and its command line filled to `padded` characters
 * when given (`helperArgs`).
 */
async function launchFromConsole(
  options: { args?: string[]; codex?: boolean; padded?: (exe: string) => number } = {},
): Promise<Launch> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate console-")));
  mkdirSync(join(dir, "setup"));
  mkdirSync(join(dir, "codex-home"));
  const sandbox = writeSandbox({
    instance: `e2e-console-${process.pid}-${launches.length}`,
    parent: join(dir, "setup"),
    run: "0".repeat(48),
  });
  const userData = realpathSync.native(sandbox.appData);
  const bin = join(dir, "bin");
  const record = join(dir, "codex-console.txt");
  codexStandIn(bin, record, SYSTEM_ROOT);
  const place = launchPlace(dir);
  const env = standInEnvironment(place.env, {
    systemRoot: SYSTEM_ROOT,
    bin,
    codexHome: join(dir, "codex-home"),
  });
  if (options.codex) env.CLAWTRATE_REAL_AGENTS = "codex";
  place.env = env;
  // The engine looks for Codex on its PATH and then in the installers' folders under the run's home.
  const engineEnv = withInstallerFolders(env, "win32", env.USERPROFILE!);
  expect((await findCodex(engineEnv))?.toLowerCase(), "the codex the engine would start").toBe(
    join(bin, "codex.exe").toLowerCase(),
  );
  const exe = packagedExecutable(process.env.CLAWTRATE_PACKAGED_APP!);
  // The helper's environment and folder reach the app through the launcher's shell unchanged.
  const helper = spawn(
    POWERSHELL,
    helperArgs(
      exe,
      launchArgs(userData, sandbox.file, CHECKOUT).concat(options.args ?? []),
      userData,
      options.padded?.(exe),
    ),
    { cwd: place.cwd, env: place.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  helper.stderr.resume();
  const said = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  const started: Started = { dir, userData, record, exe, helper, said };
  launches.push(started);
  return Object.assign(started, {
    console: await next<Console>(started, 120_000, "Windows launcher startup"),
    port: await debuggingPort(userData),
  });
}

/** The processes on the launch's console now, the launcher's own included. */
async function lookAt(launch: Launch): Promise<number[]> {
  launch.helper.stdin.write("look\n");
  return (await next<Console>(launch, 60_000, "console inspection")).list;
}

/**
 * Stop the launcher before listing the app's processes. If the first report timed out, the
 * launcher could still start the app while the helper is closing.
 */
async function finish(launch: Started): Promise<string[]> {
  const problems: string[] = [];
  const { helper } = launch;
  if (helper.exitCode === null && helper.signalCode === null) {
    const exited = new Promise((resolve) => helper.once("exit", resolve));
    helper.stdin.end();
    await Promise.race([exited, sleep(20_000)]);
    if (helper.exitCode === null && helper.signalCode === null) {
      forceEnd(helper.pid!);
      await Promise.race([exited, sleep(5_000)]);
      if (helper.exitCode === null && helper.signalCode === null)
        return [`the helper did not exit, kept its profile: pid ${helper.pid}`];
    }
  }
  if (helper.exitCode !== 0) problems.push("the helper did not confirm its launcher stopped");
  let left = appProcesses(launch.userData);
  const asked = new Set<number>();
  for (let i = 0; i < 75 && left.length > 0; i += 1) {
    // Cleanup after a failed test can start before Windows accepts a close request.
    for (const { pid } of left.filter(isMain)) {
      if (!asked.has(pid) && closeTestWindow(pid, launch.exe, launch.userData)) asked.add(pid);
    }
    await sleep(200);
    left = appProcesses(launch.userData);
  }
  if (left.length > 0)
    problems.push(
      `app processes still running, check them by hand: pid ${left.map(({ pid }) => pid).join(", ")}`,
    );
  // Keep the profile if either the launcher or the app could still be using it.
  if (problems.length > 0) return problems;
  rmSync(launch.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  launches.splice(launches.indexOf(launch), 1);
  return problems;
}

/** How far a start came, in ms since its launch began. A step it didn't reach is left out. */
interface Reached {
  launch?: Launch;
  port?: number;
  page?: number;
  bots?: number;
  /** When its window's title was first asked for. */
  asked?: number;
  /** Its pages by kind alone. */
  pages?: string;
}

/** The app's page over its debugging port, once it shows its bots. `reached` notes when each came. */
async function appPage(
  launch: Launch,
  reached: Reached = {},
  began = Date.now(),
): Promise<{ browser: Browser; page: Page }> {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${launch.port}`);
  try {
    // Its helper started it, so no exit of it is reported here.
    const page = await ownWindow(browser, () => "not reported");
    reached.page = Date.now() - began;
    await expect(page.getByTestId("bot-list")).toBeVisible({ timeout: 45_000 });
    reached.bots = Date.now() - began;
    return { browser, page };
  } finally {
    const pages = browser.contexts().flatMap((context) => context.pages());
    reached.pages = pages.map((page) => page.url().split(":")[0] || "blank").join(", ") || "none";
  }
}

/** What a failure says of a start: its steps, and its pages and processes by kind, never a path. */
function howFar({ launch, port, page, bots, asked, pages }: Reached): string {
  const at = (ms: number | undefined) => (ms === undefined ? "not reached" : `${ms} ms`);
  let processes = "not listed";
  try {
    if (launch)
      processes =
        appProcesses(launch.userData)
          .map(({ command }) => {
            const type = /\s--type=([\w-]+)/.exec(command)?.[1] ?? "main";
            const service = /\s--utility-sub-type=([\w.]+)/.exec(command)?.[1];
            return service ? `${type} ${service}` : type;
          })
          .join(", ") || "none";
  } catch {
    // The start's own failure is what counts.
  }
  return (
    `since its launch began: port ${at(port)}, own page ${at(page)}, bot list ${at(bots)}, ` +
    `title first asked for ${at(asked)}; pages: ${pages ?? "not listed"}; processes: ${processes}`
  );
}

const hello = (page: Page) =>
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

// Filled so the relauncher's command line, this one with its executable and type before it, is
// past what CreateProcess takes while this one is not: by half of what the relauncher adds each way.
const padded = (exe: string) =>
  LONGEST_COMMAND_LINE - Math.floor((argument(exe).length + RELAUNCHER_TYPE.length) / 2);

let first: Launch;
let fallback: PromiseSettledResult<Launch>;
let browser: Browser | undefined;
let page: Page;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  // These two launches have separate consoles, profiles and engines. Wait for both
  // helpers even on failure, so teardown cannot race one that is still starting.
  const [normal, paddedStart] = await Promise.allSettled([
    launchFromConsole({ codex: true }),
    launchFromConsole({ padded }),
  ]);
  if (normal.status === "rejected") throw normal.reason;
  first = normal.value;
  fallback = paddedStart;
  ({ browser, page } = await appPage(first));
});

test.afterAll(async () => {
  await browser?.close().catch(() => {});
  const problems: string[] = [];
  for (const launch of [...launches]) problems.push(...(await finish(launch)));
  if (problems.length > 0) throw new Error(problems.join("\n"));
});

/** What the Codex stand-in wrote so far: nothing before its first line, or while it holds the file. */
function recorded(): string {
  try {
    return readFileSync(first.record, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "EBUSY") return "";
    throw error;
  }
}

test("#312: an agent program the engine starts opens no console window", async () => {
  test.setTimeout(150_000);
  // The window follows the engine's shell once it shows, and the engine then looks at Codex.
  let said = "";
  await expect
    .poll(() => (said = recorded()), {
      message: "the Codex stand-in reported its console",
      timeout: 120_000,
    })
    .toMatch(/^window \d+ -?\d+\r?$/m);
  const windows = [...said.matchAll(/^window (\d+) (-?\d+)\r?$/gm)];
  expect(
    windows.map((match) => ({ pid: Number(match[1]), window: Number(match[2]) })),
    `each Codex program's console window, as the stand-in wrote:\n${said}`,
  ).toEqual(windows.map((match) => ({ pid: Number(match[1]), window: 0 })));
});

test("#312: started from a console, the app keeps running with its engine after it closes", async () => {
  test.setTimeout(120_000);
  const before = appProcesses(first.userData);
  const main = before.find(isMain)!;
  const engine = before.find(isEngine)!;
  expect(main, "the app's main process").toBeDefined();
  expect(engine, "the engine's process").toBeDefined();
  const { connection } = (await hello(page)).state;
  expect(connection.status).toBe("connected");
  expect(await answers(connection.gatewayUrl!), "the engine answers before the close").toBe(true);

  first.helper.stdin.write("close\n");
  const closed = await next<Closed>(first, 60_000, "console close");
  // The console really closed: its launcher got the close event, and its host is gone.
  const { held, ...ended } = closed;
  expect(ended, `the console ${first.console.window}, which held ${held.join(", ")}`).toEqual({
    posted: true,
    exit: CLOSED_BY_CONSOLE,
    hostGone: true,
  });

  const until = Date.now() + OUTLIVES_CLOSE_MS;
  while (Date.now() < until) {
    const running = appProcesses(first.userData).map(({ pid }) => pid);
    expect(running, "the app's main process after the console closed").toContain(main.pid);
    expect(running, "the engine's process after the console closed").toContain(engine.pid);
    await sleep(500);
  }
  // Still the same window, answering, on the same engine, which still answers.
  expect(await page.evaluate(() => document.title)).toBe("Clawtrate");
  const after = (await hello(page)).state.connection;
  expect(after.status).toBe("connected");
  expect(after.gatewayUrl).toBe(connection.gatewayUrl);
  expect(await answers(after.gatewayUrl!), "the engine answers after the close").toBe(true);
  // Nothing of the app held the console, so a person's prompt closes it with `exit` too.
  expect(held, "the processes on the console as it closed").toEqual([first.console.launcher]);

  // And it closes when asked, leaving nothing of it running.
  await browser!.close();
  browser = undefined;
  expect(closeTestWindow(main.pid, first.exe, first.userData), "asking the app to close").toBe(
    true,
  );
  await expect
    .poll(() => appProcesses(first.userData).map(({ pid }) => pid), {
      message: "the app's processes after it was asked to close",
      timeout: 15_000,
    })
    .toEqual([]);
});

test("#312: a launch whose copy can't start carries on in its console, with its engine", async () => {
  test.setTimeout(180_000);
  if (fallback.status === "rejected") throw fallback.reason;
  const launch = fallback.value;
  const { browser: second, page: shown } = await appPage(launch);
  try {
    const mains = appProcesses(launch.userData).filter(isMain);
    expect(mains, "the app's main process").toHaveLength(1);
    const { command } = mains[0]!;
    expect(command.length, "the launch's command line").toBe(padded(launch.exe));
    expect(command.length + argument(launch.exe).length + RELAUNCHER_TYPE.length).toBeGreaterThan(
      LONGEST_COMMAND_LINE,
    );
    // The launch itself is still there, on its console, its window and engine working.
    expect(await lookAt(launch), "the processes on its console").toContain(mains[0]!.pid);
    const { connection } = (await hello(shown)).state;
    expect(connection.status).toBe("connected");
    expect(await answers(connection.gatewayUrl!), "its engine answers").toBe(true);
  } finally {
    await second.close().catch(() => {});
  }
  expect(await finish(launch)).toEqual([]);
});

test("#312: a launch Electron logs to standard error stays in its console, one logging to a file leaves", async () => {
  test.setTimeout(300_000);
  // As Chromium reads them: the bare switch logs to standard error, `file` to a file, and a switch
  // after `--` is an argument, not a switch.
  const cases = [
    [["--enable-logging"], true],
    [["--enable-logging", "--log-file=日志.log"], true],
    [["--enable-logging=file"], false],
    [["--", "--enable-logging"], false],
  ] as const;
  const reached = cases.map((): Reached => ({}));
  const began = Date.now();
  // Each launch has its own console and profile. Wait for all four starts
  // even on failure so teardown cannot race a launcher. Close them in order.
  const starts = await Promise.allSettled(
    cases.map(async ([args, stays], index) => {
      const launch = await launchFromConsole({ args: [...args] });
      Object.assign(reached[index]!, { launch, port: Date.now() - began });
      // The bot list first: the port opens early in a start, and the window is shown only at its end.
      const { browser } = await appPage(launch, reached[index]!, began);
      // Only the connection ends: the app goes on with nothing attached to it.
      await browser.close();
      return { launch, args, stays };
    }),
  );
  for (const [index, start] of starts.entries()) {
    const which = `Windows logging case ${index + 1} (${cases[index]![0].join(" ")})`;
    if (start.status === "rejected")
      throw new Error(`${which} did not start; ${howFar(reached[index]!)}`, {
        cause: start.reason,
      });
    const { launch, args, stays } = start.value;
    const mains = appProcesses(launch.userData).filter(isMain);
    expect(mains, `the app's main process, launched with ${args.join(" ")}`).toHaveLength(1);
    // The page can be ready before Windows shows the window and will let us close it.
    reached[index]!.asked = Date.now() - began;
    try {
      await expect
        .poll(() => mainWindowTitle(mains[0]!.pid), { timeout: 20_000 })
        .toBe("Clawtrate");
    } catch (error) {
      throw new Error(`${which} showed no window named Clawtrate; ${howFar(reached[index]!)}`, {
        cause: error,
      });
    }
    const list = await lookAt(launch);
    expect(
      list.includes(mains[0]!.pid),
      `the app launched with ${args.join(" ")} is on its console`,
    ).toBe(stays);
    expect(await finish(launch)).toEqual([]);
  }
});
