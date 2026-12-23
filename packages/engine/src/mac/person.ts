import { macTime, type ComputerAction } from "../computer.ts";
import type { macPipe } from "./preview.ts";

/** The person has stopped once nobody has used the keyboard or the mouse for this long. */
const QUIET_MS = 3000;
/** The driver's own input can still arrive this long after it answers. */
const MARGIN_MS = 200;
/**
 * Two answers of the helper about one input can be this far apart. After a text's last key the
 * driver waits 8 ms before it answers, so nothing of its own is that close behind.
 */
const SAME_MS = 5;

/** How often each was used so far, by a person or a program, in the order the helper says them. */
const KINDS = ["key", "left", "right", "other", "scroll"] as const;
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
      if (!/^(?:\d+ ){5}\d+\.\d+$/.test(answer)) {
        // A stray line must never answer the next question.
        helper.close();
        return;
      }
      const [key, left, right, other, scroll, idle] = answer.split(" ").map(Number) as number[];
      return {
        key: key!,
        left: left!,
        right: right!,
        other: other!,
        scroll: scroll!,
        idle: idle! * 1000,
      };
    } finally {
      signal.removeEventListener("abort", helper.close);
    }
  };
}

type Sent = Exclude<ComputerAction, { action: "check" | "quiet" | "screenshot" | "settings" }>;

/** The most the driver adds to each count for one thing it sends. A pointer move adds to none. */
function countsOf(action: Sent): Partial<Counts> {
  switch (action.action) {
    case "key":
      return { key: 1 };
    case "type":
      return { key: [...action.text].length };
    case "click":
    case "drag":
      return { left: 1 };
    case "double_click":
      return { left: 2 };
    case "right_click":
      return { right: 1 };
    case "scroll":
      return { scroll: action.amount };
    case "move":
      return {};
  }
}

/**
 * Tells what the person does with the keyboard and mouse from what the driver sends. Presses and
 * scrolls go by their number: more than the driver sent is the person's. Between two things it
 * sends, any input after the first is the person's too, a pointer move or a swipe included. While
 * the helper can't answer, nothing is the person's, so nothing waits.
 */
export function personWatch(read: ReadInputUse) {
  let last: InputUse | undefined;
  let owed: Partial<Counts> = {};
  let text = false;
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
    },
    /** Right after: whether the person did something meanwhile. */
    async sent(signal: AbortSignal): Promise<boolean> {
      const person = await look(signal, true);
      // Once each key of a text has been counted, the last input is the driver's and not one after
      // it. The key of a shortcut goes up, and the pointer moves, only as the driver answers.
      const all = text && last && !Object.values(owed).some((due) => due > 0);
      own = all ? macTime() - last!.idle + SAME_MS : macTime() + MARGIN_MS;
      return person;
    },
    /** The driver failed: what it was sending may have gone in. */
    over() {
      own = macTime() + MARGIN_MS;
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
