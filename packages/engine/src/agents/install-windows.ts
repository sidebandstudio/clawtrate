// An install on Windows, as every agent's goes: one at a time for the person, in a new folder that
// only they can write to, with a small fixed environment. What is fetched, how it is checked and
// what is started are the agent's own (`WINDOWS_INSTALLS`). Unlike on a Mac or Linux, the engine
// ends the installer at its time limit and as it closes, and nothing starts once it is closing.
// One signal says that an install is over: every wait ends with it and at a limit of its own, and
// what comes later starts nothing.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { HomeInUseError } from "../home.ts";
import { isFull } from "../record-copy.ts";
import { takeHomeLock, type HomeLock } from "../record-switch.ts";
import type { BotAgent, InstallStep } from "../wire/frames.ts";
import type { InstallerGet } from "./install.ts";
import { variable } from "./installers.ts";
import type { AwayChild, InstallAnswer, SetUpChild, SetUpEnd } from "./setup.ts";
import { isJobGone, JOB_EMPTY, type Job } from "./install-windows-check.ts";
import { installClaude } from "./install-windows-claude.ts";
import { installCodex } from "./install-windows-codex.ts";
import type { Made, MadeNotes } from "./install-left.ts";

/** Off until the screens say what an install does here: then every row on Windows offers none. */
const WINDOWS_INSTALLS_ON: boolean = false;

/** How each agent installs on Windows; the others' rows show their maker's line. */
export const WINDOWS_INSTALLS: WindowsInstalls = { claude: installClaude, codex: installCodex };
export const windowsInstallsNow = (): WindowsInstalls =>
  WINDOWS_INSTALLS_ON ? WINDOWS_INSTALLS : {};
export type WindowsInstalls = Readonly<Partial<Record<BotAgent, WindowsInstall>>>;

export type InstallReason = Extract<InstallAnswer, { result: "failed" }>["reason"];

/** How an agent installs. */
export interface WindowsInstall {
  /** The names of the files it may put in its folder. No other file there is ever removed. */
  readonly files: readonly string[];
  /**
   * Gets the install ready in `at.folder`, and says what to start; or why not, and nothing starts.
   * What is checked has to be what runs: so the program that `launch` starts checks it, and runs what it
   * holds open or has read by then.
   * A full disk's error it throws as it is, and the answer is `disk-full`.
   */
  prepare(at: WindowsAttempt): Promise<WindowsReady | InstallReason>;
}

/** A program to start. Its environment and its working folder are never the agent's to say. */
export type WindowsLaunch = Pick<ProgramLaunch, "command" | "args">;

/** The installer, ready to start. */
export interface WindowsReady {
  /** One of the install's `files`, in its folder, or Windows' PowerShell. It runs in the home folder. */
  readonly launch: WindowsLaunch;
  /**
   * The job that `launch` joins before anything of the installer runs. A line to its holder ends it,
   * and the holder's own end with `JOB_EMPTY` says that Windows counts no program in it any more.
   */
  readonly job: Job;
  /**
   * Why it failed, from how it ended; undefined when it ended well. Any but `installer-failed` is its
   * own word, and stands: with that one, `WindowsAttempt.checked` says whether the check had passed.
   */
  failed(end: SetUpEnd): InstallReason | undefined;
  /** Why it failed when Windows wouldn't start it; `cannot-start` when not given. */
  readonly notStarted?: InstallReason;
}

