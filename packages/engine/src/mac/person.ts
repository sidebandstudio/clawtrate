import { macTime, pause, type ComputerAction } from "../computer.ts";
import type { macPipe } from "./preview.ts";

/** The person has stopped once nobody has used the keyboard or the mouse for this long. */
const QUIET_MS = 3000;
/** The driver's own input can still arrive this long after it answers. */
const MARGIN_MS = 200;
/** On a busy Mac a text's keys are counted later still. They are waited for this long, asking this often. */
const LATE_MS = 2000;
const LATE_STEP_MS = 50;
/**
 * Two answers of the helper about one input can be this far apart. After a text's last key the
 * driver waits 8 ms before it answers, so nothing of its own is that close behind.
 */
const SAME_MS = 5;

/** How often each was used so far, by a person or a program, in the order the helper says them. */
const KINDS = ["key", "left", "right", "other", "scroll", "move"] as const;
type Counts = Record<(typeof KINDS)[number], number>;
/** `idle`: the milliseconds since any input. Never which key, where, or in which app. */
export type InputUse = Counts & { idle: number };
/** Undefined when it can't be told. */
export type ReadInputUse = (signal: AbortSignal) => Promise<InputUse | undefined>;

/** The signed helper counts. It needs no permission of its own. */
export function inputUse(helper: ReturnType<typeof macPipe>): ReadInputUse {
  return async (signal) => {
    if (signal.aborted) return;
    signal.addEventListener("abort", helper.close, { once: true });
    try {
      const answer = await helper.read("u");
      if (!/^(?:\d+ ){6}\d+\.\d+$/.test(answer)) {
        // A stray line must never answer the next question.
        helper.close();
        return;
      }
      const said = answer.split(" ").map(Number) as number[];
      const [key, left, right, other, scroll, move, idle] = said;
      return {
        key: key!,
        left: left!,
        right: right!,
        other: other!,
        scroll: scroll!,
        move: move!,
        idle: idle! * 1000,
      };
    } finally {
      signal.removeEventListener("abort", helper.close);
    }
  };
}

type Sent = Exclude<ComputerAction, { action: "check" | "quiet" | "screenshot" | "settings" }>;

/**
 * The most the driver adds to each count for one thing it sends. It moves the pointer an unknown
 * number of times for all but a text, and never while it types.
 */
function countsOf(action: Sent): Partial<Counts> {
  if (action.action === "type") return { key: [...action.text].length };
  const move = Infinity;
  switch (action.action) {
    case "key":
      return { key: 1, move };
    case "click":
    case "drag":
      return { left: 1, move };
    case "double_click":
      return { left: 2, move };
    case "right_click":
      return { right: 1, move };
    case "scroll":
      return { scroll: action.amount, move };
    case "move":
      return { move };
  }
}

/**
 * Tells what the person does with the keyboard and mouse from what the driver sends. Presses and
 * scrolls go by their number: more than the driver sent is the person's. So is any pointer move
 * while it types. Between two things it sends, any input after the first is the person's too, a
 * pointer move or a swipe included. While
 * the helper can't answer, nothing is the person's, so nothing waits.
 */
export function personWatch(read: ReadInputUse) {
  let last: InputUse | undefined;
  let owed: Partial<Counts> = {};
  let text = false;
  /** Each of the text's letters is one key for sure, so all of them have to be counted. */
  let plain = false;
  let pointer = false;
  /** Until then a pointer move can still be the driver's own, counted late. */
  let moves = 0;
  /** Any input after this is the person's. */
  let own = 0;
  /** When the person last did something, at the latest. */
  let personAt: number | undefined;

  async function look(signal: AbortSignal, sending = false) {
    const asked = macTime();
    const use = await read(signal).catch(() => undefined);
    const before = last;
    last = use;
    if (!use) {
      personAt = undefined;
      return false;
    }
    let more = false;
    for (const kind of KINDS) {
      const rise = before ? Math.max(0, use[kind] - before[kind]) : 0;
      const due = owed[kind] ?? 0;
      more ||= rise > due;
      owed[kind] = Math.max(0, due - rise);
    }
    const person = more || (!sending && asked - use.idle > own);
    if (person) personAt = macTime() - use.idle;
    return person;
  }

  return {
    /** Right before the driver sends something: whether the person has just used the Mac. */
    async busy(signal: AbortSignal): Promise<boolean> {
      await look(signal);
      return personAt !== undefined && macTime() - personAt < QUIET_MS;
    },
    sending(action: Sent) {
      owed = countsOf(action);
      text = action.action === "type";
      plain = action.action === "type" && /^[ -~]*$/.test(action.text);
      pointer = !text && action.action !== "key";
    },
    /** Right after: whether the person did something meanwhile. */
    async sent(signal: AbortSignal): Promise<boolean> {
      let person = await look(signal, true);
      const answered = macTime();
      // Until the last of its own keys is counted, a later one would look like the person's.
      while (
        plain &&
        last &&
        owed.key &&
        !person &&
        !signal.aborted &&
        macTime() < answered + LATE_MS
      ) {
        await pause(LATE_STEP_MS, signal).catch(() => undefined);
        person = await look(signal, true);
      }
      // Once each key of a text has been counted, the last input is the driver's and not one after
      // it. The key of a shortcut goes up, and the pointer moves, only as the driver answers.
      const all = text && last && !owed.key;
      own = all ? macTime() - last!.idle + SAME_MS : answered + MARGIN_MS;
      if (pointer) moves = macTime() + MARGIN_MS;
      return person;
    },
    /**
     * How long a text has to wait before `busy`, so that every pointer move of the driver's own has
     * been counted by then. During the text each one is the person's. Nothing while the helper
     * can't answer.
     */
    settling: () => (last ? Math.max(0, moves - macTime()) : 0),
    /** The driver failed: what it was sending may have gone in. */
    over() {
      own = moves = macTime() + MARGIN_MS;
    },
    /** While the bot waits, so any input is the person's. */
    async quiet(signal: AbortSignal): Promise<boolean> {
      await look(signal);
      return !last || last.idle >= QUIET_MS;
    },
    /** Whether the person did anything after `time`. */
    since: (time: number) => personAt !== undefined && personAt > time,
  };
}
