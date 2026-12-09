// A read the engine doesn't answer yet (the engine client's `NotAvailable`): its page says so in
// one grey line and offers no Try again, because trying again can't help. Each reader that tells
// its failures apart asks here; a gateway never refuses this way, so its failures keep their words
// and their Try again.
import { NotAvailable } from "@clawtrate/engine-client";

export const notAvailable = (error: unknown): boolean => error instanceof NotAvailable;

/** Each page's line, in the desk's words. */
export const NOT_YET = {
  limits: "Limits aren't available yet.",
  taskFiles: "This task's files aren't available yet.",
} as const;
