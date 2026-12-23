import type { Point } from "../computer.ts";
import type { macPipe, Probe } from "./preview.ts";

/** Where input would land: at a point in screen points, or wherever the keyboard goes. */
export type Landing = Point | "keyboard";
/** True only when that is known not to be Clawtrate. */
export type OutsideClawtrate = (where: Landing, signal: AbortSignal) => Promise<boolean>;

type Helper = ReturnType<typeof macPipe>;

/** The signed helper answers. Silence or any other word than its own two is a no. */
async function ask(helper: Helper, question: Probe, yes: string, no: string, signal: AbortSignal) {
  signal.addEventListener("abort", helper.close, { once: true });
  try {
    const answer = await helper.read(question);
    // A stray line must never answer the next question.
    if (answer !== yes && answer !== no) helper.close();
    return answer === yes;
  } finally {
    signal.removeEventListener("abort", helper.close);
  }
}

export function outsideClawtrate(helper: Helper): OutsideClawtrate {
  return (where, signal) =>
    ask(
      helper,
      where === "keyboard" ? "k" : `p${where.x} ${where.y}\n`,
      "clear",
      "clawtrate",
      signal,
    );
}

/**
 * Clawtrate's window with the keyboard, as its main process knows it: a way to take the keyboard
 * back into it, or undefined while another app has it.
 */
export type HeldKeyboard = () => (() => void) | undefined;

/** The driver comes to the front with its first picture, over the app that started it. */
export function keyboardOf(held: HeldKeyboard | undefined, helper: Helper) {
  return (
    held && { held, taken: (signal: AbortSignal) => ask(helper, "f", "driver", "other", signal) }
  );
}
