// Installs of Claude Code and Codex on Windows as npm and pnpm lay them out (#2108), as made-up
// files: each launcher's text as its writer writes it, and where each program is. The checks of
// the Windows lookup use them on made-up files and on a Windows disk. Nothing here runs a file.
import { win32 } from "node:path";

/**
 * The start of a Windows program as a look reads it, made up and inert: `MZ`, then at 0x40 where it
 * points `PE\0\0`, an empty file header and a 64-bit optional header's magic. Nothing could run it.
 */
export const PROGRAM = (() => {
  const image = Buffer.alloc(64 + 26 + 32);
  image.write("MZ", 0, "latin1");
  image.writeUInt32LE(64, 0x3c);
  image.write("PE", 64, "latin1");
  image.writeUInt16LE(0x20b, 64 + 24);
  image.write("made up, not a program", 64 + 26, "latin1");
  return image;
})();

/** What Claude Code's package holds at `bin\claude.exe` until its install script replaces it. */
export const UNINSTALLED = 'echo "Error: claude native binary not installed." >&2\nexit 126\n';

/** npm's launcher for a package's program, as cmd-shim 8 (npm 11) writes it. */
export const npmLauncher = (target: string) =>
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

/** pnpm's, as @zkochan/cmd-shim writes it: pnpm 11's global one sets no NODE_PATH. */
export const pnpmLauncher = (target: string, nodePath?: string) =>
  [
    "@SETLOCAL",
    ...(nodePath === undefined
      ? []
      : [
          "@IF NOT DEFINED NODE_PATH (",
          `  @SET "NODE_PATH=${nodePath}"`,
          ") ELSE (",
          `  @SET "NODE_PATH=${nodePath};%NODE_PATH%"`,
          ")",
        ]),
    `@"%~dp0\\${target}"   %*`,
    "",
  ].join("\r\n");

export const PACKAGE = "node_modules\\@anthropic-ai\\claude-code";
export const PROGRAM_IN_PACKAGE = `${PACKAGE}\\bin\\claude.exe`;

