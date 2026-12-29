import { macTime, pause, type ComputerAction } from "../computer.ts";
import type { macPipe } from "./preview.ts";

/** The person has stopped once nobody has used the keyboard or the mouse for this long. */
const QUIET_MS = 3000;
/** The driver's own input can still arrive this long after it answers. */
const MARGIN_MS = 200;
/** On a busy Mac its keys and presses are counted later still. They are waited for this long. */
const LATE_MS = 2000;
const LATE_STEP_MS = 50;
/**
 * Two answers of the helper about one input can be this far apart. After a text's last key the
 * driver waits 8 ms before it answers, so nothing of its own is that close behind.
 */
const SAME_MS = 5;
/**
 * When a screen sharing session opens or closes, macOS drops all input for about 6 seconds, the
 * person's too. It says so about a second earlier: measured, all of it was over 7.7 seconds later.
 */
const DROPS_MS = 10_000;
/** Sessions that come and go: more changes than this in two minutes. Then each holds for longer. */
const FEW = 3;
const FEW_MS = 2 * 60_000;
const RESTLESS_MS = 30_000;

/** How often each was used so far, by a person or a program, in the order the helper says them. */
const KINDS = ["key", "left", "right", "other", "scroll", "move"] as const;
type Counts = Record<(typeof KINDS)[number], number>;
/** `idle`: the milliseconds since any input. Never which key, where, or in which app. */
export type InputUse = Counts & {
  idle: number;
  /** How many screen sharing sessions are open. Undefined when it can't be told. */
  sessions?: number | undefined;
};
/** Undefined when it can't be told. */
export type ReadInputUse = (signal: AbortSignal) => Promise<InputUse | undefined>;

/** The signed helper counts. It needs no permission of its own. */
export function inputUse(helper: ReturnType<typeof macPipe>): ReadInputUse {
  return async (signal) => {
    if (signal.aborted) return;
    signal.addEventListener("abort", helper.close, { once: true });
    try {
      const answer = await helper.read("u");
      if (!/^(?:\d+ ){6}\d+\.\d+(?: (?:\d+|-))?$/.test(answer)) {
        // A stray line must never answer the next question.
        helper.close();
        return;
      }
      const said = answer.split(" ").map(Number) as number[];
      const [key, left, right, other, scroll, move, idle, sessions] = said;
      return {
        key: key!,
        left: left!,
        right: right!,
        other: other!,
        scroll: scroll!,
        move: move!,
        idle: idle! * 1000,
        sessions: Number.isNaN(sessions) ? undefined : sessions,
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
 * pointer move or a swipe included. A screen sharing session that opens or closes counts like the
 * person, for as long as macOS drops the input. One that stays open doesn't. While the helper can't
 * answer, nothing is the person's, so nothing waits.
 *
 * A key of the driver's that macOS loses for good leaves a place that one key of the person's can
 * fill unseen, if it comes within `LATE_MS` and nothing else of theirs does.
 */
export function personWatch(read: ReadInputUse) {
  let last: InputUse | undefined;
  let owed: Partial<Counts> = {};
  let text = false;
  let pointer = false;
  /** Until then a pointer move can still be the driver's own, counted late. */
  let moves = 0;
  /** Any input after this is the person's. */
  let own = 0;
  /** When the person last did something, at the latest. */
  let personAt: number | undefined;
  let sessions: number | undefined;
  /** When a session was seen to have opened or closed, the latest last. */
  let changes: number[] = [];
  /** The last look saw one of them. */
  let drops = false;

  /** Whether a session opened or closed since the last answer. */
  function changed(use: InputUse | undefined): boolean {
    const before = sessions;
    sessions = use?.sessions;
    if (sessions === undefined) changes = [];
    if (sessions === undefined || before === undefined || sessions === before) return false;
    const now = macTime();
    changes = [...changes.filter((at) => now - at < FEW_MS), now];
    return true;
  }
  /** The driver's own keys and presses still to be counted. How often it scrolls isn't known. */
  const uncounted = () => (owed.key ?? 0) + (owed.left ?? 0) + (owed.right ?? 0);
  const dropping = () =>
    changes.length > 0 &&
    macTime() - changes.at(-1)! < (changes.length > FEW ? RESTLESS_MS : DROPS_MS);

  /** `mine`: whether the last input can be the driver's own, asked once the counts are in. */
  async function look(signal: AbortSignal, mine = () => false) {
    const asked = macTime();
    const use = await read(signal).catch(() => undefined);
    const before = last;
    last = use;
    drops = changed(use);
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
    const person = more || (!mine() && asked - use.idle > own);
    if (person) personAt = macTime() - use.idle;
    return person;
  }

  return {
    /** With each picture, so that a session that opens or closes after it is noticed. */
    async looked(signal: AbortSignal): Promise<void> {
      changed(await read(signal).catch(() => undefined));
    },
    /** Right before the driver sends something: whether the person has just used the Mac. */
    async busy(signal: AbortSignal): Promise<boolean> {
      await look(signal);
      return (personAt !== undefined && macTime() - personAt < QUIET_MS) || dropping();
    },
    sending(action: Sent) {
      owed = countsOf(action);
      text = action.action === "type";
      pointer = !text && action.action !== "key";
    },
    /** Right after: whether the person did something meanwhile, or some of it may be dropped. */
    async sent(signal: AbortSignal): Promise<"used" | "dropped" | undefined> {
      let person = await look(signal, () => true);
      // Once each key of a text has been counted, the last input is the driver's and not one after
      // it. The key of a shortcut goes up, and the pointer moves, only as the driver answers.
      const all = text && last && !owed.key;
      own = all ? macTime() - last!.idle + SAME_MS : macTime() + MARGIN_MS;
      let until = uncounted() ? macTime() + LATE_MS : 0;
      while (macTime() < until && last && !person && !drops && !signal.aborted) {
        const before = uncounted();
        await pause(LATE_STEP_MS, signal).catch(() => undefined);
        // One of its own came in, or else any input is the person's.
        person = await look(signal, () => uncounted() < before);
        if (uncounted() === before) continue;
        own = macTime() + MARGIN_MS;
        // The last of them may have been the person's. Then one too many is still to come.
        if (!uncounted()) until = own;
      }
      if (pointer) moves = macTime() + MARGIN_MS;
      return drops ? "dropped" : person ? "used" : undefined;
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
      return !last || (last.idle >= QUIET_MS && !dropping());
    },
    /**
     * Whether the person did anything from `time` on, or a session opened or closed after it. In that
     * very millisecond nobody can say which came first, and what they did may not be in the picture.
     */
    since: (time: number) => (personAt ?? -1) >= time || (changes.at(-1) ?? -1) > time,
  };
}
