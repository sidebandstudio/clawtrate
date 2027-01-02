import { appEnv, debuggingPort } from "./desktop-driver.ts";
// Starts the packaged app for the launch check and returns the teardown that
// quits it and removes everything this run created.
//
// On macOS the run builds its own ad hoc signed app under a fresh
// `<APP_ID>.check.<16 hex>` bundle identifier and refuses any other, since
// macOS keeps preferences by bundle identifier outside every data folder. On
// Linux it builds the unpacked app, or starts the one `CLAWTRATE_PACKAGED_APP`
// names, such as the installed /opt/Clawtrate, on an X server and a session bus
// of the run's own. On Windows it starts the unpacked or installed app. Every
// launch gets a data folder, home and temporary folder of the run's own.
// The check drives the window over the Chrome DevTools protocol on a port the
// system picks: the shipped binary has Node's inspector turned off.
//
// What this run must leave alone is asserted: the processes listening on the
// default instance's and the web preview's ports (19001, 19091, 5310, 5311).
//
// On Windows the run keeps no run record: it launches the app, and the teardown
// asks the app to close and checks it did.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { takeConnections } from "../apps/desktop/packaging/connections.ts";
import { APP_ID } from "../apps/desktop/src/main/identity.ts";
import { gatedSpawn, processIdentity } from "../e2e/processes.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { FORBIDDEN_PORTS } from "../e2e/global-setup.ts";
import { askToClose, windowsProcesses } from "./windows.ts";
import {
  LINUX_EXECUTABLE,
  linuxSessionProblem,
  processTree,
  sandboxRefusal,
  stillRunning,
  type TreeProcess,
} from "./linux.ts";
import { exitOf, recordTeardownExit, type TeardownExit } from "./overlay-diagnostics.ts";
import type { FullConfig } from "@playwright/test";
import {
  cleanUp,
  recordPath,
  recoverDeadRuns,
  saveRecord,
  successorAtCleanUp,
  TEMP_PREFIX,
  type RunRecord,
} from "../e2e/run-record.ts";

const ROOT = join(import.meta.dirname, "..");
const RECORDS = join(ROOT, ".run/e2e");

/** A launch check starts no instance, so a record naming one is kept for a person to look at. */
const noInstance = (instance: string) => {
  throw new Error(`${instance} is an instance, and a launch check starts none`);
};

/** The sender a check build's own engine is given. Its launches never reach it: they have a sandbox. */
const MADE_UP_SENDER = "https://push.example/notify";

/**
 * The packaged app to check: `CLAWTRATE_PACKAGED_APP` when it names one, such
 * as the folder the Windows installer installed into; else on Windows the
 * unpacked folder `pnpm package:win` built, and on macOS and Linux a check
 * build for this machine's architecture, made now in a temporary folder
 * removed at exit.
 */
export function packagedApp(): string {
  // Only the app's packaging gets a release's Google sign-in settings, never the bundler or a check.
  const given = takeConnections(process.env);
  if (process.env.CLAWTRATE_PACKAGED_APP) return process.env.CLAWTRATE_PACKAGED_APP;
  if (process.platform === "win32") return join(ROOT, "apps/desktop/dist/win-unpacked");
  const arm = process.arch === "arm64";
  if (process.platform === "linux")
    return join(checkBuild("linux", given), arm ? "linux-arm64-unpacked" : "linux-unpacked");
  return join(checkBuild("mac", given), arm ? "mac-arm64" : "mac", "Clawtrate.app");
}

/** Builds the check build for `target` in a temporary folder removed at exit, and returns the folder. */
function checkBuild(target: "mac" | "linux", given: NodeJS.ProcessEnv): string {
  const output = mkdtempSync(join(tmpdir(), "clawtrate-check-build-"));
  process.on("exit", () => rmSync(output, { recursive: true, force: true }));
  const cwd = join(ROOT, "apps/desktop");
  execFileSync("pnpm", ["run", "build"], {
    cwd,
    env: { ...process.env, CLAWTRATE_ENGINE_PUSH_URL: MADE_UP_SENDER },
    stdio: "inherit",
  });
  process.env.CLAWTRATE_PACKAGED_SENDER = MADE_UP_SENDER;
  execFileSync(process.execPath, ["packaging/build.ts", target, "--check", output], {
    cwd,
    env: given,
    stdio: "inherit",
  });
  return output;
}

