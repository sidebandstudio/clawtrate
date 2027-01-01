// The words of connecting a Google account and taking it away: what Google will ask for, how a
// sign-in ended with its one next step, and what became of a removal. They say only what the
// engine recorded or the app was answered: never which account someone chose at Google, nor that
// Google ended access when only this computer did.
import type {
  ChatServiceName,
  GoogleAbility,
  GoogleAccount,
  GoogleGroup,
  GoogleOffer,
  GoogleRemoval,
  GoogleRemovalQuestion,
  GoogleSignIn,
  GoogleSignInAsk,
} from "@clawtrate/core";
import { SERVICE_NAMES } from "./service-words.ts";
import { ABILITY_ORDER, ABILITY_WORDS, allowedFor, hasAccess, sendOf } from "./words.ts";

/** The page where a Google account lists the apps that have access to it. */
export const GOOGLE_CONNECTIONS = "https://myaccount.google.com/connections";

/** Where each AI provider keeps the setting that lets it train on a person's chats. */
export const CLAUDE_SETTINGS = "https://claude.ai/settings/data-privacy-controls";
export const CHATGPT_SETTINGS = "https://chatgpt.com/#settings/DataControls";

export const CONNECT_WORDS = {
  addApp: "Add app",
  addAnApp: "Add an app",
  connect: "Connect",
  manage: "Manage",
  findApp: "Find an app",
  noApp: (term: string) => `No app matches "${term}".`,
  addAccount: "Add account",
  addAnother: "Add another account",
  connectGoogle: "Connect Google",
  empty: "No connections yet",
  /** Where the engine doesn't say whether there are any. */
  noneShown: "No connections to show",
  choose: "What to connect",
  startsOff: "No bot can use it until you turn its access on.",
  keepsAccess: "Bots keep the access they have, where Google still gives it.",
  training:
    "Their settings decide whether your chats may help train their AI. Turn that off before you connect.",
  claudeSettings: "Claude settings",
  chatgptSettings: "ChatGPT settings",
  continueGoogle: "Continue with Google",
  waiting: "Finish signing in with Google in your browser.",
  tryAgain: "Try again",
  reviewChoices: "Review choices",
  noneNow: "Google can't be connected here now.",
  cancel: "Cancel",
  close: "Close",
  done: "Done",
  showAccounts: "Show accounts",
  listedAgain: "This account is already in your list. Sign in again to use it.",
  signIn: "Sign in again",
  signInTo: (address: string) => `Sign in to ${address} again`,
  addPermission: "Add permission",
  keptIn: (computer: string) => `Kept in ${computer}'s Keychain.`,
  disconnect: "Disconnect Google",
  disconnectAction: "Disconnect",
  disconnectLine: "All bots lose access to this account.",
  onlyHere: "Only on this computer",
  disconnecting: "Disconnecting…",
  removing: "Removing…",
  remove: "Remove",
  openGoogle: "Open your Google connections",
  added: (what: string) => `${what} added. Bots can't use it until you turn it on.`,
  notAdded: (what: string) => `${what} wasn't added. Everything else still works.`,
} as const;

/** Each group's name. */
export const GROUP_NAME: Record<GoogleGroup, string> = { mail: "Gmail", calendar: "Calendar" };

/** What Google is asked for with a group, where this app offers sending on Ask (`sends`) or not. */
export const groupLine = (group: GoogleGroup, sends: boolean): string =>
  group === "calendar"
    ? "Read your events."
    : sends
      ? "Read mail and save drafts. Send an email only after you approve it."
      : "Read mail and save drafts. Google will mention sending; no bot can send.";

/** Where what a bot uses goes, of what this build can connect. */
export const goesTo = (groups: readonly GoogleGroup[]): string => {
  const from = groups.map((group) => (group === "mail" ? "mail" : "calendar")).join(" or ");
  return `What a bot uses from your ${from} goes to its AI provider, such as Anthropic or OpenAI. No Clawtrate server gets your Google sign-in.`;
};

const either = (services: readonly ChatServiceName[]) =>
  services.map((service) => SERVICE_NAMES[service]).join(" or ");

/** Under "No connections yet": what Add app has, by name only what can be linked in this build. */
export const emptyLine = (services: readonly ChatServiceName[]): string =>
  "Connect an account to choose what bots can do." +
  (services.length === 0 ? "" : ` Add ${either(services)} to write to them there.`);