/** npm's global install under `profile`: its launcher, and the program in its package. */
export function npmGlobal(profile: string) {
  const folder = `${profile}\\AppData\\Roaming\\npm`;
  return {
    folder,
    program: `${folder}\\${PROGRAM_IN_PACKAGE}`,
    files: {
      [`${folder}\\claude.cmd`]: npmLauncher(PROGRAM_IN_PACKAGE),
      [`${folder}\\claude.ps1`]: "made-up PowerShell launcher",
      [`${folder}\\claude`]: "made-up sh launcher",
      [`${folder}\\${PROGRAM_IN_PACKAGE}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
  };
}

/**
 * pnpm 11's global install under `profile`: its launcher in its home's `bin`, the install's folder
 * in `global\v11`, and the package itself in the home's store, where a junction leads.
 */
export function pnpm11Global(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const install = `${home}\\global\\v11\\34d722-1a2aaffa73f`;
  const stored = `${home}\\store\\v11\\links\\@anthropic-ai\\claude-code\\2.1.358\\e4885ec6\\${PACKAGE}`;
  return {
    folder: `${home}\\bin`,
    program: `${stored}\\bin\\claude.exe`,
    files: {
      [`${home}\\bin\\claude.cmd`]: pnpmLauncher(
        `..\\global\\v11\\34d722-1a2aaffa73f\\${PROGRAM_IN_PACKAGE}`,
      ),
      [`${install}\\package.json`]: "{}",
      [`${stored}\\bin\\claude.exe`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: { [`${install}\\${PACKAGE}`]: stored },
  };
}

/** pnpm 10's: launchers in its home, packages in `global\5`, each a junction into `.pnpm`. */
export function pnpm10Global(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const modules = `${home}\\global\\5\\node_modules`;
  const stored = `${modules}\\.pnpm\\@anthropic-ai+claude-code@2.1.358\\${PACKAGE}`;
  return {
    folder: home,
    program: `${stored}\\bin\\claude.exe`,
    files: {
      [`${home}\\claude.cmd`]: pnpmLauncher(
        `global\\5\\${PROGRAM_IN_PACKAGE}`,
        `${modules}\\.pnpm\\node_modules`,
      ),
      [`${stored}\\bin\\claude.exe`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: { [`${modules}\\@anthropic-ai\\claude-code`]: stored },
  };
}

/** npm's launcher for a package's Node script, as cmd-shim 8 (npm 11) writes it. */
export const npmScriptLauncher = (target: string) =>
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

/**
 * npm 12's, as cmd-shim 9.0.2 writes it: the same, but PATHEXT is set on the last line, for the
 * one command it starts.
 */
export const npm12ScriptLauncher = (target: string) =>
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
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\${target}" %*`,
    "",
  ].join("\r\n");

/**
 * pnpm's, as @zkochan/cmd-shim 9 (pnpm 11) writes it, with or without `NODE_PATH`. pnpm 12 writes
 * the same text for a target with no `%`, `!` or letter outside ASCII, as a global one is.
 */
export const pnpmScriptLauncher = (target: string, nodePath?: string, other = target) =>
  [
    "@SETLOCAL",
    ...(nodePath === undefined
      ? []
      : [
          "@IF NOT DEFINED NODE_PATH (",
          `  @SET "NODE_PATH=${nodePath}"`,
          ") ELSE (",
          `  @SET "NODE_PATH=${nodePath};%NODE_PATH%"`,
          ")",
        ]),
    '@IF EXIST "%~dp0\\node.exe" (',
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ") ELSE (",
    "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
    `  node  "%~dp0\\${other}" %*`,
    ")",
    "",
  ].join("\r\n");

export const CODEX_PACKAGE = "node_modules\\@openai\\codex";
export const CODEX_SCRIPT = `${CODEX_PACKAGE}\\bin\\codex.js`;
export const X64_PROGRAM = "vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe";
export const ARM64_PROGRAM = "vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe";

/**
 * npm's global install of Codex under `profile`: its launcher, Codex's script, and its platform
 * package for x64 inside Codex's own package, as npm puts a global package's dependencies.
 */
export function npmCodex(profile: string) {
  const folder = `${profile}\\AppData\\Roaming\\npm`;
  const root = `${folder}\\${CODEX_PACKAGE}`;
  const platform = `${root}\\node_modules\\@openai\\codex-win32-x64`;
  return {
    folder,
    root,
    program: `${platform}\\${X64_PROGRAM}`,
    files: {
      [`${folder}\\codex.cmd`]: npmScriptLauncher(CODEX_SCRIPT),
      [`${folder}\\codex.ps1`]: "made-up PowerShell launcher",
      [`${folder}\\codex`]: "made-up sh launcher",
      [`${folder}\\${CODEX_SCRIPT}`]: "made-up script",
      [`${root}\\package.json`]: "{}",
      [`${platform}\\package.json`]: "{}",
      [`${platform}\\${X64_PROGRAM}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
  };
}

/**
 * pnpm 11's: its launcher in its home's `bin`, the install's folder in `global\v11`, and both
 * packages in its store, a junction leading to Codex's and another, beside it, to the platform's.
 */
export function pnpm11Codex(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const install = `${home}\\global\\v11\\3880d7-1a2ab3e9cf5`;
  const root = `${home}\\store\\v11\\links\\@openai\\codex\\0.180.0\\44583ad5\\${CODEX_PACKAGE}`;
  const platform = `${home}\\store\\v11\\links\\@openai\\codex\\0.180.0-win32-x64\\4e63ec4e\\${CODEX_PACKAGE}`;
  return {
    folder: `${home}\\bin`,
    root,
    program: `${platform}\\${X64_PROGRAM}`,
    files: {
      [`${home}\\bin\\codex.cmd`]: pnpmScriptLauncher(
        `..\\global\\v11\\3880d7-1a2ab3e9cf5\\${CODEX_SCRIPT}`,
      ),
      [`${install}\\node_modules\\.modules.yaml`]: "made up",
      [`${root}\\bin\\codex.js`]: "made-up script",
      [`${platform}\\package.json`]: "{}",
      [`${platform}\\${X64_PROGRAM}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: {
      [`${install}\\${CODEX_PACKAGE}`]: root,
      [`${win32.dirname(root)}\\codex-win32-x64`]: platform,
    },
  };
}

/** pnpm 10's: its launcher in its home, setting NODE_PATH, and each package a junction into `.pnpm`. */
export function pnpm10Codex(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const modules = `${home}\\global\\5\\node_modules`;
  const root = `${modules}\\.pnpm\\@openai+codex@0.180.0\\${CODEX_PACKAGE}`;
  const platform = `${modules}\\.pnpm\\@openai+codex@0.180.0-win32-x64\\${CODEX_PACKAGE}`;
  return {
    folder: home,
    root,
    program: `${platform}\\${X64_PROGRAM}`,
    files: {
      [`${home}\\codex.cmd`]: pnpmScriptLauncher(
        `global\\5\\${CODEX_SCRIPT}`,
        `${modules}\\.pnpm\\node_modules`,
      ),
      [`${root}\\bin\\codex.js`]: "made-up script",
      [`${platform}\\package.json`]: "{}",
      [`${platform}\\${X64_PROGRAM}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: {
      [`${modules}\\@openai\\codex`]: root,
      [`${win32.dirname(root)}\\codex-win32-x64`]: platform,
    },
  };
}
