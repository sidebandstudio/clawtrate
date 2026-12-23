// What is said of a bot's removal of one of the person's computers (#3873), by its line and to the
// bot. A computer added over SSH has Clawtrate taken off it, which stops its bots; one added with a
// code only leaves the app's list. Its line is written as an add's is (`computer-adds.ts`).
import type { ComputerKind, ComputerOutcome, NotRemovedStop } from "./computer-requests.ts";

/** What the id of a line that says a removal goes on starts with. */
export const REMOVE_GOES_ON = "computer-remove:";
/** What follows the computer's name on that line. */
export const STILL_REMOVED = " is still being removed. How it ends will show here.";

const AGAIN = "Try again in Settings › Computers.";
const STOPPED: Record<NotRemovedStop, (name: string, kind: ComputerKind) => string> = {
  // Over SSH, Clawtrate is off that computer by then; with a code, nothing has changed.
  list: (name, kind) =>
    (kind === "ssh"
      ? `Clawtrate was removed from ${name}, but`
      : "The list couldn't be saved, so") + ` ${name} is still on your list of computers. ${AGAIN}`,
  unknown: (name, kind) =>
    `It isn't known whether ` +
    (kind === "ssh"
      ? `Clawtrate was removed from ${name}.`
      : `${name} was taken off your computers.`) +
    " Look in Settings › Computers.",
  // Says nothing of what is still there: an earlier try may have got through.
  reach: (name) => `Couldn't reach ${name} to remove Clawtrate. ${AGAIN}`,
  half: (name) =>
    `Clawtrate was stopped on ${name} but couldn't be deleted. Its bots aren't running. ${AGAIN}`,
  there: (name) =>
    `Clawtrate couldn't be removed from ${name}. It's still installed there. ${AGAIN}`,
};

export const COMPUTER_REMOVE_WORDS = {
  said: (bot: string, { name, kind }: { name: string; kind: ComputerKind }) =>
    kind === "ssh"
      ? `${bot} removed Clawtrate from ${name}.`
      : `${bot} took ${name} off your computers. Its bots keep working.`,
  notRemoved: (name: string, kind: ComputerKind, stop: NotRemovedStop) => STOPPED[stop](name, kind),
  /** The app turned it away before it began. */
  notBegun: (name: string) => `${name} wasn't removed.`,
  goesOn: (name: string) => `${name}${STILL_REMOVED}`,
  /** The app's connection went first. */
  notKnown: (name: string, mac: string | undefined) =>
    `Clawtrate on ${mac ?? "your Mac"} didn't say whether ${name} was removed. ` +
    "Look in Settings › Computers.",
} as const;

/** The line of a removal that ended: what became of it, in every case. */
export function removalEnded(
  bot: string,
  { name, kind }: { name: string; kind: ComputerKind },
  outcome: ComputerOutcome,
): string {
  const W = COMPUTER_REMOVE_WORDS;
  if (outcome.kind === "gone") return W.notKnown(name, outcome.mac);
  if (outcome.kind !== "answered") return W.notBegun(name);
  const { answer } = outcome;
  if ("removed" in answer) return W.said(bot, answer.removed);
  return "outcome" in answer && answer.outcome === "not-removed"
    ? W.notRemoved(answer.name, kind, answer.stop)
    : W.notBegun(name);
}