/** What passes through Clawtrate's own server, by the services this build offers; null with none. */
export const throughServer = (offered: readonly ChatServiceName[]): string | null =>
  offered.length === 0
    ? null
    : `If you ask in ${either(offered)}, the bot's answer passes through Clawtrate's server. It isn't kept there.`;

/** What Google can be connected for in this build, as Add an app's row says it. */
export const offeredLine = (groups: readonly GoogleGroup[]): string =>
  groups.map((group) => (group === "mail" ? "Gmail" : "Google Calendar")).join(" and ");

/** The group each ability is asked for with. */
export const GROUP_OF: Record<GoogleAbility, GoogleGroup> = {
  read: "mail",
  draft: "mail",
  "calendar-read": "calendar",
};

/** A build can offer just one group. With neither, the whole account has its own notice. */
export const unavailableHere = (offer: GoogleOffer | undefined, group: GoogleGroup) =>
  offer && offer.groups.length > 0 && !offer.groups.includes(group)
    ? `${GROUP_NAME[group]} is unavailable here.`
    : null;

/** The groups the bot holds, even where a change of build has made one unavailable. */
export function grantedGroups(account: GoogleAccount, botId: string): GoogleGroup[] {
  const groups = allowedFor(account, botId).map((ability) => GROUP_OF[ability]);
  if (sendOf(account, botId) === "ask") groups.push("mail");
  return groups;
}

/** The groups an account's sign-in holds something of, also while it isn't connected. */
export const heldGroups = (account: GoogleAccount): GoogleGroup[] =>
  (["mail", "calendar"] as const).filter((group) =>
    [...account.offered, ...(account.held ?? [])].some((ability) => GROUP_OF[ability] === group),
  );

/** The groups an account's page has rows for: each this build offers, and each the account holds. */
export const shownGroups = (
  account: GoogleAccount,
  offer: GoogleOffer | undefined,
): GoogleGroup[] =>
  (["mail", "calendar"] as const).filter(
    (group) => offer?.groups.includes(group) || heldGroups(account).includes(group),
  );

/** Signing in again is offered: the account's owner is confirmed and this build offers a sign-in. */
export const canSignIn = (account: GoogleAccount, offer: GoogleOffer | undefined): boolean =>
  account.grantsKnown && account.confirmed && (offer?.groups.length ?? 0) > 0;

/** Disconnect is offered: this engine can, and the account isn't disconnected already. */
export const canDisconnect = (account: GoogleAccount, offer: GoogleOffer | undefined): boolean =>
  offer?.disconnect === true && account.state !== "disconnected";

/**
 * The next step beside what an account that no bot can use says: signing in again, or disconnecting
 * it, or finishing that. None where this engine doesn't offer it.
 */
export function nextStep(
  account: GoogleAccount,
  offer: GoogleOffer | undefined,
): { word: string; does: "sign-in" | "disconnect" } | null {
  const removes = account.state !== "disconnected" && (account.revokePending || !account.confirmed);
  if (!removes)
    return canSignIn(account, offer) ? { word: CONNECT_WORDS.signIn, does: "sign-in" } : null;
  return canDisconnect(account, offer)
    ? {
        word: account.revokePending ? CONNECT_WORDS.remove : CONNECT_WORDS.disconnectAction,
        does: "disconnect",
      }
    : null;
}

/**
 * The group to add for an ability the sign-in doesn't hold: only on a connected account, and only
 * while this build offers that group and every one the account holds, as the engine asks.
 */
export function groupToAdd(
  account: GoogleAccount,
  ability: GoogleAbility,
  offer: GoogleOffer | undefined,
): GoogleGroup | null {
  const group = GROUP_OF[ability];
  return canSignIn(account, offer) &&
    account.state === "connected" &&
    !account.revokePending &&
    !account.offered.includes(ability) &&
    [group, ...heldGroups(account)].every((each) => offer!.groups.includes(each))
    ? group
    : null;
}

const named = (groups: readonly GoogleGroup[]) =>
  groups.map((group) => GROUP_NAME[group]).join(" and ");