/** The executable inside the packaged app. */
export function packagedExecutable(app: string): string {
  if (process.platform === "win32") return join(app, "Clawtrate.exe");
  if (process.platform === "linux") return join(app, LINUX_EXECUTABLE);
  return join(app, "Contents/MacOS/Clawtrate");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The processes listening on the protected ports, each by PID, start time and
 * address. `lsof` exits 1 when any one of the ports has no listener, with the
 * others' rows on its output, or none when nothing listens: both are answers.
 */
export function protectedListeners(): string[] {
  let out: string;
  try {
    out = execFileSync(
      "lsof",
      ["-nP", ...FORBIDDEN_PORTS.map((port) => `-iTCP:${port}`), "-sTCP:LISTEN", "-Fpn"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch (error) {
    const failed = error as { status?: number; stdout?: string };
    if (failed.status !== 1) throw error;
    out = failed.stdout ?? "";
  }
  const rows: string[] = [];
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith("n")) {
      const found = processIdentity(pid);
      rows.push(
        `pid ${pid} (${found.state === "alive" ? found.identity : found.state}) ${line.slice(1)}`,
      );
    }
  }
  return [...new Set(rows)].sort();
}

export function bundleIdentifier(app: string): string {
  return execFileSync(
    "plutil",
    ["-extract", "CFBundleIdentifier", "raw", join(app, "Contents/Info.plist")],
    { encoding: "utf8" },
  ).replace(/\n$/, "");
}

const CHECK_BUNDLE = new RegExp(`^${APP_ID.replaceAll(".", "\\.")}\\.check\\.[0-9a-f]{16}$`);

/**
 * Runs the macOS check with `domain` only if it is a check build's bundle
 * identifier. Everything that reads or writes preferences, which macOS keeps by
 * that identifier, happens inside `use`, so a person's own Clawtrate
 * (`APP_ID`) is refused before any of it.
 */
export function withCheckBundle<T>(domain: string, use: (domain: string) => T): T {
  if (!CHECK_BUNDLE.test(domain)) {
    throw new Error(`refusing ${domain}: the launch check runs only a check build`);
  }
  return use(domain);
}

/**
 * Forgets a check build's preferences, once. Returns a problem, or null.
 * Synchronous, for signal handlers too. The preferences daemon caches them, so
 * it is told first, and the file is then removed and looked for after a pause.
 */
function preferencesForgetter(domain: string): () => string | null {
  const path = join(homedir(), "Library/Preferences", `${domain}.plist`);
  let forgotten: string | null | undefined;
  return () => {
    if (forgotten !== undefined) return forgotten;
    try {
      try {
        execFileSync("defaults", ["delete", domain], { stdio: "ignore" });
      } catch {
        // the domain was never written
      }
      rmSync(path, { force: true });
      sleepSync(2000);
      forgotten = existsSync(path) ? `${path} could not be removed` : null;
    } catch (error) {
      forgotten = `removing ${path}: ${String(error)}`;
    }
    return forgotten;
  };
}

/**
 * The processes whose command line names `dir`: the app and its helpers, which all carry its data folder.
 * On Windows the list's query may take `timeout` ms, at most its own 5 seconds.
 */
export function processesUsing(dir: string, timeout?: number): number[] {
  if (process.platform === "win32") {
    return windowsProcesses(timeout)
      .filter(({ pid, command }) => command.includes(dir) && pid !== process.pid)
      .map(({ pid }) => pid);
  }
  const out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  return out
    .split("\n")
    .filter((line) => line.includes(dir))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => pid !== process.pid);
}

/**
 * The environment and working folder of every packaged launch, the second
 * included: the app's own, with the run's temporary home and temporary
 * folder, in a working folder of the run's own. Made under `dir`. macOS
 * ignores `HOME` for an app's Library (logs, caches, preferences) unless
 * `CFFIXED_USER_HOME` names it too. Windows keeps a profile's folders in
 * variables of their own, which it treats regardless of case. Linux keeps
 * them in the XDG folders, which follow `HOME` only when they are not set, so
 * each is set under the run's home, and the runtime folder under `dir`. The X
 * server and the session bus are the run's own (`linuxSessionProblem`), so
 * `DISPLAY` and `DBUS_SESSION_BUS_ADDRESS` are kept, and a Wayland session the
 * shell names is left out: the app opens its window on that X server.
 */
export function launchPlace(
  dir: string,
  platform = process.platform,
  inherited = appEnv(),
): { env: NodeJS.ProcessEnv; cwd: string } {
  const home = join(dir, "home");
  const tmp = join(dir, "tmp");
  const cwd = join(dir, "work");
  for (const folder of [home, tmp, cwd]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const env = { ...inherited };
  if (platform === "win32") {
    for (const key of Object.keys(env)) {
      if (/^(HOME|TMPDIR|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA)$/i.test(key))
        delete env[key];
    }
    const drive = win32.parse(home).root.replace(/[\\/]$/, "");
    env.USERPROFILE = home;
    env.HOMEDRIVE = drive;
    env.HOMEPATH = home.slice(drive.length);
    env.APPDATA = join(home, "AppData", "Roaming");
    env.LOCALAPPDATA = join(home, "AppData", "Local");
    for (const folder of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(folder, { recursive: true });
  }
  if (platform === "darwin") env.CFFIXED_USER_HOME = home;
  if (platform === "linux") {
    for (const key of ["WAYLAND_DISPLAY", "XDG_SESSION_TYPE"]) delete env[key];
    const folders = {
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      XDG_RUNTIME_DIR: join(dir, "runtime"),
    };
    for (const [key, folder] of Object.entries(folders)) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      env[key] = folder;
    }
  }
  return { env: { ...env, HOME: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, cwd };
}

/** The exit of each packaged app this run started, recorded the moment it was spawned. */
const exits = new WeakMap<ChildProcess, Promise<void>>();
export function recordExit(child: ChildProcess): ChildProcess {
  exits.set(child, new Promise((resolve) => child.once("exit", () => resolve())));
  return child;
}

/**
 * Writes the app's exit status to `file` as it exits, for the test that quits
 * it: that test runs in a worker, and only this runner, which started the app,
 * sees how it ended.
 */
export function reportExit(child: ChildProcess, file: string): void {
  child.once("exit", (code, signal) => {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify({ code, signal }));
      renameSync(`${file}.tmp`, file);
    } catch {
      // The run's folder is removed once the app is gone; no test reads it after that.
    }
  });
}

/**
 * Whether the recorded app exited within `ms`, by the exit event recorded at
 * its spawn, so its exit code or signal is known once this says it did. A PID
 * that is gone is not enough: Windows can end the process before Node reports
 * how it ended, and its exit code reads null until then.
 */
export async function exitedWithin(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const deadline = setTimeout(() => resolve(false), ms);
    exits.get(child)?.then(() => {
      clearTimeout(deadline);
      resolve(true);
    });
  });
}

