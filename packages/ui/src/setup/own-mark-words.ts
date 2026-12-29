// The words of marking this device as the owner's own on another computer. `here` is this computer
// as a sentence names it ("this Mac"), `there` the computer it is marked on. What the
// administrator's Terminal says is the engine's own. For this Mac's own background engine the row says
// this Mac, and the sheet the network name, which Terminal asks about too.
import type { MarkMissing, OwnMarkEnd, OwnMarkTry } from "@clawtrate/core";
import { atStart } from "../format.ts";

/** This device's own row on its computer's page: its test id, and what Settings opens at. */
export const OWN_MARK_ROW = "own-mark";
/** The same row, opened from T3 Code's in Connections: Back leads there again. */
export const OWN_MARK_FROM_CONNECTIONS = "own-mark-from-connections";

/** The devices of the computer in use, on its page: what Settings opens at for the marked ones. */
export const MARKED_DEVICES = "paired-devices";

/** A computer's own page in the iPhone's Settings. */
const pageOf = (there: string) => `Settings › Computers${there && ` › ${there}`}`;

/** What is said of a request that ended with nothing marked. */
const ENDED: Record<Exclude<OwnMarkEnd, "marked">, (here: string, there: string) => string> = {
  declined: () => "It wasn't confirmed in Terminal. Nothing changed.",
  wrong: () => "The code was typed wrong three times. Nothing changed.",
  expired: () => "This code has expired.",
  replaced: () => "A newer code took this one's place.",
  failed: (here, there) => `${atStart(there)} couldn't mark ${here} as yours. Nothing changed.`,
  gone: (here, there) => `${atStart(here)} can't be marked as yours on ${there} any more.`,
  lost: (_here, there) => `The connection to ${there} was lost. Once it's back, get a new code.`,
};

/** A try with the password that marked nothing, and isn't simply tried again in the same field. */
type NotTried = Exclude<OwnMarkTry["kind"], "marked" | "wrong" | "stopped">;
const TRIED: Record<NotTried, (here: string, there: string) => string> = {
  "not-administrator": (_here, there) => OWN_MARK_WORDS.notAdministrator(there),
  unconfirmable: (_here, there) => OWN_MARK_WORDS.unconfirmable(there),
  "asks-more": (_here, there) => `${there} asks for a second step that Clawtrate can't show here.`,
  // Said after the look, or after a press with the password: nothing went either way.
  "cant-tell": (_here, there) =>
    `Clawtrate can't tell what ${there} will ask for, so no password was sent.`,
  unproven: (_here, there) =>
    `Clawtrate couldn't make sure that this is ${there}, so no password was sent.`,
  locked: (_here, there) =>
    `${atStart(there)} isn't taking any more passwords right now. Try again later.`,
  "key-changed": (_here, there) => `This isn't the ${there} Clawtrate knows. Nothing was sent.`,
  "other-program": (here, there) =>
    `Clawtrate on ${there} doesn't look the way ${here} expects, so nothing was sent. Set it up again there, then mark ${here}.`,
  lost: (_here, there) => `The connection to ${there} was lost. Nothing changed.`,
  unknown: (here, there) =>
    `The connection broke before ${there} answered. Open this page again to see whether ${here} is marked.`,
  failed: ENDED.failed,
};

/** The tries that leave the other ways: said in the sheet, which has them under it. */
const LEAVES_OTHER_WAYS = ["asks-more", "cant-tell", "other-program", "unproven"] as const;
export const leavesOtherWays = <K extends string>(
  kind: K,
): kind is K & (typeof LEAVES_OTHER_WAYS)[number] =>
  (LEAVES_OTHER_WAYS as readonly string[]).includes(kind);

/** Why no device can be marked as the owner's on `there`. */
export const cannotMark = (why: MarkMissing["why"], there: string): string =>
  why === "unconfirmable"
    ? OWN_MARK_WORDS.unconfirmable(there)
    : OWN_MARK_WORDS.notAdministrator(there);