/** What changed of what can be connected here while a card was open; null when nothing did. */
export function offerChanged(
  before: readonly GoogleGroup[],
  now: readonly GoogleGroup[],
): string | null {
  const gone = named(before.filter((group) => !now.includes(group)));
  const came = named(now.filter((group) => !before.includes(group)));
  if (now.length === 0) return gone ? CONNECT_WORDS.noneNow : null;
  const what = !gone
    ? came && `${came} can be connected here now too.`
    : came
      ? `${gone} can't be connected here now, but ${came} can.`
      : `${gone} can't be connected here now.`;
  return what ? `${what} Check your choice.` : null;
}

/** Why a group can't be added to an account now, by the rule `groupToAdd` goes by; null while it can. */
export function cantAdd(
  account: GoogleAccount | undefined,
  group: GoogleGroup,
  offer: GoogleOffer,
): string | null {
  if (!offer.groups.includes(group)) return `${GROUP_NAME[group]} can't be added here now.`;
  const gone = (account ? heldGroups(account) : []).filter((each) => !offer.groups.includes(each));
  return gone.length === 0
    ? null
    : `${named(gone)} can't be connected here now, so ${GROUP_NAME[group]} can't be added.`;
}

/** What adding a group adds, by name: the whole group, or the one ability missing of it. */
export function addingName(account: GoogleAccount, group: GoogleGroup): string {
  const missing = ABILITY_ORDER.filter(
    (ability) => GROUP_OF[ability] === group && !account.offered.includes(ability),
  );
  return missing.length === 1 && heldGroups(account).includes(group)
    ? ABILITY_WORDS[missing[0]!].name
    : GROUP_NAME[group];
}

/** What Google may ask about again as a permission is added. */
export const againLine = (account: GoogleAccount): string => {
  const held = heldGroups(account).map((group) => GROUP_NAME[group]);
  return `Google may ask about ${held.join(" and ")} again. What's connected stays as it is.`;
};

/** What signing in again means for the bots: access one has on a connected account stays. */
export const accessAfter = (account: GoogleAccount): string =>
  account.bots.some(({ botId }) => hasAccess(account, botId))
    ? CONNECT_WORDS.keepsAccess
    : CONNECT_WORDS.startsOff;

/** What a held group this build doesn't offer means for signing in again; null when all are. */
export function leftOut(account: GoogleAccount, offer: GoogleOffer): string | null {
  const gone = heldGroups(account).filter((group) => !offer.groups.includes(group));
  return gone.length === 0
    ? null
    : `This version can't connect ${gone.map((group) => GROUP_NAME[group]).join(" or ")}, so signing in again leaves it out.`;
}

/**
 * What goes when a held group that could be asked for isn't chosen for signing in again; null when
 * every one is, or none is chosen and so nothing can be signed in to.
 */
export function goesWithout(
  account: GoogleAccount,
  offer: GoogleOffer,
  chosen: readonly GoogleGroup[],
): string | null {
  const gone = heldGroups(account).filter(
    (group) => offer.groups.includes(group) && !chosen.includes(group),
  );
  if (gone.length === 0 || chosen.length === 0) return null;
  const them = gone.length === 1 ? "it" : "them";
  const used = account.bots.some(
    ({ botId, send }) =>
      allowedFor(account, botId).some((ability) => gone.includes(GROUP_OF[ability])) ||
      (send === "ask" && gone.includes("mail")),
  );
  return `Signing in again without ${gone.map((group) => GROUP_NAME[group]).join(" and ")} takes ${them} off this account.${used ? ` Bots lose their access to ${them}.` : ""}`;
}

/** The ways a sign-in ends with nothing connected. One that `moved` never started. */
export type SignInEnd = Exclude<GoogleSignIn["kind"], "connected" | "already-connected" | "moved">;

/**
 * How a sign-in that connected nothing ended: its sentence, and its one next step: pressing again,
 * or the list the account is in already. `cancelled` never says who said no: it may have been
 * Google.
 */
