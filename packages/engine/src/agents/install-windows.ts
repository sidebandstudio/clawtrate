// An install on Windows, as every agent's goes: one at a time for the person, in a new folder that
// only they can write to, with a small fixed environment. What is fetched, how it is checked and
// what is started are the agent's own (`WINDOWS_INSTALLS`). Unlike on a Mac or Linux, the engine
// ends the installer at its time limit and as it closes, and nothing starts once it is closing.
// Every wait here ends with the engine's close and at a limit of its own, and what comes later
// starts nothing.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { HomeInUseError } from "../home.ts";
import { takeHomeLock, type HomeLock } from "../record-switch.ts";
import { identityOf } from "../subscriptions/home.ts";
import type { BotAgent, InstallStep } from "../wire/frames.ts";
import type { InstallerGet } from "./install.ts";
import { variable } from "./installers.ts";
import type { AwayChild, InstallAnswer, SetUpChild, SetUpEnd } from "./setup.ts";
import { installClaude } from "./install-windows-claude.ts";
import { installCodex } from "./install-windows-codex.ts";

/** Off until the screens say what an install does here: then every row on Windows offers none. */
const WINDOWS_INSTALLS_ON: boolean = false;

/** How each agent installs on Windows; the others' rows show their maker's line. */
export const WINDOWS_INSTALLS: WindowsInstalls = { claude: installClaude, codex: installCodex };
export const windowsInstallsNow = (): WindowsInstalls =>
  WINDOWS_INSTALLS_ON ? WINDOWS_INSTALLS : {};
export type WindowsInstalls = Readonly<Partial<Record<BotAgent, WindowsInstall>>>;

type Reason = Extract<InstallAnswer, { result: "failed" }>["reason"];

/** How an agent installs. */
export interface WindowsInstall {
  /** The names of the files it may put in its folder. No other file there is ever removed. */
  readonly files: readonly string[];
  /**
   * Gets the install ready in `at.folder`, and says what to start; or why not, and nothing starts.
   * What it checked has to be what runs: protected from the check until its start, or `release`.
   */
  prepare(at: WindowsAttempt): Promise<WindowsReady | Reason>;
}

/** A program to start. Its environment and its working folder are never the agent's to say. */
export type WindowsLaunch = Pick<ProgramLaunch, "command" | "args">;

/** The installer, checked and ready to start. */
export interface WindowsReady {
  /** One of the install's `files`, in its folder, or Windows' PowerShell. It runs in the home folder. */
  readonly launch: WindowsLaunch;
  /** Why it failed, from how it ended; undefined when it ended well. */
  failed(end: SetUpEnd): Reason | undefined;
  /** Whether it is still protected as it was checked: asked right before its start. */
  isHeld?(): boolean;
  /** Why it failed when Windows wouldn't start it; `cannot-start` when not given. */
  readonly notStarted?: Reason;
  /** Lets go of what kept it as it was checked: called once, after its start or if none comes. */
  release?(): void;
}

/** What an agent's install has to work with. */
export interface WindowsAttempt {
  /** Its own new folder, that only the person can write to. */
  readonly folder: string;
  readonly windows: WindowsPlaces;
  /** Fetches from the maker; Node's own HTTPS when not given. */
  readonly get?: InstallerGet | undefined;
  after(ms: number, fn: () => void): () => void;
  /** Aborts as the engine closes. */
  readonly closing: AbortSignal;
  /** Starts a program that helps, in the folder, ended with the install. It throws once that is over. */
  help(launch: WindowsLaunch): SetUpChild;
  /** The same for one the engine talks with: `pick` takes the line it waits for. */
  talk(launch: WindowsLaunch, pick: (line: string) => string | undefined): AwayChild;
  /** Shows what it does now; `size` is of its download. */
  step(step: InstallStep, size?: string): void;
}

/** Windows' own programs and the fixed variables an install runs with. */
export interface WindowsPlaces {
  readonly powershell: string;
  /** Windows' own tool for a folder's permissions. */
  readonly icacls: string;
  readonly env: Readonly<Record<string, string>>;
}

