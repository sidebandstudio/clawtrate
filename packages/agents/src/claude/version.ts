// Which Claude Code can be held to answer from what it is given alone (`answersOnly`), and to put
// every call to the person (`asksEveryTime`). It goes by the version the program itself says, and
// what was read is good only for the file it was read of.

import { realpathSync, statSync } from "node:fs";

/**
 * The oldest version any bot runs on: the first that reads tool servers as the SDK gives them
 * (its `mcpServersDelivery`, `initialize` when not set).
 */
export const RUNS_FROM = "2.1.326";

/** The oldest version a limited session was checked on (`test/claude/limited-real.test.ts`). */
export const ANSWERS_ONLY_FROM = "2.1.337";

/** The oldest version a whole session was checked on (`test/claude/hooks-real.test.ts`). */
export const ASKS_EVERY_TIME_FROM = "2.1.337";

/** The oldest version a bot that asks before changes runs on. */
export const ASKS_FIRST_FROM = "2.1.331";

/**
 * The oldest version on which such a bot works in a git worktree. Each call there is put to the
 * person, so it is no older than `ASKS_EVERY_TIME_FROM`.
 */
export const WORKTREES_FROM = "2.1.337";

/**
 * The oldest version tried where the hook answers for each command of a skill
 * (`PreSkillShellCommand`). A bot whose rules refuse commands, or that asks before each, runs none of
 * a skill's on an older one.
 */
export const SKILL_COMMANDS_FROM = "2.1.358";

/** How long the program has to say its version before a session; a look has its own limit. */
export const VERSION_READ_MS = 10_000;

const partsOf = (version: string) =>
  /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version)?.slice(1).map(Number);

/** Whether `version` is `from` or later; false for any that isn't three numbers. */
function isFrom(from: string, version: string | undefined): boolean {
  const parts = version === undefined ? undefined : partsOf(version);
  if (parts === undefined) return false;
  const oldest = partsOf(from)!;
  const at = parts.findIndex((part, n) => part !== oldest[n]);
  return at === -1 || parts[at]! > oldest[at]!;
}

/**
 * What a bot can do on `version`: nothing, only work with full access, or ask before changes too.
 * Undefined when that isn't known, as for one that isn't three numbers.
 */
export function goodFor(
  version: string | undefined,
): "nothing" | "full access" | "asking" | undefined {
  if (version === undefined || partsOf(version) === undefined) return undefined;
  if (!isFrom(RUNS_FROM, version)) return "nothing";
  return isFrom(ASKS_FIRST_FROM, version) ? "asking" : "full access";
}

/** Whether `version` is `ANSWERS_ONLY_FROM` or later; false for any that isn't three numbers. */
export const answersOnlyOn = (version: string | undefined): boolean =>
  isFrom(ANSWERS_ONLY_FROM, version);

/** Whether `version` is `ASKS_EVERY_TIME_FROM` or later; false for any that isn't three numbers. */
export const asksEveryTimeOn = (version: string | undefined): boolean =>
  isFrom(ASKS_EVERY_TIME_FROM, version);

/** Whether `version` is `WORKTREES_FROM` or later; false for any that isn't three numbers. */
export const worktreesOn = (version: string | undefined): boolean =>
  isFrom(WORKTREES_FROM, version);

/** Whether `version` is `SKILL_COMMANDS_FROM` or later; false for any that isn't three numbers. */
export const skillCommandsOn = (version: string | undefined): boolean =>
  isFrom(SKILL_COMMANDS_FROM, version);

/** As `asksEveryTimeOn`, with a no for a known older version said as "needs-update". */
export const askingOn = (version: string): boolean | "needs-update" =>
  asksEveryTimeOn(version) || (partsOf(version) === undefined ? false : "needs-update");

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
