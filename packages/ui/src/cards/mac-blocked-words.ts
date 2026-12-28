// The card on a Mac a bot couldn't start using (`macBlocked`): what the engine found there, on which
// Mac, and the one thing that lets the bot go on. The engine's own words, for the bot and for an app
// from before the card, are in `packages/engine/src/tools/computer-words.ts`.
import type { ApprovalAction } from "@clawtrate/core";
import { atStart } from "../format.ts";

export type MacBlock = NonNullable<ApprovalAction["macBlocked"]>;

/** What was found, before the person did anything and once the card is settled. */
const STATE: Record<MacBlock, (mac: string) => [now: string, then: string]> = {
  locked: (mac) => [`${atStart(mac)} is locked`, `${atStart(mac)} was locked`],
  display: (mac) => [
    `${atStart(mac)} has no available display`,
    `${atStart(mac)} had no available display`,
  ],
  absent: (mac) => [`Clawtrate isn't installed on ${mac}`, `Clawtrate wasn't installed on ${mac}`],
  old: (mac) => [`Clawtrate on ${mac} is too old`, `Clawtrate on ${mac} was too old`],
  copies: (mac) => [
    `${atStart(mac)} has more than one copy of Clawtrate`,
    `${atStart(mac)} had more than one copy of Clawtrate`,
  ],
  outside: (mac) => [
    `Clawtrate isn't in Applications on ${mac}`,
    `Clawtrate wasn't in Applications on ${mac}`,
  ],
  unopened: (mac) => [`Clawtrate didn't open on ${mac}`, `Clawtrate didn't open on ${mac}`],
  unknown: (mac) => [`Clawtrate couldn't check ${mac}`, `Clawtrate couldn't check ${mac}`],
};

/** What a person does at the Mac. None where the engine couldn't tell what is wrong. */
const STEP: Record<MacBlock, string | null> = {
  locked: "unlock it",
  display: "wake or connect its display",
  absent: "put Clawtrate in Applications and open it once",
  old: "update Clawtrate",
  copies: "keep only the copy of Clawtrate in Applications",
  outside: "move Clawtrate to Applications and open it",
  unopened: "open Clawtrate once",
  unknown: null,
};

/** The app is there and has its permissions only once each is given: these are not the last step. */
const APP: ReadonlySet<MacBlock> = new Set(["absent", "old", "copies", "outside"]);

/** `here`: the person is at that Mac, as its owner's own app is. */
export function macBlockedWords(block: MacBlock, bot: string, mac: string, here: boolean) {
  const step = STEP[block];
  const at = here ? "" : `At ${mac} or over Screen Sharing, `;
  const does = `${at}${step}, then check again.`;
  const more = APP.has(block)
    ? " macOS may then ask there for Accessibility and Screen Recording."
    : "";
  return {
    title: STATE[block](mac)[0],
    line:
      step === null
        ? "The check gave no reason, so check again."
        : does[0]!.toUpperCase() + does.slice(1),
    /** Behind the "i": what the press does and doesn't do. */
    about:
      (block === "unopened"
        ? `${bot}'s request waits here. Check again opens Clawtrate on ${mac} once more and allows nothing.`
        : `${bot}'s request waits here. Check again only looks at ${mac} and allows nothing.`) +
      more +
      ` If ${bot} still needs your OK, it asks separately.`,
    settled: `${STATE[block](mac)[1]} when ${bot} asked to use it.`,
  };
}

/** A Mac card while this device can't reach its engine. Nothing on it is checked meanwhile. */
export const macAwayLine = (mac: string): string =>
  `Can't reach ${mac}, so this shows the last it said.`;

/** The same on the Mac itself, whose own engine doesn't answer. */
export const MAC_LAST_FOUND =
  "Clawtrate isn't connected, so this shows the last it found on this Mac.";

/** A block this app knows, on a card or in the list; an engine after it may name another. */
export const macBlockOf = (action: { macBlocked?: string } | undefined): MacBlock | undefined =>
  action?.macBlocked !== undefined && Object.hasOwn(STATE, action.macBlocked)
    ? (action.macBlocked as MacBlock)
    : undefined;
