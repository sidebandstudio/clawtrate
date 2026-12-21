// The words of an email a bot asks to send (`send_gmail`), on the desktop and the iPhone: its
// state as the engine recorded it, each state's title and line, and who may send it.

import type { ApprovalCard as Approval, ApprovalMail } from "@clawtrate/core";

/** Whether this connection is the one that may send: only the account's owner, on their app. */
export const maySend = (scopes: readonly string[]): boolean => scopes.includes("owner");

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

/**
 * Each state's title and its one grey line. `machine` is the engine's computer as the app names it,
 * where the person who connected the account sends from.
 */
export function mailWords(
  shown: MailShown,
  mail: Pick<ApprovalMail, "from">,
  bot: string,
  mine: boolean,
  machine?: string,
): { title: string; line: string } {
  const { from } = mail;
  switch (shown) {
    case "waiting":
      return mine
        ? { title: "Send this email?", line: `${bot} asks to send it from ${from}.` }
        : {
            title: "Waiting for approval",
            line: `Only Clawtrate on ${knownMachine(machine) ?? "this bot's computer"}, where ${from} was connected, can send this email.`,
          };
    case "sending":
      return { title: "Sending…", line: "Approved. Waiting for Gmail to confirm it." };
    case "sent":
      return { title: "Sent", line: `Gmail confirmed it went from ${from}.` };
    case "not-sent":
      return { title: "Not sent", line: `Nothing went from ${from}.` };
    case "unconfirmed":
      return {
        title: "Not confirmed",
        line: "Gmail didn't say whether it went. Check Sent in Gmail before sending it again.",
      };
    case "voided":
      return {
        title: "Changed, not sent",
        line: "It changed after it was shown. A new version needs its own approval.",
      };
    case "declined":
      return { title: "Not sent", line: "It was declined. Nothing went." };
    case "refused":
      return { title: "Not sent", line: `${bot} may no longer send from ${from}.` };
    case "ended":
      return { title: "Not sent", line: "The request ended before anyone approved it." };
  }
}

/** The email's sender and recipients, a row each: Cc and Bcc only when it has them. */
export function mailRows(mail: ApprovalMail): [string, string][] {
  return [
    ["From", mail.from],
    ["To", mail.to.join(", ")],
    ...(mail.cc.length ? [["Cc", mail.cc.join(", ")] as [string, string]] : []),
    ...(mail.bcc.length ? [["Bcc", mail.bcc.join(", ")] as [string, string]] : []),
  ];
}
