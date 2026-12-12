// Finding an agent's program on the PATH a session is given, and saying so when it is not there.
import {
  closeSync,
  constants,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, win32 } from "node:path";

/** The agent's program is not on this computer: a turn on it ends `not_found`. */
export class ProgramNotFoundError extends Error {
  override readonly name = "ProgramNotFoundError";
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

/** Where a program is looked for on Windows: this computer's files, or a test's made-up ones. */
export interface LaunchHost {
  readonly platform: NodeJS.Platform;
  /** Whether a file is there; a folder is not one. */
  readonly exists: (path: string) => boolean;
  /** The processor a package's own program is picked for; this computer's when not given. */
  readonly arch?: string;
  /** A launcher's or a manifest's text, at most `LAUNCHER_MAX_BYTES`; undefined when it can't be read. */
  readonly read?: (path: string) => string | undefined;
  /** A file's first `length` bytes or fewer, one character each; undefined when it can't be read. */
  readonly head?: (path: string, length: number) => string | undefined;
  /**
   * The path as the file system resolves it, links followed and each name as on disk; undefined
   * when nothing is there.
   */
  readonly real?: (path: string) => string | undefined;
}

/** A launcher or a manifest is never read past this. */
export const LAUNCHER_MAX_BYTES = 64 * 1024;

export const THIS_HOST: LaunchHost = {
  platform: process.platform,
  arch: process.arch,
  exists: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => {
    try {
      return statSync(path).size > LAUNCHER_MAX_BYTES ? undefined : readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  head: (path, length) => {
    try {
      const file = openSync(path, "r");
      try {
        const bytes = Buffer.alloc(length);
        return bytes.toString("latin1", 0, readSync(file, bytes, 0, length, 0));
      } finally {
        closeSync(file);
      }
    } catch {
      return undefined;
    }
  },
  real: (path) => {
    try {
      return realpathSync.native(path);
    } catch {
      return undefined;
    }
  },
};

/** A Windows path that names its drive or share, so it never resolves against a current folder. */
export const isQualified = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|[\\/]{2})/u.test(path);

/**
 * Each file Windows would find for `command`, in its order: on the PATH's qualified folders (or at
 * its own path, when it has one), with each of PATHEXT's extensions, written in small letters.
 */
function* filesOnWindows(
  command: string,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
): Generator<string> {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
  const extensions = (variable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .toLowerCase()
    .split(";")
    .filter(Boolean);
  const named = win32.extname(command) === "" ? extensions : ["", ...extensions];
  const folders =
    command.includes("\\") || command.includes("/")
      ? [""]
      : (variable("PATH") ?? "").split(";").filter(isQualified);
  for (const folder of folders) {
    for (const extension of named) {
      const candidate = folder ? win32.join(folder, command + extension) : command + extension;
      if (host.exists(candidate)) yield candidate;
    }
  }
}

/**
 * How an agent's npm package is laid out: the script or program its launchers start, as names
 * under the launcher's folder, whether they start it with Node, and the program that start leads
 * to, from where that script or program really is.
 */
export interface WindowsPackage {
  readonly entry: readonly string[];
  readonly script: boolean;
  readonly program: (entry: string, host: LaunchHost) => string | undefined;
}

/** Windows starts these without a shell; anything else is a launcher, or is not started. */
const PROGRAM = /\.(?:exe|com)$/iu;
const LAUNCHER = /\.(?:cmd|bat)$/iu;

/** The lines npm's launcher (cmd-shim 4.1 to 8) starts with. */
const NPM_HEAD = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
];
/** The lines pnpm's launcher (@zkochan/cmd-shim) sets `NODE_PATH` with, for a global package. */
const PNPM_NODE_PATH = [
  "@IF NOT DEFINED NODE_PATH (",
  '  @SET "NODE_PATH={value}"',
  ") ELSE (",
  '  @SET "NODE_PATH={value};%NODE_PATH%"',
  ")",
];
const PNPM_PROGRAM = ['@"%~dp0\\{target}"   %*'];
const PNPM_SCRIPT = [
  '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\{target}" %*',
  ") ELSE (",
  "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
  '  node  "%~dp0\\{target}" %*',
  ")",
];

/**
 * Each launcher npm and pnpm write, whole and line by line, for a package's program or its Node
 * script: `{target}` is the path it starts, under its own folder, and `{value}` a `NODE_PATH`.
 */
const LAUNCHERS: readonly {
  readonly pnpm: boolean;
  readonly script: boolean;
  readonly lines: readonly RegExp[];
}[] = [
  { pnpm: false, script: false, lines: [...NPM_HEAD, '"%dp0%\\{target}"   %*'] },
  {
    pnpm: false,
    script: true,
    lines: [
      ...NPM_HEAD,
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
  },
  { pnpm: true, script: false, lines: ["@SETLOCAL", ...PNPM_PROGRAM] },
  { pnpm: true, script: false, lines: ["@SETLOCAL", ...PNPM_NODE_PATH, ...PNPM_PROGRAM] },
  { pnpm: true, script: true, lines: ["@SETLOCAL", ...PNPM_SCRIPT] },
  { pnpm: true, script: true, lines: ["@SETLOCAL", ...PNPM_NODE_PATH, ...PNPM_SCRIPT] },
].map(({ pnpm, script, lines }) => ({
  pnpm,
  script,
  lines: lines.map(
    (line) =>
      new RegExp(
        `^${line
          .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
          .replaceAll("\\{target\\}", '([^"%:\\r\\n]+)')
          .replaceAll("\\{value\\}", '[^"\\r\\n]*')}$`,
        "u",
      ),
  ),
}));

/**
 * The one path a launcher starts, under its own folder, whether with Node, and whether pnpm wrote
 * it, when its text is exactly one of `LAUNCHERS` and every line that starts something names that
 * same path; otherwise none, so a comment, another command or a second target is never taken for it.
 */
function launcherTarget(
  text: string,
): { target: string; script: boolean; pnpm: boolean } | undefined {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  for (const shape of LAUNCHERS) {
    if (shape.lines.length !== lines.length) continue;
    const matches = shape.lines.map((line, at) => line.exec(lines[at]!));
    if (matches.some((match) => match === null)) continue;
    const targets = new Set(matches.flatMap((match) => match!.slice(1)));
    const { script, pnpm } = shape;
    return targets.size === 1 ? { target: [...targets][0]!, script, pnpm } : undefined;
  }
  return undefined;
}

/**
 * Where pnpm 11 puts a global package, from its launcher in `<home>\bin`: one install folder in
 * `..\global\v<n>`, then the package's entry. Nothing else above that folder is ever taken.
 */
const PNPM_GLOBAL = /^\.\.\\global\\(v\d+)\\(?!\.{1,2}\\)[^\\/]+\\(.+)$/iu;

/**
 * The folders a launcher's package and the program it leads to must be in, as the file system
 * resolves them, when the path it starts ends in `pkg`'s entry: its own folder; or, for pnpm 11's
 * global launcher in a folder named `bin`, its home's `global\v<n>` and `store\v<n>\links`, where
 * the install folder's link leads. Each of those is taken only where it is in its home, as the file
 * system resolves that home: one that is a link, or is reached through one, leads elsewhere and is
 * not a fence. Undefined when it starts something else.
 */
function launcherFences(
  folder: string,
  launched: { target: string; pnpm: boolean },
  pkg: WindowsPackage,
  host: LaunchHost,
): string[] | undefined {
  const entry = pkg.entry.join("\\").toLowerCase();
  const global = PNPM_GLOBAL.exec(launched.target);
  if (
    launched.pnpm &&
    global !== null &&
    global[2]!.toLowerCase() === entry &&
    win32.basename(folder).toLowerCase() === "bin"
  ) {
    const home = host.real?.(win32.dirname(folder));
    if (home === undefined) return [];
    const version = global[1]!.toLowerCase();
    return [
      win32.join(home, "global", version),
      win32.join(home, "store", version, "links"),
    ].filter((fence) => host.real?.(fence) === fence);
  }
  return `\\${launched.target}`.toLowerCase().endsWith(`\\${entry}`) ? [folder] : undefined;
}

/** What a Windows program's file starts with; text left in a program's place does not. */
const IMAGE_MARK = "MZ";

/**
 * The program Windows starts for `command` with no shell. A path given must name its drive or
 * share, and only the file Windows finds there is taken. A name is looked for on the PATH, and the
 * first match that is a program, or a launcher leading to one, is taken: a stale or refused
 * launcher ahead of it does not hide it. What is found is always at a qualified path, so it never
 * resolves against the folder a program starts in.
 */
export function windowsProgram(
  command: string,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
  pkg: WindowsPackage,
): string | undefined {
  const given = /[\\/:]/u.test(command);
  if (given && !isQualified(command)) return undefined;
  for (const found of filesOnWindows(command, env, host)) {
    const program = programAt(found, host, pkg);
    if (program !== undefined || given) return program;
  }
  return undefined;
}

/**
 * The program `found` is when it is one; when it is a launcher, the program of `pkg` it leads to;
 * otherwise none. A launcher is a file in its own folder, not a link elsewhere or to a program,
 * before its text is read. Its script or program is a file in its own package, that package is
 * `pkg`'s (`isPackage`), and it and the program it leads to are inside its fences
 * (`launcherFences`); each is compared where the file system resolves it. The program's first
 * bytes are Windows' mark for one (`IMAGE_MARK`), so a package whose program was never put in
 * place does not hide a later one; nothing is run.
 */
function programAt(found: string, host: LaunchHost, pkg: WindowsPackage): string | undefined {
  if (PROGRAM.test(found)) return found;
  if (!LAUNCHER.test(found)) return undefined;
  const folder = win32.dirname(found);
  const launcher = host.real?.(found);
  if (launcher === undefined || !LAUNCHER.test(launcher)) return undefined;
  if (win32.dirname(launcher) !== host.real?.(folder)) return undefined;
  const launched = launcherTarget(host.read?.(found) ?? "");
  if (launched === undefined || launched.script !== pkg.script) return undefined;
  const fences = launcherFences(folder, launched, pkg, host);
  if (fences === undefined) return undefined;
  const inFences = (path: string) => fences.some((fence) => isWithin(fence, path, host));
  const entry = win32.join(folder, launched.target);
  const root = win32.dirname(win32.dirname(entry));
  if (!host.exists(entry) || !inFences(root) || !isWithin(root, entry, host)) return undefined;
  if (!isPackage(root, pkg.entry.slice(0, -2), host)) return undefined;
  const real = host.real?.(entry);
  const program = real === undefined ? undefined : pkg.program(real, host);
  if (program === undefined || !inFences(program)) return undefined;
  const started = host.real?.(program);
  if (started === undefined || !PROGRAM.test(started)) return undefined;
  return host.head?.(started, IMAGE_MARK.length) === IMAGE_MARK ? started : undefined;
}

/**
 * Whether `path` is inside `folder`, both as the file system resolves them, compared exactly: a
 * spelling that resolves elsewhere, or to nothing, is not.
 */
export function isWithin(folder: string, path: string, host: LaunchHost): boolean {
  const root = host.real?.(folder);
  const real = host.real?.(path);
  if (root === undefined || real === undefined) return false;
  return real.startsWith(root.endsWith("\\") ? root : `${root}\\`);
}

/**
 * Whether `folder`, as the file system resolves it, is the package `name` names, as its folders
 * from `node_modules` (`["node_modules", "@openai", "codex"]`), spelled exactly so: where Node
 * takes that package from, as npm and pnpm lay it out, whichever link led there. A link to another
 * package, or to a folder of its name outside `node_modules`, is not.
 */
export function isPackage(folder: string, name: readonly string[], host: LaunchHost): boolean {
  return host.real?.(folder)?.endsWith(`\\${name.join("\\")}`) === true;
}

/**
 * The manifest of the package in `folder`: its `package.json`, a file in that very folder as the
 * file system resolves both, read no further than `LAUNCHER_MAX_BYTES`, when it is a JSON object;
 * otherwise none.
 */
export function packageManifest(
  folder: string,
  host: LaunchHost,
): Readonly<Record<string, unknown>> | undefined {
  const path = win32.join(folder, "package.json");
  const real = host.real?.(path);
  if (!host.exists(path) || real === undefined || win32.dirname(real) !== host.real?.(folder))
    return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(host.read?.(path) ?? "");
  } catch {
    return undefined;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
}

/**
 * A Windows path in its one plain spelling: on a drive or a share, normalized, with no colon past
 * the drive's and no name ending in a dot or a space. `\\?\`, `\\.\`, `..` and streams are not.
 */
const isPlainWindowsPath = (path: string): boolean =>
  /^(?:[A-Za-z]:\\|\\\\[^\\?.])/u.test(path) &&
  win32.normalize(path) === path &&
  !path.slice(2).includes(":") &&
  path.split("\\").every((name) => !/[. ]$/u.test(name));

/**
 * Whether `a` and `b` name the same program as `host`'s system starts it: elsewhere the same text;
 * on Windows, the same path but for case, each in its plain spelling and named as a program
 * (`.exe`, `.com`), and both resolving to the same file. So another case of the same path is the
 * same program where the file system says so, and a launcher or another path leading to it is not.
 */
export function sameProgram(a: string, b: string, host: LaunchHost): boolean {
  if (host.platform !== "win32") return a === b;
  if (a.toLowerCase() !== b.toLowerCase()) return false;
  if (![a, b].every((path) => isPlainWindowsPath(path) && PROGRAM.test(path))) return false;
  const real = host.real?.(a);
  return real !== undefined && real === host.real?.(b);
}
