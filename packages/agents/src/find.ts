// Finding an agent's program on the PATH a session is given, and saying so when it is not there.
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";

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
