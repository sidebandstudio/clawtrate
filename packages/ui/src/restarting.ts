// What Clawtrate says while the gateway goes away and comes back by itself (#913): an update this
// app follows (`bots/update-words.ts`), whose steps include a restart, or a restart, for as long
// as core keeps `connection.restart` and its deadline hasn't passed (the gateway announced a
// restart, or a write of this app's restarts it; at most `RESTART_WAIT_MS`). `connectionAway`
// decides it once, and every place that says the connection reads it: the strip, the footer,
// Settings › Gateway, the composer, the run line, setup's connecting screens and what the
// conversation announces. After that the connection reads as lost, with what to do, as any other.

import type { ClawtrateState, ConnectionState } from "@clawtrate/core";
import {
  updatingHere,
  updatingPresence,
  updatingStripWords,
  type UpdatingHere,
} from "./bots/update-words.ts";

/** The phrase, where a state stands on its own: the strip, the footer, Settings. */
export const RESTARTING_WORDS = "Restarting OpenClaw…";
/** The same at the start of a sentence: the run line, the composer, what is announced. */
export const RESTARTING_LEAD = "Restarting OpenClaw";

/**
 * The gateway is restarting while the connection is up or coming back by itself, and the wait's
 * deadline hasn't passed by the wall clock (a host that slept may not have run core's timer yet).
 */
export function restartingNow(
  connection: Pick<ConnectionState, "status" | "restart">,
  now = Date.now(),
): boolean {
  return (
    connection.restart != null &&
    connection.restart.until > now &&
    (connection.status === "connected" ||
      connection.status === "connecting" ||
      connection.status === "reconnecting")
  );
}

/** The gateway is away and coming back by itself, in the words every place uses. */
export type Away = {
  kind: "updating" | "restarting";
  /** The update followed, when it is one. */
  updating: UpdatingHere | null;
  /** Where a state stands on its own: the footer, Settings › Gateway, setup's screens. */
  words: string;
  /** At the start of a sentence: the run line, the composer. */
  lead: string;
  /** The strip: the state, the same in fewer words, and whether Retry is offered. */
  strip: { text: string; short: string | null; retry: boolean };
  /** What the conversation's live region says. */
  heard: string;
};

/** Whether, and how, the gateway is away and coming back by itself: null when it isn't. */
export function connectionAway(
  state: Pick<ClawtrateState, "connection" | "openclawUpdating">,
  now = Date.now(),
): Away | null {
  const updating = updatingHere(state);
  if (updating) {
    const strip = updatingStripWords(updating);
    return {
      kind: "updating",
      updating,
      words: updatingPresence(updating),
      lead: strip.short,
      strip: { text: strip.text, short: strip.short, retry: strip.retry },
      heard: strip.text,
    };
  }
  if (!restartingNow(state.connection, now)) return null;
  return {
    kind: "restarting",
    updating: null,
    words: RESTARTING_WORDS,
    lead: RESTARTING_LEAD,
    // Nothing to press while the socket is still open.
    strip: { text: RESTARTING_WORDS, short: null, retry: state.connection.status !== "connected" },
    heard: RESTARTING_LEAD,
  };
}

/**
 * What the conversation's one live region says of the connection, spoken when it changes: the
 * gateway away (`connectionAway`), or the plain state.
 */
export function connectionHeard(
  connection: Pick<ConnectionState, "status">,
  away: Away | null,
): string | null {
  if (away) return away.heard;
  if (connection.status === "connected") return "Connected";
  if (connection.status === "reconnecting") return "Reconnecting";
  return null;
}