/**
 * How long the Windows teardown waits for an exit Node has not reported yet,
 * only when a failed overlay check's report needs it.
 */
const LAST_EXIT_MS = 1_000;

/** What was wrong with how the Windows app quit once asked to close, or null if it exited 0 within 15 seconds. */
export async function windowsQuitProblem(child: ChildProcess): Promise<string | null> {
  if (!(await exitedWithin(child, 15_000))) {
    return `the app (pid ${child.pid}) did not quit within 15 seconds`;
  }
  return child.exitCode === 0 ? null : `the app exited with ${child.exitCode ?? child.signalCode}`;
}

/**
 * The packaged app's launch arguments: its own data folder, the debugging
 * port this check drives it over, always a sandbox, and the checkout whose
 * run records prove the sandbox's instance (a packaged app has no checkout of
 * its own). Nothing may automate a packaged app without a sandbox: such an
 * app would be a person's, and look at the real computer.
 */
export function launchArgs(userData: string, sandbox: string, checkout: string): string[] {
  return [
    `--user-data-dir=${userData}`,
    "--remote-debugging-port=0",
    `--clawtrate-setup-sandbox=${sandbox}`,
    `--clawtrate-setup-checkout=${checkout}`,
  ];
}

/** This checkout, as its run records name it. */
export const CHECKOUT = realpathSync(ROOT);

