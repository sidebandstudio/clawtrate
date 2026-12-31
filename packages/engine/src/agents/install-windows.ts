// An install on Windows, as every agent's goes: one at a time for the person, in a new folder that
// only they can write to, with a small fixed environment. What is fetched, how it is checked and
// what is started are the agent's own (`WINDOWS_INSTALLS`). Unlike on a Mac or Linux, the engine
// ends the installer at its time limit and as it closes, and nothing starts once it is closing.
import { mkdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { HomeInUseError } from "../home.ts";
import { takeHomeLock } from "../record-switch.ts";
import type { BotAgent, InstallStep } from "../wire/frames.ts";
import { attemptsOf, type InstallerGet } from "./install.ts";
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

/**
 * Gets an agent's install ready in `at.folder`, and says what to start; or why not, and nothing
 * starts. It ends soon after `at.closing` aborts, and leaves nothing it started running but what
 * `release` lets go of.
 */
export type WindowsInstall = (at: WindowsAttempt) => Promise<WindowsReady | Reason>;

/** The installer, checked and ready to start. */
export interface WindowsReady {
  readonly launch: ProgramLaunch;
  /** Why it failed, from how it ended; undefined when it ended well. */
  failed(end: SetUpEnd): Reason | undefined;
  /** Lets go of what kept it as it was checked: called right after its start, or if it isn't started. */
  release?(): void;
}

/** What an agent's install has to work with. */
export interface WindowsAttempt {
  /** Its own new folder, that only the person can write to. It goes once the install is over. */
  readonly folder: string;
  readonly windows: WindowsPlaces;
  /** Fetches from the maker; Node's own HTTPS when not given. */
  readonly get?: InstallerGet | undefined;
  after(ms: number, fn: () => void): () => void;
  /** Aborts as the engine closes. */
  readonly closing: AbortSignal;
  /** Starts a program that helps, ended with the install or the engine. It throws once that closes. */
  help(launch: ProgramLaunch): SetUpChild;
  /** The same for one the engine talks with: `pick` takes the line it waits for. */
  talk(launch: ProgramLaunch, pick: (line: string) => string | undefined): AwayChild;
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
const isPlain = (path: string): boolean =>
  /^[a-z]:\\[^;:"<>|?*]+$/iu.test(path) &&
  win32.normalize(path) === path &&
  ![...path].some((char) => char.charCodeAt(0) < 0x20);

/**
 * Those of this PC; none where Windows' own folder, the profile or the local application data is
 * not a plain path on a drive, or its programs can't be run. libuv gives a child the engine's own
 * value of each logon variable that its environment lacks, so every one of them is named here, the
 * unused ones empty.
 */
export function windowsPlaces(
  env: Readonly<Record<string, string>>,
  home: string,
  canRun: (path: string) => boolean,
  arch: string = process.arch,
): WindowsPlaces | undefined {
  const root = variable(env, "SYSTEMROOT", true) ?? "C:\\Windows";
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  if (![root, profile, local].every(isPlain)) return undefined;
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
    },
  };
}

/** How long Windows has to close a folder to others. */
const CLOSE_FOLDER_MS = 10_000;

/**
 * The start that closes an attempt's empty folder: nothing is inherited from the folder above any
 * more. Whoever owns it, which is the person, has everything, and the system, which checks files
 * for viruses, may read. Both go for what is put in it. They are named by SID, as Windows
 * translates the names.
 */
const closeFolder = ({ icacls, env }: WindowsPlaces, folder: string, cwd: string) => ({
  command: icacls,
  args: [folder, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX", "/q"],
  env: { ...env },
  cwd,
});

/** The person's lock for an agent's install, which every copy of Clawtrate they run takes. */
function takeLock(home: string, agent: BotAgent) {
  const folder = join(home, "AppData", "Local", "Clawtrate");
  mkdirSync(folder, { recursive: true });
  return takeHomeLock(folder, `${agent}-install.lock`);
}

/** An attempt's folder, gone; Windows can hold a program's file for a moment after its end. */
const removeFolder = (folder: string): Promise<void> =>
  rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});

