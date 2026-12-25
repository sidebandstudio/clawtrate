// Which first number of an agent's version its bots run on: only one tried here on the real program.
// The numbers after it aren't held to anything.

/**
 * For each agent, the highest first number tried, with the version it was tried on and when. A
 * later one waits for a try of its own.
 */
export const TRIED = {
  /** 0.180.0, 2026-12-25. Holds for a bot that asks before changes. */
  codex: 0,
  /** 1.19.6, 2026-12-25. Holds for every bot. */
  opencode: 1,
} as const;

/** The colours and other codes a program can print around what it says. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

/** A version as it is alone: "opencode v2.5.1", in colour, says "v2.5.1". */
export const versionAlone = (said: string): string =>
  said
    .replace(ESCAPE, "")
    .trim()
    .replace(/^[a-z][\w-]*\s+(?=v?\d)/iu, "");

/** The first number of a version such as "1.19.6" or "v2.0.1"; undefined when it can't be read. */
export function majorOf(version: string): number | undefined {
  const match = /^v?(\d{1,9})(?:\.\d|$)/u.exec(versionAlone(version));
  return match ? Number(match[1]) : undefined;
}

/** What wasn't tried: the version's first number, and whether that keeps out only a bot that asks. */
export interface Untried {
  readonly major: number;
  readonly asks: boolean;
}

/** What the person reads then, of the agent's program `name` and the bot `whose`. */
export function untriedLine(name: string, { major, asks }: Untried, whose: string): string {
  const other = `let ${whose} run on something else.`;
  return asks
    ? `Ask before changes doesn't work with ${name} ${major} yet. Turn it off for ${whose}, or ${other}`
    : `${whose[0]!.toUpperCase()}${whose.slice(1)} can't run on ${name} ${major} yet. L${other.slice(1)}`;
}

/** The agent's program is a later version than any tried here: no session is opened on it. */
export class UntriedVersionError extends Error {
  override readonly name = "UntriedVersionError";
  readonly untried: Untried;

  constructor(line: string, untried: Untried) {
    super(line);
    this.untried = untried;
  }
}

/** The first number of `version` when it is later than any `tried`; undefined for any other. */
export function untriedMajor(version: string, tried: readonly number[]): number | undefined {
  const major = majorOf(version);
  return major !== undefined && major > Math.max(...tried) ? major : undefined;
}

/** Refuses the agent's program `name` when `version` is later than any `tried`. */
export function refuseUntried(
  name: string,
  version: string,
  tried: readonly number[],
  asks: boolean,
): void {
  const major = untriedMajor(version, tried);
  if (major === undefined) return;
  const untried = { major, asks };
  throw new UntriedVersionError(untriedLine(name, untried, "this bot"), untried);
}

/** What another computer's engine sent of one, checked again: undefined for what is none. */
export function untriedOf(given: unknown): Untried | undefined {
  const { major, asks } = (given ?? {}) as Record<string, unknown>;
  return Number.isSafeInteger(major) && (major as number) >= 0 && typeof asks === "boolean"
    ? { major: major as number, asks }
    : undefined;
}
