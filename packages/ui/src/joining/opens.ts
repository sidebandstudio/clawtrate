// When the question about a device that waits, or about a change to the computers, opens by itself:
// for one request only, in the window in use, and never over what the person is doing. Any other
// request is a row of "Needs you" alone.
/** After a no, a device that asks within this has a row only. */
export const QUIET_AFTER_NO_MS = 10 * 60_000;
/** Something typed within this counts as typing. */
export const TYPING_MS = 5_000;

export type Moment = {
  now: number;
  /** This window is the one in use. */
  inUse: boolean;
  /** Typing, or a press, a menu or a dialog under way. */
  busy: boolean;
  /** When the last no was seen; null for none. */
  noAt: number | null;
};

/**
 * What a window does about the devices waiting that it hasn't `seen`: which of them it has now
 * taken note of, and the one whose question opens. Nothing is taken note of in a window that isn't
 * in use, or while this device can only say no: it is looked at again when that changes.
 */
export function opensItself<Request extends { id: string }>(
  { letIn, requests }: { letIn: boolean; requests: readonly Request[] },
  seen: ReadonlySet<string>,
  { now, inUse, busy, noAt }: Moment,
): { noted: Request[]; open: Request | null } {
  const fresh = requests.filter(({ id }) => !seen.has(id));
  if (!letIn || !inUse || fresh.length === 0) return { noted: [], open: null };
  const quiet = noAt !== null && now - noAt < QUIET_AFTER_NO_MS;
  const alone = fresh.length === requests.length;
  return { noted: fresh, open: alone && !quiet && !busy ? fresh[0]! : null };
}

/** The whole minutes a request has left, from 1 to 10: another computer's clock may be off. */
export const minutesLeft = (expiresAt: number, now: number): number =>
  Math.min(10, Math.max(1, Math.ceil((expiresAt - now) / 60_000)));