/** What an install that an engine before this one didn't end left in `root`, gone. */
export async function removeLeft(root: string, home: string, agent: BotAgent): Promise<void> {
  const left = attemptsOf(root, agent);
  if (left.length === 0) return;
  let lock;
  try {
    lock = takeLock(home, agent);
  } catch {
    // One runs, and it made one of them.
    return;
  }
  try {
    await Promise.all(left.map(removeFolder));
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
  startTalk: WindowsAttempt["talk"];
  /** Looks for the program now: whether it is there, or undefined when that can't be told. */
  isThere(): Promise<boolean | undefined>;
  /** Asked with no wait before the start: whether a bot's run that asked for it is over. */
  stopped(): boolean;
  /** Called as the installer starts, and as it has ended. */
  began(): void;
  ended(): void;
  /** How long the installer may run. */
  readonly limitMs: number;
}

/**
 * One install, from the look that finds no program to the installer's end: `ran` when that was
 * good, and the look after it says what came of it.
 */
export async function installOnWindows(
  engine: WindowsInstalling,
): Promise<"ran" | "already" | Reason> {
  const { agent, windows, root, closing, after } = engine;
  const there = await engine.isThere();
  if (there !== false) return there ? "already" : "cannot-start";
  let lock;
  try {
    lock = takeLock(engine.home, agent);
  } catch (error) {
    return error instanceof HomeInUseError ? "busy" : "cannot-start";
  }
  const helpers = new Set<SetUpChild>();
  const helped = <Child extends SetUpChild>(start: () => Child): Child => {
    if (closing.aborted) throw new Error("The engine is closing.");
    const child = start();
    helpers.add(child);
    void child.exited.then(() => helpers.delete(child));
    return child;
  };
  const endHelpers = () => Promise.all([...helpers].map((each) => each.end()));
  const endThem = () => void endHelpers();
  closing.addEventListener("abort", endThem, { once: true });
  let folder: string | undefined;
  let ready: WindowsReady | undefined;
  try {
    engine.step("fetch");
    await mkdir(root, { recursive: true, mode: 0o700 });
    folder = await mkdtemp(join(root, `attempt-${agent}-`));
    const closes = helped(() => engine.start(closeFolder(windows, folder!, root)));
    const cancel = after(CLOSE_FOLDER_MS, () => void closes.end());
    const { code } = await closes.exited;
    cancel();
    if (code !== 0) return "cannot-start";
    const got = await engine.install({
      ...{ folder, windows, after, closing },
      get: engine.get,
      step: (step, size) => engine.step(step, size),
      help: (launch) => helped(() => engine.start(launch)),
      talk: (launch, pick) => helped(() => engine.startTalk(launch, pick)),
    });
    if (typeof got === "string") return got;
    ready = got;
    const now = await engine.isThere();
    if (now !== false) return now ? "already" : "cannot-start";
    // With no wait from here to the start.
    if (closing.aborted || engine.stopped()) return "cannot-start";
    const child = engine.start(ready.launch);
    engine.step("place");
    engine.began();
    ready.release?.();
    try {
      const end = await endOf(child, engine);
      if (typeof end === "string") {
        await child.end();
        return end;
      }
      return end.started ? (ready.failed(end) ?? "ran") : "cannot-start";
    } finally {
      engine.ended();
    }
  } catch {
    return "cannot-start";
  } finally {
    closing.removeEventListener("abort", endThem);
    ready?.release?.();
    await endHelpers();
    if (folder !== undefined) await removeFolder(folder);
    lock.release();
  }
}

/** The installer's end, or why the engine ends it: its time is up, or the engine is closing. */
function endOf(
  child: SetUpChild,
  { closing, after, limitMs }: WindowsInstalling,
): Promise<SetUpEnd | Reason> {
  return new Promise((resolve) => {
    const shut = () => resolve("cannot-start");
    closing.addEventListener("abort", shut, { once: true });
    const cancel = after(limitMs, () => resolve("too-long"));
    void child.exited.then((end) => {
      closing.removeEventListener("abort", shut);
      cancel();
      resolve(end);
    });
  });
}
