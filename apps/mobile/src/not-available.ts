// A read the engine doesn't answer yet (the engine client's `NotAvailable`): its page says so in
// one grey line and offers no Try again, because trying again can't help, and a control that only
// feeds that read is left out. Every screen asks here, as the desktop's `NotAvailable.tsx` does; a
// gateway never refuses this way, so its failures keep their words and their Try again.
import { NOT_AVAILABLE } from "@clawtrate/engine-client";

/**
 * The engine client's refusal: by its class's name where the error arrives whole, else by its
 * fixed sentence, which is all a read's error keeps once it is a message (`useKeyedRead`).
 */
export function isNotAvailable(error: unknown): boolean {
  if (error instanceof Error)
    return error.name === "NotAvailable" || error.message === NOT_AVAILABLE;
  return error === NOT_AVAILABLE;
}

/** "<thing> isn't available yet.", or "aren't" for a plural thing: "Routines aren't…". */
export const notAvailableWords = (thing: string, plural = false) =>
  `${thing} ${plural ? "aren't" : "isn't"} available yet.`;

/**
 * The grey line for `error` when it is the engine's refusal, else null, so a screen keeps its own:
 * `notAvailable("Raw", error) ?? <its own error and Try again>`.
 */
export const notAvailable = (thing: string, error: unknown, plural = false): string | null =>
  isNotAvailable(error) ? notAvailableWords(thing, plural) : null;

/** Each page's line, in the desk's words. */
export const NOT_YET = {
  limits: notAvailableWords("Limits", true),
  taskFiles: notAvailableWords("This task's files", true),
  pushKinds: notAvailableWords("Choosing by kind"),
} as const;
