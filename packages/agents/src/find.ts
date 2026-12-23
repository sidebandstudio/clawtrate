// Finding an agent's program on the PATH a session is given, and saying so when it is not there.
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";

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
