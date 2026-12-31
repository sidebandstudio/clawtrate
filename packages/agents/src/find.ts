// Finding an agent's program on the PATH a session is given, and saying so when it is not there.
import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, win32 } from "node:path";
import type { Clock } from "./clock.ts";

/** The agent's program is not on this computer: a turn on it ends `not_found`. */
export class ProgramNotFoundError extends Error {
  override readonly name = "ProgramNotFoundError";
}

/**
 * The agent's program would not start a session for want of a sign-in, by its protocol's own code
 * for it: the person signs in, then tries again.
 */
export class SignInNeededError extends Error {
  override readonly name = "SignInNeededError";
}

/**
 * The agent's program, as it is on this computer now, can't be held to `answersOnly`: a session
 * asked for with it isn't opened.
 */
export class CantAnswerOnlyError extends Error {
  override readonly name = "CantAnswerOnlyError";
}

/**
 * The agent's program, as it is on this computer now, can't be held to `asksEveryTime`: a session
 * asked for with it isn't opened.
 */
export class CantAskEveryTimeError extends Error {
  override readonly name = "CantAskEveryTimeError";
}

/**
 * On this system the agent offers no session that asks before changes yet (`AcpAgent.asksNotOn`):
 * one asked for isn't opened, and nothing is started.
 */
export class AsksNotYetError extends Error {
  override readonly name = "AsksNotYetError";
  /** The computer it works on doesn't let a bot have full access either. */
  readonly fullNotAllowed: boolean;

  constructor(line: string, fullNotAllowed = false) {
    super(line);
    this.fullNotAllowed = fullNotAllowed;
  }
}

/** How a program doesn't run by the rules of asking first (`TurnFailure`). */
export const RULES_NOT_TAKEN = ["rulesNotTaken", "rulesOverruled"] as const;

/**
 * The agent's program was started and doesn't run by the rules of asking first, so it is given no
 * message. The next turn starts it anew.
 */
export class RulesNotTakenError extends Error {
  override readonly name = "RulesNotTakenError";
  readonly why: (typeof RULES_NOT_TAKEN)[number];

  constructor(why: RulesNotTakenError["why"], message: string) {
    super(message);
    this.why = why;
  }
}

/**
 * What a session can't open for want of: a newer version of the agent's program, for any bot
 * (`runs`) or for one that asks before changes (`asks`); or, for that one, its version, which
 * didn't come in time (`version`).
 */
export const PROGRAM_NEEDS = ["runs", "asks", "version"] as const;
export type ProgramNeeds = (typeof PROGRAM_NEEDS)[number];

/** What the person reads then, of the agent's program `name`, on the computer `on` when it is known. */
export function programNeedsLine(name: string, needs: ProgramNeeds, on?: string): string {
  const there = on === undefined ? "" : ` on ${on}`;
  if (needs === "version") return `Couldn't check ${name}'s version${there}. Try again.`;
  return `Update ${name}${there} to use ${needs === "runs" ? "this bot" : "Ask before changes"}.`;
}

/** The agent's program, as it is on this computer now, can't open a session asked for: `needs`. */
export class ProgramNeedsError extends Error {
  override readonly name = "ProgramNeedsError";
  readonly needs: ProgramNeeds;

  constructor(line: string, needs: ProgramNeeds) {
    super(line);
    this.needs = needs;
  }
}

/**
 * What `look` gives, or `signal`'s reason as soon as it aborts, and before `look` begins when it
 * already has. A file read that never answers can't be ended: nobody waits for it any more.
 */
