// Made-up npm and pnpm installs of Claude Code on Windows, for the tests that look for it there.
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
