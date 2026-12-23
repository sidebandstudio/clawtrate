// The installed Windows app, as the Windows beta workflows drive it on a disposable GitHub-hosted
// runner: installed by its own installer, started with a data folder of the run's own and a
// debugging port, and asked over the Chrome DevTools protocol, the one way in a release build
// leaves open. A start with a debugging port is automated, so its engine runs the scripted agent
// (apps/desktop/src/engine/mode.ts): no agent program runs. Run only on a disposable runner.

import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { withinLimit } from "../real-update/verdict.ts";

const run = promisify(execFile);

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
    const targets = (await listed.json()) as { type: string; webSocketDebuggerUrl: string }[];
    return targets.find((each) => each.type === "page") ?? null;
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

/** Stops the app this run started, by its PID, with every process under it. */
export function stop(running: Running): void {
  running.page.close();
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
