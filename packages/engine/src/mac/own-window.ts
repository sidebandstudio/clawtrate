import type { Point } from "../computer.ts";
import { inputUse, type InputUse } from "./person.ts";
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

/** Where a bot's input would go, in numbers macOS gives out anew. Never a title or an app's name. */
export type FrontWindows = {
  /**
   * The app with the keyboard, its window with it, the first ordinary window, a dialog and the main display when known. So
   * another app, another window of the same app and a dialog or a sheet over one are each another one. A menu,
   * a list under a field and a notification are not.
   */
  keys: string;
  /** Older helpers do not report which display was main. */
  display?: number;
  /**
   * Whether the bot can have seen where a key goes. Not when the window with the keyboard isn't in the
   * picture, as on another display, is Clawtrate's, or can't be told from the app's others.
   */
  told: boolean;
  /** Each window in the picture with its place, from front to back. */
  windows: { id: number; at: string; ordinary: boolean; holds(point: Point): boolean }[];
};
/** One answer to all that is asked right before an input. */
export type LastWord = {
  windows: FrontWindows;
  /** For each point asked about, the window macOS gives a press there. 0 where it can't be told. */
  hits: number[];
  /** How much the Mac was used. Undefined if it can't say. */
  use: InputUse | undefined;
};
/**
 * `old`: the helper doesn't know the question. `moving`: windows changed while it was answered.
 * Undefined when there was no answer.
 */
export type AskLast = (
  points: readonly Point[],
  signal: AbortSignal,
) => Promise<LastWord | "old" | "moving" | undefined>;

/** Reads the helper's line of numbers. Undefined for anything else. */
export function frontWindows(answer: string): FrontWindows | undefined {
  if (!/^\d+ (?:\d+|-1) \d+ \d+(?: \d+)?(?:;\d+(?: -?\d+){2} \d+ \d+ [01])*$/.test(answer)) return;
  const [keys, ...rest] = answer.split(";") as [string, ...string[]];
  const windows: FrontWindows["windows"] = rest.map((each) => {
    const [id, left, top, width, height, ordinary] = each.split(" ").map(Number) as number[];
    return {
      id: id!,
      at: each,
      ordinary: ordinary === 1,
      holds: ({ x, y }) => x >= left! && y >= top! && x < left! + width! && y < top! + height!,
    };
  });
  // An app without any window has none to see.
  const fields = keys.split(" ");
  const keyboard = Number(fields[1]);
  const display = Number(fields[4]);
  return {
    keys,
    ...(display > 0 && { display }),
    told: keyboard === 0 || windows.some(({ id }) => id === keyboard),
    windows,
  };
}

/**
 * What a picture taken between the two shows for sure. Undefined if an ordinary window, a panel or a
 * dialog came, went or moved, or the keyboard did. Menus and banners come and go more often: only those
 * there both times count as seen.
 */
export function seenIn(before: FrontWindows, after: FrontWindows): FrontWindows | undefined {
  const all = ({ keys, windows }: FrontWindows) =>
    [keys, ...windows.filter(({ ordinary }) => ordinary).map(({ at }) => at)].join(";");
  if (all(before) !== all(after)) return;
  const there = new Set(before.windows.map(({ at }) => at));
  return { ...after, windows: after.windows.filter(({ at }) => there.has(at)) };
}

/**
 * Whether a press at this point goes to what the bot saw there. `hit` is the window macOS gives it to:
 * it has to be in the picture, at the same place. So does every window that lay over it at this point,
 * as the press could have gone to one of those then. One that came over it since and lets the press
 * through changes nothing.
 */
export function sameReceiver(seen: FrontWindows, now: FrontWindows, point: Point, hit: number) {
  const downTo = ({ windows }: FrontWindows) => {
    const last = windows.findIndex(({ id }) => id === hit);
    return windows
      .slice(0, last + 1)
      .filter((each) => each.id === hit || each.holds(point))
      .map(({ at }) => at);
  };
  const was = downTo(seen);
  const is = new Set(downTo(now));
  return was.length > 0 && was.every((at) => is.has(at));
}

/** The signed helper's one answer. Only Clawtrate itself is told. */
export function askLast(helper: Helper): AskLast {
  return async (points, signal) => {
    if (signal.aborted) return;
    signal.addEventListener("abort", helper.close, { once: true });
    try {
      const asked = [points.length, ...points.flatMap(({ x, y }) => [x, y])].join(" ");
      const answer = await helper.read(`w${asked}\n`);
      // A helper from before the question takes it for a check of the Mac.
      if (/^(?:ready|recording|accessibility|locked|display)$/.test(answer)) {
        helper.close();
        return "old";
      }
      const [front = "", under = "", counts = "", ...more] = answer.split("|");
      const hits = under === "" ? [] : under.split(" ").map(Number);
      const whole = hits.length === points.length && hits.every((hit) => Number.isSafeInteger(hit));
      const use = await inputUse({ read: async () => counts, close() {} })(signal);
      const windows = frontWindows(front);
      if (use && whole && more.length === 0) {
        if (windows) return { windows, hits, use };
        if (front === "~") return "moving";
        if (front === "-") return;
      }
      // A stray line must never answer the next question.
      helper.close();
      return;
    } finally {
      signal.removeEventListener("abort", helper.close);
    }
  };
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