/**
 * The sandbox the app's look on this computer is given (docs/development/setup.md):
 * a private run folder whose description names this run's instance and its
 * current run. On Windows the look reads nothing and no instance runs, so the
 * description there names none that is running. Its folders are this
 * account's alone whatever the umask: the app refuses to keep updates under a
 * folder another account can write to.
 */
export function setupSandbox(dir: string, instance: string): { file: string; appData: string } {
  const parent = join(dir, "setup");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const sandbox = writeSandbox({ instance, parent, run: "0".repeat(48) });
  // The app keeps its data in the sandbox's own folder; the check passes and reads that one.
  return { file: sandbox.file, appData: realpathSync.native(sandbox.appData) };
}

export default async function globalSetup(config: FullConfig) {
  if (process.platform === "win32")
    return windowsSetup(config.projects.map(({ outputDir }) => outputDir));
  if (process.platform === "linux") return linuxSetup();
  if (process.platform !== "darwin")
    throw new Error("the launch check runs on macOS, Windows and Linux");
  const app = packagedApp();
  if (!existsSync(app)) throw new Error(`${app} does not exist. Check the packaged app path.`);
  return withCheckBundle(bundleIdentifier(app), (domain) => macSetup(app, domain));
}

async function macSetup(app: string, domain: string) {
  // Forgotten by every way this run ends.
  return posixSetup(app, { domain, forget: preferencesForgetter(domain) });
}

/**
 * The Linux run, as the macOS one with no preferences kept outside the data
 * folder. Its session is checked before anything is built or started.
 */
async function linuxSetup() {
  const problem = linuxSessionProblem(process.env);
  if (problem) throw new Error(problem);
  const app = packagedApp();
  const exe = packagedExecutable(app);
  if (!existsSync(exe)) throw new Error(`${exe} does not exist. Check the packaged app path.`);
  return posixSetup(app, null);
}

/** The text of the app's log, or nothing when it has none. */
function readLog(log: string): string {
  try {
    return readFileSync(log, "utf8");
  } catch {
    return "";
  }
}

/**
 * The run on macOS and Linux. `preferences`: on macOS the check build's
 * bundle identifier, and what forgets the preferences macOS keeps by it.
 */
