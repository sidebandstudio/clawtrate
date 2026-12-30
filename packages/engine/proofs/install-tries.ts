// When `clean-runner.ts` asks for an install again: only when the maker's site is down. It starts
// nothing itself, so a test can read it on any computer.

/** One answer a fetch of an installer got: the site and its status, or no status when it gave none. */
export interface Hop {
  readonly status?: number;
  /** `host status [→ host]`, never a body. */
  readonly says: string;
}

/** What one engine answered one press of install, and what its fetches got meanwhile, in order. */
export interface Asked {
  /** `installed`, `busy`, or why it failed. */
  readonly answer: string;
  /** Left out where the installer had started, so its download is over. */
  readonly hops?: readonly Hop[];
  /** The engine's own fetches can't be seen: these are this proof's, made right after its answer. */
  readonly after?: true;
}

export const answered = ({ answer, hops, after }: Asked): string => {
  if (hops === undefined) return answer;
  const got = hops.map(({ says }) => says).join(", ") || "no answer";
  return `${answer}; ${after ? "asked right after, the site answered" : "its fetches got"} ${got}`;
};

/**
 * Whether the maker's site, and nothing of ours, kept `asked` from its installer. The last answer
 * is the one the download ended on: a site that was down before it gave a wrong script is not down.
 */
export const siteDown = ({ answer, hops }: Asked): boolean => {
  const status = hops?.at(-1)?.status ?? 0;
  return answer === "download-failed" && (status === 429 || (status >= 500 && status < 600));
};

/**
 * Whether one try, of one engine or of two asked at once, says nothing of the install because the
 * site was down: any answer the site doesn't explain is the install's own, and is never tried again.
 */
export const tryAgain = (asked: readonly Asked[]): boolean =>
  asked.some(siteDown) &&
  asked.every((each) => siteDown(each) || ["installed", "busy"].includes(each.answer));

/** A look at an agent or a start of a program, by one engine: when, and what came of it. */
export interface Step {
  readonly what: string;
  readonly began: number;
  /** Both left out while it runs. */
  ended?: number;
  says?: string;
}

/** What an engine did from `since` on, and what still ran then, each with its times after `since`. */
export const timeline = (steps: readonly Step[], since: number): string =>
  steps
    .filter(({ ended }) => ended === undefined || ended >= since)
    .toSorted((a, b) => a.began - b.began)
    .map(({ what, began, ended, says }) => {
      const from = `${what}, from ${began - since} ms`;
      return ended === undefined
        ? `${from}: still runs`
        : `${from} to ${ended - since} ms: ${says}`;
    })
    .join("; ") || "nothing";

/**
 * How often one install is asked for, how long between, and how many further tries a whole run has.
 * The job takes about 5 of its 15 minutes: six waits add 3, and leave room for six slow answers.
 */
export const TRIES = 3;
export const WAIT_MS = 30_000;
export const FURTHER_TRIES = 6;

/**
 * Gives a run its tries: `press` is one whole try, and what comes back is the last one's alone,
 * with `why` for the line that says it isn't proven. Each try is said as it ends.
 */
export function installTries(say: (line: string) => void, wait: (ms: number) => Promise<unknown>) {
  let further = FURTHER_TRIES;
  return async <T extends Asked>(
    what: string,
    press: (attempt: number) => Promise<readonly T[]>,
  ): Promise<{ asked: readonly T[]; why: string }> => {
    for (let attempt = 1; ; attempt += 1) {
      const asked = await press(attempt);
      const why = asked.map(answered).join(" and ");
      say(`${what}, try ${attempt}: ${why}`);
      if (!tryAgain(asked)) return { asked, why };
      if (attempt === TRIES || further === 0)
        return { asked, why: `${why}; the maker's site was down on every try (${attempt})` };
      further -= 1;
      say(`the maker's site is down, so ${what} is tried again in ${WAIT_MS / 1000} s`);
      await wait(WAIT_MS);
    }
  };
}
