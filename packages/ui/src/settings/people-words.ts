// Settings › People's words: who uses the bots, what each role may do, the codes and what each
// question says before a yes. Pure, so the phone can take them too.
import type { MadeBy, Person, PersonRole } from "@clawtrate/core";
import { clockTime } from "../format.ts";

/** Settings opened at this row opens Invite itself. */
export const INVITE_ROW = "invite-someone";

export const PEOPLE_NAME = "People";

/** The most of a joined device's name its notice shows. */
const DEVICE_SHOWN = 32;
/**
 * The name a joined device gave itself, as its notice shows it: one line, cut, with no mark that
 * ends a sentence before a space or at its end.
 */
export function shownDevice(name: string): string {
  const line = name
    .replace(/(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
  const plain = line.replace(/[.!?…:;。！？：；]+(?=\s|$)/gu, "").trim() || line;
  const letters = [...new Intl.Segmenter().segment(plain)].map(({ segment }) => segment);
  return letters.length <= DEVICE_SHOWN
    ? plain
    : `${letters.slice(0, DEVICE_SHOWN).join("").trimEnd()}…`;
}

export const ROLE_NAMES: Record<PersonRole, string> = {
  owner: "Owner",
  manager: "Manager",
  member: "Member",
};
/** What each role may do, as its choice says it, the smallest first. */
export const ROLE_LINES: ReadonlyArray<[PersonRole, string]> = [
  ["member", "Can chat with bots on Claude Code. Can't allow changes."],
  ["manager", "Can also allow changes, and set up bots and routines."],
  ["owner", "Can also manage people, subscriptions and this computer."],
];
/** "a Member", "an Owner". */
export const aRole = (role: PersonRole) => `${role === "owner" ? "an" : "a"} ${ROLE_NAMES[role]}`;

/** Someone by name, in the middle of a sentence; the original owner may have given none. */
export const nameOf = ({ name }: Pick<Person, "name">) => name ?? "the owner";

/** Whose connected accounts a sentence is about: the asker's own, or the original owner's. */
export type Accounts = { mine: true } | { mine: false; owner: string | undefined };
const accountsOf = (accounts: Accounts) =>
  accounts.mine
    ? "your connected accounts"
    : `${accounts.owner === undefined ? "the owner" : accounts.owner}'s connected accounts`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What each role may have a bot do. */
const CAN_HAVE: Record<PersonRole, string> = {
  member: "ask a bot for anything it can read",
  manager: "have a bot run any command and change any file on this computer",
  owner: "have a bot do anything on this computer",
};

export const PEOPLE_WORDS = {
  you: "You",
  owner: "The owner",
  noDevices: "No devices",
  addDevice: "Add a device",
  addDeviceFor: (name: string) => `Add a device for ${name}`,
  addOwnDevice: "Add a device of yours",
  more: (name: string) => `More for ${name}`,
  changeRole: "Change role",
  remove: "Remove",
  invite: "Invite someone",
  inviteLine: "They can use your bots, with their own code.",
  offer: (name: string, until: number) => `${name}'s code works until ${clockTime(until)}.`,
  readFailed: "Clawtrate couldn't read who uses your bots.",
  cantReach: (here: string) => `Can't reach ${here}, so who uses your bots can't be read now.`,
  tryAgain: "Try again",
  joined: (name: string, role: PersonRole) => `${name} joined as ${aRole(role)}`,
  told: (name: string, role: PersonRole, device: string | undefined) =>
    `${name} joined as ${aRole(role)}${device === undefined ? "" : `, on ${device}`}.`,
  ok: "OK",

  // The routines that aren't known to be the owner's, before the first invite.
  whichYours: "Which of these are yours?",
  routines: "Routines",
  routinesLine: "The rest keep running, without your connected accounts.",
  selectAll: "Select all",
  clearAll: "Clear all",
  claimLater: "You can claim the rest later.",
  continue: "Continue",
  noneMine: "None are mine",
  claiming: "Saving…",
  claimFailed: "Couldn't save which are yours. Press Try again.",

  // Invite someone.
  theirName: "Their name",
  yourName: "Your name, as others see it",
  whatTheyDo: "What they can do",
  canRead: (name: string, role: PersonRole) =>
    `${name === "" ? "They" : name} can read every bot, chat and file here, and ${CAN_HAVE[role]}.`,
  accountsOff: (name: string, accounts: Accounts) =>
    `${capital(accountsOf(accounts))} don't work in chats ${name === "" ? "they write" : `${name} writes`} in.`,
  unmarked: (count: number) =>
    count === 1
      ? "1 device here isn't marked as yours. Once someone joins, it can read but not write."
      : `${count} devices here aren't marked as yours. Once someone joins, they can read but not write.`,
  mark: (count: number) => `Mark ${count === 1 ? "it" : "them"} in Computers`,
  makeCode: "Make a code",
  making: "Making a code…",
  addTheirName: "Add their name.",
  addYourName: "Add your name.",
  nameTaken: "Someone here already has that name.",
  codeFailed: "Couldn't make a code. Press Try again.",

  // A code.
  codeOf: (name: string) => `${name}'s code`,
  deviceFor: (name: string) => `Another device for ${name}`,
  ownDevice: "Another device of yours",
  give: (name: string) => `Give this to ${name} yourself.`,
  stays: (name: string, role: PersonRole) => `${name} stays ${aRole(role)}.`,
  scanOwn: "Scan or paste this on your other device.",
  where: (until: number, leads: { wifi: string } | { host: string; tailscale: boolean }) =>
    "wifi" in leads
      ? `It works once, until ${clockTime(until)}, on the same Wi-Fi as ${leads.wifi}.`
      : `It works once, until ${clockTime(until)}. It leads to ${leads.host}${leads.tailscale ? ", a Tailscale name" : ""}.`,
  until: (until: number) => `It works once, until ${clockTime(until)}.`,
  qr: "QR code of the setup code",
  waiting: (name: string) => `Waiting for ${name}`,
  waitingOwn: "Waiting for your device",
  copy: "Copy code",
  copied: "Copied",
  cancelCode: "Cancel code",
  cancelFailed: "Couldn't cancel this code. It may still work. Press Cancel code again.",
  expired: "This code has expired.",
  notHere: "This code was made in another window.",
  newCode: "Make a new code",
  on: (device: string | undefined) => (device === undefined ? "" : `On ${device}. `),
  notThem: (name: string) => `If that isn't ${name}, remove them.`,
  notThemTell: (name: string) => `If that isn't ${name}, tell an Owner.`,
  connected: (device: string) => `${device} is connected`,
  notTheirs: (name: string) => `If that isn't ${name}'s, remove it in Settings › Computers.`,
  notYours: "If that isn't yours, remove it in Settings › Computers.",
  done: "Done",

  // Another device that joined as this person, on their others, and where a Member looks for a code.
  joinedAsYou: "A new device joined as you:",
  madeCode: (by: MadeBy) => `${by.you ? "You" : (by.name ?? "The owner")} made its code.`,
  thatComputer: "that computer",
  ownerAdds: "An Owner can add another device for you.",

  // Change role, and the question before someone is made an Owner.
  roleOf: (name: string) => `What ${name} can do`,
  smaller: (name: string) => `Anything ${name} started that can't ask first stops at once.`,
  changing: "Changing…",
  changeFailed: "Couldn't change this. Press Try again.",
  changed: (name: string, role: PersonRole) => `${name} is ${aRole(role)} now.`,
  makeOwner: (name: string) => `Make ${name} an Owner?`,
  makeOwnerLine: (name: string, accounts: Accounts) =>
    `${name} can then invite and remove people, change every bot, and have a bot do anything on this computer that you can. Clawtrate still uses ${accountsOf(accounts)} only for ${accounts.mine ? "you" : (accounts.owner ?? "the owner")}.`,
  makeOwnerYes: "Make an Owner",

  removeTitle: (name: string) => `Remove ${name}?`,
  removeLine:
    "Their devices stop at once, with anything they started or sent. Their routines turn off. Chats and files stay.",
  removing: "Removing…",
  removeFailed: (name: string) =>
    `Couldn't remove ${name}. They may still be connected. Press Try again.`,
  removed: (name: string) => `${name} was removed.`,
  cancel: "Cancel",
} as const;
