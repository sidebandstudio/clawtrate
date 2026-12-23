// What an email that waits for approval says to each device: whether it may send it, and who can.
// A card only the owner may allow says the same. Worked out as it is sent, never kept with the card.
import { mailNotYours } from "../connections/record.ts";
import type { AgentRequest } from "../types.ts";
import type { MailSend, PersonShown, Scope } from "../wire/frames.ts";
import type { Standing } from "./roles.ts";

/** Whose the device a card is sent to is. */
export interface Viewer {
  standing: Standing | undefined;
  /** What its role leaves of the device's own. */
  scopes: readonly Scope[];
  /** The original owner's: their app, or a device they marked. */
  owner: boolean;
  deviceId: string | undefined;
  person: string | null;
  /** Its app said it shows emails (`connection.understands`), so it is sent them whole. */
  mail: boolean;
  /** Its app said it shows an email's files too (`mailFiles`), so it is sent such an email whole. */
  mailFiles: boolean;
  /** Its app said it shows the engine's cards for T3 Code whole (`t3Code`). */
  t3Code: boolean;
}

/** Whether `viewer` is sent `mail` whole, with its files: only then may it send it. */
export const seesMail = (viewer: Viewer, mail: Pick<MailSend, "files">): boolean =>
  viewer.mail && (viewer.mailFiles || mail.files === undefined);

/** Whether the device is known to be someone's: the owner's, or a person's of the team. */
const claimed = (viewer: Viewer) => viewer.owner || viewer.person !== null;

/** What a Send is told on an app that wasn't sent the whole email. */
export const MAIL_UNSEEN =
  "Update Clawtrate on this device to see the whole email before you send it.";

/**
 * Why `viewer` can't send an email from `address`, on the engine on `machine`: who can, or on a
 * device that is nobody's, how its own person could. The owner's own device is told so only for an
 * account that isn't known as theirs, which only that computer sends from.
 */
export function mailRefused(viewer: Viewer, address: string, machine: string | undefined): string {
  if (viewer.owner) return mailNotYours(address, machine);
  if (claimed(viewer)) return "Only the owner can send this email.";
  return (
    `Only the person who connected ${address} can send this email. If that's you, use Clawtrate ` +
    `on ${machine?.trim() || "this bot's computer"}, or mark this device as yours there.`
  );
}

/**
 * What an open email says to `viewer`: what they may do with it, and when that isn't to send it,
 * who can. To a device that is nobody's it doesn't say who, as that may be the person holding it.
 */
export function mailFor(
  viewer: Viewer,
  you: { answer: boolean; decline: boolean },
): Pick<AgentRequest, "you" | "canAnswer"> {
  if (you.answer || !claimed(viewer)) return { you };
  const owner: PersonShown = { owner: true, ...(viewer.owner && { you: true as const }) };
  return { you, canAnswer: [owner] };
}
