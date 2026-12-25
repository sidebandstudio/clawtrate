// Finding an agent's program on the PATH a session is given, and saying so when it is not there.
import { closeSync, constants, openSync, readSync, realpathSync, statSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, win32 } from "node:path";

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
 * test's made-up ones. Nothing here runs a file.
 */
export interface WindowsFiles {
  /** Whether a regular file is at `path`, links followed. */
  readonly isFile: (path: string) => boolean;
  /**
   * `path` as the file system resolves it, links and junctions followed and each name as on disk;
   * undefined when nothing is there.
   */
  readonly real: (path: string) => string | undefined;
  /** At most `length` bytes from the start of the file; undefined when it can't be read. */
  readonly head: (path: string, length: number) => Uint8Array | undefined;
}

export const THESE_FILES: WindowsFiles = {
  isFile: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  real: (path) => {
    try {
      return realpathSync.native(path);
    } catch {
      return undefined;
    }
  },
  head: (path, length) => {
    try {
      const file = openSync(path, "r");
      try {
        const bytes = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
          const read = readSync(file, bytes, got, length - got, got);
          if (read === 0) break;
          got += read;
        }
        return bytes.subarray(0, got);
      } finally {
        closeSync(file);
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
const isQualified = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|[\\/]{2})/u.test(path);

/** A launcher is never read past this. */
export const LAUNCHER_MAX_BYTES = 64 * 1024;

/** The lines of npm's launcher for a package's program, as cmd-shim 8 (npm 11) writes it. */
const NPM_LAUNCHER = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  '"%dp0%\\{target}"   %*',
];
/** pnpm's (@zkochan/cmd-shim), with no `NODE_PATH` (pnpm 11's global one) and with one. */
const PNPM_LAUNCHER = ["@SETLOCAL", '@"%~dp0\\{target}"   %*'];
const PNPM_NODE_PATH_LAUNCHER = [
  "@SETLOCAL",
  "@IF NOT DEFINED NODE_PATH (",
  '  @SET "NODE_PATH={value}"',
  ") ELSE (",
  '  @SET "NODE_PATH={value};%NODE_PATH%"',
  ")",
  '@"%~dp0\\{target}"   %*',
];

/**
 * Each launcher as a pattern for each of its lines. `{target}` is the path it starts, below its own
 * folder: no quote, `%`, colon or forward slash, so cmd.exe would read it as written.
 */
const LAUNCHERS: readonly (readonly RegExp[])[] = [
  NPM_LAUNCHER,
  PNPM_LAUNCHER,
  PNPM_NODE_PATH_LAUNCHER,
].map((lines) =>
  lines.map(
    (line) =>
      new RegExp(
        `^${line
          .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
          .replace("\\{target\\}", '([^"%:/\\r\\n]+)')
          .replaceAll("\\{value\\}", '[^"\\r\\n]*')}$`,
        "u",
      ),
  ),
);

/**
 * The path a launcher starts, when its text is one of `LAUNCHERS` line for line and nothing else;
 * otherwise none, so a launcher with another command in it is never taken.
 */
function launcherTarget(text: string): string | undefined {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  for (const shape of LAUNCHERS) {
    if (shape.length !== lines.length) continue;
    const matches = shape.map((line, at) => line.exec(lines[at]!));
    if (matches.some((match) => match === null)) continue;
    return matches.find((match) => match![1] !== undefined)![1];
  }
  return undefined;
}

/** `path`'s names end with `names`, in any case, as Windows compares names. */
const endsWith = (path: string, names: readonly string[]): boolean =>
  `\\${path}`.toLowerCase().endsWith(`\\${names.join("\\")}`.toLowerCase());

/** `path` is inside `folder`, in any case, as Windows compares names. */
const isInside = (folder: string, path: string): boolean =>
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
function isProgramImage(path: string, files: WindowsFiles): boolean {
  const bytes = files.head(path, PE_HEADER_FURTHEST + PE_START_BYTES);
  if (bytes === undefined || bytes.length < DOS_HEADER_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint16(0, true) !== 0x5a4d) return false;
  const at = view.getUint32(0x3c, true);
  if (at < DOS_HEADER_BYTES || at + PE_START_BYTES > bytes.length) return false;
  const magic = view.getUint16(at + 24, true);
  return view.getUint32(at, true) === 0x4550 && (magic === 0x10b || magic === 0x20b);
}

/**
 * The program an npm or pnpm `launcher` starts, when it is `program`'s, the names of a package's
 * program below `node_modules` (`["@anthropic-ai", "claude-code", "bin", "claude.exe"]`).
 * The launcher starts that program by a path below its own folder, or, for pnpm 11's global
 * launcher in its home's `bin`, by `..\global\…` in that home. Where the file system resolves it,
 * through any link or junction, the program is still inside that folder, still at `program` below
 * a `node_modules`, and starts as a Windows program does (`isProgramImage`). Undefined otherwise.
 */
function launchedProgram(
  launcher: string,
  program: readonly string[],
  files: WindowsFiles,
): string | undefined {
  const text = files.head(launcher, LAUNCHER_MAX_BYTES + 1);
  if (text === undefined || text.length > LAUNCHER_MAX_BYTES) return undefined;
  const target = launcherTarget(Buffer.from(text).toString("utf8"));
  if (target === undefined) return undefined;
  const folder = win32.dirname(launcher);
  const pnpmGlobal =
    /^\.\.\\global\\/iu.test(target) && win32.basename(folder).toLowerCase() === "bin";
  const fence = files.real(pnpmGlobal ? win32.dirname(folder) : folder);
  const real = files.real(win32.join(folder, target));
  if (fence === undefined || real === undefined || !isInside(fence, real)) return undefined;
  const own = ["node_modules", ...program];
  if (!endsWith(real, own) || !files.isFile(real)) return undefined;
  return isProgramImage(real, files) ? real : undefined;
}

/**
 * The program Windows would start for `name`, looked for with no shell: on each folder of the PATH
 * that names its drive or share, in order, `<name>.exe` as it is, then `<name>.cmd` when it is an
 * npm or pnpm launcher of `program`, the program it starts (`launchedProgram`). A launcher that
 * leads nowhere it should is passed over for the next. A folder written in quotes is taken without
 * them. Never a folder relative to the current one, so never a bot's folder.
 */
export function windowsProgramOnPath(
  name: string,
  program: readonly string[],
  env: Readonly<Record<string, string>>,
  files: WindowsFiles,
): string | undefined {
  for (const entry of pathOf(env).split(";")) {
    const folder = entry.replace(/^"(.*)"$/u, "$1");
    if (!isQualified(folder)) continue;
    const direct = win32.join(folder, `${name}.exe`);
    if (files.isFile(direct)) return direct;
    const launcher = win32.join(folder, `${name}.cmd`);
    const found = files.isFile(launcher) ? launchedProgram(launcher, program, files) : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}
