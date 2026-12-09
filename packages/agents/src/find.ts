// Finding an agent's program on the PATH a session is given, and saying so when it is not there.
import { constants, readFileSync, statSync } from "node:fs";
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

/** Where a program is looked for: this computer's system and files, or a test's made-up ones. */
export interface LaunchHost {
  readonly platform: NodeJS.Platform;
  readonly exists: (path: string) => boolean;
  /** A small text file's contents (a Windows launcher's); undefined when it can't be read. */
  readonly read?: (path: string) => string | undefined;
}

/** A launcher is never read past this. */
const LAUNCHER_LIMIT = 64 * 1024;

export const THIS_HOST: LaunchHost = {
  platform: process.platform,
  // A file: a folder with a program's name is no program.
  exists: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => {
    try {
      return statSync(path).size > LAUNCHER_LIMIT ? undefined : readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
};

/**
 * `command` as Windows would find it: on the PATH (or at its own path, when it has one), with each
 * of PATHEXT's extensions; the command itself when nothing is found. Windows starts only `.exe`
 * and `.com` without a shell.
 */
export function resolveOnWindows(
  command: string,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
): string {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
  const extensions = (variable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const named = win32.extname(command) === "" ? extensions : ["", ...extensions];
  const folders =
    command.includes("\\") || command.includes("/")
      ? [""]
      : (variable("PATH") ?? "").split(";").filter(Boolean);
  for (const folder of folders) {
    for (const extension of named) {
      const candidate = folder ? win32.join(folder, command + extension) : command + extension;
      if (host.exists(candidate)) return candidate;
    }
  }
  return command;
}