/** What an agent's install has to work with. */
export interface WindowsAttempt {
  /** Its own new folder, that only the person can write to. */
  readonly folder: string;
  /** The file there that `launch` leaves once the check has passed, before anything of the installer runs. */
  readonly checked: string;
  readonly windows: WindowsPlaces;
  /** Fetches from the maker; Node's own HTTPS when not given. */
  readonly get?: InstallerGet | undefined;
  after(ms: number, fn: () => void): () => void;
  /** The time in milliseconds: what `after` calls can come late. */
  now(): number;
  /**
   * Aborts when the install is over: as the engine closes, at a Stop, at a time limit and at its
   * end. Whatever the agent waits for has to end with it.
   */
  readonly over: AbortSignal;
  /**
   * Starts a program that helps, in the folder, ended with the install. Helpers start only before the
   * installer runs: it throws from then on, and once the install is over.
   */
  help(launch: WindowsLaunch): SetUpChild;
  /** The same for one the engine talks with: `pick` takes the line it waits for. */
  talk(launch: WindowsLaunch, pick: (line: string) => string | undefined): AwayChild;
  /** Shows what it does now; `size` is of its download. */
  step(step: InstallStep, size?: string): void;
  /** Says that the installer may have changed the person's PATH, and it couldn't be put back. */
  pathLeft(): void;
}