export const OWN_MARK_WORDS = {
  title: (here: string) => `Mark ${here} as yours`,
  // Once emails can be sent, the row says so here again, where the owner's app is on that computer.
  line: (here: string, there: string) =>
    `Then bots ${here === there ? "here" : "there"} know it's you, for example when you ask about your other computers.`,
  unconfirmable: (there: string) =>
    `${atStart(there)} doesn't ask for a password in Terminal, so it can't confirm that you're its owner. Turn the password for sudo back on there to mark a device as yours.`,
  notAdministrator: (there: string) =>
    `Your bots' account on ${there} isn't an administrator, so no device can be marked as yours there.`,
  /** The row once it is. */
  mine: atStart,
  yours: "Yours",
  unmark: "Not mine",
  unmarking: "Saving…",
  makeCode: "Mark as yours",
  /** Whether that computer is the one known, before its password is asked for. */
  checking: "Checking…",
  making: "Getting a code…",
  newCode: "Get a new code",
  codeFailed: (there: string) => `Clawtrate couldn't get a code from ${there}. Try again.`,
  // The sheet with the password of the computer it is marked on.
  password: "Password",
  enterPassword: (there: string, account: string) =>
    `Enter the password you use to log in to ${there} as ${account}.`,
  usedOnce: "Clawtrate uses it once and doesn't save it.",
  cancel: "Cancel",
  marking: "Marking…",
  wrongPassword: "That password didn't work. Try again.",
  tried: (kind: NotTried, here: string, there: string) => TRIED[kind](here, there),
  otherWays: "Other ways",
  // The sheet with a code.
  inTerminal: (there: string) =>
    `In Terminal, enter the password of ${there}'s administrator, then this code.`,
  /** `name`: what this device is called there, once that engine has said it. */
  inApp: (here: string, there: string, name: string | undefined) =>
    `On ${there}, open Clawtrate, go to Settings › Computers and open that computer's page. Under Paired devices, press This is mine for ${name ?? here} and type this code.`,
  /** Under what Terminal takes, where the owner's app there takes the same code. */
  orInApp: (here: string, there: string, name: string | undefined) =>
    `Or, in Clawtrate on ${there}: open that computer's page in Settings › Computers and press This is mine for ${name ?? here}.`,
  goodUntil: (time: string) => `Good until ${time}.`,
  openTerminal: "Open Terminal",
  opening: "Opening Terminal…",
  notOpened: "Clawtrate couldn't open Terminal. Copy the command instead.",
  copy: "Copy command",
  copied: "Copied.",
  /** Where the line is run: here, or on a computer Clawtrate can't reach over SSH. */
  runHere: (here: string) => `Run this in Terminal on ${here}:`,
  runThere: (there: string) => `Run this in Terminal on ${there}:`,
  /** With no line of Clawtrate's own, as for an engine kept in another folder. */
  noCommand: (there: string) =>
    `Clawtrate can't show the exact command for ${there}. In Terminal there, run clawtrate-engine pair --mine with sudo and the engine's folder.`,
  /** `there` is this computer too, where the bots run on it apart from the app. */
  marked: (here: string, there: string) =>
    here === there
      ? `${atStart(here)} is now marked as yours.`
      : `${atStart(there)} now knows ${here} is yours.`,
  ended: (end: Exclude<OwnMarkEnd, "marked">, here: string, there: string) =>
    ENDED[end](here, there),
  done: "Done",
  // In place of the bots, on a device that joined a shared engine and isn't marked yet.
  joined: (here: string, there: string) =>
    here === there ? `This app has joined ${there}` : `${atStart(here)} has joined ${there}`,
  waits: "It shows your bots once it's marked as yours.",
  // On Connect a phone, for an iPhone that will wait: the way to its own Mark as yours. `there` is
  // the computer as the iPhone lists it, or none where it has told no name.
  onceJoined: (there: string) =>
    `Once it has joined, open ${pageOf(there)} on the iPhone and tap Mark as yours.`,
  onIPhone: (there: string) =>
    `It shows your bots once it's marked as yours. On the iPhone, open ${pageOf(there)} and tap Mark as yours.`,
  /** Its connection dropped: the next one has a code of its own, asked for by itself. */
  dropped: (there: string) =>
    `The connection to ${there} was lost. Once it's back, a new code comes by itself.`,
  /** New bot there meanwhile, with no other computer to make one on. */
  noBots: (here: string, there: string) =>
    here === there
      ? "This app can add bots once it's marked as yours."
      : `${atStart(here)} can add bots on ${there} once it's marked as yours.`,
  /** With neither Terminal nor the owner's app there to take a code now. */
  nowhere: (there: string) => `Open Clawtrate on ${there}, then get a code here.`,
  /** On a computer just added: how many devices are marked there already, and the way to them. */
  already: (count: number, there: string) => {
    const where = there === "" ? "" : ` on ${there}`;
    return count === 1
      ? `1 device is already marked as yours${where}. Check that you know it.`
      : `${count} devices are already marked as yours${where}. Check that you know them.`;
  },
  seeAlready: (count: number) => (count === 1 ? "See it" : "See them"),
  /**
   * Another device marked as theirs, said once wherever the app is, and what to do about it. Only
   * the owner's app on that computer (`app`) has Not mine; where there is none, Remove does it.
   */
  otherMarked: (name: string, there: string, app: boolean) =>
    `${name === "" ? "A device" : name} was marked as yours${there === "" ? "" : ` on ${there}`}. If that wasn't you, ${
      app
        ? `press Not mine beside it under Paired devices on ${there === "" ? "that computer" : there}`
        : "remove it under Paired devices"
    }.`,
} as const;
