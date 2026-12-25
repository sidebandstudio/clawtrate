// On Windows, the program a sign-in may start: the very one a session of its agent starts, and only
// a program Windows starts by itself. A `.cmd`, `.bat` or `.ps1` runs only through a shell, so a
// sign-in never starts one, and an agent whose session would is offered no sign-in here.
import { realpathSync } from "node:fs";
import { win32 } from "node:path";
import { findClaude, findCodex } from "@clawtrate/agents";
import type { BotAgent } from "../wire/frames.ts";

/** What a Windows engine asks of its computer for a sign-in's program; tests give stand-ins. */
export interface WindowsPrograms {
  /** The program a session of `agent` starts; undefined when there is none, or for another kind. */
  find(agent: BotAgent, env: Readonly<Record<string, string>>): Promise<string | undefined>;
  /** The file's real path, as the file system gives it; it throws when there is none. */
  realpath(path: string): string;
}

export const THIS_WINDOWS: WindowsPrograms = {
  find: async (agent, env) => {
    if (agent === "claude") return findClaude(env).catch(() => undefined);
    if (agent === "codex") return findCodex(env);
    return undefined;
  },
  realpath: (path) => realpathSync.native(path),
};

/** A drive's folder (`C:\`) or a share's (`\\server\share`): never the current folder or drive. */
const ROOTED = /^(?:[a-z]:\\|\\\\[^\\?.][^\\]*\\[^\\])/i;

const isExe = (path: string): boolean => win32.extname(path).toLowerCase() === ".exe";

/**
 * The program a sign-in of `agent` may start: the one a session starts, when it is a `.exe` whose
 * path names its drive or share and whose real path is a `.exe` too. Undefined otherwise.
 */
export async function windowsSignInProgram(
  agent: BotAgent,
  env: Readonly<Record<string, string>>,
  programs: WindowsPrograms,
): Promise<string | undefined> {
  const found = await programs.find(agent, env).catch(() => undefined);
  if (found === undefined || !ROOTED.test(found) || !isExe(found)) return undefined;
  try {
    return isExe(programs.realpath(found)) ? found : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `command` is `program` as Windows names files: the same path in any letter case, and
 * the same real path, which the file system gives in one spelling for one file.
 */
export function sameWindowsProgram(
  command: string,
  program: string,
  programs: Pick<WindowsPrograms, "realpath">,
): boolean {
  if (command.toUpperCase() !== program.toUpperCase()) return false;
  try {
    return programs.realpath(command) === programs.realpath(program);
  } catch {
    return false;
  }
}