async function posixSetup(
  app: string,
  preferences: { domain: string; forget: () => string | null } | null,
) {
  const run = process.env.CLAWTRATE_E2E_RUN ?? randomBytes(4).toString("hex");
  if (!/^[0-9a-f]{8}$/.test(run)) throw new Error("CLAWTRATE_E2E_RUN must be 8 hex digits");
  const name = `e2e-${run}`;
  process.env.CLAWTRATE_DEV_INSTANCE = name;

  recoverDeadRuns(RECORDS, noInstance);

  const self = processIdentity(process.pid);
  if (self.state !== "alive") throw new Error("could not determine this process's start time");
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: self.identity },
    instances: [],
    host: null,
    dirs: [],
  };
  saveRecord(RECORDS, record);
  let cleaned: string[] | null = null;
  const cleanUpOnce = () => {
    if (cleaned) return cleaned;
    // A test may have recorded a newer build it started on the same data folder.
    const successor = successorAtCleanUp(recordPath(RECORDS, record.run), record.runner);
    if (successor) record.successor = successor;
    return (cleaned = cleanUp(RECORDS, record, noInstance));
  };
  // Forgotten after the app is gone, which cleanUp makes sure of.
  const finish = () => {
    const problems = [...cleanUpOnce()];
    const prefs = preferences?.forget() ?? null;
    if (prefs) problems.push(prefs);
    return problems;
  };
  const onSignal = (signal: NodeJS.Signals) => {
    const problems = finish();
    if (problems.length > 0) console.error(problems.join("\n"));
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("exit", () => void finish());

  const listenersBefore = protectedListeners();
  let appProcess: ChildProcess | null = null;
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dir);
  saveRecord(RECORDS, record);
  // The sandbox's data folder once it is written; nothing of the app's runs before that.
  let userData = join(realpathSync.native(dir), "user-data");
  // What the app writes to its output, its log, kept beside its data folder for the checks.
  const log = join(dir, "app.log");

  const teardown = async () => {
    const problems: string[] = [];
    // On Linux, the app and every process under it as the quit begins: Chromium's zygotes
    // don't name the data folder, so only this finds them.
    let tree: TreeProcess[] = [];
    // Quit the app the way the system does at logout, and wait for it and its helpers.
    if (appProcess && appProcess.exitCode === null && appProcess.signalCode === null) {
      if (process.platform === "linux") tree = processTree(appProcess.pid!);
      appProcess.kill("SIGTERM");
      if (!(await exitedWithin(appProcess, 15_000))) {
        // The graceful shutdown failed: that is reported, and only the recorded app is ended,
        // by its handle, which Node keeps until it has reported the exit.
        problems.push(`the app (pid ${appProcess.pid}) did not quit within 15 seconds`);
        appProcess.kill("SIGKILL");
      }
    }
    const running = () => [...new Set([...processesUsing(userData), ...stillRunning(tree)])];
    for (let i = 0; i < 50 && running().length > 0; i += 1) await sleep(200);
    const left = running();
    if (left.length > 0) problems.push(`app processes still running: ${left.join(", ")}`);
    problems.push(...finish());
    const listenersAfter = protectedListeners();
    if (listenersAfter.join("\n") !== listenersBefore.join("\n")) {
      problems.push(
        `the listeners on ports ${FORBIDDEN_PORTS.join(", ")} changed:\n` +
          `before: ${listenersBefore.join("; ") || "none"}\nafter: ${listenersAfter.join("; ") || "none"}`,
      );
    }
    if (problems.length > 0) throw new Error(problems.join("\n"));
    console.log(
      preferences
        ? `Quit the packaged app, removed ${dir}, and forgot ${preferences.domain}'s preferences`
        : `Quit the packaged app and removed ${dir}`,
    );
  };

  try {
    const logFd = openSync(log, "a", 0o600);
    record.hostPending = true;
    saveRecord(RECORDS, record);
    const written = setupSandbox(dir, name);
    const sandbox = written.file;
    userData = written.appData;
    process.env.CLAWTRATE_PACKAGED_SANDBOX = sandbox;
    const place = launchPlace(dir);
    process.env.CLAWTRATE_PACKAGED_PLACE = dir;
    const gated = gatedSpawn(
      spawn,
      packagedExecutable(app),
      launchArgs(userData, sandbox, CHECKOUT),
      {
        cwd: place.cwd,
        env: place.env,
        stdio: ["ignore", logFd, logFd],
      },
    );
    appProcess = recordExit(gated.child);
    const exitFile = join(dir, "app-exit.json");
    reportExit(appProcess, exitFile);
    const found = processIdentity(appProcess.pid!);
    if (found.state !== "alive") {
      gated.abort();
      throw new Error("could not record the app's process");
    }
    record.host = { pid: appProcess.pid!, identity: found.identity };
    delete record.hostPending;
    saveRecord(RECORDS, record);
    gated.release();

    const port = await debuggingPort(userData, appProcess);
    process.env.CLAWTRATE_PACKAGED_CDP = `http://127.0.0.1:${port}`;
    process.env.CLAWTRATE_PACKAGED_APP = app;
    process.env.CLAWTRATE_PACKAGED_USER_DATA = userData;
    process.env.CLAWTRATE_PACKAGED_PID = String(appProcess.pid);
    process.env.CLAWTRATE_PACKAGED_LOG = log;
    process.env.CLAWTRATE_PACKAGED_EXIT = exitFile;
    if (preferences) process.env.CLAWTRATE_PACKAGED_BUNDLE_ID = preferences.domain;
    process.env.CLAWTRATE_PACKAGED_RECORD = recordPath(RECORDS, record.run);
  } catch (error) {
    // Read before the teardown removes the run's folder, and the log with it.
    const refused = process.platform === "linux" ? sandboxRefusal(readLog(log)) : null;
    await teardown().catch((problem: unknown) => console.error(String(problem)));
    throw refused ? new Error(`${(error as Error).message ?? String(error)}: ${refused}`) : error;
  }
  return teardown;
}

