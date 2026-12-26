// Why an add or a removal of one of the person's computers didn't work (#3873), read by the person:
// on the line in a bot's task, and in the Mac app's sidebar when a bot on another computer asked. It
// imports nothing, so the app's screens load these words and no more of the engine.

/** Why a computer wasn't added, by the step it stopped at. */
const STOPPED_AT = {
  reach: "Connecting to it over SSH didn't work.",
  look: "It doesn't have what Clawtrate needs, or that couldn't be checked.",
  install: "Clawtrate couldn't be installed there.",
  "keep-running": "Clawtrate was installed there, but it couldn't be started.",
  connect: "Clawtrate is installed there, but the app couldn't connect to it.",
  time: "It took too long.",
  app: "Something went wrong in Clawtrate.",
} as const;

/** `installed`: Clawtrate was put there before the add stopped, and stays there. */
export const notAdded = (name: string, installed = false): string =>
  installed ? `Clawtrate is installed there, but ${name} wasn't added.` : `${name} wasn't added.`;

/** `step` is left out where the app gave none. */
export const addStopped = (name: string, step?: keyof typeof STOPPED_AT): string =>
  `${notAdded(name)}${step === undefined ? "" : ` ${STOPPED_AT[step]}`}`;

export const addNeedsYou = (name: string, installed?: boolean): string =>
  `${notAdded(name, installed)} It asks for something only you can give, such as a password or a ` +
  "check of its key. Add it in Settings › Computers.";

/** How the computer was added. */
type Kind = "ssh" | "code";
const AGAIN = "Try again in Settings › Computers.";
/** Why a computer wasn't removed, by where it stopped. */
const STOPPED = {
  // Over SSH, Clawtrate is off that computer by then; with a code, nothing has changed.
  list: (name: string, kind: Kind) =>
    (kind === "ssh"
      ? `Clawtrate was removed from ${name}, but`
      : "The list couldn't be saved, so") + ` ${name} is still on your list of computers. ${AGAIN}`,
  unknown: (name: string, kind: Kind) =>
    `It isn't known whether ` +
    (kind === "ssh"
      ? `Clawtrate was removed from ${name}.`
      : `${name} was taken off your computers.`) +
    " Look in Settings › Computers.",
  // Says nothing of what is still there: an earlier try may have got through.
  reach: (name: string) => `Couldn't reach ${name} to remove Clawtrate. ${AGAIN}`,
  half: (name: string) =>
    `Clawtrate was stopped on ${name} but couldn't be deleted. Its bots aren't running. ${AGAIN}`,
  there: (name: string) =>
    `Clawtrate couldn't be removed from ${name}. It's still installed there. ${AGAIN}`,
} as const;

/** The app turned the removal away before it began. */
export const removalNotBegun = (name: string): string => `${name} wasn't removed.`;

export const removalStopped = (name: string, kind: Kind, stop: keyof typeof STOPPED): string =>
  STOPPED[stop](name, kind);
