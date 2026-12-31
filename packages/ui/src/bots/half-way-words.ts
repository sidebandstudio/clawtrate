// The words of a new bot whose making stopped half way: Add Bot in Import a bot, and Duplicate. Each
// sentence says what is known, and "nothing was made" only when that is known.
import {
  gatewayStamp,
  shownExactly,
  type BotCopyOutcome,
  type BotMade,
  type ConnectionState,
  type ReadStamp,
} from "@clawtrate/core";
import { atStart } from "../format.ts";
import { copyOffer } from "./copy-words.ts";
import { shownBot } from "./file-words.ts";
import { createOutcome } from "./first-request.ts";

/**
 * How far it is known. `offline` and `no-file`: nothing was sent. `lost`: it was, and no answer came.
 * The rest are what a look on the engine gave (`BotMade`).
 */
export type HalfWayAt =
  | "offline"
  | "no-file"
  | "lost"
  | Exclude<BotMade["kind"], "made" | "refused">;

/** What the person can do next: send it again under its id, look again, or neither. */
export type HalfWayNext = "Try again" | "Check again" | null;

export type HalfWayShown = {
  at: HalfWayAt;
  /** The new bot's name, as it was sent. */
  name: string;
  /** The computer it was sent to, as the app names it. */
  on: string;
  /** The file that didn't get there, by name when it has one. */
  file?: string | undefined;
  /** The import's file holds files for the bot, which are given to it once it is made. */
  files?: boolean | undefined;
  now: HalfWayNow;
  /** Why this connection may not look or send, with its access gone. */
  needs: string;
  cannotRetry?: string | null | undefined;
};

/** The app is on the press's engine now, there without the access to make a bot, on another, or on none. */
export type HalfWayNow = "here" | "no-access" | "elsewhere" | "offline";

/**
 * Where the app is now, seen from the engine a press was sent to. It goes by the engine alone: the
 * host brings the app back to its own engine as a new target.
 */
export function nowOf(connection: ConnectionState, gatewayId: string | null): HalfWayNow {
  if (connection.gatewayId !== null && connection.gatewayId !== gatewayId) return "elsewhere";
  const offer = copyOffer(connection);
  if (offer === "offline" || connection.gatewayId === null) return "offline";
  return offer === "ready" ? "here" : "no-access";
}

export const readStampOf = (connection: ConnectionState): ReadStamp => ({
  ...gatewayStamp(connection),
  connectedAt: connection.connectedAt,
});
/** A press on the connection there is now, while that is to its own engine; else as it was. */
export const onNow = <P extends { stamp: ReadStamp }>(press: P, connection: ConnectionState): P =>
  connection.gatewayId === press.stamp.gatewayId
    ? { ...press, stamp: readStampOf(connection) }
    : press;

/**
 * Where a try leaves the dialog: half way at what is known, or null for an outcome that ends the
 * press. `earlier`: what was known when an earlier try had gone without an answer. A try that never
 * went changes nothing of that: the bot may be there, so nothing says it isn't.
 */
export function leftAt(outcome: BotCopyOutcome, earlier: HalfWayAt | undefined): HalfWayAt | null {
  if (outcome.kind === "unconfirmed") return "lost";
  if (outcome.kind !== "not-sent" || outcome.why === undefined) return null;
  if (outcome.why === "removed") return "removed";
  return earlier ?? (outcome.why === "offline" ? "offline" : null);
}

/** The same for a try that gave no outcome: unless it says nothing left, the bot may be there. */
export const leftBy = (error: unknown, earlier: HalfWayAt | undefined): HalfWayAt =>
  createOutcome(error) === "not-sent" ? (earlier ?? "offline") : "lost";

/** What the next try carries of this one: the state it is pressed in, once a request had gone. */
export const earlierOf = (at: HalfWayAt, earlier: HalfWayAt | undefined): HalfWayAt | undefined =>
  at === "offline" || at === "no-file" ? earlier : at;

const NOTHING = "Nothing was made";
const LOOKS_BY_ITSELF = "Clawtrate looks by itself once it's connected again.";

/** Said by a screen reader once the bot opens. */
export const madeWords = (name: string) => `${shownBot(name)} was made.`;

export function halfWay(shown: HalfWayShown): { line: string; next: HalfWayNext } {
  const said = known(shown);
  if (shown.now === "here" && shown.cannotRetry && said.next === "Try again") {
    const line =
      shown.at === "older" ? `Couldn't confirm ${shownBot(shown.name)} was made.` : said.line;
    return { line: `${line} ${shown.cannotRetry}`, next: null };
  }
  // Made and removed, there is nothing to look for or send.
  return shown.now === "no-access" && shown.at !== "removed"
    ? { ...said, line: `${said.line} ${shown.needs}` }
    : said;
}

function known(shown: HalfWayShown): { line: string; next: HalfWayNext } {
  const { at, on, now } = shown;
  const bot = shownBot(shown.name);
  const mayBe = `${bot} may have been made`;
  const without = shown.files ? ", but without the files that come with it" : "";
  // Nothing more can be known, or sent, from another computer.
  if (now === "elsewhere" && ["lost", "unread", "older", "making"].includes(at)) {
    return {
      line: `Clawtrate is connected to another computer now. ${mayBe} on ${on}${without}. Look there once you're back.`,
      next: null,
    };
  }
  const again = now === "elsewhere" ? null : "Try again";
  switch (at) {
    case "offline":
      return {
        line: now === "offline" ? `${NOTHING}: Clawtrate isn't connected to ${on}.` : `${NOTHING}.`,
        next: again,
      };
    case "no-file": {
      const file = shown.file ? shownExactly(shown.file) : "a file";
      return { line: `${NOTHING}: ${file} didn't get to ${on}.`, next: again };
    }
    case "lost": {
      const line = `No answer came from ${on}. ${mayBe}${without}.`;
      return {
        line: now === "offline" ? `${line} ${LOOKS_BY_ITSELF}` : line,
        next: "Check again",
      };
    }
    case "unread":
      return {
        line: `${atStart(on)} didn't answer, so it isn't known yet whether ${bot} was made.`,
        next: "Check again",
      };
    case "older":
      return {
        line: `Couldn't confirm ${bot} was made. Try again: if it was, ${bot} opens and no second one is made.`,
        next: again,
      };
    case "none":
      return { line: `${bot} isn't on ${on}. ${NOTHING}.`, next: again };
    case "making":
      // Not looked at any more, it may be made by now.
      if (now === "no-access") return { line: `${mayBe}${without}.`, next: null };
      return { line: `${atStart(on)} is still making ${bot}…`, next: null };
    case "removed":
      return { line: `${bot} was made, then removed.`, next: null };
  }
}
