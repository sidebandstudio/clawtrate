// The words of moving this computer's bots to the engine it joined, and of letting a computer
// that joined this engine bring its bots here: plain text, no React and no DOM.
import { MOVE_BOTS_MAX } from "@clawtrate/core";

/** `n bot` or `n bots`. */
const bots = (n: number) => `${n} ${n === 1 ? "bot" : "bots"}`;

export const MOVE_WORDS = {
  // On this computer, whose engine keeps its link to the engine it joined.
  title: "Move bots",
  rowLine: "They go to the engine this computer joined, and keep working here.",
  rowMoving: (moved: number, total: number) => `Moving ${moved + 1} of ${total}…`,
  rowStopped: "The move stopped. Move the bots again to finish.",
  lede: "Bots go to the engine this computer joined with their chats, memory and skills.",
  keepWorking:
    "Each bot keeps working on this computer, in the same folder, and its routines stay on.",
  allowFirst: "That engine must allow it first, in its Settings › Computers.",
  noBots: "This computer has no bots to move.",
  move: (n: number) => `Move ${bots(n)}`,
  moved: "Moved",
  moving: "Moving…",
  waiting: "Waiting",
  didntMove: "Didn't move",
  canClose: "You can close this. The move goes on.",
  landed: (n: number) =>
    `${n === 1 ? "1 bot is" : `${n} bots are`} on the engine this computer joined`,
  stillWork: (n: number) =>
    n === 1
      ? "It still works on this computer, and its routines are on."
      : "They still work on this computer, and their routines are on.",
  moveAgain: "Move again",
  done: "Done",
  close: "Close",
  startFailed: "Couldn't start the move. Press Move again.",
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
  arrive: "Start the move on that computer. Its bots join your list as they arrive.",
  notConnected: "Not connected",
  allowFailed: "Couldn't allow it. Press Allow again.",
  listFailed: "Couldn't read the computers that joined. Close this and open it again.",
} as const;
