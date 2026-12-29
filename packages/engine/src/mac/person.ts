import { macTime, type ComputerAction } from "../computer.ts";
import type { macPipe } from "./preview.ts";

/** The person has stopped once nobody has used the keyboard or the mouse for this long. */
const QUIET_MS = 3000;

/** Only the item's native menu drives this. Stopping the driver cannot recall a click it posted. */
export function macMenuTracking() {
  let opening = new AbortController();
  let openedAt = 0;
  let closedAt = -Infinity;
  let openings = 0;
  let pending = 0;
  let pendingAt = 0;
  return {
    get signal() {
      return opening.signal;
    },
    get openings() {
      return openings;
    },
    get openedAt() {
      return openedAt;
    },
    get closedAt() {
      return closedAt;
    },
    show() {
      if (opening.signal.aborted) return;
      openings++;
      openedAt = macTime();
      opening.abort();
    },
    close() {
      if (!opening.signal.aborted) return;
      closedAt = macTime();
      opening = new AbortController();
    },
    /** The menu can close before the press, and the press can need a round trip to the engine. */
    async action(send: () => void | Promise<unknown>) {
      if (pending++ === 0) pendingAt = macTime();
      try {
        await send();
      } finally {
        pending--;
      }
    },
    /** A missing close or reply must neither free the driver nor hold the call indefinitely. */
    hold() {
      const now = macTime();
      if (pending || opening.signal.aborted)
        return now - (pending ? pendingAt : openedAt) < 5 * 60_000 ? "open" : "expired";
      if (now - closedAt < QUIET_MS) return "open";
    },
  };
}

export type MacMenu = ReturnType<typeof macMenuTracking>;

/** The driver's own input can still arrive this long after it answers. */
const MARGIN_MS = 200;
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
 */
export function personWatch(read: ReadInputUse, menu?: MacMenu) {
  let openings = menu?.openings ?? 0;
  let inMenu = false;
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
  const dropping = () =>
    changes.length > 0 &&
    macTime() - changes.at(-1)! < (changes.length > FEW ? RESTLESS_MS : DROPS_MS);

  async function look(signal: AbortSignal, sending = false) {
    const asked = macTime();
    const use = await read(signal).catch(() => undefined);
    const before = last;
    last = use;
    drops = changed(use);
    if (!use) {
      personAt = undefined;
      return false;
    }
    // Only the opening press belongs to the menu. Once it opens the driver is stopped,
    // so its allowance for late pointer moves must not hide movement after the close.
    const opened = menu && menu.openings !== openings;
    if (menu && opened) {
      openings = menu.openings;
      owed = {};
    }
    // The helper samples between the question and its reply. A move at the boundary
    // may be after the close. Count it unless it was clearly inside the menu.
    const lastInput = asked - use.idle;
    const latest = macTime() - use.idle;
    inMenu = !!menu && (menu.signal.aborted || latest <= menu.closedAt);
    const moving =
      menu &&
      before &&
      use.move > before.move &&
      lastInput >= menu.openedAt &&
      (menu.signal.aborted || latest < menu.closedAt);
    let presses = menu && opened && inMenu && (lastInput <= menu.openedAt || moving) ? 1 : 0;
    let more = false;
    for (const kind of KINDS) {
      const rise = before ? Math.max(0, use[kind] - before[kind]) : 0;
      const due = owed[kind] ?? 0;
      const extra = Math.max(0, rise - due);
      if (kind === "left" || kind === "right") presses -= extra;
      else if (kind !== "move" || !moving) more ||= extra > 0;
      owed[kind] = Math.max(0, due - rise);
    }
    const person = more || presses < 0 || (!sending && !inMenu && lastInput > own);
    if (person) personAt = macTime() - use.idle;
    return person;
  }

  return {
    /** With each picture, so that a session that opens or closes after it is noticed. */
    async looked(signal: AbortSignal): Promise<void> {
      if (menu) await look(signal);
      else changed(await read(signal).catch(() => undefined));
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
      const person = await look(signal, true);
      // Once each key of a text has been counted, the last input is the driver's and not one after
      // it. The key of a shortcut goes up, and the pointer moves, only as the driver answers.
      const all = text && last && !owed.key;
      own = all ? macTime() - last!.idle + SAME_MS : macTime() + MARGIN_MS;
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
      if (last && inMenu)
        return (personAt === undefined || macTime() - personAt >= QUIET_MS) && !dropping();
      return !last || (last.idle >= QUIET_MS && !dropping());
    },
    /** Whether the person did anything after `time`, or a session opened or closed. */
    since: (time: number) => Math.max(personAt ?? 0, changes.at(-1) ?? 0) > time,
  };
}