export function signInEnded(
  kind: SignInEnd,
  ask: GoogleSignInAsk,
): { text: string; again: boolean; listed?: true } {
  switch (kind) {
    case "cancelled":
      return { text: "Sign-in was cancelled.", again: true };
    case "timed-out":
      return { text: "Sign-in timed out. Try again.", again: true };
    case "browser-unavailable":
      return { text: "Couldn't open your browser. Try again.", again: true };
    case "account-mismatch":
      // A new account's address is another row's: signing in the same way can't change that.
      if (ask.kind === "connect")
        return {
          text: "This address is already in your list. The new account wasn't connected.",
          again: false,
          listed: true,
        };
      return { text: "That isn't the account you chose. Try again.", again: true };
    case "identity-unavailable":
      return { text: "Couldn't confirm this Google account. Try again.", again: true };
    case "nothing-granted":
      return { text: "Google gave none of the permissions asked for. Try again.", again: true };
    case "group-unavailable":
      return { text: "This version of Clawtrate doesn't offer that permission.", again: false };
    // It may have been kept or not: look first, and never try again by itself.
    case "unknown":
      return {
        text:
          ask.kind === "connect"
            ? "We didn't hear back. Check the list before trying again."
            : "We didn't hear back. Check this account before trying again.",
        again: false,
      };
    case "failed":
      return { text: "Google sign-in didn't finish. Try again in a moment.", again: true };
  }
}

/** How a sign-in ended, where trying the same again isn't the next step. */
export const withoutAgain = (text: string): string => text.replace(/ Try again[^.]*\.$/u, "");

/** An account just connected, or signed in again: what it can be used for, from what it holds. */
export function connectedLine(account: GoogleAccount, asked: readonly GoogleGroup[]): string {
  const missing = ABILITY_ORDER.filter(
    (ability) => asked.includes(GROUP_OF[ability]) && !account.offered.includes(ability),
  );
  const access =
    account.bots.length === 0 ? "All bot access is off." : "Each bot's access is as shown here.";
  if (missing.length === 0) return `Connected. ${access}`;
  const names = missing.map((ability) => ABILITY_WORDS[ability].name);
  return `Connected without ${names.join(" and ")}. ${access}`;
}

export const alreadyConnected = (address: string) => `${address} is already connected.`;

/** The question before a removal. A sign-in kept only to be removed is asked about by what is left. */
export function removalQuestion(account: GoogleAccount): {
  title: string;
  text: string;
  action: string;
  busy: string;
} {
  return account.revokePending
    ? {
        title: `Remove Clawtrate from ${account.address} at Google?`,
        text: "This also ends Clawtrate's access on any other computer where this account is connected. To keep it there, choose Only on this computer.",
        action: CONNECT_WORDS.remove,
        busy: CONNECT_WORDS.removing,
      }
    : {
        title: `Disconnect ${account.address}?`,
        text: `All bots will lose access to this account, on any other computer where it's connected too.${heldGroups(account).includes("mail") ? " Emails already sent and drafts in Gmail stay there." : ""}`,
        action: CONNECT_WORDS.disconnectAction,
        busy: CONNECT_WORDS.disconnecting,
      };
}

/** The emails that wait on the account, as the question says them; null with none. */
export function waitingLine(
  question: Extract<GoogleRemovalQuestion, { kind: "ask" }>,
): string | null {
  const { waiting, email } = question;
  if (waiting === 0) return null;
  const what = email
    ? `${email.bot}'s email “${email.subject}” is waiting for you. It can't be sent after this.`
    : waiting === 1
      ? "1 email is waiting for you. It can't be sent after this."
      : `${waiting} emails are waiting for you. They can't be sent after this.`;
  return `${what} Bots can keep working without this account.`;
}

/**
 * What became of a removal, and whether it offers the way to Google's own page. `tone` is `ok` only
 * for what is done; null for a no, which says nothing.
 */
export function removalEnded(
  kind: GoogleRemoval["kind"],
): { text: string; tone: "ok" | "error"; google?: true } | null {
  switch (kind) {
    case "cancelled":
      return null;
    case "disconnected":
      return { text: "Disconnected. No bot can use this account.", tone: "ok" };
    case "google-unconfirmed":
      return {
        text: "Bots can no longer use this account. Google hasn't confirmed removal.",
        tone: "error",
      };
    case "removed-here":
      return {
        text: "Removed from this computer. Google may still list Clawtrate for this account.",
        tone: "ok",
        google: true,
      };
    case "credential-kept":
      return { text: "The sign-in is still on this computer. Bots can't use it.", tone: "error" };
    case "unknown":
      return {
        text: "We didn't hear back. Check this account before trying again.",
        tone: "error",
      };
    case "failed":
      return { text: "That didn't go through. Try again.", tone: "error" };
  }
}
