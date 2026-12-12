// A made-up Windows computer, for the tests that pass the platform in: nothing on this computer
// is looked at, and nothing is ever run.
import { win32 } from "node:path";
import type { LaunchHost } from "../src/find.ts";

/**
 * Only `files` are there, each with its text. A name matches whatever its case, as on a usual
 * Windows volume, and the file system gives it as written here; each of `links` (a junction or a
 * link, from its path to its target's) is followed as Windows follows one.
 */
export function windowsHost(
  files: Readonly<Record<string, string>>,
  links: Readonly<Record<string, string>> = {},
  arch = "x64",
): LaunchHost {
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
    let at = win32.normalize(path);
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
      const found = file(path);
      return found === undefined ? undefined : files[found];
    },
    head: (path, length) => {
      const found = file(path);
      return found === undefined ? undefined : files[found]!.slice(0, length);
    },
    real,
  };
}

/** A program's text as far as a look reads it: it starts with `MZ`, as every Windows program does. */
export const PROGRAM = "MZ, a program";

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
