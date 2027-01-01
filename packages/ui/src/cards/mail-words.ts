// The words of an email a bot asks to send (`send_gmail`), on the desktop and the iPhone: its
// state as the engine recorded it, each state's title and line, and who may send it.

import {
  noDeviceMarkWords,
  type ApprovalCard as Approval,
  type ApprovalMail,
} from "@clawtrate/core";

/** What the engine says of this device on an open email: whether it may send it, and who can. */
type Whose = Pick<Approval, "you" | "canAnswer">;

/**
 * Whether this connection may send: as the engine says on the card, or from an engine that doesn't,
 * only the account's owner, on their app.
 */
export const maySend = (scopes: readonly string[], card: Whose = {}): boolean =>
  card.you?.answer ?? scopes.includes("owner");

/**
 * Whether this connection may choose Don't send: declining sends nothing, so any device that answers
 * cards may, unless the engine says otherwise.
 */
export const mayDecline = (card: Whose, mine: boolean, canApprove: boolean): boolean =>
  card.you?.decline ?? (mine || canApprove);

/** The card's state: the engine's, with an unanswered email whose request ended as not sent. */
export type MailShown = ApprovalMail["state"] | "ended";

export function mailShown(card: Pick<Approval, "status">, mail: ApprovalMail): MailShown {
  if (mail.state !== "waiting") return mail.state;
  return card.status === "pending" ? "waiting" : "ended";
}

/**
 * The computer an email can be sent from, by the name the app shows for the engine's computer
 * (`machineName`); undefined when that name isn't known.
 */
const knownMachine = (machine: string | undefined): string | undefined =>
  machine === undefined || machine === "your computer" || machine === "this computer"
    ? undefined
    : machine;

/** Who can send an email that waits, to a device that can't. */
function whoSends(
  from: string,
  computer: string | undefined,
  { you, canAnswer }: Whose,
  noDeviceMark: boolean,
): string {
  const who = canAnswer?.[0];
  if (noDeviceMark && !who)
    return `Only the person who connected ${from} can send this email. ${noDeviceMarkWords(computer)}`;
  const machine = computer ?? "this bot's computer";
  // An engine that doesn't say, or this person's own device and an account from before the engine
  // kept who connected it.
  if (you === undefined || who?.you)
    return `Clawtrate on ${machine}, where ${from} was connected, can send this email.`;
  if (who !== undefined) return `Only ${who.name ?? "the owner"} can send this email.`;
  return `Only the person who connected ${from} can send this email. If that's you, use Clawtrate on ${machine}, or mark this device as yours there.`;
}

/** The title of an email that no longer waits, by what became of it, on anyone's card. */
export const MAIL_TITLES: Readonly<Record<NonNullable<Approval["mailState"]>, string>> = {
  sending: "Sending…",
  sent: "Sent",
  "not-sent": "Not sent",
  unconfirmed: "Not confirmed",
};

const NOT_CONFIRMED = "Gmail didn't say whether it went";

/** An email Gmail never confirmed, on its card and in Activity: it may have gone. */
export const MAIL_NOT_CONFIRMED = {
  title: MAIL_TITLES.unconfirmed,
  line: `${NOT_CONFIRMED}, so check Sent in Gmail before sending it again.`,
} as const;

/** The line under `MAIL_TITLES` for everyone but the email's person: `asked` says who that is. */
export const mailLineForOthers = (
  asked: string,
  state: NonNullable<Approval["mailState"]>,
): string => (state === "unconfirmed" ? `${asked} ${NOT_CONFIRMED}.` : asked);

/**
 * Each state's title and its one grey line. `machine` is the engine's computer as the app names it,
 * where the person who connected the account sends from; `card` is what the engine says of this
 * device, where the app reads it.
 */
export function mailWords(
  shown: MailShown,
  mail: Pick<ApprovalMail, "from" | "signInEnded">,
  bot: string,
  mine: boolean,
  machine?: string,
  card: Whose = {},
  noDeviceMark = false,
): { title: string; line: string } {
  const { from } = mail;
  switch (shown) {
    case "waiting":
      return mine
        ? { title: "Send this email?", line: `${bot} asks to send it from ${from}.` }
        : {
            title: "Waiting for approval",
            line: whoSends(from, knownMachine(machine), card, noDeviceMark),
          };
    case "sending":
      return { title: MAIL_TITLES.sending, line: "Waiting for Gmail to confirm it." };
    case "sent":
      return { title: MAIL_TITLES.sent, line: `Gmail confirmed it went from ${from}.` };
    case "not-sent":
      return { title: MAIL_TITLES["not-sent"], line: `Nothing went from ${from}.` };
    case "unconfirmed":
      return MAIL_NOT_CONFIRMED;
    case "voided":
      return { title: MAIL_TITLES["not-sent"], line: "This email can't be sent any more." };
    case "declined":
      return { title: MAIL_TITLES["not-sent"], line: "It was declined." };
    case "refused":
      // What closed the card, never whether the bot may ask now: that may have been set again since.
      return {
        title: MAIL_TITLES["not-sent"],
        line: mail.signInEnded
          ? `${from} needed to sign in again.`
          : "Sending was stopped before this email went.",
      };
    case "ended":
      return {
        title: MAIL_TITLES["not-sent"],
        line: "The request ended before anyone approved it.",
      };
  }
}

/** A press whose answer never came: it may still have been taken. */
export const PRESS_LOST = "This may not have gone through.";

/**
 * What a press that failed says. One whose answer never came may still have been taken, as its name
 * says, or in the desktop app its words, which arrive after Electron's own.
 */
export function pressFailed(error: unknown): string {
  const lost =
    error instanceof Error &&
    (error.name === "OutcomeUnknownError" || /didn't confirm/.test(error.message));
  return lost ? PRESS_LOST : "This didn't go through.";
}

/** An email's sender and recipients, a row each: Cc and Bcc only when it has them. */
export function mailRows(
  mail: Pick<ApprovalMail, "from" | "to" | "cc"> & { bcc?: string[] },
): [string, string][] {
  return [
    ["From", mail.from],
    ["To", mail.to.join(", ")],
    ...(mail.cc.length ? [["Cc", mail.cc.join(", ")] as [string, string]] : []),
    ...(mail.bcc?.length ? [["Bcc", mail.bcc.join(", ")] as [string, string]] : []),
  ];
}

/** The card of a draft a bot asks to save (`save_gmail_draft`): its title and its one grey line. */
export const draftWords = (from: string, bot: string): { title: string; line: string } => ({
  title: "Save this draft?",
  line: `${bot} asks to save it to the Gmail drafts of ${from}. It isn't sent.`,
});
