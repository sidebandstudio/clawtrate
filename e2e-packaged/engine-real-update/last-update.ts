// What the engine's updater leaves of its last run (packages/engine/src/last-update.ts), as the real
// update check reads it: the engine under test wrote it, so only what the check needs is believed.

/** A run of the updater that has ended without the new version in place. */
export interface EndedWithout {
  result: string;
  reason?: string | undefined;
  step?: string | undefined;
}

const word = (value: unknown): string | undefined =>
  typeof value === "string" && /^[a-z-]{1,40}$/.test(value) ? value : undefined;

/**
 * How the run begun at `since` or later ended, when it ended without the new version in place;
 * undefined while it goes on, when it went well, and when `text` is none or of an earlier run.
 */
export function endedWithout(text: string | undefined, since: number): EndedWithout | undefined {
  let left: Record<string, unknown> | null;
  try {
    left = JSON.parse(text ?? "null") as Record<string, unknown> | null;
  } catch {
    return undefined;
  }
  if (typeof left?.begunAt !== "number" || left.begunAt < since) return undefined;
  const result = word(left.result);
  if (left.endedAt === undefined || result === undefined || result === "updated") return undefined;
  return { result, reason: word(left.reason), step: word(left.step) };
}

/** As the check says it: `failed, bad-signature, at look`. */
export const saidEnd = ({ result, reason, step }: EndedWithout): string =>
  [result, reason, step && `at ${step}`].filter(Boolean).join(", ");

/**
 * Whether the same press may go through a little later: the feed and its signature are two files,
 * and just after a release one can still be the one before for some minutes.
 */
export const tornFeed = ({ reason, step }: EndedWithout): boolean =>
  reason === "bad-signature" && step === "look";
