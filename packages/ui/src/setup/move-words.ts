// The words of moving this computer's bots to the computer it joined, and of letting a computer
// that joined this one bring its bots here: plain text, no React and no DOM. Nothing here records
// the name of the computer this one joined, so the words don't name it.
import { MOVE_BOTS_MAX } from "@clawtrate/core";

/** `n bot` or `n bots`. */
const bots = (n: number) => `${n} ${n === 1 ? "bot" : "bots"}`;

export const MOVE_WORDS = {
  // On this computer, once it has joined another.
  title: "Move bots",
  rowLine: "They go to the computer this one joined, and keep working here.",
  rowMoving: (moved: number, total: number) => `Moving ${moved + 1} of ${total}…`,
  rowWaiting: "Waiting for the computer this one joined to allow it.",
  rowStopped: "The move stopped. Move the bots again to finish.",
  lede: "Bots go to the computer this one joined, with their chats, memory and skills.",
  keepWorking:
    "Each bot keeps its folder here, and runs on this computer whenever it's connected to the one it joined. Its routines stay on.",
  allowThere: "Then allow it on that computer, in its Settings › Computers.",
  noBots: "This computer has no bots to move.",
  move: (n: number) => `Move ${bots(n)}`,
  moved: "Moved",
  moving: "Moving…",
  waiting: "Waiting",
  didntMove: "Didn't move",
  removedThere: (name: string) => `${name} was removed on the computer this one joined.`,
  canClose: "You can close this. The move goes on.",
  waitingAllow:
    "Allow it on the computer this one joined, in its Settings › Computers. The move goes on once it does.",
  landed: (n: number) =>
    `${n === 1 ? "1 bot is" : `${n} bots are`} on the computer this one joined`,
  stillWork: (n: number) =>
    n === 1
      ? "It runs on this computer whenever it's connected to the one it joined, and its routines are on."
      : "They run on this computer whenever it's connected to the one it joined, and their routines are on.",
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
  allowed: (n: number) => `Can bring ${bots(n)} for 15 minutes`,
  arrive:
    "Start the move on that computer first: it shows as connected here while it waits. Its bots join your list as they arrive.",
  notConnected: "Not connected",
  allowFailed: "Couldn't allow it. Press Allow again.",
} as const;