/** A path on a local drive, plain: no `..`, no stream, nothing a command or a list would split. */
export const isPlainPath = (path: string): boolean =>
  /^[a-z]:\\[^;:"<>|?*]+$/iu.test(path) &&
  win32.normalize(path) === path &&
  ![...path].some((char) => char.charCodeAt(0) < 0x20);

/** Whether `path` is below `folder`. */
function isBelow(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== "" && way.split(sep)[0] !== ".." && !isAbsolute(way);
}

/**
 * Those of this PC; none where Windows' own folder, the profile, the local application data, `home`
 * or the installs' `root` is not a plain path on a drive, `root` isn't in the person's home, which
 * others can't write to, or Windows' programs can't be run. libuv gives a child the engine's own
 * value of each logon variable that its environment lacks, and Node does with
 * `NODE_V8_COVERAGE`, so every one of them is named here, the unused ones empty.
 */
export function windowsPlaces(
  env: Readonly<Record<string, string>>,
  { home, root: installs }: { home: string; root: string },
  canRun: (path: string) => boolean,
  isPlain: (path: string) => boolean = isPlainPath,
  arch: string = process.arch,
): WindowsPlaces | undefined {
  const root = variable(env, "SYSTEMROOT", true) ?? "C:\\Windows";
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  if (![root, profile, local].every(isPlainPath)) return undefined;
  if (![home, installs].every(isPlain) || !isBelow(home, installs)) return undefined;
  const system = win32.join(root, "System32");
  const shell = win32.join(system, "WindowsPowerShell", "v1.0");
  const powershell = win32.join(shell, "powershell.exe");
  const icacls = win32.join(system, "icacls.exe");
  if (!canRun(powershell) || !canRun(icacls)) return undefined;
  const temp = win32.join(local, "Temp");
  return {
    powershell,
    icacls,
    env: {
      SYSTEMROOT: root,
      WINDIR: root,
      SYSTEMDRIVE: root.slice(0, 2),
      USERPROFILE: profile,
      HOMEDRIVE: profile.slice(0, 2),
      HOMEPATH: profile.slice(2),
      USERNAME: "",
      USERDOMAIN: "",
      LOGONSERVER: "",
      APPDATA: win32.join(profile, "AppData", "Roaming"),
      LOCALAPPDATA: local,
      TEMP: temp,
      TMP: temp,
      PATH: `${system};${shell}`,
      // Without it Windows PowerShell finds no program by its name alone.
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      PSModulePath: win32.join(shell, "Modules"),
      COMSPEC: win32.join(system, "cmd.exe"),
      OS: "Windows_NT",
      PROCESSOR_ARCHITECTURE: arch === "arm64" ? "ARM64" : "AMD64",
      NODE_V8_COVERAGE: "",
    },
  };
}

/** How long the look for the program may take, Windows to close a folder, and an agent's own part. */
export const LOOK_LIMIT_MS = 60_000;
export const CLOSE_FOLDER_MS = 10_000;
export const PREPARE_LIMIT_MS = 75 * 60_000;
/** How long a program has to end once it is told to: longer than `SetUpChild.end` tries. */
export const END_MS = 5_000;
/** How often a file that Windows holds for a moment after its program's end is tried again. */
const REMOVE_TRIES = 10;
export const REMOVE_AGAIN_MS = 200;

type After = WindowsAttempt["after"];

/** What `work` brings; undefined once `ms` have passed or `closing` aborts, also if it had before. */
const inTime = <Value>(
  work: Promise<Value>,
  after: After,
  ms: number,
  closing?: AbortSignal,
): Promise<Value | undefined> =>
  new Promise((resolve, reject) => {
    const over = (): void => resolve(undefined);
    const cancel = after(ms, over);
    closing?.addEventListener("abort", over, { once: true });
    if (closing?.aborted === true) over();
    void work.then(resolve, reject).finally(() => {
      cancel();
      closing?.removeEventListener("abort", over);
    });
  });

/**
 * The start that closes an attempt's empty folder: nothing is inherited from the folder above any
 * more. Whoever owns it, which is the person, has everything, and the system, which checks files
 * for viruses, may read. Both go for what is put in it. They are named by SID, as Windows
 * translates the names.
 */
const closeFolder = ({ icacls, env }: WindowsPlaces, folder: string) => ({
  command: icacls,
  args: [folder, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX", "/q"],
  env: { ...env },
  cwd: dirname(folder),
});

/**
 * Which folders lead from `home` to `path`, itself the last, by their identities. With `make`, those
 * that aren't there are made. It throws where one is a link, a junction or no folder.
 */
function foldersTo(home: string, path: string, make = false): string {
  if (!isBelow(home, path)) throw new Error("not in the home folder");
  let at = home;
  return relative(home, path)
    .split(sep)
    .map((name) => {
      at = join(at, name);
      try {
        if (make) mkdirSync(at, { mode: 0o700 });
      } catch (error) {
        if (codeOf(error) !== "EEXIST") throw error;
      }
      const found = lstatSync(at, { bigint: true });
      if (!found.isDirectory()) throw new Error("not a folder");
      return identityOf(found);
    })
    .join(" ");
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/** The person's lock for an agent's install, which every copy of Clawtrate they run takes. */
function takeLock(home: string, agent: BotAgent): HomeLock {
  const folder = join(home, "AppData", "Local", "Clawtrate");
  const name = `${agent}-install.lock`;
  foldersTo(home, folder, true);
  if (lstatSync(join(folder, name), { throwIfNoEntry: false })?.isFile() === false)
    throw new Error("not a file");
  return takeHomeLock(folder, name);
}

/** An attempt's folder, and the folders that led to it as it was made (`foldersTo`). */
interface Made {
  readonly folder: string;
  readonly folders: string;
}

/** What says, beside an attempt's folder, which one was made: a later engine removes no other. */
const madeFile = (folder: string): string => `${folder}.json`;
const MADE_FILE = /^(attempt-([a-z]+)-[A-Za-z0-9]{6})\.json$/;

function makeAttempt(home: string, root: string, agent: BotAgent): Made {
  foldersTo(home, root, true);
  const folder = mkdtempSync(join(root, `attempt-${agent}-`));
  const made = { folder, folders: foldersTo(home, folder) };
  writeFileSync(madeFile(folder), JSON.stringify(made.folders), { flag: "wx", mode: 0o600 });
  return made;
}

/** Whether the attempt's folder is the one that was made, and no link leads to it. */
function isStill(home: string, { folder, folders }: Made): boolean {
  try {
    return foldersTo(home, folder) === folders;
  } catch {
    return false;
  }
}

/** Whether `remove` went well, or there was nothing: tried again while Windows holds a file. */
async function removed(remove: () => void, after: After): Promise<boolean> {
  for (let tries = 1; ; tries += 1) {
    try {
      remove();
      return true;
    } catch (error) {
      if (codeOf(error) === "ENOENT") return true;
      if (!["EBUSY", "EPERM", "EACCES"].includes(String(codeOf(error)))) return false;
      if (tries === REMOVE_TRIES) return false;
    }
    await new Promise<void>((resolve) => after(REMOVE_AGAIN_MS, resolve));
  }
}

/**
 * Removes the attempt: its install's own files, then the folder, which goes only empty. Anything
 * else in it stays, and so does a folder that isn't the one that was made.
 */
async function removeMade(
  home: string,
  made: Made,
  files: readonly string[],
  after: After,
): Promise<void> {
  const { folder } = made;
  const one = (remove: () => void) =>
    removed(() => {
      if (isStill(home, made)) remove();
      else if (existsSync(folder)) throw new Error("not the folder that was made");
    }, after);
  for (const name of files) {
    const path = join(folder, name);
    await one(() => {
      if (lstatSync(path).isFile()) unlinkSync(path);
    });
  }
  if (await one(() => rmdirSync(folder))) await removed(() => unlinkSync(madeFile(folder)), after);
}

/** What an install that an engine before this one didn't end left in `root`, gone. */
export async function removeLeft({
  home,
  root,
  agent,
  files,
  after,
}: Pick<WindowsInstalling, "home" | "root" | "agent" | "after"> & {
  files: readonly string[];
}): Promise<void> {
  if (!existsSync(root)) return;
  let lock;
  try {
    lock = takeLock(home, agent);
  } catch {
    // One runs, and it made one of them; or the lock can't be taken, and nothing is touched.
    return;
  }
  try {
    foldersTo(home, root);
    for (const file of readdirSync(root)) {
      const [, name, of] = MADE_FILE.exec(file) ?? [];
      if (name === undefined || of !== agent) continue;
      const folder = join(root, name);
      const folders = JSON.parse(readFileSync(madeFile(folder), "utf8")) as string;
      await removeMade(home, { folder, folders }, files, after);
    }
  } catch {
    // What can't be read stays.
  } finally {
    lock.release();
  }
}

/** What an install takes from the engine. */
export interface WindowsInstalling extends Pick<
  WindowsAttempt,
  "windows" | "get" | "after" | "closing" | "step"
> {
  readonly agent: BotAgent;
  readonly install: WindowsInstall;
  readonly home: string;
  /** Where attempts' folders are made. */
  readonly root: string;
  start(launch: ProgramLaunch): SetUpChild;
  startTalk(launch: ProgramLaunch, pick: (line: string) => string | undefined): AwayChild;
  /**
   * Looks for the program with a look begun after this call: whether it is there, or undefined when
   * that can't be told.
   */
  isThere(): Promise<boolean | undefined>;
  /** Whether a bot's run that asked for it is over: asked before each start. */
  stopped(): boolean;
  /** Called as the installer starts, and as it has ended or the engine waits for it no more. */
  began(): void;
  ended(): void;
  /** Called when an installer that didn't end when it was told to has ended after all. */
  endedLate(): void;
  /** How long the installer may run. */
  readonly limitMs: number;
}

/**
 * One install, from the look that finds no program to the installer's end: `ran` when that was
 * good, and the look after it says what came of it. `timed-out`: the engine told the installer to
 * end and it hasn't said that it did, so it may still run. Until it has, the lock is kept and
 * nothing is removed.
 */
export async function installOnWindows(
  engine: WindowsInstalling,
): Promise<"ran" | "already" | Reason> {
  const { agent, windows, root, home, install, closing, after } = engine;
  const soon = <Value>(work: Promise<Value>, ms: number) => inTime(work, after, ms, closing);
  const there = await soon(engine.isThere(), LOOK_LIMIT_MS);
  if (there !== false) return there ? "already" : "cannot-start";
  let over = false;
  const mayStart = (): boolean => !over && !closing.aborted && !engine.stopped();
  if (!mayStart()) return "cannot-start";
  let lock: HomeLock;
  try {
    lock = takeLock(home, agent);
  } catch (error) {
    return error instanceof HomeInUseError ? "busy" : "cannot-start";
  }
  /** What was started and hasn't said that it ended. */
  const running = new Set<SetUpChild>();
  const started = <Child extends SetUpChild>(start: () => Child): Child => {
    if (!mayStart()) throw new Error("This install is over.");
    const child = start();
    running.add(child);
    void child.exited.then(() => running.delete(child));
    return child;
  };
  const allEnded = () => Promise.all([...running].map((child) => child.exited));
  let ending: Promise<boolean> | undefined;
  /** Ends the install and what still runs of it, once, and says whether all of that has ended. */
  const endAll = (): Promise<boolean> => {
    over = true;
    return (ending ??= (async () => {
      for (const child of running) void child.end().catch(() => {});
      if (running.size > 0) await inTime(allEnded(), after, END_MS);
      return running.size === 0;
    })());
  };
  let release: (() => void) | undefined;
  const letGo = (): void => {
    const once = release;
    release = undefined;
    try {
      once?.();
    } catch {
      // What held it ends with the install in any case.
    }
  };
  let made: Made | undefined;
  let waits = false;
  try {
    engine.step("fetch");
    const attempt = makeAttempt(home, root, agent);
    made = attempt;
    const { folder } = attempt;
    const closes = started(() => engine.start(closeFolder(windows, folder)));
    if ((await soon(closes.exited, CLOSE_FOLDER_MS))?.code !== 0) return "cannot-start";
    if (!isStill(home, attempt) || !mayStart()) return "cannot-start";
    const fixed = (launch: WindowsLaunch, cwd: string): ProgramLaunch => ({
      ...{ command: launch.command, args: launch.args, env: { ...windows.env }, cwd },
    });
    const preparing = install
      .prepare({
        ...{ folder, windows, after, closing, get: engine.get },
        step: (step, size) => {
          if (!over) engine.step(step, size);
        },
        help: (launch) => started(() => engine.start(fixed(launch, folder))),
        talk: (launch, pick) => started(() => engine.startTalk(fixed(launch, folder), pick)),
      })
      .then((got) => {
        if (typeof got !== "string") release = () => got.release?.();
        if (over) letGo();
        return got;
      });
    const got = await soon(preparing, PREPARE_LIMIT_MS);
    if (got === undefined) return closing.aborted ? "cannot-start" : "too-long";
    if (typeof got === "string") return got;
    const { launch } = got;
    const own = [windows.powershell, ...install.files.map((name) => join(folder, name))];
    if (!own.includes(launch.command)) return "cannot-start";
    const now = await soon(engine.isThere(), LOOK_LIMIT_MS);
    if (now !== false) return now ? "already" : "cannot-start";
    // With no wait from here to the start.
    if (!isStill(home, attempt) || got.isHeld?.() === false) return "cannot-start";
    const child = started(() => engine.start(fixed(launch, home)));
    waits = true;
    const ends = soon(child.exited, engine.limitMs);
    letGo();
    engine.step("place");
    engine.began();
    const end = await ends;
    if (end !== undefined)
      return end.started ? (got.failed(end) ?? "ran") : (got.notStarted ?? "cannot-start");
    const sure = await endAll();
    return closing.aborted ? "cannot-start" : sure ? "too-long" : "timed-out";
  } catch {
    return "cannot-start";
  } finally {
    const all = endAll();
    letGo();
    const tidy = async (): Promise<void> => {
      try {
        if (made !== undefined) await removeMade(home, made, install.files, after);
      } finally {
        lock.release();
      }
    };
    const sure = await all;
    if (waits) engine.ended();
    if (sure) await tidy();
    else
      void allEnded()
        .then(tidy)
        .then(() => engine.endedLate());
  }
}
