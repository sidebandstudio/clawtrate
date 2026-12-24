// The words of marking this device as the owner's own on another computer. `here` is this computer
// as a sentence names it ("this Mac"), `there` the computer it is marked on. What the
// administrator's Terminal says is the engine's own.
import type { OwnMarkEnd } from "@clawtrate/core";

/** This device's own row on its computer's page: its test id, and what Settings opens at. */
export const OWN_MARK_ROW = "own-mark";

const first = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A computer at the head of a sentence: a name of its own stays as it is written. */
const atHead = (there: string) => (there.startsWith("this ") ? first(there) : there);

/** What is said of a request that ended with nothing marked. */
const ENDED: Record<Exclude<OwnMarkEnd, "marked">, (here: string, there: string) => string> = {
  declined: () => "It wasn't confirmed in Terminal. Nothing changed.",
  wrong: () => "The code was typed wrong three times. Nothing changed.",
  expired: () => "This code has expired.",
  replaced: () => "A newer code took this one's place.",
  failed: (here, there) => `${atHead(there)} couldn't mark ${here} as yours. Nothing changed.`,
  gone: (here, there) => `${first(here)} can't be marked as yours on ${there} any more.`,
  lost: (_here, there) => `The connection to ${there} was lost. Once it's back, get a new code.`,
};

export const OWN_MARK_WORDS = {
  title: (here: string) => `Mark ${here} as yours`,
  // Once emails can be sent, the row says so here again, where the owner's app is on that computer.
  line: (here: string, there: string) =>
    `Then bots ${here === there ? "here" : "there"} know it's you, for example when you ask about your other computers.`,
  unconfirmable: (there: string) =>
    `${atHead(there)} doesn't ask for a password in Terminal, so it can't confirm that you're its owner. Turn the password for sudo back on there to mark a device as yours.`,
  notAdministrator: (there: string) =>
    `Your bots' account on ${there} isn't an administrator, so no device can be marked as yours there.`,
  /** The row once it is. */
  mine: first,
  yours: "Yours",
  unmark: "Not mine",
  unmarking: "Saving…",
  makeCode: "Mark as yours",
  making: "Getting a code…",
  newCode: "Get a new code",
  codeFailed: (there: string) => `Clawtrate couldn't get a code from ${there}. Try again.`,
  // The sheet.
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
      ? `${first(here)} is now marked as yours.`
      : `${atHead(there)} now knows ${here} is yours.`,
  ended: (end: Exclude<OwnMarkEnd, "marked">, here: string, there: string) =>
    ENDED[end](here, there),
  done: "Done",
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
