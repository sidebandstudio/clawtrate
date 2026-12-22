import type { Point } from "../computer.ts";
import type { macPipe } from "./preview.ts";

/** Where input would land: at a point in screen points, or wherever the keyboard goes. */
export type Landing = Point | "keyboard";
/** True only when that is known not to be Clawtrate. */
export type OutsideClawtrate = (where: Landing, signal: AbortSignal) => Promise<boolean>;

/** The signed helper answers. Silence or any other word than its own two is a no. */
export function outsideClawtrate(helper: ReturnType<typeof macPipe>): OutsideClawtrate {
  return async (where, signal) => {
    signal.addEventListener("abort", helper.close, { once: true });
    try {
      const answer = await helper.read(where === "keyboard" ? "k" : `p${where.x} ${where.y}\n`);
      // A stray line must never answer the next question.
      if (answer !== "clear" && answer !== "clawtrate") helper.close();
      return answer === "clear";
    } finally {
      signal.removeEventListener("abort", helper.close);
    }
  };
}