/** " (CODE)" for an error whose code is a bare system name, else nothing: its text may name paths. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? ` (${code})` : "";
}

/**
 * The Windows run: the packaged app alone, with a temporary data folder. No
 * development gateway runs on Windows, so there are no instances, no run
 * record and no listeners to protect. The app is asked to close the way
 * Windows asks at sign-out (a close message to its windows), and the run
 * fails if it or a helper is still running 15 seconds later. The app, if it
 * still runs then, is ended by its handle; nothing is ended by PID, so a helper
 * or any other process still listed with its data folder fails the run, named
 * by PID for a person to check. How the app had ended by then goes beside any
 * taskbar overlay report in `outputDirs`.
 */
async function windowsSetup(outputDirs: string[]) {
  const app = packagedApp();
  const exe = packagedExecutable(app);
  if (!existsSync(exe)) throw new Error(`${exe} does not exist. Run \`pnpm package:win\` first.`);
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  // The sandbox's data folder once it is written.
  let userData = join(realpathSync.native(dir), "user-data");
  let appProcess: ChildProcess | null = null;

  /**
   * Ends whatever is left of the app and removes the folder, and returns what
   * it could not do. Synchronous, for the exit handler too. The app itself is
   * ended only by its handle, and only while it has a PID and Node has not
   * reported its exit: Node holds the process open until then, so the handle
   * reaches no other. Once it has, the app's PID may be another program's, so
   * the app is left alone, under its PID in the process list too. A spawn that
   * failed has no PID, and no exit field set until Node reports why a tick
   * later; Node 24's kill of it throws. Nothing else is ended: a process the
   * list shows with the run's data folder in its command line, a helper's or
   * the app's own PID after Node reported its exit included, may be any
   * program's, since a command line says only how a process was started and
   * a PID can be reused. Each still listed, other than the app while Node
   * holds it, is reported by PID alone, never by its command line, and may
   * need ending by hand.
   * If Windows refuses to end the app, Node throws, or raises an error event,
   * which the wait for the app's start may be listening for too: either is
   * reported once, by its code alone, since its text may name paths, and the
   * folder is still removed. A removal that throws failed, however the folder
   * reads afterwards: Windows can deny a look at one it would not remove.
   */
  let finished = false;
  const finish = (): string[] => {
    if (finished) return [];
    finished = true;
    const problems: string[] = [];
    let held: number | undefined;
    if (
      appProcess?.pid !== undefined &&
      appProcess.exitCode === null &&
      appProcess.signalCode === null
    ) {
      held = appProcess.pid;
      const faults: unknown[] = [];
      const seen = (error: Error) => faults.push(error);
      appProcess.on("error", seen);
      try {
        appProcess.kill();
      } catch (error) {
        faults.push(error);
      } finally {
        appProcess.off("error", seen);
      }
      if (faults.length > 0)
        problems.push(
          `the app (pid ${appProcess.pid}) could not be ended by its handle${codeOf(faults[0])}`,
        );
    }
    // This is the last look, so a list that cannot be read leaves what runs unknown, and is said so.
    try {
      const left = processesUsing(userData).filter((pid) => pid !== held);
      if (left.length > 0)
        problems.push(
          `processes whose command line names the run's data folder are still running and were not ended: pid ${left.join(", ")}; check them by hand`,
        );
    } catch (error) {
      problems.push(
        `whether any process still names the run's data folder is unknown: the process list could not be read${codeOf(error)}`,
      );
    }
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      if (existsSync(dir)) problems.push(`${dir} could not be removed`);
    } catch (error) {
      problems.push(`the run's folder could not be removed${codeOf(error)}`);
    }
    return problems;
  };
  // Nothing is left to throw to at exit: what cleanup could not do is printed and fails the run.
  process.on("exit", () => {
    const problems = finish();
    for (const problem of problems) console.error(problem);
    if (problems.length > 0 && !process.exitCode) process.exitCode = 1;
  });

  /** How the app had ended before and after it was asked to close, for a failed overlay check's report. */
  const exits: Omit<TeardownExit, "lastReported"> = {
    beforeClose: "not reported",
    afterClose: "not asked",
  };
  const closeAndCheck = async () => {
    const problems: string[] = [];
    if (appProcess) exits.beforeClose = exitOf(appProcess);
    if (appProcess && (appProcess.exitCode !== null || appProcess.signalCode !== null)) {
      // The app must still be running when it is asked to close. One that ended by
      // itself, cleanly or not, did not "stay up and close when asked".
      problems.push(
        `the app exited before it was asked to close, with ${appProcess.exitCode ?? appProcess.signalCode}`,
      );
    } else if (appProcess) {
      const refused = askToClose(appProcess.pid!);
      if (refused) problems.push(`asking the app to close failed: ${refused}`);
      else {
        const problem = await windowsQuitProblem(appProcess);
        if (problem) problems.push(problem);
        exits.afterClose = exitOf(appProcess);
      }
    }
    // The helpers' 10 seconds by the clock, each look's own time in them: a look may take
    // only what is left, a pause of 200 ms only what is left after it, and neither starts
    // once nothing is. What is still listed then, finish reports. A list that cannot be
    // read, in time or at all, ends the wait, said so by its code alone, and finish still runs.
    const deadline = performance.now() + 10_000;
    try {
      for (;;) {
        const look = Math.floor(deadline - performance.now());
        if (look < 1 || processesUsing(userData, look).length === 0) break;
        const pause = Math.floor(deadline - performance.now());
        if (pause < 1) break;
        await sleep(Math.min(200, pause));
      }
    } catch (error) {
      // A look given only what was left, and ended at that limit, ran out with the 10 seconds.
      const spent =
        (error as NodeJS.ErrnoException).code === "ETIMEDOUT" &&
        Math.floor(deadline - performance.now()) < 1;
      problems.push(
        spent
          ? `the wait for the app's helpers to quit ran its 10 seconds: its last look at the process list did not finish in the time left${codeOf(error)}`
          : `the wait for the app's helpers to quit stopped early: the process list could not be read${codeOf(error)}`,
      );
    }
    problems.push(...finish());
    if (problems.length > 0) throw new Error(problems.join("\n"));
    console.log(`Closed the packaged app and removed ${dir}`);
  };
  // Whatever the checks threw; recording never throws.
  const teardown = async () => {
    try {
      await closeAndCheck();
    } finally {
      const child = appProcess;
      if (child)
        await recordTeardownExit(outputDirs, exits, async () => {
          // Windows can end the app before Node reports it (#326): a short
          // chance for the exit event, for this record alone, judging nothing.
          if (exitOf(child) === "not reported") await exitedWithin(child, LAST_EXIT_MS);
          return exitOf(child);
        });
    }
  };

  try {
    const written = setupSandbox(dir, `e2e-${randomBytes(4).toString("hex")}`);
    const sandbox = written.file;
    userData = written.appData;
    process.env.CLAWTRATE_PACKAGED_SANDBOX = sandbox;
    const place = launchPlace(dir);
    process.env.CLAWTRATE_PACKAGED_PLACE = dir;
    appProcess = recordExit(
      spawn(exe, launchArgs(userData, sandbox, CHECKOUT), {
        cwd: place.cwd,
        env: place.env,
        stdio: ["ignore", "ignore", "inherit"],
      }),
    );
    const exitFile = join(dir, "app-exit.json");
    reportExit(appProcess, exitFile);
    // Node reports a spawn that failed, such as a missing executable, by an error
    // event a tick later and never by an exit: the setup rejects with that error
    // and waits for no debugging port. Both listeners go once either event comes.
    await once(appProcess, "spawn");
    const port = await debuggingPort(userData, appProcess);
    process.env.CLAWTRATE_PACKAGED_CDP = `http://127.0.0.1:${port}`;
    process.env.CLAWTRATE_PACKAGED_APP = app;
    process.env.CLAWTRATE_PACKAGED_USER_DATA = userData;
    process.env.CLAWTRATE_PACKAGED_PID = String(appProcess.pid);
    process.env.CLAWTRATE_PACKAGED_EXIT = exitFile;
  } catch (error) {
    await teardown().catch((problem: unknown) => console.error(String(problem)));
    throw error;
  }
  return teardown;
}