export async function untilStopped<T>(
  signal: AbortSignal | undefined,
  look: () => Promise<T>,
): Promise<T> {
  if (signal === undefined) return look();
  signal.throwIfAborted();
  const stopped = Promise.withResolvers<never>();
  const stop = (): void => stopped.reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([look(), stopped.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** The PATH of `env`, whatever the case of its name. */
export const pathOf = (env: Readonly<Record<string, string>>): string =>
  Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";

/** A regular file that may be executed: a folder passes `X_OK` too. */
export async function isProgram(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first file named `name` on the PATH's absolute folders that may be executed. */
export async function programOnPath(
  name: string,
  env: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  for (const dir of pathOf(env).split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (await isProgram(candidate)) return candidate;
  }
  return undefined;
}

/**
 * What a look for a program on Windows reads of the files: this computer's (`THESE_FILES`), or a
 * test's made-up ones. Nothing here runs a file. Each read is waited for, never made on the
 * engine's own thread, so a PATH folder on a share that doesn't answer doesn't stop the engine.
 * Several looks stuck at once can still hold up its other file reads: Node reads files on four threads.
 */
export interface WindowsFiles {
  /** Whether a regular file is at `path`, links followed. */
  readonly isFile: (path: string) => Promise<boolean>;
  /**
   * `path` as the file system resolves it, links and junctions followed and each name as on disk;
   * undefined when nothing is there.
   */
  readonly real: (path: string) => Promise<string | undefined>;
  /** At most `length` bytes from the start of the file; undefined when it can't be read. */
  readonly head: (path: string, length: number) => Promise<Uint8Array | undefined>;
}

export const THESE_FILES: WindowsFiles = {
  isFile: async (path) => {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  },
  real: async (path) => {
    try {
      return await realpath(path);
    } catch {
      return undefined;
    }
  },
  head: async (path, length) => {
    try {
      const file = await open(path, "r");
      try {
        const bytes = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
          const { bytesRead } = await file.read(bytes, got, length - got, null);
          if (bytesRead === 0) break;
          got += bytesRead;
        }
        return bytes.subarray(0, got);
      } finally {
        await file.close();
      }
    } catch {
      return undefined;
    }
  },
};

/**
 * A Windows path that names its drive or share. Any other, such as `.`, `bin`, `\tools` or
 * `C:tools`, resolves against a current folder or drive, which may be a bot's.
 */
export const isQualified = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|[\\/]{2})/u.test(path);

/**
 * The folders of the PATH a look on Windows goes through, in order: each that names its drive or
 * share (`isQualified`), one written in quotes taken without them.
 */
export const windowsPathFolders = (env: Readonly<Record<string, string>>): string[] =>
  pathOf(env)
    .split(";")
    .map((entry) => entry.replace(/^"(.*)"$/u, "$1"))
    .filter(isQualified);

/** A launcher is never read past this. */
export const LAUNCHER_MAX_BYTES = 64 * 1024;

/** The start of npm's launchers, as cmd-shim 8 and 9 (npm 11 and 12) write them. */
const NPM_START = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
];
/**
 * pnpm's lines that set `NODE_PATH` (@zkochan/cmd-shim, and pnpm 12's own); pnpm 11's and 12's
 * global launchers have none.
 */
const PNPM_NODE_PATH = [
  "@IF NOT DEFINED NODE_PATH (",
  '  @SET "NODE_PATH={value}"',
  ") ELSE (",
  '  @SET "NODE_PATH={value};%NODE_PATH%"',
  ")",
];
/** pnpm's lines that start a package's Node script with the node.exe beside it, or Node from the PATH. */
const PNPM_SCRIPT = [
  '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\{target}" %*',
  ") ELSE (",
  "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
  '  node  "%~dp0\\{target}" %*',
  ")",
];

/** What a launcher starts: a package's program itself, or its Node script. */
export type LauncherKind = "program" | "script";

/**
 * The launchers npm and pnpm write for a package's program or Node script, each a pattern for each
 * of its lines. `{target}` is the path it starts, below its own folder: no quote, `%`, colon or
 * forward slash, so cmd.exe would read it as written.
 */
const LAUNCHERS: readonly {
  readonly by: "npm" | "pnpm";
  readonly kind: LauncherKind;
  readonly lines: readonly RegExp[];
}[] = (
  [
    ["npm", "program", [...NPM_START, '"%dp0%\\{target}"   %*']],
    // npm 11 (cmd-shim 8).
    [
      "npm",
      "script",
      [
        ...NPM_START,
        "",
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ") ELSE (",
        '  SET "_prog=node"',
        "  SET PATHEXT=%PATHEXT:;.JS;=;%",
        ")",
        "",
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\{target}" %*',
      ],
    ],
    // npm 12 (cmd-shim 9.0.2), which sets PATHEXT on its last line instead.
    [
      "npm",
      "script",
      [
        ...NPM_START,
        "",
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ") ELSE (",
        '  SET "_prog=node"',
        ")",
        "",
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\{target}" %*',
      ],
    ],
    ["pnpm", "program", ["@SETLOCAL", '@"%~dp0\\{target}"   %*']],
    ["pnpm", "program", ["@SETLOCAL", ...PNPM_NODE_PATH, '@"%~dp0\\{target}"   %*']],
    ["pnpm", "script", ["@SETLOCAL", ...PNPM_SCRIPT]],
    ["pnpm", "script", ["@SETLOCAL", ...PNPM_NODE_PATH, ...PNPM_SCRIPT]],
  ] as const
).map(([by, kind, lines]) => ({
  by,
  kind,
  lines: lines.map(
    (line) =>
      new RegExp(
        `^${line
          .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
          .replace("\\{target\\}", '([^"%:/\\r\\n]+)')
          .replaceAll("\\{value\\}", '[^"\\r\\n]*')}$`,
        "u",
      ),
  ),
}));

/**
 * The path a launcher of `kind` starts, and who wrote it, when its text is one of `LAUNCHERS` line
 * for line and nothing else, naming one path wherever it names one; otherwise none, so a launcher
 * with another command in it is never taken.
 */
function launcherTarget(
  text: string,
  kind: LauncherKind,
): { readonly target: string; readonly by: "npm" | "pnpm" } | undefined {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  for (const shape of LAUNCHERS) {
    if (shape.kind !== kind || shape.lines.length !== lines.length) continue;
    const matches = shape.lines.map((line, at) => line.exec(lines[at]!));
    if (matches.some((match) => match === null)) continue;
    const targets = new Set(matches.flatMap((match) => match![1] ?? []));
    if (targets.size === 1) return { target: [...targets][0]!, by: shape.by };
  }
  return undefined;
}

/** `path`'s names end with `names`, in any case, as Windows compares names. */
export const endsWith = (path: string, names: readonly string[]): boolean =>
  `\\${path}`.toLowerCase().endsWith(`\\${names.join("\\")}`.toLowerCase());

/** `path` is inside `folder`, in any case, as Windows compares names. */
export const isInside = (folder: string, path: string): boolean =>
  path.toLowerCase().startsWith(`${folder.replace(/\\$/u, "")}\\`.toLowerCase());

/** A Windows program's headers: `MZ`, and where the DOS header says, `PE\0\0`. */
const DOS_HEADER_BYTES = 64;
const PE_START_BYTES = 4 + 20 + 2;
const PE_HEADER_FURTHEST = 64 * 1024;

/**
 * Whether the file starts as a Windows program does: `MZ`, then where that header says, within
 * its first 64 KiB, `PE\0\0` and the magic of a 32-bit or 64-bit program. Only those bytes are
 * read, and nothing is run. A package whose install script didn't put its program in place holds
 * text there instead.
 */
export async function isProgramImage(path: string, files: WindowsFiles): Promise<boolean> {
  const bytes = await files.head(path, PE_HEADER_FURTHEST + PE_START_BYTES);
  if (bytes === undefined || bytes.length < DOS_HEADER_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint16(0, true) !== 0x5a4d) return false;
  const at = view.getUint32(0x3c, true);
  if (at < DOS_HEADER_BYTES || at + PE_START_BYTES > bytes.length) return false;
  const magic = view.getUint16(at + 24, true);
  return view.getUint32(at, true) === 0x4550 && (magic === 0x10b || magic === 0x20b);
}

/** The file an npm or pnpm launcher starts, and where it may lead (`launchedFile`). */
export interface LaunchedFile {
  /** The file, as the file system resolves it: inside one of `fences`. */
  readonly real: string;
  /** The folders the launcher may not lead out of, as the file system resolves them. */
  readonly fences: readonly string[];
  /** Who wrote the launcher. */
  readonly by: "npm" | "pnpm";
}

/**
 * The file an npm or pnpm `launcher` of `kind` starts. The launcher starts it by a path below its
 * own folder, or, for pnpm's global launcher in its home's `bin` (pnpm 11 and 12), by
 * `..\global\…` in that home, where the file is in the home's `global` or `store`. Where the file
 * system resolves it, through any link or junction, the file is still inside that folder, or those
 * two. Undefined otherwise, or when nothing is there.
 */
export async function launchedFile(
  launcher: string,
  kind: LauncherKind,
  files: WindowsFiles,
): Promise<LaunchedFile | undefined> {
  const text = await files.head(launcher, LAUNCHER_MAX_BYTES + 1);
  if (text === undefined || text.length > LAUNCHER_MAX_BYTES) return undefined;
  const found = launcherTarget(Buffer.from(text).toString("utf8"), kind);
  if (found === undefined) return undefined;
  const folder = win32.dirname(launcher);
  const pnpmGlobal =
    /^\.\.\\global\\/iu.test(found.target) && win32.basename(folder).toLowerCase() === "bin";
  const home = win32.dirname(folder);
  const fences = (
    await Promise.all(
      (pnpmGlobal ? [win32.join(home, "global"), win32.join(home, "store")] : [folder]).map(
        (fence) => files.real(fence),
      ),
    )
  ).filter((fence) => fence !== undefined);
  const real = await files.real(win32.join(folder, found.target));
  if (real === undefined || !fences.some((fence) => isInside(fence, real))) return undefined;
  return (await files.isFile(real)) ? { real, fences, by: found.by } : undefined;
}

/**
 * The program an npm or pnpm `launcher` starts (`launchedFile`), when it is `program`'s, the names
 * of a package's program below `node_modules` (`["@anthropic-ai", "claude-code", "bin",
 * "claude.exe"]`), and starts as a Windows program does (`isProgramImage`). Undefined otherwise.
 */
export async function launchedProgram(
  launcher: string,
  program: readonly string[],
  files: WindowsFiles,
): Promise<string | undefined> {
  const found = await launchedFile(launcher, "program", files);
  if (found === undefined || !endsWith(found.real, ["node_modules", ...program])) return undefined;
  return (await isProgramImage(found.real, files)) ? found.real : undefined;
}

/**
 * The program Windows would start for `name`, looked for with no shell: on each folder of the PATH
 * that names its drive or share (`windowsPathFolders`), in order, `<name>.exe` as it is, then
 * `<name>.cmd` when it is an npm or pnpm launcher of `program`, the program it starts
 * (`launchedProgram`). A launcher that leads nowhere it should is passed over for the next. Never a
 * folder relative to the current one, so never a bot's folder.
 */
export async function windowsProgramOnPath(
  name: string,
  program: readonly string[],
  env: Readonly<Record<string, string>>,
  files: WindowsFiles,
): Promise<string | undefined> {
  for (const folder of windowsPathFolders(env)) {
    const direct = win32.join(folder, `${name}.exe`);
    if (await files.isFile(direct)) return direct;
    const launcher = win32.join(folder, `${name}.cmd`);
    const found = (await files.isFile(launcher))
      ? await launchedProgram(launcher, program, files)
      : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}

/** How long a look may ask for `.bat` launchers, in all the PATH's folders together. */
export const BAT_LAUNCHERS_MS = 2_000;

/**
 * `files` for one search of the PATH for `name`, and whether a launcher Clawtrate doesn't start is
 * there where that search found no program (`isRefused`): a `<name>.cmd` the search met, which it
 * asks for anyway, or a `<name>.bat` in a folder it went through. A `.bat` is asked for only after
 * the search and is never opened. Folders are asked one at a time, and after `BAT_LAUNCHERS_MS` no
 * answer is waited for, so one that never answers changes nothing of what the search found.
 */
export function notingLauncher(name: string, files: WindowsFiles, clock: Clock) {
  let met = false;
  const folders = new Set<string>();
  const isFile = async (path: string) => {
    const there = await files.isFile(path);
    if (win32.basename(path) === `${name}.cmd`) {
      folders.add(win32.dirname(path));
      met ||= there;
    }
    return there;
  };
  const isRefused = async (): Promise<boolean> => {
    if (met || folders.size === 0) return met;
    let late = false;
    const over = clock.sleep(BAT_LAUNCHERS_MS).then(() => {
      late = true;
      return false;
    });
    const askEach = async () => {
      for (const folder of folders) {
        if (late) break;
        if (await files.isFile(win32.join(folder, `${name}.bat`))) return true;
      }
      return false;
    };
    return Promise.race([askEach(), over]);
  };
  return { files: { ...files, isFile }, isRefused };
}
