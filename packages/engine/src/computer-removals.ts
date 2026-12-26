// What is said of a bot's removal of one of the person's computers (#3873), by its line and to the
// bot. A computer added over SSH has Clawtrate taken off it, which stops its bots; one added with a
// code only leaves the app's list. Its line is written as an add's is (`computer-adds.ts`).
import { removalNotBegun, removalStopped } from "./computer-stop-words.ts";
import {
  startClawtrateOn,
  type ComputerKind,
  type ComputerOutcome,
  type NotRemovedStop,
} from "./computer-requests.ts";

/** What the id of a line that says a removal goes on starts with. */
export const REMOVE_GOES_ON = "computer-remove:";
/** What follows the computer's name on that line. */
export const STILL_REMOVED = " is still being removed. How it ends will show here.";

export const COMPUTER_REMOVE_WORDS = {
  said: (bot: string, { name, kind }: { name: string; kind: ComputerKind }) =>
    kind === "ssh"
      ? `${bot} removed Clawtrate from ${name}.`
      : `${bot} took ${name} off your computers. Its bots keep working.`,
  /** Only off the app's list, after a removal that failed. `unsure`: that one got no answer. */
  saidOnlyHere: (bot: string, name: string, unsure = false) =>
    `${bot} took ${name} off your computers. ` +
    (unsure ? "Clawtrate may still be on it." : "Clawtrate stays on it."),
  notRemoved: (name: string, kind: ComputerKind, stop: NotRemovedStop) =>
    removalStopped(name, kind, stop),
  /** The app turned it away before it began. */
  notBegun: removalNotBegun,
  /** Asked and made by an app on another computer, which doesn't say which of the two it did. */
  saidThere: (bot: string, name: string) => `${bot} removed ${name} from your computers.`,
  notDoneThere: (name: string, mac: string | undefined) =>
    `Removing ${name} didn't finish. ${startClawtrateOn(mac)} said why.`,
  goesOn: (name: string) => `${name}${STILL_REMOVED}`,
  /** The app's connection went first. */
  notKnown: (name: string, mac: string | undefined) =>
    `${startClawtrateOn(mac)} didn't say whether ${name} was removed. ` +
    "Look in Settings › Computers.",
} as const;

/**
 * The line of a removal that ended: what became of it, in every case. `onlyHere`: of one that only
 * took it off the app's list, which stops where one added with a code does, and where the removal
 * before it stopped.
 */
export function removalEnded(
  bot: string,
  {
    name,
    kind,
    onlyHere,
  }: { name: string; kind: ComputerKind; onlyHere?: NotRemovedStop | undefined },
  outcome: ComputerOutcome,
): string {
  const W = COMPUTER_REMOVE_WORDS;
  if (outcome.kind === "gone") return W.notKnown(name, outcome.mac);
  if (outcome.kind !== "answered") return W.notBegun(name);
  const { answer } = outcome;
  if ("removed" in answer)
    return onlyHere
      ? W.saidOnlyHere(bot, answer.removed.name, onlyHere === "unknown")
      : W.said(bot, answer.removed);
  return "outcome" in answer && answer.outcome === "not-removed"
    ? W.notRemoved(answer.name, onlyHere ? "code" : kind, answer.stop)
    : W.notBegun(name);
}
