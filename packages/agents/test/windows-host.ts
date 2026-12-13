// A made-up Windows computer, for the tests that pass the platform in: nothing on this computer
// is looked at, and nothing is ever run.
import { win32 } from "node:path";
import type { LaunchHost } from "../src/find.ts";

/**
 * Only `files` are there, each with its text. A name matches whatever its case, as on a usual
 * Windows volume, and the file system gives it as written here; each of `links` (a junction or a
 * link, from its path to its target's) is followed as Windows follows one. A drive's path written
 * with `\\?\` before it is that path, as the file system resolves it, when it holds no `.` or `..`
 * that Windows would read as a name there. `reads` keeps each path whose text was asked for, as
 * asked, in order. A file read by its bytes gives one for each character of its text.
 */
export function windowsHost(
  files: Readonly<Record<string, string>>,
  links: Readonly<Record<string, string>> = {},
  arch = "x64",
): LaunchHost & { readonly reads: string[] } {
  const reads: string[] = [];
  const key = (path: string) => path.toLowerCase();
  const named = new Map<string, string>();
  for (const file of Object.keys(files)) {
    named.set(key(file), file);
    for (let folder = win32.dirname(file); !named.has(key(folder));) {
      named.set(key(folder), folder);
      folder = win32.dirname(folder);
    }
  }
  const real = (path: string): string | undefined => {
    const verbatim = /^\\\\\?\\(?=[A-Za-z]:\\)/u.exec(path);
    const given = verbatim === null ? path : path.slice(verbatim[0].length);
    if (verbatim !== null && win32.normalize(given) !== given) return undefined;
    let at = win32.normalize(given);
    for (let hops = 0; hops < 8; hops += 1) {
      const link = Object.keys(links).find(
        (from) => key(at) === key(from) || key(at).startsWith(`${key(from)}\\`),
      );
      if (link === undefined) break;
      at = links[link]! + at.slice(link.length);
    }
    return named.get(key(at));
  };
  const file = (path: string): string | undefined => {
    const found = real(path);
    return found !== undefined && Object.hasOwn(files, found) ? found : undefined;
  };
  return {
    platform: "win32",
    arch,
    exists: (path) => file(path) !== undefined,
    read: (path) => {
      reads.push(path);
      const found = file(path);
      return found === undefined ? undefined : files[found];
    },
    // A file's text, one byte a character.
    withFile: (path, use) => {
      const found = file(path);
      if (found === undefined) return undefined;
      const bytes = Buffer.from(files[found]!, "latin1");
      return use((position, length) => bytes.subarray(position, position + length));
    },
    real,
    reads,
  };
}

/**
 * A program's start as far as a look reads it, made up and inert: the DOS header's `MZ` and, at
 * 0x40 where it points, `PE\0\0`, an empty file header (no processor, section or flag) and a 64-bit
 * optional header's magic, then words; nothing a computer could run. Each of its bytes is below
 * 0x80, so the text is the same bytes whichever way it is written.
 */
export const PROGRAM = (() => {
  const image = Buffer.alloc(64 + 26);
  image.write("MZ", 0, "latin1");
  image.writeUInt32LE(64, 0x3c);
  image.write("PE", 64, "latin1");
  image.writeUInt16LE(0x20b, 64 + 24);
  return `${image.toString("latin1")}made up, not a program\n`;
})();

/** What npm writes as a launcher for a package's program, `target` under the launcher's folder. */
export const npmProgramLauncher = (target: string): string =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    `"%dp0%\\${target}"   %*`,
    "",
  ].join("\r\n");

/** What npm writes as a launcher for a package's Node script, `target` under the launcher's folder. */
export const npmScriptLauncher = (target: string): string =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
    "",
  ].join("\r\n");

const PNPM_NODE_PATH = [
  "@IF NOT DEFINED NODE_PATH (",
  '  @SET "NODE_PATH=C:\\made-up\\node_modules"',
  ") ELSE (",
  '  @SET "NODE_PATH=C:\\made-up\\node_modules;%NODE_PATH%"',
  ")",
];

/**
 * What pnpm writes as a launcher for a package's program, `target` under the launcher's folder;
 * pnpm 11's in its global `bin` folder sets no `NODE_PATH` (`nodePath` false).
 */
export const pnpmProgramLauncher = (target: string, nodePath = true): string =>
  ["@SETLOCAL", ...(nodePath ? PNPM_NODE_PATH : []), `@"%~dp0\\${target}"   %*`, ""].join("\r\n");

/**
 * What pnpm writes as a launcher for a package's Node script, `target` under the launcher's folder;
 * pnpm 11's in its global `bin` folder sets no `NODE_PATH` (`nodePath` false).
 */
export const pnpmScriptLauncher = (target: string, nodePath = true): string =>
  [
    "@SETLOCAL",
    ...(nodePath ? PNPM_NODE_PATH : []),
    '@IF EXIST "%~dp0\\node.exe" (',
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ") ELSE (",
    "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
    `  node  "%~dp0\\${target}" %*`,
    ")",
    "",
  ].join("\r\n");
