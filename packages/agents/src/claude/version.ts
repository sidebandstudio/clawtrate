// Which Claude Code can be held to answer from what it is given alone (`answersOnly`). It goes by
// the version the program itself says, and what was read is good only for the file it was read of.

import { realpathSync, statSync } from "node:fs";

/** The oldest version a limited session was checked on (`test/claude/limited-real.test.ts`). */
export const ANSWERS_ONLY_FROM = "2.1.337";

/** How long the program has to say its version before a session. */
export const VERSION_READ_MS = 10_000;

const partsOf = (version: string) =>
  /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version)?.slice(1).map(Number);

/** Whether `version` is `ANSWERS_ONLY_FROM` or later; false for any that isn't three numbers. */
export function answersOnlyOn(version: string | undefined): boolean {
  const parts = version === undefined ? undefined : partsOf(version);
  if (parts === undefined) return false;
  const oldest = partsOf(ANSWERS_ONLY_FROM)!;
  const at = parts.findIndex((part, n) => part !== oldest[n]);
  return at === -1 || parts[at]! > oldest[at]!;
}

/** What tells the file at `path` from the one there before: where it leads, its size and times. */
export function stampOf(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(real, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs, real].join(" ");
  } catch {
    return undefined;
  }
}
