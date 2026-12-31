// On Windows, the program a sign-in may start: the very one a session of its agent starts, and only
// a program Windows starts by itself. A `.cmd`, `.bat` or `.ps1` runs only through a shell, so a
// sign-in never starts one, and an agent whose session would is offered no sign-in here.
import { realpath } from "node:fs/promises";
import { win32 } from "node:path";
import {
  acpFileOnWindows,
  codexStartEnv,
  findClaude,
  findCodexProgram,
  OPENCODE,
} from "@clawtrate/agents";
import type { BotAgent } from "../wire/frames.ts";

/** The program a session of an agent starts on Windows, and the environment it is started with. */
export interface WindowsProgram {
  readonly path: string;
  /**
   * A session's environment for the program, from the one the look was given: that one, with what
   * Codex's own launcher sets when npm or pnpm installed it (`codexStartEnv`).
   */
  readonly env: Readonly<Record<string, string>>;
}

/** What a Windows engine asks of its computer for a sign-in's program; tests give stand-ins. */
export interface WindowsPrograms {
  /**
   * The program a session of `agent` with the environment `env` starts, and the environment it
   * starts it with; undefined when there is none, or for another kind. It may stop looking, and
   * reject, once `signal` aborts.
   */
  find(
    agent: BotAgent,
    env: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<WindowsProgram | undefined>;
  /**
   * The file's real path, as the file system gives it, read off the engine's own thread; it
   * rejects when there is none.
   */
  realpath(path: string): Promise<string>;
  /** The file of the OpenCode a session with `env` starts (`acpFileOnWindows`). */
  openCode?(env: Readonly<Record<string, string>>): Promise<string | undefined>;
}

export const THIS_WINDOWS: WindowsPrograms = {
  find: async (agent, env, signal) => {
    if (agent === "claude") {
      const path = await findClaude(env).catch(() => undefined);
      return path === undefined ? undefined : { path, env: { ...env } };
    }
    if (agent !== "codex") return undefined;
    const codex = await findCodexProgram(env, undefined, undefined, signal);
    return codex === undefined
      ? undefined
      : { path: codex.path, env: codexStartEnv(codex, env, undefined) };
  },
  realpath: (path) => realpath(path),
  openCode: (env) => acpFileOnWindows(OPENCODE, env),
};

/** A drive's folder (`C:\`) or a share's (`\\server\share`): never the current folder or drive. */
const ROOTED = /^(?:[a-z]:\\|\\\\[^\\?.][^\\]*\\[^\\])/i;

const isExe = (path: string): boolean => win32.extname(path).toLowerCase() === ".exe";

/**
 * The program a sign-in of `agent` may start, and its environment: the one a session with `env`
 * starts, when it is a `.exe` whose path names its drive or share and whose real path is a `.exe`
 * too. Undefined otherwise.
 */
export async function windowsSignInProgram(
  agent: BotAgent,
  env: Readonly<Record<string, string>>,
  programs: WindowsPrograms,
  signal?: AbortSignal,
): Promise<WindowsProgram | undefined> {
  const found = await programs.find(agent, env, signal).catch(() => undefined);
  if (found === undefined || !ROOTED.test(found.path) || !isExe(found.path)) return undefined;
  try {
    return isExe(await programs.realpath(found.path)) ? found : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `command` is `program` as Windows names files: the same path in any letter case, and
 * the same real path, which the file system gives in one spelling for one file.
 */
export async function sameWindowsProgram(
  command: string,
  program: string,
  programs: Pick<WindowsPrograms, "realpath">,
): Promise<boolean> {
  if (command.toUpperCase() !== program.toUpperCase()) return false;
  try {
    return (await programs.realpath(command)) === (await programs.realpath(program));
  } catch {
    return false;
  }
}
