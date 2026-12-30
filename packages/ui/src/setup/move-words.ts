// The words of moving this computer's bots to the computer it joined, and of letting a computer
// that joined this one bring its bots here: plain text, no React and no DOM. A sentence is read on
// any device, so it names each computer it is about: `here`, this one as Settings › Computers names
// it, and `to`, the one it joined (`joinedTo`).
import { MOVE_BOTS_MAX } from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { atStart } from "../format.ts";

/** The computer `here` joined, as its engine named itself (`EngineWork.computer`), else by `here`. */
export const joinedTo = (here: string, computer?: string): string =>
  computer === undefined ? `the computer ${here} joined` : shownComputer(computer);

/** `n bot` or `n bots`. */
const bots = (n: number) => `${n} ${n === 1 ? "bot" : "bots"}`;

export const MOVE_WORDS = {
  // On this computer, once it has joined another.
  title: "Move bots",
  rowLine: (to: string, here: string) => `They go to ${to}, and keep working on ${here}.`,
  rowMoving: (moved: number, total: number) => `Moving ${moved + 1} of ${total}…`,
  rowWaiting: (to: string) => `Waiting for ${to} to allow it.`,
  rowStopped: "The move stopped. Move the bots again to finish.",
  // Can: a skill the agent keeps in its program's own folder sends nothing (`move.ts`).
  lede: (to: string, here: string) =>
    `Bots go to ${to}, with their chats and memory. Their skills stay on ${here}; only a skill's instructions can go along.`,
  keepWorking: (here: string, to: string) =>
    `Each bot keeps its folder on ${here}, and runs there whenever ${here} is connected to ${to}. Paused routines stay paused.`,
  /** Only where one of the bots that go has a routine with files. */
  filesStay: (to: string) => `Files a routine uses don't go along, so choose them again on ${to}.`,
  allowThere: (to: string) => `Then allow it on ${to}, in its Settings › Computers.`,
  noBots: (here: string) => `${atStart(here)} has no bots to move.`,
  move: (n: number) => `Move ${bots(n)}`,
  moved: "Moved",
  moving: "Moving…",
  waiting: "Waiting",
  didntMove: "Didn't move",
  removedThere: (name: string, to: string) => `${name} was removed on ${to}.`,
  /** It was closed to some of the bots it left, and those aren't there. */
  closedToAll: (name: string, to: string) =>
    `${name} takes messages from no other bot on ${to}. You can change that in its settings.`,
  canClose: "You can close this. The move goes on.",
  waitingAllow: (to: string) =>
    `Allow it on ${to}, in its Settings › Computers. The move goes on once it does.`,
  landed: (n: number, to: string) => `${n === 1 ? "1 bot is" : `${n} bots are`} on ${to}`,
  stillWork: (n: number, here: string, to: string) =>
    n === 1
      ? `It runs on ${here} whenever ${here} is connected to ${to}.`
      : `They run on ${here} whenever ${here} is connected to ${to}.`,
  moveAgain: "Move again",
  done: "Done",
  close: "Close",
  startFailed: "Couldn't start the move. Try again.",
  // On the engine the bots go to.
  allowTitle: "Let a computer bring its bots",
  allowRow: (here: string) => `A computer that runs bots for ${here} can move its own bots here.`,
  allowLede: (here: string) =>
    `A computer that joined ${here} can bring at most this many of its own bots, for 15 minutes.`,
  howMany: (name: string) => `Bots ${name} may bring`,
  allow: "Allow",
  /** As the engine refuses any other number. */
  allowCount: `Allow from 1 to ${MOVE_BOTS_MAX} bots.`,
  allowing: "Allowing…",
  allowed: (n: number) => `Allowed up to ${bots(n)}`,
  checkMove: (name: string) => `Check the move on ${name}.`,
  arrive:
    "Start the move on that computer first: it shows as connected here while it waits. Its bots join your list as they arrive.",
  notConnected: "Not connected",
  allowFailed: "Couldn't allow it. Press Allow again.",
} as const;