/** Windows' own programs and the fixed variables an install runs with. */
export interface WindowsPlaces {
  readonly powershell: string;
  /** Windows' own tool for a folder's permissions. */
  readonly icacls: string;
  readonly env: Readonly<Record<string, string>> & { readonly TEMP: string };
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
 * Those of this PC; none where Windows' own folder, the profile, the local application data or `home`
 * is not a plain path on a drive, the temporary folder, where installs have theirs, isn't in `home`,
 * which others can't write to, Windows' programs can't be run, or its processor is another kind.
 * libuv gives a child the engine's own value of each logon variable that its environment lacks, and
 * Node does with `NODE_V8_COVERAGE`, so every one of them is named here, the unused ones empty.
 */
export function windowsPlaces(
  env: Readonly<Record<string, string>>,
  home: string,
  canRun: (path: string) => boolean,
  isPlain: (path: string) => boolean = isPlainPath,
  arch: string = process.arch,
): WindowsPlaces | undefined {
  if (arch !== "x64" && arch !== "arm64") return undefined;
  const root = variable(env, "SYSTEMROOT", true) ?? "C:\\Windows";
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  const temp = join(local, "Temp");
  if (![root, profile, local, home].every(isPlain) || !isBelow(home, temp)) return undefined;
  const system = win32.join(root, "System32");
  const shell = win32.join(system, "WindowsPowerShell", "v1.0");
  const powershell = win32.join(shell, "powershell.exe");
  const icacls = win32.join(system, "icacls.exe");
  if (!canRun(powershell) || !canRun(icacls)) return undefined;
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

/**
 * Whether this PC has an ARM processor, by what the engine is built for or by Windows' own emulator
 * for x64 programs, which only such a PC has: under it an x64 engine's `process.arch` says x64.
 * Without a sign of it, it is none.
 */
export const isArm = (
  env: Readonly<Record<string, string>>,
  canRun: (path: string) => boolean,
  arch: string = process.arch,
): boolean =>
  arch === "arm64" ||
  canRun(
    win32.join(variable(env, "SYSTEMROOT", true) ?? "C:\\Windows", "System32", "xtajit64.dll"),
  );

/** How long the look for the program may take, Windows to close a folder, and an agent's own part. */
export const LOOK_LIMIT_MS = 60_000;
export const CLOSE_FOLDER_MS = 10_000;
export const PREPARE_LIMIT_MS = 75 * 60_000;
/** How long a program has to end once it is told to: longer than `SetUpChild.end` tries. */
export const END_MS = 5_000;
/**
 * How long what holds the job has to end it and count, until the engine ends that too. Windows then
 * ends all that is in the job, and nobody has counted. And how often Windows is then asked for the job.
 */
export const COUNT_MS = 60_000;
/** How long the engine's close waits, after `END_MS`, for what holds the job once it ends that. */
export const HOLDER_END_MS = 2_000;
/**
 * How often what Windows holds for a moment after its program's end is tried again, for all of an
 * attempt together. With `END_MS` that is the longest the engine's close waits: about 7 seconds, as
 * with `HOLDER_END_MS`, after which nothing is removed.
 */
export const REMOVE_TRIES = 10;
export const REMOVE_AGAIN_MS = 200;
/** The name of `WindowsAttempt.checked`, which goes with the install's own files. */
const CHECKED = "checked";
/** Why an install is over that took too long. */
const LATE = new Error("It took too long.");

type After = WindowsAttempt["after"];

/** What `work` brings; undefined once `over` has fired, which it does itself after `ms`. */
async function inTime<Value>(
  work: Promise<Value>,
  after: After,
  ms: number,
  over: AbortController,
): Promise<Value | undefined> {
  const { signal } = over;
  const cancel = after(ms, () => over.abort(LATE));
  let stop = (): void => {};
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try {
    const brought = await Promise.race([stopped, work]);
    return signal.aborted ? undefined : (brought as Value);
  } finally {
    cancel();
    signal.removeEventListener("abort", stop);
  }
}

/**
 * The starts that close an attempt's empty folder, one after the other. Windows can have given it
 * entries of its own, as where the folder above passes none on, and `/inheritance:r` takes away only
 * inherited ones. So `/reset` first leaves it nothing but those: it is never more open than it was
 * made. Whoever owns it, which is the person, has everything in the end, and the system, which
 * checks files for viruses, may read. Both go for what is put in it. They are named by SID, as
 * Windows translates the names.
 */
const closeFolder = ({ icacls, env }: WindowsPlaces, folder: string) =>
  [["/reset"], ["/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX"]].map(
    (args) => ({
      command: icacls,
      args: [folder, ...args, "/q"],
      env: { ...env },
      cwd: dirname(folder),
    }),
  );

/**
 * Which folders lead from `home` to `path`, itself the last, by their drives and file numbers alone:
 * a folder's times can move while Windows closes it. With `make`, those that aren't there are made.
 * It throws where one is a link, a junction or no folder.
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
      return `${found.dev}:${found.ino}`;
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

/** A new folder with a random name in the person's temporary one. */
function makeAttempt(home: string, temp: string): Made {
  foldersTo(home, temp, true);
  const folder = mkdtempSync(join(temp, "clawtrate-install-"));
  return { folder, folders: foldersTo(home, folder) };
}

/** Whether the attempt's folder is the one that was made, and no link leads to it. */
function isStill(home: string, { folder, folders }: Made): boolean {
  try {
    return foldersTo(home, folder) === folders;
  } catch {
    return false;
  }
}

/**
 * Removes the attempt: the files its install may put there, then the folder, which goes only empty.
 * The folder was new and only the person can write to it, so a file there with such a name counts as
 * the install's. Anything else stays, and so does a folder that isn't the one that was made. While
 * Windows holds one it is tried again, as often as `budget` still has it, and no more once `stop` has
 * fired. Its note goes then too, unless Windows still held something.
 */
async function removeMade(
  home: string,
  made: Made,
  files: readonly string[],
  after: After,
  notes: MadeNotes,
  budget = { tries: REMOVE_TRIES },
  stop?: AbortSignal,
): Promise<void> {
  let held = false;
  const removed = async (remove: () => void): Promise<void> => {
    for (;;) {
      try {
        // A folder that can't be read now is no other one: that is tried again too.
        if (foldersTo(home, made.folder) === made.folders) remove();
        return;
      } catch (error) {
        if (!["EBUSY", "EPERM", "EACCES"].includes(String(codeOf(error)))) return;
        if (budget.tries === 0 || stop?.aborted === true) {
          held = true;
          return;
        }
        budget.tries -= 1;
      }
      await new Promise<void>((resolve) => {
        const cancel = after(REMOVE_AGAIN_MS, resolve);
        const stopped = (): void => {
          cancel();
          resolve();
        };
        stop?.addEventListener("abort", stopped, { once: true });
      });
    }
  };
  for (const name of [...files, CHECKED]) {
    const path = join(made.folder, name);
    await removed(() => {
      if (lstatSync(path).isFile()) unlinkSync(path);
    });
  }
  await removed(() => rmdirSync(made.folder));
  if (!held) notes.drop(made);
}

/**
 * Clears what earlier installs left, as an engine starts: the folders `notes` names, each only while
 * it is still the very one that was made. Those of an agent whose install runs now, in another copy
 * of Clawtrate too, are left for the next start, and so is what Windows still holds after
 * `REMOVE_TRIES` for all of them together, or as the engine closes. One noted with its job waits
 * until Windows has that no more (`askForJob`).
 */
export async function clearLeft(
  home: string,
  notes: MadeNotes,
  installs: WindowsInstalls,
  after: After,
  closing: AbortSignal,
): Promise<void> {
  const budget = { tries: REMOVE_TRIES };
  for (const { agent, ...made } of notes.all()) {
    const files = installs[agent as BotAgent]?.files;
    if (files === undefined || made.job !== undefined) continue;
    let lock: HomeLock | undefined;
    try {
      lock = takeLock(home, agent as BotAgent);
      await removeMade(home, made, files, after, notes, budget, closing);
    } catch {
      // What couldn't be cleared now stays noted.
    } finally {
      lock?.release();
    }
  }
}

/** What an install takes from the engine. */
export interface WindowsInstalling extends Pick<
  WindowsAttempt,
  "windows" | "get" | "after" | "now" | "step" | "pathLeft"
> {
  readonly agent: BotAgent;
  readonly install: WindowsInstall;
  readonly home: string;
  /** Where its folder is noted while it is there. */
  readonly notes: MadeNotes;
  /** Aborts as the engine closes. */
  readonly closing: AbortSignal;
  /** Aborts at a Stop of the bot's run that asked for it, which counts while `stopped` says so. */
  readonly stop?: AbortSignal | undefined;
  /** Whether that run is stopped and no person waits for the install too. */
  stopped(): boolean;
  start(launch: ProgramLaunch): SetUpChild;
  startTalk(launch: ProgramLaunch, pick: (line: string) => string | undefined): AwayChild;
  /**
   * Looks for the program with a look begun after this call, and none once `over` has fired:
   * whether it is there, or undefined when that can't be told.
   */
  isThere(over: AbortSignal): Promise<boolean | undefined>;
  /**
   * Called as the installer starts, and as it has ended or the engine waits for it no more: `runs`
   * says that it hasn't ended.
   */
  began(): void;
  ended(runs: boolean): void;
  /**
   * Called once when an installer that hadn't ended has after all: all of it is counted, or Windows
   * has its job no more.
   */
  endedLate(): void;
  /** Takes what goes on after the answer, which the engine's close waits for. */
  owns(work: Promise<void>): void;
  /** How long the installer may run. */
  readonly limitMs: number;
}

/**
 * Asks Windows for the job `name` at each `ask` and every `COUNT_MS` from then on, one question at a
 * time, until Windows has it no more, and `gone` then follows; or until `stop`, or the engine's close.
 */
export function askForJob(
  engine: Pick<
    WindowsInstalling,
    "windows" | "home" | "now" | "after" | "closing" | "startTalk" | "owns"
  >,
  name: string,
  gone: () => Promise<void>,
): { ask(): void; stop(): void } {
  const { windows, home, now, after, closing } = engine;
  let over = closing.aborted;
  let cancel = (): void => {};
  /** What asks for the job, until it has ended. */
  let asks: AwayChild | undefined;
  const stop = (): void => {
    over = true;
    cancel();
  };
  closing.addEventListener("abort", stop, { once: true });
  const talk: WindowsAttempt["talk"] = ({ command, args }, pick) => {
    const child = engine.startTalk({ command, args, env: { ...windows.env }, cwd: home }, pick);
    asks = child;
    void child.exited.then(() => (asks = undefined));
    return child;
  };
  const askOn = async (): Promise<void> => {
    cancel();
    if (over) return;
    cancel = after(COUNT_MS, ask);
    if (asks !== undefined) return;
    const at = { windows, now, after, over: closing, talk };
    if (!(await isJobGone(at, name, END_MS).catch(() => false))) return;
    stop();
    await gone();
  };
  const ask = (): void => engine.owns(askOn());
  return { ask, stop };
}

/**
 * One install, from the look that finds no program to the installer's end: `ran` when that was
 * good, and the look after it says what came of it. That one, `installer-failed`, `too-long` and
 * `timed-out` say that the check had passed, and no other does. `timed-out`: not all that the installer
 * started is known to have ended, though the engine ended its job, so some of it may still run. Until all
 * of it has, the lock is kept and nothing is removed, whatever the answer.
 */
export async function installOnWindows(
  engine: WindowsInstalling,
): Promise<"ran" | "already" | InstallReason> {
  const { agent, windows, home, install, notes, closing, after, now } = engine;
  /** Fires once, when the install is over: every wait, look and start here ends with it. */
  const over = new AbortController();
  const { signal } = over;
  let installer: SetUpChild | undefined;
  /** Its job, and whether all that ran in it is known to have ended. */
  let job: Job | undefined;
  let empty: Promise<boolean> = Promise.resolve(true);
  /** Whether a program of the installer's may still run. */
  let left = false;
  const close = (): void => over.abort();
  // From the installer's start on, a Stop ends nothing.
  const stop = (): void => {
    if (installer === undefined && engine.stopped()) over.abort();
  };
  closing.addEventListener("abort", close, { signal });
  engine.stop?.addEventListener("abort", stop, { signal });
  if (closing.aborted) close();
  stop();
  /** When the time of the step under way, or of the last one, is up. */
  let until = Infinity;
  /** Whether the install is over, also when the timer that says so comes late. */
  const isOver = (): boolean => {
    if (now() >= until) over.abort(LATE);
    return signal.aborted;
  };
  /** What a step before the installer's start brings. */
  const soon = async <Value>(work: () => Promise<Value>, ms: number) => {
    if (isOver()) return undefined;
    until = now() + ms;
    const brought = await inTime(work(), after, ms, over);
    return isOver() ? undefined : brought;
  };
  const isThere = () => soon(() => engine.isThere(signal), LOOK_LIMIT_MS);
  /** What was started and hasn't said that it ended. */
  const running = new Set<SetUpChild>();
  const started = <Child extends SetUpChild>(start: () => Child): Child => {
    // In this order: a helper that comes late is refused before it can end the install.
    if (installer !== undefined || isOver()) throw new Error("This install is over.");
    const child = start();
    running.add(child);
    void child.exited.then(() => running.delete(child));
    return child;
  };
  const allEnded = async (): Promise<boolean> => {
    await Promise.all([...running].map((child) => child.exited));
    return await empty;
  };
  let ending: Promise<unknown> | undefined;
  /** Ends the install and what still runs of it, once, and waits a while for that. */
  const endAll = (): Promise<unknown> => {
    over.abort();
    return (ending ??= (async () => {
      // The job's holder is asked, and not ended yet: without it nobody can count what still runs.
      job?.holder.write("\n");
      for (const child of running) if (child !== job?.holder) void child.end().catch(() => {});
      if (running.size > 0 || left) await inTime(allEnded(), after, END_MS, new AbortController());
    })());
  };
  let lock: HomeLock | undefined;
  let made: Made | undefined;
  const fixed = (launch: WindowsLaunch, cwd: string): ProgramLaunch => ({
    ...{ command: launch.command, args: launch.args, env: { ...windows.env }, cwd },
  });
  try {
    const there = await isThere();
    if (there !== false) return there ? "already" : "cannot-start";
    lock = takeLock(home, agent);
    engine.step("fetch");
    const attempt = makeAttempt(home, windows.env.TEMP);
    made = attempt;
    // Before anything is in it.
    notes.keep(agent, attempt);
    const { folder } = attempt;
    const checked = join(folder, CHECKED);
    for (const launch of closeFolder(windows, folder)) {
      const closes = started(() => engine.start(launch));
      if ((await soon(() => closes.exited, CLOSE_FOLDER_MS))?.code !== 0) return "cannot-start";
      if (!isStill(home, attempt)) return "cannot-start";
    }
    const preparing = () =>
      install.prepare({
        ...{
          folder,
          checked,
          windows,
          after,
          now,
          over: signal,
          get: engine.get,
          pathLeft: engine.pathLeft,
        },
        step: (step, size) => {
          if (!signal.aborted) engine.step(step, size);
        },
        help: (launch) => started(() => engine.start(fixed(launch, folder))),
        talk: (launch, pick) => started(() => engine.startTalk(fixed(launch, folder), pick)),
      });
    const got = await soon(preparing, PREPARE_LIMIT_MS);
    if (got === undefined) return "cannot-start";
    if (typeof got === "string") return got;
    const { launch } = got;
    const own = [windows.powershell, ...install.files.map((name) => join(folder, name))];
    if (!own.includes(launch.command)) return "cannot-start";
    const still = await isThere();
    if (still !== false) return still ? "already" : "cannot-start";
    // With no wait from here to the start.
    if (!isStill(home, attempt)) return "cannot-start";
    if (got.job.holder.isRunning?.() === false) return "cannot-start";
    const notStarted = got.notStarted ?? "cannot-start";
    let child: SetUpChild;
    try {
      child = started(() => engine.start(fixed(launch, home)));
    } catch (error) {
      if (isFull(error) || isOver()) throw error;
      return notStarted;
    }
    installer = child;
    job = got.job;
    left = true;
    empty = Promise.all([child.exited, job.holder.exited]).then(([, { code }]) => {
      left = code !== JOB_EMPTY;
      return !left;
    });
    engine.step("place");
    engine.began();
    const end = await inTime(child.exited, after, engine.limitMs, over);
    const why = end?.started === false ? notStarted : end && got.failed(end);
    await endAll();
    const late = signal.reason === LATE;
    if (end === undefined && !late) return "cannot-start";
    // What the check said stands, however long the rest takes to end.
    if (why !== undefined && why !== "installer-failed") return why;
    if ((late || why !== undefined) && !existsSync(checked))
      return late ? "check-too-long" : "could-not-check";
    if (left) return "timed-out";
    return late ? "too-long" : (why ?? "ran");
  } catch (error) {
    if (isFull(error)) return "disk-full";
    return error instanceof HomeInUseError ? "busy" : "cannot-start";
  } finally {
    await endAll();
    if (installer !== undefined) engine.ended(left);
    let runsOn = left;
    /** Says once that what was left has ended: the program can be there from then on. */
    const freed = (): void => {
      if (runsOn) engine.endedLate();
      runsOn = false;
    };
    let tidied: Promise<void> | undefined;
    const tidy = (): Promise<void> =>
      (tidied ??= (async () => {
        try {
          if (made !== undefined) await removeMade(home, made, install.files, after, notes);
        } finally {
          lock?.release();
        }
      })());
    if (running.size === 0 && !left) await tidy();
    else {
      const asking =
        job &&
        askForJob(engine, job.name, async () => {
          await tidy();
          freed();
        });
      // One that hangs is ended after a while, and then the job's name says whether it is: also where
      // what holds it, or the installer, won't end.
      const cancel = after(COUNT_MS, () => {
        if (!left) return;
        void job!.holder.end().catch(() => {});
        asking!.ask();
      });
      /**
       * The engine's close doesn't wait that long. What holds the job is ended by its own handle, so it
       * is never another program, and Windows then ends the rest. Nobody has counted, so the next start
       * asks for the job before it installs the agent again.
       */
      const endHolder = async (): Promise<void> => {
        cancel();
        if (!runsOn) return;
        notes.keep(agent, { ...made!, job: job!.name });
        void job!.holder.end().catch(() => {});
        await inTime(job!.holder.exited, after, HOLDER_END_MS, new AbortController());
      };
      // The program can be there from then on, whatever else still runs.
      void empty.then((all) => void (all && freed()));
      void allEnded().then((all) => {
        cancel();
        if (!all) return asking!.ask();
        asking?.stop();
        return tidy();
      });
      if (closing.aborted) await endHolder();
      else closing.addEventListener("abort", () => engine.owns(endHolder()), { once: true });
    }
  }
}
